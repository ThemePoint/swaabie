import type { RevisionChange } from './findings';
import type { KubeObject, ObjectRef } from './k8s';

/** What Swaabie works out from several objects together: causes, connections, releases, access and upgrades. */

/** Values for a translated text. Names and numbers as the cluster writes them. */
export type Params = Record<string, string | number>;

// ---- why something does not run ----

export const DIAGNOSES = [
	'starting',
	'tooBig',
	'clusterFull',
	'taint',
	'nodeSelector',
	'affinity',
	'spread',
	'cordoned',
	'volumeZone',
	'podLimit',
	'hostPort',
	'noNodes',
	'gated',
	'unschedulable',
	'claimMissing',
	'claimClassMissing',
	'claimNoClass',
	'claimFailed',
	'claimPending',
	'imageNotFound',
	'imageDenied',
	'imageLimit',
	'imageUnreachable',
	'imageName',
	'imagePlatform',
	'imageFailed',
	'configMissing',
	'configKey',
	'configFailed',
	'commandMissing',
	'commandDenied',
	'startFailed',
	'outOfMemory',
	'liveness',
	'startup',
	'readiness',
	'exited',
	'crash',
	'mount',
	'volumeInUse',
	'sandbox',
	'evicted',
	'nodeLost',
	'deleting',
	'quota',
	'refused',
	'accountMissing',
	'scaledToZero',
	'paused',
	'jobFailed',
	'failed',
] as const;
export type DiagnosisCode = (typeof DIAGNOSES)[number];

export interface Diagnosis {
	code: DiagnosisCode;
	params: Params;
	/** `wait`: may sort itself out; `off`: switched off on purpose. */
	tone: 'bad' | 'wait' | 'off';
	/** What the cluster itself says, untranslated. */
	message: string;
	/** The last lines a crashed container wrote. */
	log: string[];
	/** The pod that was looked at, when the question was about something else. */
	pod?: ObjectRef;
	container?: string;
	/** How many pods do not run, of how many. */
	pods?: { failing: number; total: number };
	links: ObjectRef[];
}

// ---- what belongs together ----

export type GraphTone = 'good' | 'warn' | 'bad' | 'idle';
export const GRAPH_PROBLEMS = [
	'serviceMissing',
	'servicePort',
	'tlsMissing',
	'classMissing',
	'gatewayMissing',
	'selectsNothing',
	'targetPort',
	'noReadyPods',
	'podsMissing',
	'noPods',
	'configMissing',
	'claimMissing',
	'claimPending',
	'podFailing',
] as const;
export type GraphProblemCode = (typeof GRAPH_PROBLEMS)[number];
export interface GraphProblem {
	code: GraphProblemCode;
	params: Params;
}
/** One line of a card that stands for several objects. */
export interface GraphRow {
	ref: ObjectRef;
	tone: GraphTone | null;
	status: string;
	missing?: boolean;
}
/** From the outside in: gateways, ingresses, services, workloads, their pods, and what those use. */
export const GRAPH_LAYERS = ['gateway', 'entry', 'service', 'workload', 'pods', 'config'] as const;
export type GraphLayer = (typeof GRAPH_LAYERS)[number];
export interface GraphNode {
	id: string;
	layer: GraphLayer;
	namespace: string;
	/** Unset for a card of several objects, which has `rows`. */
	ref?: ObjectRef;
	rows?: GraphRow[];
	tone: GraphTone;
	/** Host names, ports, `3/3`. */
	status: string;
	/** Named by another object, but not there. */
	missing?: boolean;
	problems: GraphProblem[];
}
export interface GraphEdge {
	from: string;
	to: string;
	broken: boolean;
}
export interface ResourceGraph {
	nodes: GraphNode[];
	edges: GraphEdge[];
	failures: string[];
}
/** Kinds with a place in the picture. */
export const GRAPHED = [
	'ingresses.networking.k8s.io',
	'httproutes.gateway.networking.k8s.io',
	'gateways.gateway.networking.k8s.io',
	'services',
	'deployments.apps',
	'statefulsets.apps',
	'daemonsets.apps',
	'replicasets.apps',
	'jobs.batch',
	'cronjobs.batch',
	'pods',
	'configmaps',
	'secrets',
	'persistentvolumeclaims',
] as const;

// ---- Helm ----

