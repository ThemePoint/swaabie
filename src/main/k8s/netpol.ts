import { ipcMain } from 'electron';
import { includes, type KubeObject, type ObjectRef } from '../../shared/k8s';
import { selects } from '../../shared/findings';
import {
	closedFor,
	describe,
	directionsOf,
	missingPorts,
	refOfPolicy,
	rulesIn,
	selectorText,
	type PolicyReport,
	NETPOL,
	parseAddress,
	POLICIES,
	applies,
	verdict,
	type CheckEnd,
	type CheckResult,
	type End,
	type Known,
	type NetworkMarks,
	type NetworkReport,
	type NetworkTarget,
	type PodEnd,
	type PodPort,
	type Protocol,
	type Verdict,
	type Wanted,
} from '../../shared/netpol';
import { allContainers, podLabelsOf, podSpecOf, readKind, readMeta, refOf, type Any } from './read';
import { sessionOf, told, type KubeSession } from './sessions';

/** Reads what the rules in shared/netpol need to know from the cluster. */

const WORKLOADS = ['deployments.apps', 'statefulsets.apps', 'daemonsets.apps', 'replicasets.apps', 'jobs.batch', 'cronjobs.batch'];
const KINDS: Record<string, string> = { Deployment: 'deployments.apps', ReplicaSet: 'replicasets.apps', StatefulSet: 'statefulsets.apps', DaemonSet: 'daemonsets.apps', Job: 'jobs.batch', CronJob: 'cronjobs.batch' };
/** Groups whose policies other programs enforce, in their own way. */
const FOREIGN: [RegExp, RegExp][] = [
	[/^cilium\.io$/, /networkpolicies$/],
	[/projectcalico\.org$/, /networkpolicies$/],
	[/^policy\.networking\.k8s\.io$/, /networkpolicies$/],
];
const KEEP_MS = 10_000;
/** Pairs looked at for one answer; pods of one workload are all the same to the rules. */
const MAX_ENDS = 40;

interface Snapshot {
	at: number;
	policies: KubeObject[];
	pods: KubeObject[];
	services: KubeObject[];
	workloads: { type: string; object: KubeObject }[];
	labels: Map<string, Record<string, string>>;
	partial: boolean;
	/** Only the rules of this namespace could be read; null: all of them. */
	only: string | null;
	/** The labels of the namespaces could not be read. */
	unsure: boolean;
}
const snapshots = new WeakMap<KubeSession, Map<string, Promise<Snapshot>>>();

async function read(session: KubeSession, namespace: string): Promise<Snapshot> {
	let partial = false;
	let only: string | null = null;
	let unsure = false;
	const everywhere = async (key: string): Promise<KubeObject[]> => {
		const all = await readKind(session, key);
		if (all) return all;
		partial = true;
		return (namespace ? await readKind(session, key, namespace) : null) ?? [];
	};
	const failures: string[] = [];
	const [policies, pods, services, spaces, ...workloads] = await Promise.all([
		readKind(session, POLICIES).then(async all => {
			if (all || !namespace) return all;
			only = namespace;
			return readKind(session, POLICIES, namespace, failures);
		}),
		everywhere('pods'),
		everywhere('services'),
		readMeta(session, 'namespaces').catch((): KubeObject[] => {
			unsure = true;
			return [];
		}),
		...WORKLOADS.map(everywhere),
	]);
	// Without the rules every answer would be a guess.
	if (!policies) throw new Error(failures[0] ?? `${POLICIES} may not be read`);
	return {
		at: Date.now(),
		policies,
		pods: pods.filter(p => p.status?.phase !== 'Succeeded' && p.status?.phase !== 'Failed'),
		services,
		workloads: workloads.flatMap((list, i) => list.map(object => ({ type: WORKLOADS[i], object }))),
		labels: new Map(spaces.map(n => [n.metadata.name, (n.metadata.labels ?? {}) as Record<string, string>])),
		partial,
		only,
		unsure,
	};
}
async function snapshot(session: KubeSession, namespace: string, fresh: boolean = false): Promise<Snapshot> {
	const own = snapshots.get(session) ?? new Map<string, Promise<Snapshot>>();
	snapshots.set(session, own);
	const known = await own.get(namespace)?.catch(() => null);
	if (known && !fresh && Date.now() - known.at < KEEP_MS) return known;
	const next = read(session, namespace);
	own.set(namespace, next);
	return next;
}

