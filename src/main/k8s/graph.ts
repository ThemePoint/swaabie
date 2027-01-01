import { selects, isSystemNamespace } from '../../shared/findings';
import { GRAPH_LAYERS, type GraphEdge, type GraphLayer, type GraphNode, type GraphProblem, type GraphRow, type GraphTone, type ResourceGraph } from '../../shared/insights';
import type { KubeObject, ObjectRef } from '../../shared/k8s';
import { isReady, podLabelsOf, podSpecOf, readKind, readMeta, refOf, usesOf, type Any } from './read';
import { sessionOf, type KubeSession } from './sessions';

/** The way from the outside to a pod: ingresses, services, workloads, pods and what those use, with the places where it breaks. */

const INGRESSES = 'ingresses.networking.k8s.io';
const ROUTES = 'httproutes.gateway.networking.k8s.io';
const GATEWAYS = 'gateways.gateway.networking.k8s.io';
const idOf = (ref: ObjectRef): string => `${ref.type}/${ref.namespace ?? ''}/${ref.name}`;
const MAX_JOBS = 5;

const WAITING_OK = ['ContainerCreating', 'PodInitializing'];
/** What kubectl would print as the status of a pod, and how bad that is. */
export function podState(pod: KubeObject): { tone: GraphTone; status: string } {
	const phase = String(pod.status?.phase ?? 'Unknown');
	if (pod.metadata.deletionTimestamp) return { tone: 'warn', status: 'Terminating' };
	if (phase === 'Succeeded') return { tone: 'idle', status: 'Completed' };
	const statuses: Any[] = [...(pod.status?.initContainerStatuses ?? []), ...(pod.status?.containerStatuses ?? [])];
	const waiting = statuses.map(s => s.state?.waiting?.reason as string | undefined).find(r => r && !WAITING_OK.includes(r));
	if (waiting) return { tone: 'bad', status: waiting };
	if (phase === 'Failed') return { tone: 'bad', status: pod.status?.reason ?? 'Failed' };
	const ended = statuses.find(s => s.state?.terminated && s.state.terminated.exitCode !== 0);
	if (ended) return { tone: 'bad', status: ended.state.terminated.reason ?? 'Error' };
	if (phase === 'Pending') return { tone: 'warn', status: statuses.map(s => s.state?.waiting?.reason).find(Boolean) ?? 'Pending' };
	return isReady(pod) ? { tone: 'good', status: 'Running' } : { tone: 'warn', status: 'NotReady' };
}

interface Snapshot {
	gateways: KubeObject[] | null;
	routes: KubeObject[] | null;
	ingresses: KubeObject[] | null;
	classes: KubeObject[] | null;
	services: KubeObject[] | null;
	workloads: { type: string; object: KubeObject }[];
	pods: KubeObject[] | null;
	scalers: KubeObject[] | null;
	claims: KubeObject[] | null;
	/** Names only. */
	configmaps: Set<string> | null;
	secrets: Set<string> | null;
}

async function read(session: KubeSession, namespace: string | undefined, failures: string[]): Promise<Snapshot> {
	const kind = (key: string, at: string | undefined = namespace): Promise<KubeObject[] | null> => readKind(session, key, at, failures);
	const names = (key: string): Promise<Set<string> | null> =>
		readMeta(session, key, namespace).then(
			items => new Set(items.map(o => `${o.metadata.namespace}/${o.metadata.name}`)),
			(err: Error) => {
				failures.push(`${key}: ${err.message}`);
				return null;
			},
		);
	const types = ['deployments.apps', 'statefulsets.apps', 'daemonsets.apps', 'replicasets.apps', 'cronjobs.batch', 'jobs.batch'];
	const [gateways, routes, ingresses, classes, services, pods, scalers, claims, configmaps, secrets, ...workloads] = await Promise.all([
		// A route may belong to a gateway of another namespace.
		kind(GATEWAYS, ''),
		kind(ROUTES),
		kind(INGRESSES),
		kind('ingressclasses.networking.k8s.io'),
		kind('services'),
		kind('pods'),
		kind('horizontalpodautoscalers.autoscaling'),
		kind('persistentvolumeclaims'),
		names('configmaps'),
		names('secrets'),
		...types.map(t => kind(t)),
	]);
	return { gateways, routes, ingresses, classes, services, pods, scalers, claims, configmaps, secrets, workloads: types.flatMap((type, i) => (workloads[i] ?? []).map(object => ({ type, object }))) };
}

