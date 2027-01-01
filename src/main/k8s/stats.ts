import { includes, POD_OWNERS, type KubeObject, type ObjectRef, type ObjectStats, type Termination, type VolumeFill } from '../../shared/k8s';
import { pooled } from '../clusters/cloudTools';
import { readAll } from './overview';
import { pathOfRef, podsOf } from './resources';
import { sessionOf, type KubeSession } from './sessions';

/** What only the kubelets know: network, disks, and how full volumes are. Needs the right to `nodes/proxy`. */

interface Counters {
	time: string;
	rxBytes?: number;
	txBytes?: number;
}
interface Filesystem {
	usedBytes?: number;
	capacityBytes?: number;
	inodesUsed?: number;
	inodes?: number;
}
interface PodSummary {
	podRef: { name: string; namespace: string; uid: string };
	network?: Counters;
	'ephemeral-storage'?: Filesystem;
	volume?: (Filesystem & { name: string; pvcRef?: { name: string; namespace: string } })[];
}
export interface NodeSummary {
	node: { nodeName: string; network?: Counters; fs?: Filesystem };
	pods?: PodSummary[];
}
interface Traffic {
	received: number;
	sent: number;
}

/** The kubelet itself measures about this often. */
const FRESH_MS = 10_000;
/** Older counters say nothing about now. */
const STALE_MS = 5 * 60_000;
const MAX_NODES = 100;

interface Known {
	summaries: Map<string, { at: number; found: Promise<NodeSummary> }>;
	counters: Map<string, { at: number; rx: number; tx: number; rate: Traffic | null }>;
	volumes: { at: number; found: Promise<VolumeFill[]> } | null;
}
const known = new WeakMap<KubeSession, Known>();
function knownOf(session: KubeSession): Known {
	let entry = known.get(session);
	if (!entry) known.set(session, (entry = { summaries: new Map(), counters: new Map(), volumes: null }));
	return entry;
}

/** Kubelets count bytes since the start, so the speed is the difference to the time before. */
function count(session: KubeSession, key: string, now: Counters | undefined): void {
	if (now?.rxBytes === undefined || now.txBytes === undefined) return;
	const { counters } = knownOf(session);
	const at = Date.parse(now.time);
	const before = counters.get(key);
	if (before && at <= before.at) return;
	const seconds = before ? (at - before.at) / 1000 : 0;
	const usable = before && at - before.at < STALE_MS && now.rxBytes >= before.rx && now.txBytes >= before.tx;
	counters.set(key, { at, rx: now.rxBytes, tx: now.txBytes, rate: usable ? { received: (now.rxBytes - before.rx) / seconds, sent: (now.txBytes - before.tx) / seconds } : null });
}

function trafficOf(session: KubeSession, keys: string[]): Traffic | null {
	const { counters } = knownOf(session);
	const rates = keys.flatMap(key => {
		const entry = counters.get(key);
		return entry?.rate && Date.now() - entry.at < STALE_MS ? [entry.rate] : [];
	});
	return rates.length ? { received: rates.reduce((n, r) => n + r.received, 0), sent: rates.reduce((n, r) => n + r.sent, 0) } : null;
}
export const nodeTraffic = (session: KubeSession, name: string): Traffic | null => trafficOf(session, [`node/${name}`]);
/** Pods in the network of their node would report the traffic of the whole node. */
export const podTraffic = (session: KubeSession, pods: KubeObject[]): Traffic | null =>
	trafficOf(
		session,
		pods.filter(p => !p.spec?.hostNetwork).map(p => p.metadata.uid as string),
	);

export async function readStats(session: KubeSession, nodes: string[]): Promise<{ summaries: NodeSummary[]; error: string | null }> {
	const { summaries, counters } = knownOf(session);
	const results = await pooled([...new Set(nodes)].slice(0, MAX_NODES), 8, name => {
		const entry = summaries.get(name);
		if (entry && Date.now() - entry.at < FRESH_MS) return entry.found;
		const found = session.http.json<NodeSummary>(`/api/v1/nodes/${encodeURIComponent(name)}/proxy/stats/summary`, { timeoutMs: 10_000 }).then(summary => {
			count(session, `node/${name}`, summary.node.network);
			for (const pod of summary.pods ?? []) count(session, pod.podRef.uid, pod.network);
			return summary;
		});
		summaries.set(name, { at: Date.now(), found });
		return found;
	});
	for (const [key, c] of counters) if (Date.now() - c.at > 2 * STALE_MS) counters.delete(key);
	const failed = results.find(r => r.status === 'rejected') as PromiseRejectedResult | undefined;
	return { summaries: results.flatMap(r => (r.status === 'fulfilled' ? [r.value] : [])), error: failed ? (failed.reason as Error).message : null };
}

// ---- volumes ----

