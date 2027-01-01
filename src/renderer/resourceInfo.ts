import { ARGO_APP, type GitopsState } from '../shared/gitops';
import { SCALED_JOB, SCALED_OBJECT } from '../shared/keda';
import type { Component } from 'vue';
import {
	AlarmClock,
	Blocks,
	Boxes,
	CalendarClock,
	Container,
	Copy,
	Database,
	FileCog,
	FolderOpen,
	FolderTree,
	Gauge,
	Globe,
	HardDrive,
	KeyRound,
	Layers,
	ListChecks,
	LockKeyhole,
	Network,
	Package,
	Puzzle,
	Radio,
	Scaling,
	Server,
	Shield,
	ShieldCheck,
	ShipWheel,
	UserRound,
	UsersRound,
	Waypoints,
} from 'lucide-vue-next';
import { HELM_RELEASES } from '../shared/insights';
import { NODE_POOLS, type ResourceType, type TableColumn, type TableRow } from '../shared/k8s';

/** Made up here from the labels of the nodes. It can be listed like the others, and nothing else. */
export const NODE_POOL_TYPE: ResourceType = { key: NODE_POOLS, group: '', version: 'v1', plural: 'nodepools', kind: 'Nodepool', namespaced: false, verbs: [], custom: false };
/** Made up too: Helm keeps them in secrets. */
export const HELM_TYPE: ResourceType = { key: HELM_RELEASES, group: '', version: 'v1', plural: 'helmreleases', kind: 'HelmRelease', namespaced: true, verbs: [], custom: false };

export type ResourceGroup = 'workloads' | 'network' | 'config' | 'storage' | 'access' | 'cluster' | 'custom' | 'more';

const RBAC = 'rbac.authorization.k8s.io';
/** What each folder of the tree holds, in order. Built-in kinds named nowhere go to More, all others to Custom. */
const GROUPS: [Exclude<ResourceGroup, 'custom' | 'more'>, string[]][] = [
	['workloads', ['pods', 'deployments.apps', 'statefulsets.apps', 'daemonsets.apps', 'jobs.batch', 'cronjobs.batch', 'replicasets.apps', 'replicationcontrollers', 'poddisruptionbudgets.policy', HELM_RELEASES]],
	['network', ['services', 'ingresses.networking.k8s.io', 'endpointslices.discovery.k8s.io', 'networkpolicies.networking.k8s.io', 'ingressclasses.networking.k8s.io']],
	['config', ['configmaps', 'secrets', 'resourcequotas', 'limitranges']],
	['storage', ['persistentvolumeclaims', 'persistentvolumes', 'storageclasses.storage.k8s.io']],
	['access', ['serviceaccounts', `roles.${RBAC}`, `rolebindings.${RBAC}`, `clusterroles.${RBAC}`, `clusterrolebindings.${RBAC}`]],
	['cluster', ['nodes', NODE_POOLS, 'namespaces', 'events', 'customresourcedefinitions.apiextensions.k8s.io']],
];
/** Together in a folder of the workloads. */
const AUTOSCALERS = ['horizontalpodautoscalers.autoscaling', 'verticalpodautoscalers.autoscaling.k8s.io', SCALED_OBJECT, SCALED_JOB];
/** Superseded (endpoints) or of no use in a list (componentstatuses, revisions). */
const HIDDEN = new Set(['endpoints', 'componentstatuses', 'controllerrevisions.apps', 'podtemplates']);

export const GROUP_ICONS: Record<ResourceGroup, Component> = { workloads: Boxes, network: Network, config: FileCog, storage: HardDrive, access: ShieldCheck, cluster: Server, custom: Puzzle, more: FolderOpen };

const ICONS: Record<string, Component> = {
	pods: Container,
	'deployments.apps': Layers,
	'statefulsets.apps': Database,
	'daemonsets.apps': Copy,
	'replicasets.apps': Copy,
	'jobs.batch': ListChecks,
	'cronjobs.batch': CalendarClock,
	'horizontalpodautoscalers.autoscaling': Scaling,
	'verticalpodautoscalers.autoscaling.k8s.io': Scaling,
	[SCALED_OBJECT]: Scaling,
	[SCALED_JOB]: Scaling,
	services: Waypoints,
	'ingresses.networking.k8s.io': Globe,
	'networkpolicies.networking.k8s.io': Shield,
	configmaps: FileCog,
	secrets: LockKeyhole,
	resourcequotas: Gauge,
	limitranges: Gauge,
	persistentvolumeclaims: HardDrive,
	persistentvolumes: HardDrive,
	'storageclasses.storage.k8s.io': HardDrive,
	serviceaccounts: UserRound,
	[`roles.${RBAC}`]: KeyRound,
	[`clusterroles.${RBAC}`]: KeyRound,
	[`rolebindings.${RBAC}`]: UsersRound,
	[`clusterrolebindings.${RBAC}`]: UsersRound,
	nodes: Server,
	[NODE_POOLS]: Blocks,
	[HELM_RELEASES]: ShipWheel,
	namespaces: FolderTree,
	events: Radio,
	'leases.coordination.k8s.io': AlarmClock,
};
export const iconOf = (type: string): Component => ICONS[type] ?? Package;

/** `NetworkPolicy` and `networkpolicies` → `NetworkPolicies`: the kind's spelling with the plural's ending. */
export function labelOf(type: Pick<ResourceType, 'kind' | 'plural'>): string {
	if (type.plural === HELM_RELEASES) return 'Helm';
	const kind = type.kind.toLowerCase();
	let same = 0;
	while (same < kind.length && kind[same] === type.plural[same]) same++;
	// A plural of its own (`people` for Person) is shown as it is.
	return same < 2 ? type.plural : type.kind.slice(0, same) + type.plural.slice(same);
}

