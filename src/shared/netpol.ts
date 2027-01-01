import { selects } from './findings';
import type { KubeObject, ObjectRef } from './k8s';

/**
 * Whether NetworkPolicies let a connection through, worked out from the rules alone. Pure, so it can be
 * tested without a cluster. Without a policy everything is allowed; once one selects a pod for a direction,
 * only what some policy of it names gets through. Both ends have to agree.
 */

export const NETPOL = {
	REPORT: 'netpol:report',
	TARGETS: 'netpol:targets',
	CHECK: 'netpol:check',
	MARKS: 'netpol:marks',
	POLICY: 'netpol:policy',
} as const;

export const POLICIES = 'networkpolicies.networking.k8s.io';
/** What has pods, and so a place in the network. */
export const NETWORKED = ['pods', 'services', 'deployments.apps', 'statefulsets.apps', 'daemonsets.apps', 'replicasets.apps', 'jobs.batch', 'cronjobs.batch'] as const;

export type FlowDirection = 'ingress' | 'egress';
export type Protocol = 'TCP' | 'UDP' | 'SCTP';
export interface PodPort {
	name?: string;
	port: number;
	protocol: Protocol;
}
export interface PodEnd {
	kind: 'pod';
	namespace: string;
	namespaceLabels: Record<string, string>;
	labels: Record<string, string>;
	ips: string[];
	ports: PodPort[];
	/** On the node's own network, where policies usually do not reach. */
	hostNetwork: boolean;
}
/** Something outside of the cluster. */
export interface AddressEnd {
	kind: 'address';
	ip: string;
}
export type End = PodEnd | AddressEnd;
export interface Wanted {
	port: number;
	protocol: Protocol;
}

interface Selector {
	matchLabels?: Record<string, string>;
	matchExpressions?: { key: string; operator: string; values?: string[] }[];
}
interface Peer {
	podSelector?: Selector;
	namespaceSelector?: Selector;
	ipBlock?: { cidr: string; except?: string[] };
}
interface PolicyPort {
	port?: number | string;
	endPort?: number;
	protocol?: Protocol;
}
interface Rule {
	from?: Peer[];
	to?: Peer[];
	ports?: PolicyPort[];
}

// ---- addresses ----

/** An address as a number with its width; null when it is none. */
export function parseAddress(text: string): { value: bigint; bits: 32 | 128 } | null {
	const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
	if (v4) {
		const bytes = v4.slice(1).map(Number);
		return bytes.some(b => b > 255) ? null : { value: bytes.reduce((n, b) => n * 256n + BigInt(b), 0n), bits: 32 };
	}
	if (!text.includes(':')) return null;
	// The last two groups may be written as an IPv4 address.
	const tail = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(text);
	const inner = tail && parseAddress(tail[2]);
	if (tail && !inner) return null;
	const source = tail ? `${tail[1]}${(inner!.value >> 16n).toString(16)}:${(inner!.value & 0xffffn).toString(16)}` : text;
	const halves = source.split('::');
	if (halves.length > 2) return null;
	const [left, right] = halves.map(h => (h ? h.split(':') : []));
	const missing = 8 - left.length - (right?.length ?? 0);
	if (right ? missing < 1 : missing !== 0) return null;
	const groups = right ? [...left, ...Array<string>(missing).fill('0'), ...right] : left;
	if (groups.some(g => !/^[0-9a-f]{1,4}$/i.test(g))) return null;
	const value = groups.reduce((n, g) => n * 65536n + BigInt(`0x${g}`), 0n);
	// ::ffff:1.2.3.4 is the IPv4 address in other clothes.
	return value >> 32n === 0xffffn ? { value: value & 0xffffffffn, bits: 32 } : { value, bits: 128 };
}
export function inBlock(ip: string, cidr: string): boolean {
	const [base, length] = cidr.split('/');
	const [a, b] = [parseAddress(ip), parseAddress(base)];
	const prefix = Number(length);
	if (!a || !b || a.bits !== b.bits || !length || !Number.isInteger(prefix) || prefix < 0 || prefix > a.bits) return false;
	const shift = BigInt(a.bits - prefix);
	return a.value >> shift === b.value >> shift;
}