const portsOf = (spec: Any): PodPort[] => allContainers(spec).flatMap(c => (c.ports ?? []).map((p: Any): PodPort => ({ port: p.containerPort, protocol: (p.protocol ?? 'TCP') as Protocol, ...(p.name ? { name: p.name } : {}) })));
/** A pod, or the pods a workload would make. */
export function endOf(s: Pick<Snapshot, 'labels'>, o: KubeObject): PodEnd {
	const namespace = o.metadata.namespace as string;
	const spec = podSpecOf(o);
	const isPod = !!o.spec?.containers;
	return {
		kind: 'pod',
		namespace,
		// Every namespace carries its name as a label, also where it may not be read.
		namespaceLabels: s.labels.get(namespace) ?? { 'kubernetes.io/metadata.name': namespace },
		labels: podLabelsOf(o),
		ips: isPod ? (o.status?.podIPs ?? (o.status?.podIP ? [{ ip: o.status.podIP }] : [])).map((x: Any) => String(x.ip)) : [],
		ports: portsOf(spec),
		hostNetwork: !!spec?.hostNetwork,
	};
}

const controller = (o: KubeObject): { kind: string; name: string } | undefined => (o.metadata.ownerReferences ?? []).find((r: Any) => r.controller);
/** What a pod belongs to, past the ReplicaSet or job in between. */
function owners(s: Snapshot): (pod: KubeObject) => ObjectRef {
	const between = new Map(s.workloads.filter(w => w.type === 'replicasets.apps' || w.type === 'jobs.batch').map(w => [`${w.type}/${w.object.metadata.namespace}/${w.object.metadata.name}`, w.object]));
	return pod => {
		const first = controller(pod);
		const type = first && KINDS[first.kind];
		if (!type) return refOf('pods', pod);
		const middle = between.get(`${type}/${pod.metadata.namespace}/${first.name}`);
		const above = middle && controller(middle);
		const top = above && KINDS[above.kind] ? { type: KINDS[above.kind], name: above.name } : { type, name: first.name };
		return { ...top, namespace: pod.metadata.namespace as string };
	};
}
const keyOf = (r: ObjectRef): string => `${r.type}/${r.namespace ?? ''}/${r.name}`;

/** The pods behind an object; for a workload without any, the ones it would make. */
function podsBehind(s: Snapshot, ref: ObjectRef): KubeObject[] {
	const here = s.pods.filter(p => p.metadata.namespace === ref.namespace);
	if (ref.type === 'pods') return here.filter(p => p.metadata.name === ref.name);
	if (ref.type === 'services') {
		const selector = s.services.find(x => x.metadata.namespace === ref.namespace && x.metadata.name === ref.name)?.spec?.selector as Record<string, string> | undefined;
		return selector && Object.keys(selector).length ? here.filter(p => selects({ matchLabels: selector }, p.metadata.labels ?? {})) : [];
	}
	const owner = owners(s);
	const own = here.filter(p => keyOf(owner(p)) === keyOf(ref) || (KINDS[controller(p)?.kind ?? ''] === ref.type && controller(p)?.name === ref.name));
	if (own.length) return own;
	const object = s.workloads.find(w => w.type === ref.type && w.object.metadata.namespace === ref.namespace && w.object.metadata.name === ref.name)?.object;
	return object ? [object] : [];
}
/** Pods that are the same to the rules count once. */
function distinct(ends: PodEnd[]): PodEnd[] {
	const seen = new Map<string, PodEnd>();
	for (const e of ends) {
		const labels = Object.entries(e.labels)
			.filter(([k]) => !/^(pod-template-hash|controller-revision-hash|statefulset\.kubernetes\.io\/pod-name|apps\.kubernetes\.io\/pod-index)$/.test(k))
			.sort();
		const key = JSON.stringify([e.namespace, labels, e.ports, e.hostNetwork]);
		const before = seen.get(key);
		if (before) before.ips = [...before.ips, ...e.ips];
		else seen.set(key, { ...e });
	}
	return [...seen.values()].slice(0, MAX_ENDS);
}