export interface TreeFolder {
	name: string;
	types: ResourceType[];
	icon?: Component;
	/** The type it stands in front of; otherwise it comes last. */
	before?: string;
}
export interface TreeGroup {
	group: ResourceGroup;
	types: ResourceType[];
	/** Custom resources: one folder per API group. */
	folders?: TreeFolder[];
}

/** Everything in a group, its folders included. */
export const typesIn = (g: TreeGroup): ResourceType[] => [...g.types, ...(g.folders ?? []).flatMap(f => f.types)];

export function groupTypes(types: ResourceType[]): TreeGroup[] {
	const byKey = new Map(types.filter(t => !HIDDEN.has(t.key) && t.group !== 'metrics.k8s.io').map(t => [t.key, t]));
	if (byKey.has('nodes')) byKey.set(NODE_POOLS, NODE_POOL_TYPE);
	if (byKey.has('secrets')) byKey.set(HELM_RELEASES, HELM_TYPE);
	const groups: TreeGroup[] = GROUPS.map(([group, keys]) => {
		const take = (list: string[]): ResourceType[] => list.flatMap(k => byKey.get(k) ?? []);
		const found = take(keys);
		const autoscalers = group === 'workloads' ? take(AUTOSCALERS) : [];
		for (const t of [...found, ...autoscalers]) byKey.delete(t.key);
		return { group, types: found, ...(autoscalers.length ? { folders: [{ name: 'Autoscaling', types: autoscalers, icon: Scaling, before: HELM_RELEASES }] } : {}) };
	});
	const rest = [...byKey.values()];
	const folders = new Map<string, ResourceType[]>();
	for (const t of rest.filter(x => x.custom)) folders.set(t.group, [...(folders.get(t.group) ?? []), t]);
	if (folders.size) groups.push({ group: 'custom', types: [], folders: [...folders].map(([name, list]) => ({ name, types: list })).sort((a, b) => a.name.localeCompare(b.name)) });
	// What hardly anyone opens comes last.
	groups.push({ group: 'more', types: rest.filter(t => !t.custom).sort((a, b) => labelOf(a).localeCompare(labelOf(b))) });
	return groups.filter(g => g.types.length || g.folders);
}

// ---- how an object is doing ----

export type Tone = 'good' | 'warn' | 'bad' | 'idle';
export const TONE_DOT: Record<Tone, string> = { good: 'bg-emerald-500', warn: 'bg-amber-500', bad: 'bg-rose-500', idle: 'bg-zinc-300' };
export const TONE_TEXT: Record<Tone, string> = { good: 'text-zinc-800', warn: 'text-amber-700', bad: 'text-rose-600', idle: 'text-zinc-400' };

const GOOD = /^(Running|Active|Bound|Ready|Available|True|Complete|Completed|Succeeded|Healthy|Synced|Normal|Deployed)$/;
const BUSY = /^(Pending(-\w+)?|Uninstalling|ContainerCreating|PodInitializing|Init:\d+\/\d+|Terminating|Released|NotReady|Progressing|Suspended|SchedulingGated|Warning|Unknown)$/;
/** The tone of a word Kubernetes uses as a status; null when it is none. */
export function statusTone(value: unknown): Tone | null {
	const text = String(value ?? '');
	if (/^(Completed|Complete|Succeeded)$/.test(text)) return 'idle';
	if (GOOD.test(text)) return 'good';
	if (BUSY.test(text)) return text === 'NotReady' ? 'bad' : 'warn';
	if (/Error|BackOff|Failed|Evicted|OOMKilled|Invalid|Lost|CannotRun|Unhealthy|Degraded|^Err/.test(text)) return 'bad';
	return null;
}

/** The dot in front of a row, from the columns the API server printed. */
export function rowTone(type: string, row: TableRow, columns: TableColumn[]): Tone | null {
	if (row.deleting) return 'warn';
	const cell = (name: string): unknown => row.cells[columns.findIndex(c => c.name === name)];
	if (type === 'nodes') {
		const status = String(cell('Status') ?? '');
		return !/^Ready/.test(status) ? 'bad' : status.includes('SchedulingDisabled') ? 'warn' : 'good';
	}
	const ready = /^(\d+)\/(\d+)$/.exec(String(cell('Ready') ?? ''));
	if (type === 'pods') {
		const tone = statusTone(cell('Status')) ?? 'warn';
		return tone === 'good' && ready && ready[1] !== ready[2] ? 'warn' : tone;
	}
	if (ready) return ready[2] === '0' ? 'idle' : ready[1] === ready[2] ? 'good' : ready[1] === '0' ? 'bad' : 'warn';
	if (type === 'daemonsets.apps' || type === 'replicasets.apps') {
		const [want, have] = [Number(cell('Desired')), Number(cell('Ready'))];
		return !want ? 'idle' : want === have ? 'good' : have ? 'warn' : 'bad';
	}
	if ((type === SCALED_OBJECT || type === SCALED_JOB) && cell('Paused') === 'True') return 'warn';
	if (type === 'events') return cell('Type') === 'Normal' ? 'idle' : 'warn';
	if (type === ARGO_APP) return cell('Sync Status') === 'OutOfSync' && statusTone(cell('Health Status')) !== 'bad' ? 'warn' : statusTone(cell('Health Status'));
	return statusTone(cell('Status') ?? cell('Ready') ?? cell('Phase') ?? cell('Health Status'));
}

export const SYNC_TONE: Record<GitopsState['sync'], Tone> = { synced: 'good', differs: 'warn', failed: 'bad', running: 'warn', suspended: 'idle', unknown: 'idle' };