// ---- one policy ----

/** An empty selector means everything. */
const matches = (selector: Selector, labels: Record<string, string>): boolean => selects(selector, labels);

export function directionsOf(policy: KubeObject): FlowDirection[] {
	const types = policy.spec?.policyTypes as string[] | undefined;
	if (types?.length) return (['ingress', 'egress'] as const).filter(d => types.some(x => x.toLowerCase() === d));
	return policy.spec?.egress?.length ? ['ingress', 'egress'] : ['ingress'];
}
/** Whether a policy restricts a pod in this direction. */
export const applies = (policy: KubeObject, pod: PodEnd, direction: FlowDirection): boolean => policy.metadata.namespace === pod.namespace && directionsOf(policy).includes(direction) && matches(policy.spec?.podSelector ?? {}, pod.labels);

const rulesOf = (policy: KubeObject, direction: FlowDirection): Rule[] => (policy.spec?.[direction] ?? []) as Rule[];
const peersOf = (rule: Rule, direction: FlowDirection): Peer[] => (direction === 'ingress' ? rule.from : rule.to) ?? [];

type PeerMatch = 'yes' | 'byAddress' | 'no';
function matchesPeer(peer: Peer, other: End, namespace: string): PeerMatch {
	if (peer.ipBlock) {
		const { cidr, except = [] } = peer.ipBlock;
		const ips = other.kind === 'pod' ? other.ips : [other.ip];
		if (!ips.some(ip => inBlock(ip, cidr) && !except.some(e => inBlock(ip, e)))) return 'no';
		return other.kind === 'pod' ? 'byAddress' : 'yes';
	}
	if (other.kind !== 'pod') return 'no';
	if (peer.namespaceSelector ? !matches(peer.namespaceSelector, other.namespaceLabels) : other.namespace !== namespace) return 'no';
	return !peer.podSelector || matches(peer.podSelector, other.labels) ? 'yes' : 'no';
}

/** `target` is the end that is connected to: names of ports are the names of its containers' ports. */
function matchesPort(p: PolicyPort, wanted: Wanted, target: End): boolean {
	if ((p.protocol ?? 'TCP') !== wanted.protocol) return false;
	if (p.port === undefined) return true;
	if (typeof p.port === 'string') return target.kind === 'pod' && target.ports.some(x => x.name === p.port && x.port === wanted.port && x.protocol === wanted.protocol);
	return p.endPort === undefined ? wanted.port === p.port : wanted.port >= p.port && wanted.port <= p.endPort;
}
const portsFit = (rule: Rule, wanted: Wanted, target: End): boolean => !rule.ports?.length || rule.ports.some(p => matchesPort(p, wanted, target));

// ---- a connection ----

export interface SideVerdict {
	allowed: boolean;
	/** Those that restrict this end; none: nothing is restricted. */
	policies: ObjectRef[];
	/** The one that lets it through. */
	by: ObjectRef | null;
	/** Only an address range lets it through, which network plugins treat differently for pods. */
	byAddress: boolean;
}
export const refOfPolicy = (p: KubeObject): ObjectRef => ({ type: POLICIES, namespace: p.metadata.namespace as string, name: p.metadata.name });

