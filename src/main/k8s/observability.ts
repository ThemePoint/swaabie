import { NO_POOL, NODE_POOLS, parseQuantity, type ClusterObservability, type KubeObject, type NodeLoad, type ObjectRef, type ResourceCount, type ResourceTable, type ResourceType, type WorkloadLoad } from '../../shared/k8s';
import { HELM_RELEASES } from '../../shared/insights';
import { nodeInfo } from '../../shared/providers';
import { pooled } from '../clusters/cloudTools';
import { helmCount } from './helm';
import { condition, readAll, requestsOf } from './overview';
import { pathOf, usageOf } from './resources';
import { sessionOf, type KubeSession } from './sessions';
import { nodeTraffic, podTraffic, readStats, restartsOf, volumesIn } from './stats';

const OWNER_TYPES: Record<string, string> = { ReplicaSet: 'replicasets.apps', StatefulSet: 'statefulsets.apps', DaemonSet: 'daemonsets.apps', Job: 'jobs.batch', ReplicationController: 'replicationcontrollers' };

/** The workload a pod belongs to, or the pod when it stands alone. */
function ownerOf(pod: KubeObject, deployments: Set<string>): ObjectRef {
	const { namespace, name, labels } = pod.metadata;
	const owner = pod.metadata.ownerReferences?.find((o: { controller?: boolean }) => o.controller) as { kind: string; name: string } | undefined;
	const type = owner && OWNER_TYPES[owner.kind];
	if (!owner || !type) return { type: 'pods', namespace, name };
	const hash = labels?.['pod-template-hash'];
	const deployment = owner.kind === 'ReplicaSet' && hash && owner.name.endsWith(`-${hash}`) ? owner.name.slice(0, -hash.length - 1) : null;
	return deployment && deployments.has(`${namespace}/${deployment}`) ? { type: 'deployments.apps', namespace, name: deployment } : { type, namespace, name: owner.name };
}

/** How busy a whole cluster is: its nodes and their pools, its workloads and its volumes. */
export async function observability(id: string): Promise<ClusterObservability> {
	const session = sessionOf(id);
	const failures: string[] = [];
	const part = async <T>(name: string, run: Promise<T[]>): Promise<T[]> =>
		run.catch((err: Error) => {
			failures.push(`${name}: ${err.message}`);
			return [];
		});
	const [nodes, allPods, deployments, nodeUsage, podUsage] = await Promise.all([
		part('nodes', readAll(session, '/api/v1/nodes')),
		part('pods', readAll(session, '/api/v1/pods')),
		part('deployments.apps', readAll(session, '/apis/apps/v1/deployments')),
		usageOf(session, 'nodes'),
		usageOf(session, 'pods'),
	]);
	const pods = allPods.filter(p => p.spec?.nodeName && p.status?.phase !== 'Succeeded' && p.status?.phase !== 'Failed');
	const { summaries, error } = await readStats(
		session,
		nodes.filter(n => condition(n, 'Ready')?.status === 'True').map(n => n.metadata.name),
	);
	if (error) failures.push(`nodes/proxy: ${error}`);

	const onNode = Map.groupBy(pods, p => p.spec.nodeName as string);
	const byNode = new Map(summaries.map(s => [s.node.nodeName, s.node]));
	const nodeLoads = nodes.map((node): NodeLoad => {
		const { name, labels } = node.metadata;
		const own = onNode.get(name) ?? [];
		const used = nodeUsage?.get(`/${name}`);
		const fs = byNode.get(name)?.fs;
		const load = (resource: 'cpu' | 'memory'): NodeLoad['cpu'] => ({ used: used?.[resource] ?? null, requested: own.reduce((n, p) => n + requestsOf(p, resource), 0), allocatable: parseQuantity(node.status?.allocatable?.[resource]) });
		return {
			name,
			...nodeInfo(labels),
			version: node.status?.nodeInfo?.kubeletVersion,
			ready: condition(node, 'Ready')?.status === 'True',
			cordoned: !!node.spec?.unschedulable,
			cpu: load('cpu'),
			memory: load('memory'),
			disk: fs?.capacityBytes ? { used: fs.usedBytes ?? 0, capacity: fs.capacityBytes } : null,
			pods: own.length,
			podLimit: parseQuantity(node.status?.allocatable?.pods),
			received: nodeTraffic(session, node.metadata.name)?.received ?? null,
			sent: nodeTraffic(session, node.metadata.name)?.sent ?? null,
			labels: node.metadata.labels ?? {},
		};
	});

	const known = new Set(deployments.map(d => `${d.metadata.namespace}/${d.metadata.name}`));
	const grouped = Map.groupBy(pods, pod => {
		const { type, namespace, name } = ownerOf(pod, known);
		return [type, namespace, name].join('/');
	});
	const workloads = [...grouped.values()].map((own): WorkloadLoad => {
		const used = own.flatMap(p => podUsage?.get(`${p.metadata.namespace}/${p.metadata.name}`) ?? []);
		const traffic = podTraffic(session, own);
		const sum = (resource: 'cpu' | 'memory'): number | null => (used.length ? used.reduce((n, u) => n + u[resource], 0) : null);
		return {
			ref: ownerOf(own[0], known),
			pods: own.length,
			cpu: sum('cpu'),
			memory: sum('memory'),
			cpuRequest: own.reduce((n, p) => n + requestsOf(p, 'cpu'), 0),
			memoryRequest: own.reduce((n, p) => n + requestsOf(p, 'memory'), 0),
			traffic: traffic && traffic.received + traffic.sent,
			restarts: restartsOf(own),
		};
	});

	const rates = nodes.flatMap(n => nodeTraffic(session, n.metadata.name) ?? []);
	return {
		measured: !!nodeUsage || !!podUsage,
		received: rates.length ? rates.reduce((n, r) => n + r.received, 0) : null,
		sent: rates.length ? rates.reduce((n, r) => n + r.sent, 0) : null,
		nodes: nodeLoads.sort((a, b) => (a.pool ?? '').localeCompare(b.pool ?? '') || a.name.localeCompare(b.name)),
		workloads,
		volumes: volumesIn(summaries),
		failures,
	};
}