const DNS: Wanted = { port: 53, protocol: 'UDP' };
export const isDns = (end: PodEnd): boolean => end.namespace === 'kube-system' && end.labels['k8s-app'] === 'kube-dns';
/** Whether the rules keep a pod, or what a workload would make, from looking up names in the cluster. */
export const isCutFromDns = (policies: KubeObject[], object: KubeObject, end: PodEnd, dns: PodEnd[]): boolean =>
	dns.length > 0 && !end.hostNetwork && !['Default', 'None'].includes(podSpecOf(object)?.dnsPolicy) && !dns.some(d => verdict(policies, end, d, DNS).egress?.allowed);

const MAX_TARGETS = 30;
async function policy(id: string, ref: ObjectRef): Promise<PolicyReport> {
	const s = await snapshot(sessionOf(id), ref.namespace ?? '', true);
	const own = s.policies.find(p => p.metadata.namespace === ref.namespace && p.metadata.name === ref.name);
	if (!own) throw new Error(`${ref.name} was not found`);
	const owner = owners(s);
	const everyone = s.pods.map((p): Known => ({ end: endOf(s, p), owner: owner(p) }));
	const isChosen = (end: PodEnd): boolean => end.namespace === ref.namespace && selects(own.spec?.podSelector ?? {}, end.labels);
	const found = new Map<string, { ref: ObjectRef; object: KubeObject; end: PodEnd }>();
	let pods = 0;
	for (const object of s.pods) {
		const end = endOf(s, object);
		if (!isChosen(end)) continue;
		pods++;
		found.set(keyOf(owner(object)), { ref: owner(object), object, end });
	}
	for (const { type, object } of s.workloads) {
		// What something else made is a copy of that; a finished job makes no more pods.
		if (KINDS[controller(object)?.kind ?? ''] || object.status?.completionTime || found.has(keyOf(refOf(type, object)))) continue;
		const end = endOf(s, object);
		if (isChosen(end)) found.set(keyOf(refOf(type, object)), { ref: refOf(type, object), object, end });
	}
	const targets = [...found.values()].sort((a, b) => a.ref.name.localeCompare(b.ref.name));
	const dns = everyone.filter(k => isDns(k.end)).map(k => k.end);
	const directions = directionsOf(own);
	return {
		selector: selectorText(own.spec?.podSelector),
		pods,
		targets: targets.slice(0, MAX_TARGETS).map(x => x.ref),
		total: targets.length,
		ingress: directions.includes('ingress') ? rulesIn(own, 'ingress', everyone) : null,
		egress: directions.includes('egress') ? rulesIn(own, 'egress', everyone) : null,
		also: s.policies.filter(p => p !== own && targets.some(x => directions.some(d => applies(p, x.end, d)))).map(refOfPolicy),
		dnsBlocked: directions.includes('egress') ? targets.filter(x => isCutFromDns(s.policies, x.object, x.end, dns)).map(x => x.ref) : [],
		missingPorts: missingPorts(
			own,
			targets.map(x => x.end),
		),
		hostNetwork: targets.some(x => x.end.hostNetwork),
		partial: s.partial,
		unsure: s.unsure,
	};
}
async function report(id: string, ref: ObjectRef): Promise<NetworkReport> {
	const session = sessionOf(id);
	if (!ref.namespace) throw new Error(`${ref.type} has no place in the network`);
	const s = await snapshot(session, ref.namespace, true);
	const objects = podsBehind(s, ref);
	const pods = objects.map(p => endOf(s, p));
	const owner = owners(s);
	const everyone = s.pods.map((p): Known => ({ end: endOf(s, p), owner: owner(p) }));
	const dns = everyone.filter(k => isDns(k.end)).map(k => k.end);
	const foreign = [...session.types.values()].filter(x => FOREIGN.some(([group, plural]) => group.test(x.group) && plural.test(x.plural)));
	const others = await Promise.all(
		foreign.map(async x => ({
			kind: x.kind,
			count: await readMeta(session, x.key).then(
				list => list.length,
				(): null => null,
			),
		})),
	);
	// Calico serves the same kind from two groups.
	const unique = [...new Map(others.filter(x => x.count !== 0).map(x => [x.kind, x])).values()];
	return {
		pods: pods.length,
		hostNetwork: pods.some(p => p.hostNetwork),
		ingress: describe(s.policies, pods, 'ingress', everyone),
		egress: describe(s.policies, pods, 'egress', everyone),
		// Only said when egress is the reason; who may ask the DNS pods is their own matter.
		dnsBlocked: objects.slice(0, MAX_ENDS).some((o, i) => isCutFromDns(s.policies, o, pods[i], dns)),
		others: unique,
		partial: s.partial,
		unsure: s.unsure,
	};
}