const controllerOf = (o: KubeObject): { kind: string; name: string } | undefined => (o.metadata.ownerReferences ?? []).find((r: Any) => r.controller);
const TYPE_OF: Record<string, string> = { Deployment: 'deployments.apps', ReplicaSet: 'replicasets.apps', StatefulSet: 'statefulsets.apps', DaemonSet: 'daemonsets.apps', Job: 'jobs.batch', CronJob: 'cronjobs.batch' };

class Builder {
	readonly nodes: Map<string, GraphNode> = new Map();
	readonly edges: GraphEdge[] = [];
	add(ref: ObjectRef, layer: GraphLayer, tone: GraphTone, status: string, extra: Partial<GraphNode> = {}): GraphNode {
		const node: GraphNode = { id: idOf(ref), layer, namespace: ref.namespace ?? '', ref, tone, status, problems: [], ...extra };
		this.nodes.set(node.id, node);
		return node;
	}
	stack(id: string, layer: GraphLayer, namespace: string, rows: GraphRow[], status: string = ''): GraphNode {
		const tone: GraphTone = rows.some(r => r.tone === 'bad' || r.missing) ? 'bad' : rows.some(r => r.tone === 'warn') ? 'warn' : rows.some(r => r.tone === 'good') ? 'good' : 'idle';
		const node: GraphNode = { id, layer, namespace, rows, tone, status, problems: [] };
		this.nodes.set(id, node);
		return node;
	}
	link(from: string, to: string, broken: boolean = false): void {
		const known = this.edges.find(e => e.from === from && e.to === to);
		if (known) known.broken ||= broken;
		else this.edges.push({ from, to, broken });
	}
	problem(node: GraphNode, code: GraphProblem['code'], params: GraphProblem['params'] = {}, tone: GraphTone = 'bad'): void {
		node.problems.push({ code, params });
		if (node.tone !== 'bad') node.tone = tone;
	}
}