export function volumesIn(summaries: NodeSummary[]): VolumeFill[] {
	const byClaim = new Map<string, VolumeFill>();
	for (const pod of summaries.flatMap(s => s.pods ?? []))
		for (const v of pod.volume ?? []) {
			if (!v.pvcRef || !v.capacityBytes) continue;
			const key = `${v.pvcRef.namespace}/${v.pvcRef.name}`;
			const used = v.usedBytes ?? 0;
			if (used < (byClaim.get(key)?.used ?? 0)) continue;
			byClaim.set(key, { namespace: v.pvcRef.namespace, claim: v.pvcRef.name, pod: pod.podRef.name, volume: v.name, used, capacity: v.capacityBytes, inodesUsed: v.inodesUsed ?? null, inodes: v.inodes ?? null });
		}
	return [...byClaim.values()].sort((a, b) => b.used / b.capacity - a.used / a.capacity);
}

const VOLUMES_MS = 30_000;
const claimsOf = (pod: KubeObject): string[] => (pod.spec?.volumes ?? []).flatMap((v: { persistentVolumeClaim?: { claimName: string } }) => v.persistentVolumeClaim?.claimName ?? []);
export const nodesWithVolumes = (pods: KubeObject[]): string[] => [...new Set(pods.filter(p => p.status?.phase === 'Running' && claimsOf(p).length).map(p => p.spec.nodeName as string))];

/** All claims that a running pod has mounted; nobody measures the others. */
export function volumeFills(session: KubeSession): Promise<VolumeFill[]> {
	const entry = knownOf(session);
	if (entry.volumes && Date.now() - entry.volumes.at < VOLUMES_MS) return entry.volumes.found;
	const found = (async () => {
		const { summaries, error } = await readStats(session, nodesWithVolumes(await readAll(session, '/api/v1/pods', { fieldSelector: 'status.phase=Running' })));
		if (error && !summaries.length) throw new Error(error);
		return volumesIn(summaries);
	})();
	// Asked again only after a while, also when it is not allowed.
	found.catch(() => undefined);
	entry.volumes = { at: Date.now(), found };
	return found;
}

// ---- restarts ----

interface ContainerStatus {
	name: string;
	restartCount: number;
	lastState?: { terminated?: { reason?: string; exitCode: number; finishedAt?: string } };
}
const statusesOf = (pod: KubeObject): ContainerStatus[] => [...(pod.status?.initContainerStatuses ?? []), ...(pod.status?.containerStatuses ?? [])];
export const restartsOf = (pods: KubeObject[]): number => pods.flatMap(statusesOf).reduce((n, c) => n + c.restartCount, 0);
const MAX_TERMINATIONS = 10;
function terminationsOf(pods: KubeObject[]): Termination[] {
	return pods
		.flatMap(pod =>
			statusesOf(pod).flatMap(c => {
				const last = c.lastState?.terminated;
				return last ? [{ pod: pod.metadata.name, container: c.name, reason: last.reason ?? '', exitCode: last.exitCode, at: last.finishedAt ?? null, restarts: c.restartCount }] : [];
			}),
		)
		.sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))
		.slice(0, MAX_TERMINATIONS);
}

/** Everything about an object beyond CPU and memory. */
export async function stats(id: string, ref: ObjectRef): Promise<ObjectStats | null> {
	const session = sessionOf(id);
	const none: ObjectStats = { received: null, sent: null, disk: null, volumes: [], restarts: null, error: null };
	if (ref.type === 'nodes') {
		const { summaries, error } = await readStats(session, [ref.name]);
		const fs = summaries[0]?.node.fs;
		return { ...none, ...nodeTraffic(session, ref.name), disk: fs?.capacityBytes ? { used: fs.usedBytes ?? 0, capacity: fs.capacityBytes } : null, error };
	}
	if (ref.type === 'persistentvolumeclaims' || ref.type === 'persistentvolumes') {
		const claim = ref.type === 'persistentvolumes' ? (await session.http.json<KubeObject>(pathOfRef(session, ref))).spec?.claimRef : ref;
		const volumes = (await volumeFills(session)).filter(v => v.namespace === claim?.namespace && v.claim === claim?.name);
		return { ...none, volumes, disk: volumes[0] ? { used: volumes[0].used, capacity: volumes[0].capacity } : null };
	}
	if (ref.type !== 'pods' && !includes(POD_OWNERS, ref.type)) return null;
	const pods = await podsOf(session, ref);
	const { summaries, error } = await readStats(
		session,
		pods.filter(p => p.status?.phase === 'Running').map(p => p.spec.nodeName as string),
	);
	const uids = new Set(pods.map(p => p.metadata.uid as string));
	const own = summaries.map(s => ({ ...s, pods: s.pods?.filter(p => uids.has(p.podRef.uid)) }));
	const disks = own.flatMap(s => s.pods ?? []).flatMap(p => p['ephemeral-storage']?.usedBytes ?? []);
	return {
		...podTrafficOrNone(session, pods),
		disk: disks.length ? { used: disks.reduce((n, v) => n + v, 0), capacity: null } : null,
		volumes: volumesIn(own),
		restarts: { count: restartsOf(pods), last: terminationsOf(pods) },
		error,
	};
}
const podTrafficOrNone = (session: KubeSession, pods: KubeObject[]): Pick<ObjectStats, 'received' | 'sent'> => podTraffic(session, pods) ?? { received: null, sent: null };
