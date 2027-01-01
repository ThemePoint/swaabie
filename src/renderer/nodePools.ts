import type { Load, NodeLoad } from '../shared/k8s';

/** All nodes together; null when none has a value. */
export function sumOf(nodes: NodeLoad[], pick: (n: NodeLoad) => number | null): number | null {
	const values = nodes.map(pick).filter(v => v !== null);
	return values.length ? values.reduce((n, v) => n + v, 0) : null;
}

export interface Pool {
	/** Empty: the nodes that belong to none. */
	name: string;
	nodes: NodeLoad[];
	machines: string[];
	versions: string[];
	zones: string[];
	/** All of its nodes may be taken away at any time. */
	spot: boolean;
	cpu: Load;
	memory: Load;
	pods: number;
	podLimit: number;
	/** Of the fullest node, since an average would hide it. */
	disk: NodeLoad['disk'];
}
const load = (nodes: NodeLoad[], resource: 'cpu' | 'memory'): Load => ({ used: sumOf(nodes, n => n[resource].used), requested: sumOf(nodes, n => n[resource].requested) ?? 0, allocatable: sumOf(nodes, n => n[resource].allocatable) ?? 0 });
const distinct = (values: (string | undefined)[]): string[] => [...new Set(values.filter(v => !!v) as string[])];

export const poolsOf = (nodes: NodeLoad[]): Pool[] =>
	[...Map.groupBy(nodes, n => n.pool ?? '')].map(([name, own]) => ({
		name,
		nodes: own,
		machines: distinct(own.map(n => n.machine)),
		versions: distinct(own.map(n => n.version)),
		zones: distinct(own.map(n => n.zone)),
		spot: own.every(n => n.spot),
		cpu: load(own, 'cpu'),
		memory: load(own, 'memory'),
		pods: sumOf(own, n => n.pods) ?? 0,
		podLimit: sumOf(own, n => n.podLimit) ?? 0,
		disk: own.reduce<NodeLoad['disk']>((most, x) => (x.disk && (!most || x.disk.used / x.disk.capacity > most.used / most.capacity) ? x.disk : most), null),
	}));
