import { parseQuantity, type AttentionItem, type Capacity, type KubeObject, type Overview } from '../../shared/k8s';
import { ApiError } from './http';
import { readEvents, usageOf } from './resources';
import { sessionOf, type KubeSession } from './sessions';

const PAGE = 500;
export const MAX_ITEMS = 10_000;
const RESTARTS_WARN = 5;
/** A pod may take a moment to start before it counts as stuck. */
const PENDING_GRACE_MS = 2 * 60_000;
/** Restarts long ago are history. */
const RESTART_RECENT_MS = 60 * 60_000;

/** Every object of a list, page by page. */
export async function readAll(session: KubeSession, path: string, query: Record<string, string> = {}): Promise<KubeObject[]> {
	const items: KubeObject[] = [];
	let next: string | undefined;
	do {
		const page = await session.http.json<{ items: KubeObject[]; metadata?: { continue?: string } }>(path, { query: { ...query, limit: PAGE, continue: next } });
		items.push(...page.items);
		next = page.metadata?.continue || undefined;
	} while (next && items.length < MAX_ITEMS);
	return items;
}

export const condition = (object: KubeObject, type: string): { status: string; reason?: string; message?: string } | undefined => object.status?.conditions?.find((c: { type: string }) => c.type === type);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

function podAttention(pod: KubeObject): AttentionItem | null {
	const ref = { type: 'pods', namespace: pod.metadata.namespace as string, name: pod.metadata.name };
	const phase = pod.status?.phase as string;
	if (phase === 'Succeeded' || pod.metadata.deletionTimestamp) return null;
	const statuses: Any[] = [...(pod.status?.initContainerStatuses ?? []), ...(pod.status?.containerStatuses ?? [])];
	const waiting = statuses.map(s => s.state?.waiting?.reason as string | undefined).find(r => r && !['ContainerCreating', 'PodInitializing'].includes(r));
	if (waiting) return { kind: 'podFailing', tone: 'bad', ref, detail: waiting };
	// Pods of a job that failed are the job's business; it is listed itself.
	if (phase === 'Failed') return pod.metadata.ownerReferences?.some((o: Any) => o.kind === 'Job') ? null : { kind: 'podFailing', tone: 'bad', ref, detail: pod.status?.reason ?? 'Failed' };
	if (phase === 'Pending' && Date.now() - Date.parse(pod.metadata.creationTimestamp) > PENDING_GRACE_MS) return { kind: 'podPending', tone: 'warn', ref, detail: condition(pod, 'PodScheduled')?.reason ?? 'Pending' };
	const restarts = statuses.reduce((n, s) => n + (s.restartCount ?? 0), 0);
	const last = Math.max(0, ...statuses.map(s => Date.parse(s.lastState?.terminated?.finishedAt ?? '') || 0));
	if (restarts >= RESTARTS_WARN && Date.now() - last < RESTART_RECENT_MS) return { kind: 'podRestarts', tone: 'warn', ref, detail: String(restarts) };
	return null;
}

function nodeAttention(node: KubeObject): AttentionItem | null {
	const ref = { type: 'nodes', name: node.metadata.name };
	const ready = condition(node, 'Ready');
	if (ready?.status !== 'True') return { kind: 'nodeNotReady', tone: 'bad', ref, detail: ready?.reason ?? 'Unknown' };
	const pressure = ['MemoryPressure', 'DiskPressure', 'PIDPressure', 'NetworkUnavailable'].filter(t => condition(node, t)?.status === 'True');
	if (pressure.length) return { kind: 'nodePressure', tone: 'bad', ref, detail: pressure.join(', ') };
	return node.spec?.unschedulable ? { kind: 'nodeCordoned', tone: 'warn', ref, detail: '' } : null;
}

const WORKLOADS: { type: string; path: string; counts: (o: KubeObject) => [ready: number, wanted: number] }[] = [
	{ type: 'deployments.apps', path: '/apis/apps/v1/deployments', counts: o => [o.status?.availableReplicas ?? 0, o.spec?.replicas ?? 1] },
	{ type: 'statefulsets.apps', path: '/apis/apps/v1/statefulsets', counts: o => [o.status?.readyReplicas ?? 0, o.spec?.replicas ?? 1] },
	{ type: 'daemonsets.apps', path: '/apis/apps/v1/daemonsets', counts: o => [o.status?.numberReady ?? 0, o.status?.desiredNumberScheduled ?? 0] },
];

/** What a pod reserves: its containers together, or its largest init container if that is more. */
export function requestsOf(pod: KubeObject, resource: string): number {
	const of = (c: Any): number => parseQuantity(c.resources?.requests?.[resource]);
	const running = (pod.spec?.containers ?? []).reduce((n: number, c: Any) => n + of(c), 0);
	return Math.max(running, ...(pod.spec?.initContainers ?? []).map(of));
}

