import { selects } from './findings';
import { parseQuantity, type KubeObject, type ObjectRef } from './k8s';

/** Whether pods find a node, worked out the way the scheduler does: by requests and by the rules for where a pod may go. */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
type Labels = Record<string, string>;
export type Amounts = Record<string, number>;

/** Why a pod finds no node. `resource`: something is used up; `tooBig`: no node would be large enough even when empty. */
export type NoRoomCode = 'resource' | 'tooBig' | 'taint' | 'selector' | 'volume' | 'ports' | 'affinity' | 'spread' | 'cordoned' | 'noNodes';
export interface NoRoom {
	code: NoRoomCode;
	resource?: string;
}

export interface Shape {
	namespace: string;
	namespaceLabels: Labels;
	labels: Labels;
	spec: Any;
	requests: Amounts;
	priority: number;
	/** Where its volumes can be reached: the node selectors of each. */
	volumes: Any[];
	/** A disk only one node can use at a time keeps further pods there. */
	onlyNode?: string;
}
export interface Machine {
	name: string;
	labels: Labels;
	taints: { key: string; value?: string; effect: string }[];
	cordoned: boolean;
	ready: boolean;
	size: Amounts;
	pods: Shape[];
}

// ---- what a pod reserves ----

function amountsOf(requests: Record<string, string> | undefined): Amounts {
	return Object.fromEntries(Object.entries(requests ?? {}).map(([k, v]) => [k, parseQuantity(v)]));
}
function plus(a: Amounts, b: Amounts): Amounts {
	const sum = { ...a };
	for (const [k, v] of Object.entries(b)) sum[k] = (sum[k] ?? 0) + v;
	return sum;
}
function most(a: Amounts, b: Amounts): Amounts {
	const max = { ...a };
	for (const [k, v] of Object.entries(b)) max[k] = Math.max(max[k] ?? 0, v);
	return max;
}
/** The containers together, or an init container with the sidecars already running, if that is more. */
export function reservedBy(spec: Any): Amounts {
	let sidecars: Amounts = {};
	let starting: Amounts = {};
	for (const c of spec?.initContainers ?? []) {
		const own = amountsOf(c.resources?.requests);
		if (c.restartPolicy === 'Always') sidecars = plus(sidecars, own);
		else starting = most(starting, plus(sidecars, own));
	}
	const running = ((spec?.containers ?? []) as Any[]).reduce((n: Amounts, c) => plus(n, amountsOf(c.resources?.requests)), sidecars);
	return { ...plus(most(running, starting), amountsOf(spec?.overhead)), pods: 1 };
}

// ---- rules ----

function fitsTerm(term: Any, m: Machine): boolean {
	const one = (e: Any, value: string | undefined): boolean => {
		const values = (e.values ?? []) as string[];
		if (e.operator === 'In') return value !== undefined && values.includes(value);
		if (e.operator === 'NotIn') return value === undefined || !values.includes(value);
		if (e.operator === 'Exists') return value !== undefined;
		if (e.operator === 'DoesNotExist') return value === undefined;
		return value !== undefined && (e.operator === 'Gt' ? Number(value) > Number(values[0]) : Number(value) < Number(values[0]));
	};
	const [labels, fields] = [(term.matchExpressions ?? []) as Any[], (term.matchFields ?? []) as Any[]];
	// A term without anything in it matches no node.
	return labels.length + fields.length > 0 && labels.every(e => one(e, m.labels[e.key])) && fields.every(e => one(e, e.key === 'metadata.name' ? m.name : undefined));
}
const fitsNodeSelector = (selector: Any, m: Machine): boolean => !selector || ((selector.nodeSelectorTerms ?? []) as Any[]).some(term => fitsTerm(term, m));
const isChosen = (pod: Shape, m: Machine): boolean =>
	Object.entries((pod.spec?.nodeSelector ?? {}) as Labels).every(([k, v]) => m.labels[k] === v) && fitsNodeSelector(pod.spec?.affinity?.nodeAffinity?.requiredDuringSchedulingIgnoredDuringExecution, m);

function tolerates(pod: Shape, taint: Machine['taints'][number]): boolean {
	return ((pod.spec?.tolerations ?? []) as Any[]).some(x => (!x.effect || x.effect === taint.effect) && (x.operator === 'Exists' ? !x.key || x.key === taint.key : x.key === taint.key && (x.value ?? '') === (taint.value ?? '')));
}
const CORDONED = 'node.kubernetes.io/unschedulable';

