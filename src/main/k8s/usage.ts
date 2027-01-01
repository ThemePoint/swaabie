import { includes, parseQuantity, POD_OWNERS, SCALABLE, selectorOf, type KubeObject, type ObjectRef, type ObjectUsage, type ReplicaCount, type UsageRow } from '../../shared/k8s';
import { pathOf, pathOfRef } from './resources';
import { sessionOf, type KubeSession } from './sessions';

type Amounts = Record<string, string>;
interface Container {
	name: string;
	restartPolicy?: string;
	resources?: { requests?: Amounts; limits?: Amounts };
}
interface PodMetrics {
	metadata: { name: string };
	containers: { name: string; usage: Amounts }[];
}

const METRICS = '/apis/metrics.k8s.io/v1beta1';
type Bounds = Pick<UsageRow, 'cpuRequest' | 'cpuLimit' | 'memoryRequest' | 'memoryLimit'>;

/** A limit only holds for a sum when every part has one; of the requests, those that exist add up. */
function boundsOf(containers: Container[]): Bounds {
	const sum = (kind: 'requests' | 'limits', key: string): number | null => {
		const values = containers.map(c => c.resources?.[kind]?.[key]).filter(v => v !== undefined);
		if (!values.length || (kind === 'limits' && values.length < containers.length)) return null;
		return values.reduce((n, v) => n + parseQuantity(v), 0);
	};
	return { cpuRequest: sum('requests', 'cpu'), cpuLimit: sum('limits', 'cpu'), memoryRequest: sum('requests', 'memory'), memoryLimit: sum('limits', 'memory') };
}

/** Containers that run alongside the pod, sidecars among the init containers included. */
const running = (pod: KubeObject): Container[] => [...((pod.spec?.initContainers ?? []) as Container[]).filter(c => c.restartPolicy === 'Always'), ...((pod.spec?.containers ?? []) as Container[])];

const used = (parts: { usage: Amounts }[]): { cpu: number; memory: number } => ({
	cpu: parts.reduce((n, p) => n + parseQuantity(p.usage.cpu), 0),
	memory: parts.reduce((n, p) => n + parseQuantity(p.usage.memory), 0),
});

async function ofNode(session: KubeSession, ref: ObjectRef): Promise<ObjectUsage> {
	const [node, metrics] = await Promise.all([session.http.json<KubeObject>(pathOfRef(session, ref)), session.http.json<{ usage: Amounts }>(`${METRICS}/nodes/${encodeURIComponent(ref.name)}`)]);
	const { cpu, memory } = (node.status?.allocatable ?? {}) as Amounts;
	return { total: { name: ref.name, ...used([metrics]), cpuRequest: null, cpuLimit: cpu ? parseQuantity(cpu) : null, memoryRequest: null, memoryLimit: memory ? parseQuantity(memory) : null }, parts: [], replicas: null };
}

/** The autoscaler that sets the number of pods; also there when KEDA made it. */
async function autoscalerOf(session: KubeSession, ref: ObjectRef, object: KubeObject): Promise<ReplicaCount['autoscaler']> {
	const type = session.types.get('horizontalpodautoscalers.autoscaling');
	if (!type || !includes(SCALABLE, ref.type)) return null;
	try {
		const list = await session.http.json<{ items: KubeObject[] }>(pathOf(type, ref.namespace));
		const found = list.items.find(h => h.spec?.scaleTargetRef?.kind === object.kind && h.spec.scaleTargetRef.name === ref.name);
		return found ? { name: found.metadata.name, min: found.spec.minReplicas ?? 1, max: found.spec.maxReplicas } : null;
	} catch {
		// Not everyone may read them; the usage is worth showing without.
		return null;
	}
}

/** What a pod, the pods of a workload, or a node use right now; null when nothing is measured (yet). */
export async function usage(id: string, ref: ObjectRef): Promise<ObjectUsage | null> {
	const session = sessionOf(id);
	if (ref.type === 'nodes') return ofNode(session, ref);
	const scope = `/namespaces/${encodeURIComponent(ref.namespace ?? '')}/pods`;
	const object = await session.http.json<KubeObject>(pathOfRef(session, ref));

	if (ref.type === 'pods') {
		const containers = running(object);
		// A pod that has just started, or is done, has no measurements.
		const metrics = (await session.http.json<{ items: PodMetrics[] }>(METRICS + scope, { query: { fieldSelector: `metadata.name=${ref.name}` } })).items.find(m => m.metadata.name === ref.name);
		if (!metrics) return null;
		return {
			total: { name: ref.name, ...used(metrics.containers), ...boundsOf(containers) },
			parts: metrics.containers.map(c => ({ name: c.name, ...used([c]), ...boundsOf(containers.filter(x => x.name === c.name)) })),
			replicas: null,
		};
	}

	const labelSelector = includes(POD_OWNERS, ref.type) ? selectorOf(object) : null;
	if (!labelSelector) return null;
	const [pods, metrics, autoscaler] = await Promise.all([
		session.http.json<{ items: KubeObject[] }>(`/api/v1${scope}`, { query: { labelSelector } }),
		session.http.json<{ items: PodMetrics[] }>(METRICS + scope, { query: { labelSelector } }),
		autoscalerOf(session, ref, object),
	]);
	const byName = new Map(pods.items.map(p => [p.metadata.name, p]));
	const measured = metrics.items.filter(m => byName.has(m.metadata.name));
	if (!measured.length) return null;
	return {
		total: { name: ref.name, ...used(measured.flatMap(m => m.containers)), ...boundsOf(measured.flatMap(m => running(byName.get(m.metadata.name)!))) },
		parts: measured.map(m => ({ name: m.metadata.name, ...used(m.containers), ...boundsOf(running(byName.get(m.metadata.name)!)) })).sort((a, b) => a.name.localeCompare(b.name)),
		replicas: { running: pods.items.filter(p => p.status?.phase === 'Running' && !p.metadata.deletionTimestamp).length, desired: object.spec?.replicas ?? object.status?.desiredNumberScheduled ?? null, autoscaler },
	};
}