function build(data: Snapshot): Builder {
	const b = new Builder();
	const at = (o: KubeObject): string => o.metadata.namespace as string;
	const pods = data.pods ?? [];

	// ---- who owns which pods ----
	const replicaSets = new Map(data.workloads.filter(w => w.type === 'replicasets.apps').map(w => [`${at(w.object)}/${w.object.metadata.name}`, w.object]));
	const exists = new Set(data.workloads.map(w => idOf(refOf(w.type, w.object))));
	/** The workload of a pod, seen through the ReplicaSet of a deployment and the job of a CronJob. */
	const ownerOf = (pod: KubeObject): string | null => {
		const owner = controllerOf(pod);
		if (!owner || !TYPE_OF[owner.kind]) return null;
		const above = owner.kind === 'ReplicaSet' ? replicaSets.get(`${at(pod)}/${owner.name}`) : undefined;
		const top = above && controllerOf(above);
		const key = top && TYPE_OF[top.kind] ? `${TYPE_OF[top.kind]}/${at(pod)}/${top.name}` : `${TYPE_OF[owner.kind]}/${at(pod)}/${owner.name}`;
		return exists.has(key) ? key : null;
	};
	const podsOf = new Map<string, KubeObject[]>();
	const alone: KubeObject[] = [];
	for (const pod of pods) {
		const owner = ownerOf(pod);
		if (owner) podsOf.set(owner, [...(podsOf.get(owner) ?? []), pod]);
		else alone.push(pod);
	}

	// ---- workloads, their pods, and what those use ----
	const claimByName = new Map((data.claims ?? []).map(c => [`${at(c)}/${c.metadata.name}`, c]));
	const config = (owner: string, namespace: string, spec: Any, claims: string[], from: string): void => {
		const rows = new Map<string, GraphRow>();
		const problems: GraphProblem[] = [];
		for (const use of usesOf(spec, claims)) {
			const key = `${use.type}/${use.name}`;
			if (rows.has(key)) continue;
			const ref: ObjectRef = { type: use.type, namespace, name: use.name };
			if (use.type === 'persistentvolumeclaims') {
				const claim = claimByName.get(`${namespace}/${use.name}`);
				const phase = String(claim?.status?.phase ?? '');
				const missing = !!data.claims && !claim;
				rows.set(key, { ref, tone: missing ? 'bad' : phase === 'Bound' ? 'good' : claim ? 'warn' : null, status: phase, ...(missing ? { missing } : {}) });
				if (missing) problems.push({ code: 'claimMissing', params: { name: use.name } });
				else if (claim && phase !== 'Bound') problems.push({ code: 'claimPending', params: { name: use.name } });
				continue;
			}
			const known = data[use.type];
			const missing = !!known && !known.has(`${namespace}/${use.name}`) && !use.optional;
			if (missing) problems.push({ code: 'configMissing', params: { kind: use.type === 'secrets' ? 'Secret' : 'ConfigMap', name: use.name } });
			rows.set(key, { ref, tone: missing ? 'bad' : null, status: '', ...(missing ? { missing } : {}) });
		}
		if (!rows.size) return;
		const node = b.stack(
			`config:${owner}`,
			'config',
			namespace,
			[...rows.values()].sort((x, y) => Number(!!y.missing) - Number(!!x.missing) || x.ref.type.localeCompare(y.ref.type)),
		);
		node.problems.push(...problems);
		if (problems.length && node.tone !== 'bad') node.tone = 'warn';
		b.link(from, node.id, problems.length > 0);
	};
	const podRows = (list: KubeObject[]): GraphRow[] =>
		list
			.map((p): GraphRow => ({ ref: refOf('pods', p), ...podState(p) }))
			.sort((x, y) => (['bad', 'warn', 'good', 'idle'] as const).indexOf(x.tone!) - (['bad', 'warn', 'good', 'idle'] as const).indexOf(y.tone!) || x.ref.name.localeCompare(y.ref.name));

	for (const { type, object } of data.workloads) {
		const owner = controllerOf(object);
		// Old ReplicaSets and the jobs of a CronJob are shown with what made them.
		if (type === 'replicasets.apps' && ((owner && TYPE_OF[owner.kind]) || object.spec?.replicas === 0)) continue;
		if (type === 'jobs.batch' && owner?.kind === 'CronJob') continue;
		const ref = refOf(type, object);
		const id = idOf(ref);
		const own = podsOf.get(id) ?? [];
		const spec = podSpecOf(object);
		if (type === 'cronjobs.batch') {
			const jobs = data.workloads
				.filter(w => w.type === 'jobs.batch' && at(w.object) === ref.namespace && controllerOf(w.object)?.name === ref.name)
				.map(w => w.object)
				.sort((x, y) => String(y.metadata.creationTimestamp).localeCompare(String(x.metadata.creationTimestamp)));
			b.add(ref, 'workload', 'idle', `${object.spec?.schedule ?? ''}${object.spec?.suspend ? ' · suspended' : ''}`);
			let last = id;
			if (jobs.length) {
				const node = b.stack(
					`pods:${id}`,
					'pods',
					ref.namespace!,
					jobs.slice(0, MAX_JOBS).map((j): GraphRow => {
						const failed = j.status?.conditions?.some((c: Any) => c.type === 'Failed' && c.status === 'True');
						return { ref: refOf('jobs.batch', j), tone: failed ? 'bad' : j.status?.active ? 'good' : 'idle', status: failed ? 'Failed' : j.status?.active ? 'Running' : 'Completed' };
					}),
				);
				b.link(id, node.id);
				last = node.id;
			}
			config(id, ref.namespace!, spec, [], last);
			continue;
		}
		const wanted: number = type === 'daemonsets.apps' ? (object.status?.desiredNumberScheduled ?? 0) : type === 'jobs.batch' ? (object.spec?.completions ?? 1) : (object.spec?.replicas ?? 1);
		const ready: number = type === 'daemonsets.apps' ? (object.status?.numberReady ?? 0) : type === 'jobs.batch' ? (object.status?.succeeded ?? 0) : (object.status?.readyReplicas ?? 0);
		const finished = type === 'jobs.batch' && ready >= wanted;
		const scaler =
			(data.scalers ?? []).find(s => at(s) === ref.namespace && s.spec?.scaleTargetRef?.name === ref.name && s.spec.scaleTargetRef.kind === object.kind) ??
			(data.scalers ?? []).find(s => at(s) === ref.namespace && s.spec?.scaleTargetRef?.name === ref.name && TYPE_OF[s.spec.scaleTargetRef.kind] === type);
		const node = b.add(
			ref,
			'workload',
			finished || wanted === 0 ? 'idle' : ready >= wanted ? 'good' : ready || type === 'jobs.batch' ? 'warn' : 'bad',
			`${ready}/${wanted}${scaler ? ` · HPA ${scaler.spec.minReplicas ?? 1}–${scaler.spec.maxReplicas}` : ''}`,
		);
		if (type !== 'jobs.batch' && ready < wanted) b.problem(node, 'podsMissing', { ready, wanted }, ready ? 'warn' : 'bad');
		// Helm and operators name the claims of a StatefulSet by pod.
		const claims = type === 'statefulsets.apps' ? (object.spec?.volumeClaimTemplates ?? []).flatMap((c: Any) => own.map(p => `${c.metadata.name}-${p.metadata.name}`)) : [];
		let last = id;
		if (own.length) {
			const stack = b.stack(`pods:${id}`, 'pods', ref.namespace!, podRows(own));
			const bad = own.map(podState).filter(s => s.tone === 'bad');
			if (bad.length) stack.problems.push({ code: 'podFailing', params: { n: bad.length, reason: bad[0].status } });
			b.link(id, stack.id, bad.length > 0);
			last = stack.id;
		} else if (data.pods && wanted > 0 && !finished) b.problem(node, 'noPods', { wanted });
		config(id, ref.namespace!, spec, claims, last);
	}
	for (const pod of alone) {
		const ref = refOf('pods', pod);
		const { tone, status } = podState(pod);
		const node = b.add(ref, 'pods', tone, status);
		if (tone === 'bad') node.problems.push({ code: 'podFailing', params: { n: 1, reason: status } });
		config(node.id, ref.namespace!, pod.spec, [], node.id);
	}

	// ---- services ----
	const targets = [...b.nodes.values()]
		.filter(n => n.ref && (n.layer === 'workload' || n.layer === 'pods'))
		.map(n => {
			const object = n.layer === 'pods' ? alone.find(p => idOf(refOf('pods', p)) === n.id)! : data.workloads.find(w => idOf(refOf(w.type, w.object)) === n.id)!.object;
			return { node: n, labels: podLabelsOf(object), spec: podSpecOf(object) };
		});
	const services = new Map((data.services ?? []).map(s => [`${at(s)}/${s.metadata.name}`, s]));
	for (const service of data.services ?? []) {
		const ref = refOf('services', service);
		const spec = service.spec ?? {};
		const ports: Any[] = spec.ports ?? [];
		const address = spec.type === 'ExternalName' ? spec.externalName : spec.type === 'LoadBalancer' ? (service.status?.loadBalancer?.ingress?.[0]?.ip ?? service.status?.loadBalancer?.ingress?.[0]?.hostname) : undefined;
		const node = b.add(ref, 'service', 'idle', [address, ports.map(p => p.port).join(', ')].filter(Boolean).join(' · '));
		if (!spec.selector || !Object.keys(spec.selector).length) continue;
		const matched = targets.filter(x => x.node.namespace === ref.namespace && selects({ matchLabels: spec.selector }, x.labels));
		const own = pods.filter(p => at(p) === ref.namespace && p.status?.phase !== 'Succeeded' && p.status?.phase !== 'Failed' && selects({ matchLabels: spec.selector }, p.metadata.labels ?? {}));
		const ready = own.filter(isReady).length;
		for (const x of matched) b.link(node.id, x.node.id, x.node.tone === 'bad');
		if (ready) node.tone = 'good';
		if (!data.pods) continue;
		if (!matched.length && !own.length)
			b.problem(
				node,
				'selectsNothing',
				{
					selector: Object.entries(spec.selector)
						.map(([k, v]) => `${k}=${v}`)
						.join(', '),
				},
				'warn',
			);
		else if (own.length && !ready && !spec.publishNotReadyAddresses) b.problem(node, 'noReadyPods', { n: own.length });
		// A port by name has to be one of a container; a number may also work without being written down.
		for (const p of ports) {
			if (typeof p.targetPort !== 'string') continue;
			const has = matched.some(x => (x.spec?.containers ?? []).concat(x.spec?.initContainers ?? []).some((c: Any) => (c.ports ?? []).some((cp: Any) => cp.name === p.targetPort)));
			if (matched.length && !has) b.problem(node, 'targetPort', { port: p.targetPort });
		}
	}

	// ---- what lets traffic in ----
	/** Links an entry to a service, which may be missing or not have the port. */
	const toService = (node: GraphNode, namespace: string, name: string, port: string | number | undefined): void => {
		const service = services.get(`${namespace}/${name}`);
		const ref: ObjectRef = { type: 'services', namespace, name };
		if (!service) {
			if (!data.services || (namespace !== node.namespace && !services.size)) return;
			if (!b.nodes.has(idOf(ref))) b.add(ref, 'service', 'bad', '', { missing: true });
			b.problem(node, 'serviceMissing', { service: name });
			return b.link(node.id, idOf(ref), true);
		}
		const ports: Any[] = service.spec?.ports ?? [];
		const fits = port === undefined || ports.some(p => p.port === port || p.name === port);
		if (!fits) b.problem(node, 'servicePort', { service: name, port: String(port), has: ports.map(p => (p.name ? `${p.port} (${p.name})` : p.port)).join(', ') });
		b.link(node.id, idOf(ref), !fits || b.nodes.get(idOf(ref))?.tone === 'bad');
	};
	for (const ingress of data.ingresses ?? []) {
		const ref = refOf(INGRESSES, ingress);
		const hosts = [...new Set<string>((ingress.spec?.rules ?? []).map((r: Any) => r.host ?? '*'))];
		const node = b.add(ref, 'entry', 'good', hosts.join(', '));
		const backends: Any[] = [ingress.spec?.defaultBackend, ...(ingress.spec?.rules ?? []).flatMap((r: Any) => (r.http?.paths ?? []).map((p: Any) => p.backend))].filter(x => x?.service);
		const seen = new Set<string>();
		for (const { service } of backends) {
			const key = `${service.name}:${service.port?.number ?? service.port?.name}`;
			if (!seen.has(key)) toService(node, ref.namespace!, service.name, service.port?.number ?? service.port?.name);
			seen.add(key);
		}
		for (const name of new Set<string>((ingress.spec?.tls ?? []).map((x: Any) => x.secretName).filter(Boolean))) if (data.secrets && !data.secrets.has(`${ref.namespace}/${name}`)) b.problem(node, 'tlsMissing', { secret: name }, 'warn');
		const wantedClass = ingress.spec?.ingressClassName as string | undefined;
		if (wantedClass && data.classes && !data.classes.some(c => c.metadata.name === wantedClass)) b.problem(node, 'classMissing', { name: wantedClass });
	}
	const gateways = new Map((data.gateways ?? []).map(g => [`${at(g)}/${g.metadata.name}`, g]));
	for (const route of data.routes ?? []) {
		const ref = refOf(ROUTES, route);
		const node = b.add(ref, 'entry', 'good', (route.spec?.hostnames ?? ['*']).join(', '));
		for (const rule of route.spec?.rules ?? []) for (const x of rule.backendRefs ?? []) if ((x.kind ?? 'Service') === 'Service' && (!x.namespace || x.namespace === ref.namespace)) toService(node, ref.namespace!, x.name, x.port);
		for (const parent of route.spec?.parentRefs ?? []) {
			if ((parent.kind ?? 'Gateway') !== 'Gateway') continue;
			const target: ObjectRef = { type: GATEWAYS, namespace: parent.namespace ?? ref.namespace, name: parent.name };
			const gateway = gateways.get(`${target.namespace}/${target.name}`);
			if (!gateway && !data.gateways) continue;
			if (!b.nodes.has(idOf(target))) b.add(target, 'gateway', gateway ? 'good' : 'bad', gateway ? (gateway.spec?.listeners ?? []).map((l: Any) => l.port).join(', ') : '', gateway ? {} : { missing: true });
			if (!gateway) b.problem(node, 'gatewayMissing', { name: parent.name });
			b.link(idOf(target), node.id, !gateway);
		}
	}
	return b;
}