/** What does not depend on the other pods. */
function barredBy(pod: Shape, m: Machine): NoRoomCode | null {
	if (!m.ready || (m.cordoned && !tolerates(pod, { key: CORDONED, effect: 'NoSchedule' }))) return 'cordoned';
	if (!isChosen(pod, m)) return 'selector';
	if (m.taints.some(x => x.key !== CORDONED && ['NoSchedule', 'NoExecute'].includes(x.effect) && !tolerates(pod, x))) return 'taint';
	return pod.volumes.some(v => !fitsNodeSelector(v, m)) || (pod.onlyNode !== undefined && pod.onlyNode !== m.name) ? 'volume' : null;
}

const portsOf = (pod: Shape): string[] => ((pod.spec?.containers ?? []) as Any[]).flatMap(c => ((c.ports ?? []) as Any[]).filter(p => p.hostPort).map(p => `${p.hostPort}/${p.protocol ?? 'TCP'}`));
const termsOf = (pod: Shape, kind: 'podAffinity' | 'podAntiAffinity'): Any[] => pod.spec?.affinity?.[kind]?.requiredDuringSchedulingIgnoredDuringExecution ?? [];
/** Whether a rule of `owner` is about `other`. */
function isMeant(term: Any, owner: Shape, other: Shape): boolean {
	const named = (term.namespaces ?? []) as string[];
	const there = named.includes(other.namespace) || (term.namespaceSelector ? selects(term.namespaceSelector, other.namespaceLabels) : !named.length && other.namespace === owner.namespace);
	return there && selects(term.labelSelector, other.labels);
}

/** The nodes with what is on them, to try things out on. */
export class Room {
	readonly machines: Machine[];
	private readonly free: Map<string, Amounts> = new Map();
	/** Shared between trials: what does not depend on other pods stays the same. */
	private readonly barred: WeakMap<Shape, Map<string, NoRoomCode | null>>;
	/** Pods that keep others away, which are few. */
	private readonly picky: { pod: Shape; at: Machine }[] = [];