function side(policies: KubeObject[], pod: PodEnd, other: End, wanted: Wanted, direction: FlowDirection): SideVerdict {
	const own = policies.filter(p => applies(p, pod, direction));
	if (!own.length) return { allowed: true, policies: [], by: null, byAddress: false };
	const target = direction === 'ingress' ? pod : other;
	let fallback: ObjectRef | null = null;
	for (const policy of own) {
		for (const rule of rulesOf(policy, direction)) {
			if (!portsFit(rule, wanted, target)) continue;
			const peers = peersOf(rule, direction);
			const found = peers.length ? peers.map(p => matchesPeer(p, other, pod.namespace)) : ['yes' as const];
			if (found.includes('yes')) return { allowed: true, policies: own.map(refOfPolicy), by: refOfPolicy(policy), byAddress: false };
			if (found.includes('byAddress')) fallback ??= refOfPolicy(policy);
		}
	}
	return { allowed: !!fallback, policies: own.map(refOfPolicy), by: fallback, byAddress: !!fallback };
}

export interface Verdict {
	allowed: boolean;
	/** Null for an address outside, which has no policies. */
	egress: SideVerdict | null;
	ingress: SideVerdict | null;
}
/** Whether `from` may open a connection to this port of `to`. */
export function verdict(policies: KubeObject[], from: End, to: End, wanted: Wanted): Verdict {
	const egress = from.kind === 'pod' ? side(policies, from, to, wanted, 'egress') : null;
	const ingress = to.kind === 'pod' ? side(policies, to, from, wanted, 'ingress') : null;
	return { allowed: (egress?.allowed ?? true) && (ingress?.allowed ?? true), egress, ingress };
}

/** The policies that keep everybody from a port of a pod; null when at least someone may use it. */
export function closedFor(policies: KubeObject[], pod: PodEnd, wanted: Wanted): ObjectRef[] | null {
	const own = policies.filter(p => applies(p, pod, 'ingress'));
	if (!own.length || own.some(p => rulesOf(p, 'ingress').some(r => portsFit(r, wanted, pod)))) return null;
	return own.map(refOfPolicy);
}

// ---- rules, for people ----

export interface PeerView {
	kind: 'pods' | 'address';
	/** For pods: null is the policy's own namespace, empty is every one, else the labels it must have. */
	namespaces: string | null;
	/** Empty: all pods. */
	pods: string;
	cidr: string;
	except: string[];
	/** Workloads that fit right now. */
	found: ObjectRef[];
	total: number;
}
export interface RuleView {
	policy: ObjectRef;
	/** Null: everybody. */
	peers: PeerView[] | null;
	/** `8080/TCP`, `http/TCP`, `8000–8100/TCP`; null: every port. */
	ports: string[] | null;
}
export interface DirectionView {
	/** `some`: only a part of the pods is restricted. */
	restricted: 'none' | 'some' | 'all';
	policies: ObjectRef[];
	rules: RuleView[];
}
export interface NetworkReport {
	pods: number;
	hostNetwork: boolean;
	ingress: DirectionView;
	egress: DirectionView;
	/** Names cannot be looked up, because the DNS pods may not be reached. */
	dnsBlocked: boolean;
	/** Policies of other kinds, which are not counted here; null: could not be read. */
	others: { kind: string; count: number | null }[];
	/** Pods of other namespaces could not be read. */
	partial: boolean;
	/** Labels of namespaces could not be read, so rules that choose by them may be judged wrongly. */
	unsure: boolean;
}

export function selectorText(s: Selector | undefined): string {
	const operators: Record<string, string> = { In: 'in', NotIn: 'not in' };
	return [
		...Object.entries(s?.matchLabels ?? {}).map(([k, v]) => `${k}=${v}`),
		...(s?.matchExpressions ?? []).map(e => (e.operator === 'Exists' ? e.key : e.operator === 'DoesNotExist' ? `!${e.key}` : `${e.key} ${operators[e.operator] ?? e.operator} (${(e.values ?? []).join(', ')})`)),
	].join(', ');
}
const portText = (p: PolicyPort): string => `${p.port ?? '*'}${p.endPort ? `–${p.endPort}` : ''}/${p.protocol ?? 'TCP'}`;