/** Only what leads to an object and what it leads to. */
function around(b: Builder, ref: ObjectRef): { nodes: GraphNode[]; edges: GraphEdge[] } {
	const id = idOf(ref);
	const start = [...b.nodes.values()].filter(n => n.id === id || n.rows?.some(r => idOf(r.ref) === id)).map(n => n.id);
	const keep = new Set(start);
	const walk = (from: 'from' | 'to', to: 'from' | 'to'): void => {
		const queue = [...start];
		for (let at = queue.shift(); at; at = queue.shift())
			for (const e of b.edges) {
				if (e[from] !== at || keep.has(e[to])) continue;
				keep.add(e[to]);
				queue.push(e[to]);
			}
	};
	walk('from', 'to');
	walk('to', 'from');
	return { nodes: [...b.nodes.values()].filter(n => keep.has(n.id)), edges: b.edges.filter(e => keep.has(e.from) && keep.has(e.to)) };
}

const order = (nodes: GraphNode[]): GraphNode[] => nodes.sort((x, y) => x.namespace.localeCompare(y.namespace) || GRAPH_LAYERS.indexOf(x.layer) - GRAPH_LAYERS.indexOf(y.layer) || x.id.localeCompare(y.id));

/** Of one object, of a namespace, or of every namespace people made. */
export async function graph(id: string, scope: { ref?: ObjectRef; namespace?: string }): Promise<ResourceGraph> {
	const session = sessionOf(id);
	const failures: string[] = [];
	const { ref } = scope;
	const b = build(await read(session, ref ? ref.namespace : scope.namespace, failures));
	// A ReplicaSet or a job of something else is found by that.
	const { nodes, edges } = ref ? around(b, ref) : { nodes: [...b.nodes.values()], edges: b.edges };
	const shown = ref || scope.namespace ? nodes : nodes.filter(n => !isSystemNamespace(n.namespace));
	const ids = new Set(shown.map(n => n.id));
	return { nodes: order(shown), edges: edges.filter(e => ids.has(e.from) && ids.has(e.to)), failures };
}
