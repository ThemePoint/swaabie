import type { Homeless } from './capacity';
import type { ScaleTarget } from './autoscaling';
import type { Manager } from './managers';

/** Everything the window asks main about a connected cluster. */
export const K8S = {
	CONNECT: 'k8s:connect',
	DISCONNECT: 'k8s:disconnect',
	NAMESPACES: 'k8s:namespaces',
	OVERVIEW: 'k8s:overview',
	FINDINGS: 'k8s:findings',
	USAGE_FINDINGS: 'k8s:usage-findings',
	CLOUD: 'k8s:cloud',
	REVISIONS: 'k8s:revisions',
	LIST: 'k8s:list',
	GET: 'k8s:get',
	CONNECTED: 'k8s:connected',
	EVENTS: 'k8s:events',
	USAGE: 'k8s:usage',
	STATS: 'k8s:stats',
	OBSERVABILITY: 'k8s:observability',
	CONTENTS: 'k8s:contents',
	EMPTY_TYPES: 'k8s:empty-types',
	AUTOSCALING: 'k8s:autoscaling',
	RESIZE: 'k8s:resize',
	TOOLS: 'k8s:tools',
	GITOPS_OWNER: 'k8s:gitopsOwner',
	USAGE_HISTORY: 'k8s:usage-history',
	DIAGNOSE: 'k8s:diagnose',
	GRAPH: 'k8s:graph',
	SEARCH: 'k8s:search',
	PERMISSIONS: 'k8s:permissions',
	ACCESS: 'k8s:access',
	UPGRADE: 'k8s:upgrade',
	HELM_RELEASE: 'k8s:helm-release',
	HELM_HISTORY: 'k8s:helm-history',
	HELM_ROLLBACK: 'k8s:helm-rollback',
	DATA_SAVE: 'k8s:data-save',
	DATA_USERS: 'k8s:data-users',
	CERTIFICATES: 'k8s:certificates',
	CLEANUP: 'k8s:cleanup',
	REPLACE: 'k8s:replace',
	APPLY: 'k8s:apply',
	ACTION: 'k8s:action',
	EXPORT: 'k8s:export',
	DRAIN_PLAN: 'k8s:drain-plan',
	CAPACITY: 'k8s:capacity',
	ROOM: 'k8s:room',
	DRAIN_STEP: 'k8s:drain-step',
	LOG_OPEN: 'k8s:log-open',
	LOG_CLOSE: 'k8s:log-close',
	SAVE_FILE: 'k8s:save-file',
	/** main → window: LogChunk */
	LOG_DATA: 'k8s:log-data',
	SHELL_OPEN: 'k8s:shell-open',
	SHELL_INPUT: 'k8s:shell-input',
	SHELL_RESIZE: 'k8s:shell-resize',
	SHELL_CLOSE: 'k8s:shell-close',
	/** main → window: ShellEvent */
	SHELL_DATA: 'k8s:shell-data',
	FORWARD_LIST: 'k8s:forward-list',
	FORWARD_START: 'k8s:forward-start',
	FORWARD_STOP: 'k8s:forward-stop',
	FORWARD_OPEN: 'k8s:forward-open',
	/** main → window: PortForwardInfo[] */
	FORWARD_CHANGED: 'k8s:forward-changed',
} as const;

/** A kind the cluster serves, built in or from a CustomResourceDefinition. */
export interface ResourceType {
	/** `pods`, `deployments.apps`: plural and group, as kubectl writes it. */
	key: string;
	group: string;
	version: string;
	plural: string;
	kind: string;
	namespaced: boolean;
	verbs: string[];
	/** From a CustomResourceDefinition (or an aggregated API), not built into Kubernetes. */
	custom: boolean;
}

export interface ConnectResult {
	version: string;
	/** GKE, EKS, AKS, k3s, … when the version or the server gives it away. */
	distribution: string | null;
	latencyMs: number;
	types: ResourceType[];
	namespaces: string[];
}

/** An object's place: type key, namespace (unset: cluster-wide) and name. */
export interface ObjectRef {
	type: string;
	namespace?: string;
	name: string;
}