export interface Known {
	end: PodEnd;
	/** What the pod belongs to. */
	owner: ObjectRef;
}
const MAX_FOUND = 30;
/** The rules of one policy, with whom each of them means right now. */
export function rulesIn(policy: KubeObject, direction: FlowDirection, everyone: Known[]): RuleView[] {
	const view = (peer: Peer): PeerView => {
		const found = new Map<string, ObjectRef>();
		if (!peer.ipBlock) for (const k of everyone) if (matchesPeer(peer, k.end, policy.metadata.namespace as string) === 'yes') found.set(`${k.owner.type}/${k.owner.namespace}/${k.owner.name}`, k.owner);
		return {
			kind: peer.ipBlock ? 'address' : 'pods',
			namespaces: peer.namespaceSelector ? selectorText(peer.namespaceSelector) : null,
			pods: selectorText(peer.podSelector),
			cidr: peer.ipBlock?.cidr ?? '',
			except: peer.ipBlock?.except ?? [],
			found: [...found.values()].slice(0, MAX_FOUND),
			total: found.size,
		};
	};
	return rulesOf(policy, direction).map((rule): RuleView => {
		const peers = peersOf(rule, direction);
		return { policy: refOfPolicy(policy), peers: peers.length ? peers.map(view) : null, ports: rule.ports?.length ? rule.ports.map(portText) : null };
	});
}
export function describe(policies: KubeObject[], pods: PodEnd[], direction: FlowDirection, everyone: Known[]): DirectionView {
	const own = policies.filter(p => pods.some(pod => applies(p, pod, direction)));
	const restricted = pods.filter(pod => own.some(p => applies(p, pod, direction))).length;
	return {
		restricted: !restricted ? 'none' : restricted < pods.length ? 'some' : 'all',
		policies: own.map(refOfPolicy),
		rules: own.flatMap(policy => rulesIn(policy, direction, everyone)),
	};
}

// ---- answers for the window ----

/** Something to check against, with the ports it is known to have. */
export interface NetworkTarget {
	ref: ObjectRef;
	kind: string;
	ports: { port: number; protocol: Protocol; name?: string }[];
}
export type CheckEnd = { ref: ObjectRef } | { ip: string };
export interface CheckResult {
	/** `mixed`: it depends on the pod. */
	answer: 'yes' | 'no' | 'mixed' | 'noPods';
	/** Of the pair that decides. */
	verdict: Verdict | null;
	/** The pod's port, when a service leads to another one. */
	port: number;
	hostNetwork: boolean;
	unsure: boolean;
}
export interface NetworkMarks {
	/** By `type/namespace/name`. */
	restricted: Record<string, { ingress: boolean; egress: boolean; policies: string[] }>;
	/** Services whose port no one may reach. */
	blocked: { from: string; to: string; port: number; policies: string[] }[];
}
/** What one policy does, and whether it does it. */
export interface PolicyReport {
	/** How it chooses; empty: every pod of its namespace. */
	selector: string;
	/** Running pods it applies to, and what they belong to. Workloads without a pod right now count as well. */
	pods: number;
	targets: ObjectRef[];
	total: number;
	/** Null: it says nothing about this direction. */
	ingress: RuleView[] | null;
	egress: RuleView[] | null;
	/** Others for the same pods: what one of them allows is allowed. */
	also: ObjectRef[];
	/** Cannot look up names. */
	dnsBlocked: ObjectRef[];
	/** Names of ports none of its pods has. */
	missingPorts: string[];
	hostNetwork: boolean;
	partial: boolean;
	unsure: boolean;
}
/** Names of ports incoming rules use and no container has: such a rule lets nothing through. */
export const missingPorts = (policy: KubeObject, pods: PodEnd[]): string[] =>
	!pods.length ? [] : [...new Set(rulesOf(policy, 'ingress').flatMap(r => (r.ports ?? []).flatMap(p => (typeof p.port === 'string' ? [p.port] : []))))].filter(name => !pods.some(pod => pod.ports.some(x => x.name === name)));
