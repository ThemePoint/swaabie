import type { DrainPlan, DrainStep, KubeObject, ObjectRef } from '../../shared/k8s';
import { pooled } from '../clusters/cloudTools';
import { outageOf } from './capacity';
import { connectionLog } from '../logger';
import { ApiError } from './http';
import { condition, readAll } from './overview';
import { sessionOf, writableSession, type KubeSession } from './sessions';

/** Emptying nodes as `kubectl drain` does: no new pods, then the eviction API, which keeps to pod disruption budgets. */

interface NodePods {
	/** These move to other nodes. */
	movable: KubeObject[];
	/** Nothing would start them again, so they are left alone. */
	alone: KubeObject[];
}

async function podsOn(session: KubeSession, node: string): Promise<NodePods> {
	const pods = await readAll(session, '/api/v1/pods', { fieldSelector: `spec.nodeName=${node}` });
	const ownerOf = (pod: KubeObject): string | undefined => pod.metadata.ownerReferences?.find((o: { controller?: boolean }) => o.controller)?.kind;
	// Pods of a DaemonSet would come straight back, static ones belong to the node, finished ones do not matter.
	const concerned = pods.filter(p => !['Succeeded', 'Failed'].includes(p.status?.phase) && !['DaemonSet', 'Node'].includes(ownerOf(p) ?? '') && !p.metadata.annotations?.['kubernetes.io/config.mirror']);
	return { movable: concerned.filter(ownerOf), alone: concerned.filter(p => !ownerOf(p)) };
}

const refOf = (pod: KubeObject): ObjectRef => ({ type: 'pods', namespace: pod.metadata.namespace, name: pod.metadata.name });

/** What draining these nodes would do. Changes nothing. */
export async function drainPlan(id: string, names: string[]): Promise<DrainPlan> {
	const session = sessionOf(id);
	const [nodes, outage, ...found] = await Promise.all([readAll(session, '/api/v1/nodes'), outageOf(id, names).catch(() => null), ...names.map(name => podsOn(session, name))]);
	const movable = found.flatMap(f => f.movable);
	return {
		pods: movable.length,
		alone: found.flatMap(f => f.alone).map(refOf),
		scratch: movable.filter(p => p.spec?.volumes?.some((v: { emptyDir?: unknown }) => v.emptyDir)).length,
		otherNodes: nodes.filter(n => !names.includes(n.metadata.name) && !n.spec?.unschedulable && condition(n, 'Ready')?.status === 'True').length,
		homeless: outage && outage.homeless,
	};
}

/** Asks every pod still on the node to go, once. Called again until none is left. */
export async function drainStep(id: string, name: string): Promise<DrainStep> {
	const session = writableSession(id);
	const { movable, alone } = await podsOn(session, name);
	const staying = movable.filter(p => !p.metadata.deletionTimestamp);
	const results = await pooled(staying, 5, async pod => {
		const { namespace, name: podName, uid } = pod.metadata;
		await session.http.json(`/api/v1/namespaces/${encodeURIComponent(namespace)}/pods/${encodeURIComponent(podName)}/eviction`, {
			method: 'POST',
			body: { apiVersion: 'policy/v1', kind: 'Eviction', metadata: { name: podName, namespace }, deleteOptions: { preconditions: { uid } } },
		});
		connectionLog(id).info(`Evicted pods/${podName} in ${namespace} from ${name}`);
	});
	const blocked: DrainStep['blocked'] = [];
	results.forEach((r, i) => {
		if (r.status === 'fulfilled') return;
		const { reason } = r as { reason: unknown };
		// Gone, or replaced under the same name, since the list was read.
		if (reason instanceof ApiError && (reason.status === 404 || reason.status === 409)) return;
		blocked.push({ ref: refOf(staying[i]), budget: reason instanceof ApiError && reason.status === 429, message: (reason as Error).message });
	});
	return { remaining: movable.length, alone: alone.length, blocked };
}