/** What does not run as it should. Parts that could not be read are left out. */
export function attentionOf(read: { nodes?: KubeObject[] | null; pods?: KubeObject[] | null; jobs?: KubeObject[] | null; claims?: KubeObject[] | null; workloads: Record<string, KubeObject[] | null | undefined> }): AttentionItem[] {
	const attention: AttentionItem[] = [...(read.nodes ?? []).map(nodeAttention), ...(read.pods ?? []).map(podAttention)].filter((x): x is AttentionItem => !!x);
	for (const w of WORKLOADS)
		for (const object of read.workloads[w.type] ?? []) {
			const [ready, wanted] = w.counts(object);
			if (ready < wanted) attention.push({ kind: 'workloadUnavailable', tone: ready === 0 ? 'bad' : 'warn', ref: { type: w.type, namespace: object.metadata.namespace, name: object.metadata.name }, detail: `${ready}/${wanted}` });
		}
	for (const job of read.jobs ?? [])
		if (condition(job, 'Failed')?.status === 'True') attention.push({ kind: 'jobFailed', tone: 'warn', ref: { type: 'jobs.batch', namespace: job.metadata.namespace, name: job.metadata.name }, detail: condition(job, 'Failed')?.reason ?? '' });
	for (const claim of read.claims ?? [])
		if (claim.status?.phase === 'Lost' || (claim.status?.phase === 'Pending' && Date.now() - Date.parse(claim.metadata.creationTimestamp) > PENDING_GRACE_MS))
			attention.push({ kind: 'pvcPending', tone: 'warn', ref: { type: 'persistentvolumeclaims', namespace: claim.metadata.namespace, name: claim.metadata.name }, detail: claim.status.phase });
	return attention.sort((a, b) => Number(b.tone === 'bad') - Number(a.tone === 'bad'));
}

export async function overview(id: string): Promise<Overview> {
	const session = sessionOf(id);
	const failures: string[] = [];
	// Each part on its own: who may not see nodes still gets the pods.
	const part = async <T>(name: string, run: Promise<T>): Promise<T | null> => {
		try {
			return await run;
		} catch (err) {
			failures.push(`${name}: ${err instanceof ApiError ? err.message : (err as Error).message}`);
			return null;
		}
	};
	const [nodes, pods, jobs, claims, warnings, nodeUsage, podUsage, ...workloads] = await Promise.all([
		part('nodes', readAll(session, '/api/v1/nodes')),
		part('pods', readAll(session, '/api/v1/pods')),
		part('jobs', readAll(session, '/apis/batch/v1/jobs')),
		part('persistentvolumeclaims', readAll(session, '/api/v1/persistentvolumeclaims')),
		part('events', readEvents(session, undefined, 'type=Warning')),
		usageOf(session, 'nodes'),
		usageOf(session, 'pods'),
		...WORKLOADS.map(w => part(w.type, readAll(session, w.path))),
	]);

	const attention = attentionOf({ nodes, pods, jobs, claims, workloads: Object.fromEntries(WORKLOADS.map((w, i) => [w.type, workloads[i]])) });

	const active = (pods ?? []).filter(p => p.status?.phase !== 'Succeeded' && p.status?.phase !== 'Failed');
	const capacity = (resource: 'cpu' | 'memory'): Capacity | null =>
		nodes && {
			allocatable: nodes.reduce((n, node) => n + parseQuantity(node.status?.allocatable?.[resource]), 0),
			requested: pods && active.filter(p => p.spec?.nodeName).reduce((n, p) => n + requestsOf(p, resource), 0),
			used: nodeUsage && [...nodeUsage.values()].reduce((n, u) => n + u[resource], 0),
		};
	const count = (phase: string): number => (pods ?? []).filter(p => p.status?.phase === phase).length;
	const perNamespace = new Map<string, { name: string; pods: number; cpu: number | null; memory: number | null }>();
	for (const pod of active) {
		const name = pod.metadata.namespace as string;
		const entry = perNamespace.get(name) ?? { name, pods: 0, cpu: podUsage ? 0 : null, memory: podUsage ? 0 : null };
		const used = podUsage?.get(`${name}/${pod.metadata.name}`);
		entry.pods++;
		if (used) {
			entry.cpu! += used.cpu;
			entry.memory! += used.memory;
		}
		perNamespace.set(name, entry);
	}
	return {
		nodes: nodes && { total: nodes.length, ready: nodes.filter(n => condition(n, 'Ready')?.status === 'True').length },
		pods: pods && { total: pods.length, running: count('Running'), pending: count('Pending'), failed: count('Failed'), succeeded: count('Succeeded') },
		cpu: capacity('cpu'),
		memory: capacity('memory'),
		attention: attention.slice(0, 200),
		warnings: (warnings ?? []).slice(0, 8),
		namespaces: [...perNamespace.values()].sort((a, b) => (b.memory ?? 0) - (a.memory ?? 0) || b.pods - a.pods).slice(0, 10),
		failures,
	};
}