/** Only names and labels are sent, so no secret travels for being counted. */
const METADATA = 'application/json;as=PartialObjectMetadataList;g=meta.k8s.io;v=v1,application/json';

/** How many objects of each type there are. One object is read per type, the server counts the rest. What may not be read, or comes from an API that is down, is left out. */
async function countAll(session: KubeSession, types: ResourceType[], namespace?: string): Promise<ResourceCount[]> {
	const results = await pooled(types, 10, async type => {
		const { items, metadata } = await session.http.json<{ items: unknown[] | null; metadata?: { remainingItemCount?: number; continue?: string } }>(pathOf(type, namespace), { accept: METADATA, query: { limit: 1 } });
		return { type: type.key, count: (items?.length ?? 0) + (metadata?.remainingItemCount ?? 0) || (metadata?.continue ? 1 : 0) };
	});
	if (types.length && results.every(r => r.status === 'rejected')) throw (results[0] as PromiseRejectedResult).reason;
	return results.flatMap(r => (r.status === 'fulfilled' ? [r.value] : []));
}
const listable = (session: KubeSession): ResourceType[] => [...session.types.values()].filter(type => type.verbs.includes('list') && type.plural !== 'events' && type.group !== 'metrics.k8s.io');

export async function contents(id: string, namespace: string): Promise<ResourceCount[]> {
	const session = sessionOf(id);
	const counts = await countAll(
		session,
		listable(session).filter(type => type.namespaced),
		namespace,
	);
	return counts.filter(c => c.count);
}

/** Types the cluster knows but has no object of. */
export async function emptyTypes(id: string): Promise<string[]> {
	const session = sessionOf(id);
	const [counts, nodes, releases] = await Promise.all([countAll(session, listable(session)), readAll(session, '/api/v1/nodes').catch(() => null), helmCount(session).catch(() => 0)]);
	// Not a type of Kubernetes: a cluster has pools when its nodes say so.
	const noPools = nodes && !nodes.some(n => nodeInfo(n.metadata.labels).pool);
	return [...counts.filter(c => !c.count).map(c => c.type), ...(noPools ? [NODE_POOLS] : []), ...(releases ? [] : [HELM_RELEASES])];
}

/** The pools of a cluster as a list like any other, from its nodes. */
export async function nodePools(id: string): Promise<ResourceTable> {
	const session = sessionOf(id);
	const [nodes, usage] = await Promise.all([readAll(session, '/api/v1/nodes'), usageOf(session, 'nodes')]);
	const pools = [...Map.groupBy(nodes, n => nodeInfo(n.metadata.labels).pool ?? NO_POOL)].sort(([a], [b]) => a.localeCompare(b));
	const column = (name: string, value: (own: KubeObject[]) => string): { name: string; value: (own: KubeObject[]) => string } => ({ name, value });
	const distinct = (own: KubeObject[], of: (node: KubeObject) => string | undefined): string => [...new Set(own.map(of).filter(Boolean))].join(', ');
	const columns = [
		column('Ready', own => `${own.filter(n => condition(n, 'Ready')?.status === 'True').length}/${own.length}`),
		column('Machine', own => [distinct(own, n => nodeInfo(n.metadata.labels).machine), own.every(n => nodeInfo(n.metadata.labels).spot) && 'Spot'].filter(Boolean).join(' · ')),
		column('Version', own => distinct(own, n => n.status?.nodeInfo?.kubeletVersion)),
		column('Zone', own => distinct(own, n => nodeInfo(n.metadata.labels).zone)),
	].filter(c => pools.some(([, own]) => c.value(own)));
	return {
		columns: columns.map(c => ({ name: c.name, type: 'string', priority: 0 })),
		rows: pools.map(([name, own]) => {
			const used = own.flatMap(n => usage?.get(`/${n.metadata.name}`) ?? []);
			return { uid: name, name, createdAt: null, deleting: false, cells: columns.map(c => c.value(own)), ...(used.length ? { usage: { cpu: used.reduce((n, u) => n + u.cpu, 0), memory: used.reduce((n, u) => n + u.memory, 0) } } : {}) };
		}),
		truncated: false,
		hasUsage: !!usage,
		hasFill: false,
	};
}