export interface TableColumn {
	name: string;
	type: string;
	description?: string;
	/** 0: shown by `kubectl get`; higher: only with `-o wide`. */
	priority: number;
}
export type Cell = string | number | boolean | null;
export interface TableRow {
	uid: string;
	name: string;
	namespace?: string;
	createdAt: string | null;
	deleting: boolean;
	cells: Cell[];
	/** The tool that looks after the object, such as Pulumi or Helm. */
	manager?: Manager;
	/** Without those Kubernetes sets for itself. */
	labels?: Record<string, string>;
	/** From the metrics server, for pods and nodes: cores and bytes. */
	usage?: Usage;
	/** How full a volume or its claim is, in bytes. */
	fill?: Fill;
	/** What an autoscaler watches. */
	targets?: ScaleTarget[];
}
export interface Fill {
	used: number;
	capacity: number;
}
export interface Usage {
	cpu: number;
	memory: number;
}
/** What something uses in cores and bytes, and what it asked for; null: not set. */
export interface UsageRow extends Usage {
	name: string;
	cpuRequest: number | null;
	cpuLimit: number | null;
	memoryRequest: number | null;
	memoryLimit: number | null;
}
/** For a pod the parts are its containers, for a workload its pods; a node has none. */
export interface ObjectUsage {
	total: UsageRow;
	parts: UsageRow[];
	/** How many pods there are and may be; null where that is no question. */
	replicas: ReplicaCount | null;
}
export interface ReplicaCount {
	running: number;
	/** Null: nobody sets a number, e.g. for a service. */
	desired: number | null;
	/** From the autoscaler, when there is one. */
	autoscaler: { name: string; min: number; max: number } | null;
}
export interface UsagePoint {
	at: number;
	value: number;
}
/** Oldest first. CPU and memory are the average of a pod, so scaling does not hide how busy each one is. */
export interface UsageHistory {
	cpu: UsagePoint[];
	memory: UsagePoint[];
	pods: UsagePoint[];
	/** Bytes per second, all pods together. */
	received: UsagePoint[];
	sent: UsagePoint[];
	/** Of a node or a volume. */
	disk: UsagePoint[];
}

export interface VolumeFill extends Fill {
	namespace: string;
	claim: string;
	/** One that has it mounted, and what it calls it. */
	pod: string;
	volume: string;
	inodesUsed: number | null;
	inodes: number | null;
}
/** How a container ended the last time. */
export interface Termination {
	pod: string;
	container: string;
	reason: string;
	exitCode: number;
	at: string | null;
	restarts: number;
}
export interface ObjectStats {
	/** Bytes per second; null until measured twice. */
	received: number | null;
	sent: number | null;
	/** Of a node or volume; for pods what they wrote outside of volumes, without an end. */
	disk: { used: number; capacity: number | null } | null;
	volumes: VolumeFill[];
	restarts: { count: number; last: Termination[] } | null;
	/** Why the kubelet could not be asked. */
	error: string | null;
}