const LISTED = ['services', 'deployments.apps', 'statefulsets.apps', 'daemonsets.apps', 'cronjobs.batch', 'pods'];
async function targets(id: string, namespace: string): Promise<NetworkTarget[]> {
	const s = await snapshot(sessionOf(id), namespace);
	const found: NetworkTarget[] = s.services
		.filter(x => Object.keys(x.spec?.selector ?? {}).length)
		.map(x => ({ ref: refOf('services', x), kind: 'Service', ports: (x.spec?.ports ?? []).map((p: Any) => ({ port: p.port, protocol: p.protocol ?? 'TCP', ...(p.name ? { name: p.name } : {}) })) }));
	for (const { type, object } of s.workloads) if (includes(LISTED, type)) found.push({ ref: refOf(type, object), kind: object.kind ?? Object.keys(KINDS).find(k => KINDS[k] === type)!, ports: portsOf(podSpecOf(object)) });
	for (const pod of s.pods) if (!KINDS[controller(pod)?.kind ?? '']) found.push({ ref: refOf('pods', pod), kind: 'Pod', ports: portsOf(pod.spec) });
	return found.sort((a, b) => (a.ref.namespace ?? '').localeCompare(b.ref.namespace ?? '') || LISTED.indexOf(a.ref.type) - LISTED.indexOf(b.ref.type) || a.ref.name.localeCompare(b.ref.name));
}

/** Where a service's port leads on a pod: by number or by the name of a container's port. */
function targetPort(entry: Any, pod: PodEnd): number | null {
	const target = (entry.targetPort ?? entry.port) as number | string;
	if (typeof target === 'number') return target;
	return pod.ports.find(p => p.name === target && p.protocol === (entry.protocol ?? 'TCP'))?.port ?? null;
}