/** Key of the Helm releases in the explorer; Kubernetes only knows the secrets they are kept in. */
export const HELM_RELEASES = 'helmreleases';
export interface HelmRevision {
	number: number;
	status: string;
	chart: string;
	version: string;
	appVersion: string;
	updatedAt: string | null;
	description: string;
	current: boolean;
	/** Against the values of the revision before; null for the oldest one known. */
	changes: RevisionChange[] | null;
}
export interface HelmRelease {
	name: string;
	namespace: string;
	revision: number;
	status: string;
	chart: string;
	version: string;
	appVersion: string;
	about: string;
	home: string;
	firstDeployed: string | null;
	updatedAt: string | null;
	description: string;
	notes: string;
	/** Only what was set for this release, and everything together with the defaults of the chart. */
	values: string;
	allValues: string;
	/** Values that look like passwords are hidden unless they were asked for. */
	masked: boolean;
	manifest: string;
	objects: { ref: ObjectRef | null; kind: string; name: string; namespace?: string }[];
	/** Helm itself is on this computer; going back needs it. */
	helmInstalled: boolean;
}

// ---- search ----

export interface SearchHit {
	ref: ObjectRef;
	kind: string;
	/** Images of it that match. */
	images: string[];
	tone?: GraphTone;
}
export interface SearchResult {
	hits: SearchHit[];
	total: number;
	/** Kinds that could not be read. */
	failed: number;
}

// ---- access ----

/** What Swaabie can do with an object, where the cluster may say no. */
export const GUARDED = ['logs', 'shell', 'forward', 'scale', 'restart', 'trigger', 'suspend', 'pause', 'sync', 'debug', 'cordon', 'drain', 'delete', 'save', 'rollback'] as const;
export type GuardedAction = (typeof GUARDED)[number];
/** False only where the cluster said no; what is not known is left out. */
export type Permissions = Partial<Record<GuardedAction, boolean>>;

export const ACCESS_VERBS = ['read', 'create', 'change', 'delete'] as const;
export type AccessVerb = (typeof ACCESS_VERBS)[number];
export const ACCESS_EXTRAS = ['logs', 'shell', 'forward', 'evict', 'impersonate', 'apply'] as const;
export interface AccessReport {
	user: { name: string; groups: string[] } | null;
	/** Everything is allowed. */
	admin: boolean;
	rows: { type: string; group: string; verbs: Record<AccessVerb, boolean | null> }[];
	extras: { id: 'logs' | 'shell' | 'forward' | 'evict'; allowed: boolean | null }[];
}

// ---- upgrade ----

export interface UpgradeUse {
	ref: ObjectRef | null;
	/** Who wrote it with the old version: a tool, a Helm release, a client. */
	by: string;
	source: 'object' | 'helm';
}
export interface UpgradeItem {
	/** `policy/v1beta1` and the kinds in it. */
	apiVersion: string;
	kind: string;
	/** Kubernetes version without it, `1.25`; null: deprecated, without a date. */
	removedIn: string | null;
	/** What to write instead; null when there is nothing. */
	instead: string | null;
	uses: UpgradeUse[];
	/** Something asked for it since the API server started. */
	requested: boolean;
}
export interface UpgradeReport {
	version: string;
	minor: number;
	items: UpgradeItem[];
	/** Kubelets by minor version. */
	nodes: { name: string; version: string; minor: number }[] | null;
	/** Parts that could not be looked at. */
	failures: string[];
	checked: number;
	releases: number;
	/** The API server told which old versions were asked for. */
	metrics: boolean;
}

/** `v1.31.4-gke.1` → 31 */
export const minorOf = (version: string): number => Number(/^v?\d+\.(\d+)/.exec(version)?.[1] ?? 0);

/** Names under which passwords usually go. */
export const SECRET_NAME = /pass(word|wd|phrase)?$|password|secret|token|api[-_]?key|private[-_]?key|access[-_]?key|credential|auth$|dsn$|connection[-_]?string|\bkey$/i;
export const MASK = '••••••••';
/** The same tree with what looks like a password hidden; `found` tells whether anything was. */
export function maskSecrets(value: unknown, name: string = ''): { value: unknown; found: boolean } {
	if (Array.isArray(value)) {
		const parts = value.map(v => maskSecrets(v, name));
		return { value: parts.map(p => p.value), found: parts.some(p => p.found) };
	}
	if (value && typeof value === 'object') {
		const entries = Object.entries(value);
		// `{ name: DB_PASSWORD, value: … }`, as environment variables are written.
		const label = (value as KubeObject).name;
		const parts = entries.map(([k, v]) => [k, maskSecrets(v, k === 'value' && typeof label === 'string' ? label : k)] as const);
		return { value: Object.fromEntries(parts.map(([k, p]) => [k, p.value])), found: parts.some(([, p]) => p.found) };
	}
	const plain = typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
	// Passwords inside of addresses: postgres://user:secret@host
	if (/:\/\/[^/\s:@]+:[^/\s@]+@/.test(plain)) return { value: plain.replace(/(:\/\/[^/\s:@]+:)[^/\s@]+@/g, `$1${MASK}@`), found: true };
	return plain && SECRET_NAME.test(name) ? { value: MASK, found: true } : { value, found: false };
}