	constructor(machines: Machine[], barred: WeakMap<Shape, Map<string, NoRoomCode | null>> = new WeakMap()) {
		this.machines = machines.map(m => ({ ...m, pods: [] }));
		this.barred = barred;
		machines.forEach((m, i) => {
			this.free.set(m.name, { ...m.size });
			for (const pod of m.pods) this.put(pod, this.machines[i]);
		});
	}
	private put(pod: Shape, m: Machine): void {
		m.pods.push(pod);
		const free = this.free.get(m.name)!;
		for (const [k, v] of Object.entries(pod.requests)) free[k] = (free[k] ?? 0) - v;
		if (termsOf(pod, 'podAntiAffinity').length) this.picky.push({ pod, at: m });
	}
	private barredBy(pod: Shape, m: Machine): NoRoomCode | null {
		const known = this.barred.get(pod) ?? new Map<string, NoRoomCode | null>();
		this.barred.set(pod, known);
		if (!known.has(m.name)) known.set(m.name, barredBy(pod, m));
		return known.get(m.name)!;
	}
	/** Machines that are one place for a rule. */
	private together(key: string, m: Machine): Machine[] {
		const place = m.labels[key];
		return place === undefined ? [] : this.machines.filter(x => x.labels[key] === place);
	}
	private keptAway(pod: Shape, m: Machine): boolean {
		for (const { pod: other, at } of this.picky)
			for (const term of termsOf(other, 'podAntiAffinity')) if (at.labels[term.topologyKey] !== undefined && at.labels[term.topologyKey] === m.labels[term.topologyKey] && isMeant(term, other, pod)) return true;
		for (const term of termsOf(pod, 'podAntiAffinity')) if (this.together(term.topologyKey, m).some(x => x.pods.some(o => isMeant(term, pod, o)))) return true;
		for (const term of termsOf(pod, 'podAffinity')) {
			if (m.labels[term.topologyKey] === undefined) return true;
			if (this.together(term.topologyKey, m).some(x => x.pods.some(o => isMeant(term, pod, o)))) continue;
			// The first of a group that wants to be together may go anywhere.
			if (!isMeant(term, pod, pod) || this.machines.some(x => x.pods.some(o => isMeant(term, pod, o)))) return true;
		}
		return false;
	}
	private isUneven(pod: Shape, m: Machine): boolean {
		return ((pod.spec?.topologySpreadConstraints ?? []) as Any[])
			.filter(c => (c.whenUnsatisfiable ?? 'DoNotSchedule') === 'DoNotSchedule')
			.some(c => {
				const own = m.labels[c.topologyKey];
				if (own === undefined) return true;
				const same = ((c.matchLabelKeys ?? []) as string[]).filter(k => k in pod.labels);
				const counts = (o: Shape): boolean => o.namespace === pod.namespace && selects(c.labelSelector, o.labels) && same.every(k => o.labels[k] === pod.labels[k]);
				const places = new Map<string, number>();
				for (const x of this.machines) {
					const place = x.labels[c.topologyKey];
					if (place === undefined || (c.nodeAffinityPolicy !== 'Ignore' && !isChosen(pod, x))) continue;
					if (c.nodeTaintsPolicy === 'Honor' && this.barredBy(pod, x) === 'taint') continue;
					places.set(place, (places.get(place) ?? 0) + x.pods.filter(counts).length);
				}
				const least = places.size < (c.minDomains ?? 1) ? 0 : Math.min(...places.values());
				return (places.get(own) ?? 0) + (counts(pod) ? 1 : 0) - least > (c.maxSkew ?? 1);
			});
	}
	private lacking(pod: Shape, m: Machine): string | null {
		const free = this.free.get(m.name)!;
		// A little play for sums of fractions.
		return Object.entries(pod.requests).find(([k, v]) => v > 0 && v > (free[k] ?? 0) + 1e-6)?.[0] ?? null;
	}
	/** Puts the pod where the most is left, or says why it finds no place. */
	place(pod: Shape): { node: string } | NoRoom {
		const reasons = new Map<NoRoomCode, number>();
		const resources = new Map<string, number>();
		const count = <K>(map: Map<K, number>, key: K): void => void map.set(key, (map.get(key) ?? 0) + 1);
		const ports = portsOf(pod);
		let best: { machine: Machine; left: number } | null = null;
		for (const m of this.machines) {
			const code = this.barredBy(pod, m) ?? (ports.length && m.pods.some(o => portsOf(o).some(p => ports.includes(p))) ? 'ports' : null) ?? (this.keptAway(pod, m) ? 'affinity' : null) ?? (this.isUneven(pod, m) ? 'spread' : null);
			if (code) {
				count(reasons, code);
				continue;
			}
			const lacking = this.lacking(pod, m);
			if (lacking) {
				count(resources, lacking);
				continue;
			}
			const free = this.free.get(m.name)!;
			const left = Math.min(...['cpu', 'memory'].map(k => ((free[k] ?? 0) - (pod.requests[k] ?? 0)) / (m.size[k] || 1)));
			if (!best || left > best.left) best = { machine: m, left };
		}
		if (best) {
			this.put(pod, best.machine);
			return { node: best.machine.name };
		}
		const top = <K>(map: Map<K, number>): K | undefined => [...map].sort((a, b) => b[1] - a[1])[0]?.[0];
		// Where only room is missing, the rules are fine: that is what to do something about.
		const resource = top(resources);
		if (resource) return { code: this.machines.some(m => !this.barredBy(pod, m) && (m.size[resource] ?? 0) >= pod.requests[resource]) ? 'resource' : 'tooBig', resource };
		return { code: top(reasons) ?? 'noNodes' };
	}
}

// ---- answers for the window ----

/** How many more pods somebody wants of a workload. */
export interface RoomAsk {
	ref: ObjectRef;
	more: number;
}
export interface RoomAnswer {
	ref: ObjectRef;
	/** Of those asked for. */
	fits: number;
	/** In total, up to `ROOM_MAX`. Only for a single question. */
	room?: number;
	/** What keeps the next one out. */
	reason: NoRoom | null;
	places: { node: string; pods: number }[];
}
export const ROOM_MAX = 200;
export interface RoomReport {
	answers: RoomAnswer[];
	/** The cluster adds nodes by itself. */
	grows: boolean;
}
export interface Homeless {
	ref: ObjectRef;
	pods: number;
	reason: NoRoom;
}
/** What happens when these nodes are gone. */
export interface Outage {
	/** Pods that have to start elsewhere. */
	moving: number;
	homeless: Homeless[];
	/** Pods nothing would start again. */
	alone: ObjectRef[];
}
export interface NodeOutage extends Outage {
	node: string;
	ready: boolean;
}
export interface CapacityReport {
	nodes: NodeOutage[];
	/** Of more nodes than are worth looking through. */
	skipped: number;
	workloads: ObjectRef[];
	grows: boolean;
	/** Volumes could not be read, so what they demand is not counted. */
	unsure: boolean;
}
export const homelessPods = (o: Outage): number => o.homeless.reduce((n, h) => n + h.pods, 0);

export const controllerOf = (o: KubeObject): { kind: string; name: string } | undefined => ((o.metadata.ownerReferences ?? []) as Any[]).find(r => r.controller);