async function check(id: string, from: CheckEnd, to: CheckEnd, wanted: Wanted): Promise<CheckResult> {
	if (!Number.isInteger(wanted.port) || wanted.port < 1 || wanted.port > 65535) throw new Error('Ports go from 1 to 65535');
	const namespace = ('ref' in from ? from.ref.namespace : 'ref' in to ? to.ref.namespace : '') ?? '';
	const s = await snapshot(sessionOf(id), namespace);
	// What is not known must not pass for allowed.
	for (const x of [from, to]) if (s.only !== null && 'ref' in x && x.ref.namespace !== s.only) throw new Error(`The NetworkPolicies in ${x.ref.namespace} may not be read`);
	const ends = (x: CheckEnd): End[] => {
		if ('ref' in x) return distinct(podsBehind(s, x.ref).map(p => endOf(s, p)));
		if (!parseAddress(x.ip)) throw new Error(`${x.ip} is not an IP address`);
		return [{ kind: 'address', ip: x.ip }];
	};
	const [sources, goals] = [ends(from), ends(to)];
	const service = 'ref' in to && to.ref.type === 'services' ? s.services.find(x => x.metadata.namespace === to.ref.namespace && x.metadata.name === to.ref.name) : undefined;
	const entry = service?.spec?.ports?.find((p: Any) => p.port === wanted.port && (p.protocol ?? 'TCP') === wanted.protocol);
	if (service && !entry) throw new Error(`${service.metadata.name} has no port ${wanted.port}/${wanted.protocol}`);
	const results: { v: Verdict; port: number }[] = [];
	for (const a of sources)
		for (const b of goals) {
			const port = entry && b.kind === 'pod' ? targetPort(entry, b) : wanted.port;
			if (port !== null) results.push({ v: verdict(s.policies, a, b, { ...wanted, port }), port });
		}
	const hostNetwork = [...sources, ...goals].some(e => e.kind === 'pod' && e.hostNetwork);
	if (!results.length) return { answer: 'noPods', verdict: null, port: wanted.port, hostNetwork, unsure: s.unsure };
	const no = results.find(r => !r.v.allowed);
	const yes = results.find(r => r.v.allowed);
	const shown = (no ?? yes)!;
	return { answer: no && yes ? 'mixed' : no ? 'no' : 'yes', verdict: shown.v, port: shown.port, hostNetwork, unsure: s.unsure };
}

/** For the map: who is restricted, and services nobody may reach. */
async function marks(id: string, namespace: string): Promise<NetworkMarks> {
	const s = await snapshot(sessionOf(id), namespace);
	const result: NetworkMarks = { restricted: {}, blocked: [] };
	const nodes = [...s.workloads.filter(w => !(controller(w.object) && KINDS[controller(w.object)!.kind])).map(w => ({ ref: refOf(w.type, w.object), object: w.object })), ...s.pods.map(object => ({ ref: refOf('pods', object), object }))].filter(
		n => !namespace || n.ref.namespace === namespace,
	);
	const policiesIn = Map.groupBy(s.policies, p => p.metadata.namespace as string);
	const servicesIn = Map.groupBy(s.services, x => x.metadata.namespace as string);
	for (const { ref, object } of nodes) {
		const policies = policiesIn.get(ref.namespace!);
		if (!policies) continue;
		const end = endOf(s, object);
		if (end.hostNetwork) continue;
		const own = { ingress: policies.filter(p => applies(p, end, 'ingress')), egress: policies.filter(p => applies(p, end, 'egress')) };
		if (!own.ingress.length && !own.egress.length) continue;
		result.restricted[keyOf(ref)] = { ingress: own.ingress.length > 0, egress: own.egress.length > 0, policies: [...new Set([...own.ingress, ...own.egress].map(p => p.metadata.name))] };
		for (const service of servicesIn.get(ref.namespace!) ?? []) {
			const selector = service.spec?.selector as Record<string, string> | undefined;
			if (!selector || !Object.keys(selector).length || !selects({ matchLabels: selector }, end.labels)) continue;
			for (const entry of service.spec?.ports ?? []) {
				const port = targetPort(entry, end);
				const closed = port === null ? null : closedFor(policies, end, { port, protocol: entry.protocol ?? 'TCP' });
				if (closed) result.blocked.push({ from: keyOf(refOf('services', service)), to: keyOf(ref), port: port!, policies: closed.map(p => p.name) });
			}
		}
	}
	return result;
}

export function registerNetpolIpc(): void {
	ipcMain.handle(NETPOL.REPORT, (_e, id: string, ref: ObjectRef) => told(id, () => report(id, ref)));
	ipcMain.handle(NETPOL.TARGETS, (_e, id: string, namespace: string) => told(id, () => targets(id, namespace)));
	ipcMain.handle(NETPOL.CHECK, (_e, id: string, from: CheckEnd, to: CheckEnd, wanted: Wanted) => told(id, () => check(id, from, to, wanted)));
	ipcMain.handle(NETPOL.POLICY, (_e, id: string, ref: ObjectRef) => told(id, () => policy(id, ref)));
	ipcMain.handle(NETPOL.MARKS, (_e, id: string, namespace: string) => told(id, () => marks(id, namespace)));
}