export interface Load {
	used: number | null;
	requested: number;
	allocatable: number;
}
export interface NodeLoad {
	name: string;
	pool?: string;
	machine?: string;
	zone?: string;
	/** Of the kubelet. */
	version?: string;
	spot: boolean;
	ready: boolean;
	cordoned: boolean;
	cpu: Load;
	memory: Load;
	disk: Fill | null;
	pods: number;
	podLimit: number;
	/** Bytes per second; null until measured twice. */
	received: number | null;
	sent: number | null;
	labels: Record<string, string>;
}
export interface WorkloadLoad {
	ref: ObjectRef;
	pods: number;
	cpu: number | null;
	memory: number | null;
	cpuRequest: number;
	memoryRequest: number;
	/** In and out, bytes per second. */
	traffic: number | null;
	restarts: number;
}
export interface ClusterObservability {
	/** False: there is no metrics server. */
	measured: boolean;
	received: number | null;
	sent: number | null;
	nodes: NodeLoad[];
	workloads: WorkloadLoad[];
	volumes: VolumeFill[];
	failures: string[];
}
export interface ResourceCount {
	type: string;
	count: number;
}
/** Key of the node pools in the explorer, which Kubernetes itself does not know as a type. */
export const NODE_POOLS = 'nodepools';
/** Nodes outside of any pool, as kubectl writes a missing value. */
export const NO_POOL = '<none>';
/** Stands for the whole cluster where a history is asked for. */
export const WHOLE_CLUSTER: ObjectRef = { type: 'cluster', name: '' };
const HOUR = 3_600_000;
export const USAGE_RANGES = {
	'1h': { spanMs: HOUR, stepMs: 60_000 },
	'6h': { spanMs: 6 * HOUR, stepMs: 300_000 },
	'1d': { spanMs: 24 * HOUR, stepMs: 900_000 },
	'7d': { spanMs: 168 * HOUR, stepMs: 3_600_000 },
} as const;
export type UsageRange = keyof typeof USAGE_RANGES;
export interface ResourceTable {
	columns: TableColumn[];
	rows: TableRow[];
	/** More objects exist than were read. */
	truncated: boolean;
	hasUsage: boolean;
	hasFill: boolean;
}
export interface ListRequest {
	type: string;
	namespace?: string;
	labelSelector?: string;
	fieldSelector?: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type KubeObject = { apiVersion?: string; kind?: string; metadata: Record<string, any> & { name: string }; [key: string]: any };

export interface ObjectResult {
	object: KubeObject;
	yaml: string;
	/** What looks after it, or after the workload it belongs to. */
	manager?: Manager | null;
}

export interface KubeEvent {
	uid: string;
	type: string;
	reason: string;
	message: string;
	count: number;
	lastSeen: string | null;
	source: string;
	object?: { kind: string; namespace?: string; name: string };
}

export type AttentionKind = 'nodeNotReady' | 'nodePressure' | 'nodeCordoned' | 'podFailing' | 'podPending' | 'podRestarts' | 'workloadUnavailable' | 'jobFailed' | 'pvcPending';
export interface AttentionItem {
	kind: AttentionKind;
	tone: 'bad' | 'warn';
	ref: ObjectRef;
	detail: string;
}
export interface Overview {
	nodes: { total: number; ready: number } | null;
	pods: { total: number; running: number; pending: number; failed: number; succeeded: number } | null;
	/** Cores and bytes: what the nodes can give, what pods request and (with a metrics server) what is used. */
	cpu: Capacity | null;
	memory: Capacity | null;
	attention: AttentionItem[];
	warnings: KubeEvent[];
	namespaces: { name: string; pods: number; cpu: number | null; memory: number | null }[];
	/** Parts that could not be read (usually missing permissions). */
	failures: string[];
}
export interface Capacity {
	allocatable: number;
	requested: number | null;
	used: number | null;
}

export type ResourceAction =
	| { kind: 'delete'; force?: boolean }
	| { kind: 'scale'; /** `before`: what it had before it was scaled to 0 here. */ replicas: number | 'before' }
	| { kind: 'restart' }
	| { kind: 'rollback'; revision: number }
	| { kind: 'cordon'; on: boolean }
	| { kind: 'suspend'; on: boolean }
	| { kind: 'pause'; on: boolean }
	| { kind: 'sync' }
	| { kind: 'trigger' };

/** Remembers on a workload how many pods it had when it was scaled to 0. */
export const REPLICAS_BEFORE = 'swaabie.app/replicas-before';

export interface ExportResult {
	yaml: string;
	failed: { ref: ObjectRef; message: string }[];
}

export interface DrainPlan {
	/** Pods that will move. */
	pods: number;
	/** Pods nothing would start again; they stay. */
	alone: ObjectRef[];
	/** Pods that lose what they keep in an emptyDir. */
	scratch: number;
	/** Nodes left that take pods. */
	otherNodes: number;
	/** Pods that would find no room on the others; null: not known. */
	homeless: Homeless[] | null;
}
export interface DrainStep {
	/** Pods still on the node that have to go, those already stopping included. */
	remaining: number;
	alone: number;
	/** `budget`: a pod disruption budget does not allow it right now. */
	blocked: { ref: ObjectRef; budget: boolean; message: string }[];
}

export interface ApplyResult {
	applied: ObjectRef[];
	/** The first document that failed, if one did; those before it are applied. */
	error?: string;
}

/** Logs of one pod, or of every pod a workload or service selects. */
export interface LogRequest {
	type: string;
	namespace: string;
	name: string;
	/** Further objects to read in the same stream. */
	more?: ObjectRef[];
	container?: string;
	previous?: boolean;
	follow: boolean;
	tailLines: number;
}
export interface LogLine {
	/** ISO time from the kubelet, or empty. */
	time: string;
	namespace: string;
	pod: string;
	container: string;
	text: string;
}
export interface LogSource {
	/** Name of the object that was asked for, which for a pod is its own. */
	target: string;
	namespace: string;
	pod: string;
	containers: string[];
}
export interface LogOpened {
	id: string;
	sources: LogSource[];
	/** More pods match than are followed. */
	skipped: number;
}
export interface LogChunk {
	id: string;
	lines: LogLine[];
	/** Something about the stream itself: a container without logs yet, a lost connection. */
	notice?: string;
	ended?: boolean;
}

export interface ShellRequest {
	namespace: string;
	pod: string;
	container?: string;
	/** In a container made for it, next to the one named above. */
	debugImage?: string;
	cols: number;
	rows: number;
}
export interface ShellEvent {
	id: string;
	data?: Uint8Array;
	exit?: string;
}

export interface ForwardRequest {
	ref: ObjectRef;
	/** The port of the pod, or of the service. */
	port: number;
	/** 0: any free one. */
	localPort: number;
}
export interface PortForwardInfo {
	id: string;
	clusterId: string;
	ref: ObjectRef;
	port: number;
	localPort: number;
	/** The pod traffic goes to right now. */
	pod: string;
	/** `waiting`: that pod is gone or not ready, and there is no other one yet. */
	state: 'ready' | 'waiting';
	error?: string;
}

/** The kinds whose pods can be found by a selector (logs, forwards, "Pods" in the panel). */
export const POD_OWNERS = ['deployments.apps', 'statefulsets.apps', 'daemonsets.apps', 'replicasets.apps', 'jobs.batch', 'services', 'replicationcontrollers'] as const;
export const SCALABLE = ['deployments.apps', 'statefulsets.apps', 'replicasets.apps', 'replicationcontrollers'] as const;
/** Kinds that keep their earlier versions. */
export const VERSIONED = ['deployments.apps', 'statefulsets.apps', 'daemonsets.apps'] as const;
/** A pod is restarted by deleting it: what made it makes a new one. */
export const RESTARTABLE = [...VERSIONED, 'pods'] as const;
export const includes = (list: readonly string[], key: string): boolean => list.includes(key);

/** `app=web,tier=api` from a workload's or a service's selector; null without one. */
export function selectorOf(object: KubeObject): string | null {
	const raw = object.spec?.selector;
	if (!raw || typeof raw !== 'object') return null;
	const labels: Record<string, string> = raw.matchLabels ?? (raw.matchExpressions ? {} : raw);
	const parts = Object.entries(labels).map(([k, v]) => `${k}=${v}`);
	for (const e of (raw.matchExpressions ?? []) as { key: string; operator: string; values?: string[] }[]) {
		if (e.operator === 'In') parts.push(`${e.key} in (${(e.values ?? []).join(',')})`);
		else if (e.operator === 'NotIn') parts.push(`${e.key} notin (${(e.values ?? []).join(',')})`);
		else if (e.operator === 'Exists') parts.push(e.key);
		else if (e.operator === 'DoesNotExist') parts.push(`!${e.key}`);
	}
	return parts.length ? parts.join(',') : null;
}

const SUFFIX: Record<string, number> = { n: 1e-9, u: 1e-6, m: 1e-3, '': 1, k: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15, E: 1e18, Ki: 2 ** 10, Mi: 2 ** 20, Gi: 2 ** 30, Ti: 2 ** 40, Pi: 2 ** 50, Ei: 2 ** 60 };
/** A Kubernetes quantity (`250m`, `1.5Gi`, `2e3`) as a number; 0 when it is none. */
export function parseQuantity(value: unknown): number {
	const m = /^([+-]?[\d.]+(?:[eE][+-]?\d+)?)([numkMGTPE]i?|[KMGTPE]i)?$/.exec(String(value ?? '').trim());
	if (!m) return 0;
	return Number(m[1]) * (SUFFIX[m[2] ?? ''] ?? 1);
}
