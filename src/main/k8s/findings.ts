import { X509Certificate } from 'node:crypto';
import { DEFAULT_ENVIRONMENTS } from '../../shared/ipc';
import { isSystemNamespace, selects, type Finding, type FindingCheck, type FindingLevel, type FindingsReport, type UsageFindings } from '../../shared/findings';
import { parseQuantity, type KubeObject, type ObjectRef } from '../../shared/k8s';
import { collisionsOf, controls, modeOf, scaledBy, VPA } from '../../shared/autoscaling';
import { nodeInfo } from '../../shared/providers';
import { googleCluster, googlePeaks } from '../clusters/googleUsage';
import { getVaultData } from '../storage/vaultStore';
import { applies, selectorText } from '../../shared/netpol';
import { endOf, isCutFromDns, isDns } from './netpol';
import { readMeta } from './read';
import { attentionOf, condition, readAll } from './overview';
import { pathOf } from './resources';
import { clusterOf, sessionOf, type KubeSession } from './sessions';
import { nodesWithVolumes, readStats, volumesIn } from './stats';

/** Looks through a cluster for problems, risks and waste. Only reads, and only the cluster itself is asked. */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const DAY = 24 * 3_600_000;
const RBAC = 'rbac.authorization.k8s.io';

// ---- reading ----

const TYPES = {
	nodes: 'nodes',
	pods: 'pods',
	services: 'services',
	claims: 'persistentvolumeclaims',
	volumes: 'persistentvolumes',
	deployments: 'deployments.apps',
	statefulsets: 'statefulsets.apps',
	daemonsets: 'daemonsets.apps',
	jobs: 'jobs.batch',
	cronjobs: 'cronjobs.batch',
	autoscalers: 'horizontalpodautoscalers.autoscaling',
	verticals: VPA,
	budgets: 'poddisruptionbudgets.policy',
	policies: 'networkpolicies.networking.k8s.io',
	ciliumPolicies: 'ciliumnetworkpolicies.cilium.io',
	ciliumClusterPolicies: 'ciliumclusterwidenetworkpolicies.cilium.io',
	ingresses: 'ingresses.networking.k8s.io',
	roles: `roles.${RBAC}`,
	clusterRoles: `clusterroles.${RBAC}`,
	roleBindings: `rolebindings.${RBAC}`,
	clusterRoleBindings: `clusterrolebindings.${RBAC}`,
} as const;
type Part = keyof typeof TYPES;
/** Null: could not be read, so nothing can be said about it. */
type Snapshot = Record<Part, KubeObject[] | null>;

async function read(session: KubeSession, failures: string[]): Promise<Snapshot> {
	const parts = await Promise.all(
		(Object.entries(TYPES) as [Part, string][]).map(async ([part, key]): Promise<[Part, KubeObject[] | null]> => {
			const type = session.types.get(key);
			// A kind the cluster does not have has no objects.
			if (!type) return [part, []];
			try {
				return [part, await readAll(session, pathOf(type))];
			} catch (err) {
				failures.push(`${key}: ${(err as Error).message}`);
				return [part, null];
			}
		}),
	);
	return Object.fromEntries(parts) as Snapshot;
}

/** Something that runs pods, with the template it makes them from. */
interface Workload {
	ref: ObjectRef;
	object: KubeObject;
	spec: Any;
	labels: Record<string, string>;
	/** Pods it has right now that are not finished. */
	pods: KubeObject[];
	/** How many it is meant to have; null where that is not a fixed number. */
	replicas: number | null;
	autoscaler?: KubeObject;
	vertical?: KubeObject;
}

const refOf = (type: string, o: KubeObject): ObjectRef => ({ type, ...(o.metadata.namespace ? { namespace: o.metadata.namespace } : {}), name: o.metadata.name });
const keyOf = (ref: ObjectRef): string => `${ref.type}/${ref.namespace ?? ''}/${ref.name}`;

/** The type and name of the workload a pod belongs to, or null when it stands alone. */
function ownerOf(pod: KubeObject): string | null {
	const owner = (pod.metadata.ownerReferences ?? []).find((o: Any) => o.controller);
	const at = pod.metadata.namespace;
	if (!owner) return null;
	if (owner.kind === 'ReplicaSet') {
		const hash = pod.metadata.labels?.['pod-template-hash'];
		return hash && owner.name.endsWith(`-${hash}`) ? `deployments.apps/${at}/${owner.name.slice(0, -hash.length - 1)}` : null;
	}
	if (owner.kind === 'StatefulSet') return `statefulsets.apps/${at}/${owner.name}`;
	if (owner.kind === 'DaemonSet') return `daemonsets.apps/${at}/${owner.name}`;
	return owner.kind === 'Job' ? `jobs.batch/${at}/${owner.name}` : null;
}

function workloadsOf(s: Snapshot): Workload[] {
	const known = new Map<string, Workload>();
	const add = (type: string, objects: KubeObject[] | null, template: (o: KubeObject) => Any, replicas: (o: KubeObject) => number | null): void => {
		for (const object of objects ?? []) {
			const ref = refOf(type, object);
			const t = template(object);
			if (t?.spec) known.set(keyOf(ref), { ref, object, spec: t.spec, labels: t.metadata?.labels ?? {}, pods: [], replicas: replicas(object) });
		}
	};
	const own = (o: KubeObject): Any => o.spec?.template;
	add('deployments.apps', s.deployments, own, o => o.spec?.replicas ?? 1);
	add('statefulsets.apps', s.statefulsets, own, o => o.spec?.replicas ?? 1);
	add('daemonsets.apps', s.daemonsets, own, () => null);
	add(
		'cronjobs.batch',
		s.cronjobs,
		o => o.spec?.jobTemplate?.spec?.template,
		() => null,
	);
	// Jobs of a cron job are its copies, and finished ones are history.
	add(
		'jobs.batch',
		(s.jobs ?? []).filter(j => !j.metadata.ownerReferences?.length && !j.status?.completionTime && condition(j, 'Failed')?.status !== 'True'),
		own,
		() => null,
	);
	for (const pod of s.pods ?? []) {
		if (['Succeeded', 'Failed'].includes(pod.status?.phase)) continue;
		const owner = ownerOf(pod);
		const workload = owner ? known.get(owner) : undefined;
		if (workload) workload.pods.push(pod);
		// Pods nobody made, or that an operator made, speak for themselves. Static pods belong to their node.
		else if ((!owner || !owner.startsWith('jobs.')) && !pod.metadata.ownerReferences?.some((o: Any) => o.kind === 'Node'))
			known.set(keyOf(refOf('pods', pod)), { ref: refOf('pods', pod), object: pod, spec: pod.spec, labels: pod.metadata.labels ?? {}, pods: [pod], replicas: null });
	}
	for (const hpa of s.autoscalers ?? []) {
		const target = hpa.spec?.scaleTargetRef;
		const type = target?.kind === 'Deployment' ? 'deployments.apps' : target?.kind === 'StatefulSet' ? 'statefulsets.apps' : '';
		const workload = known.get(`${type}/${hpa.metadata.namespace}/${target?.name}`);
		if (workload) workload.autoscaler = hpa;
	}
	for (const vpa of s.verticals ?? []) {
		const target = scaledBy(vpa);
		const workload = known.get(`${CONTROLLERS[target?.kind ?? '']}/${vpa.metadata.namespace}/${target?.name}`);
		if (workload) workload.vertical = vpa;
	}
	return [...known.values()];
}

const mainContainers = (w: Workload): Any[] => w.spec.containers ?? [];
const allContainers = (w: Workload): Any[] => [...(w.spec.initContainers ?? []), ...mainContainers(w)];
/** Names of containers, unless there is only one and its name says nothing new. */
const named = (w: Workload, containers: Any[]): string => (allContainers(w).length > 1 ? containers.map(c => c.name).join(', ') : '');

// ---- what a check reports ----

class Collector {
	readonly findings: Finding[] = [];
	add(check: FindingCheck, level: FindingLevel, ref: ObjectRef, detail: string = '', extra: Partial<Finding> = {}): void {
		this.findings.push({ check, level, ref, detail, system: isSystemNamespace(ref.namespace), ...extra });
	}
}

// ---- problems ----

const OOM_RECENT_MS = DAY;
const CERT_WARN_MS = 14 * DAY;
const VOLUME_WARN = 0.85;
const VOLUME_FULL = 0.95;

function problems(out: Collector, s: Snapshot): void {
	for (const item of attentionOf({ ...s, workloads: { 'deployments.apps': s.deployments, 'statefulsets.apps': s.statefulsets, 'daemonsets.apps': s.daemonsets } })) out.add(item.kind, item.tone === 'bad' ? 'high' : 'medium', item.ref, item.detail);
	for (const pod of s.pods ?? []) {
		const killed = (pod.status?.containerStatuses ?? []).filter((c: Any) => [c.lastState?.terminated, c.state?.terminated].some(t => t?.reason === 'OOMKilled' && Date.now() - Date.parse(t.finishedAt) < OOM_RECENT_MS));
		if (killed.length) out.add('outOfMemory', 'high', refOf('pods', pod), killed.map((c: Any) => c.name).join(', '));
	}
	for (const hpa of s.autoscalers ?? []) {
		const { minReplicas = 1, maxReplicas } = hpa.spec ?? {};
		// It would like to have more, which it says itself.
		if (maxReplicas > minReplicas && hpa.status?.currentReplicas >= maxReplicas && condition(hpa, 'ScalingLimited')?.status === 'True')
			out.add('autoscalerAtMax', 'medium', refOf(TYPES.autoscalers, hpa), `${hpa.status.currentReplicas}/${maxReplicas}`);
	}
}

/** Certificates in TLS secrets. Only the certificate is looked at; the secrets do not leave this function. */
async function certificates(out: Collector, session: KubeSession, s: Snapshot, failures: string[]): Promise<void> {
	const type = session.types.get('secrets');
	if (!type) return;
	let secrets: KubeObject[];
	try {
		secrets = await readAll(session, pathOf(type), { fieldSelector: 'type=kubernetes.io/tls' });
	} catch (err) {
		failures.push(`secrets: ${(err as Error).message}`);
		return;
	}
	const used = new Set<string>();
	for (const i of s.ingresses ?? []) for (const t of i.spec?.tls ?? []) used.add(`${i.metadata.namespace}/${t.secretName}`);
	for (const p of s.pods ?? []) for (const v of p.spec?.volumes ?? []) for (const name of [v.secret?.secretName, ...(v.projected?.sources ?? []).map((x: Any) => x.secret?.name)]) if (name) used.add(`${p.metadata.namespace}/${name}`);
	for (const secret of secrets) {
		let cert: X509Certificate;
		try {
			cert = new X509Certificate(Buffer.from(secret.data?.['tls.crt'] ?? '', 'base64'));
		} catch {
			continue;
		}
		const until = Date.parse(cert.validTo);
		const left = until - Date.now();
		// Short-lived ones are renewed shortly before their end, so only the last quarter of their life counts.
		if (left > Math.min(CERT_WARN_MS, (until - Date.parse(cert.validFrom)) / 4)) continue;
		const inUse = used.has(`${secret.metadata.namespace}/${secret.metadata.name}`);
		const names = (cert.subjectAltName ?? '').split(', ').flatMap(n => (n.startsWith('DNS:') ? n.slice(4) : []));
		out.add('certificateExpires', !inUse ? 'low' : left < 0 ? 'high' : 'medium', refOf('secrets', secret), names.slice(0, 2).join(', ') || (cert.subject ?? '').replace(/^CN=/, ''), { until: new Date(until).toISOString() });
	}
}

/** How full volumes are, which only the nodes that have them mounted know. */
async function volumes(out: Collector, session: KubeSession, s: Snapshot, failures: string[]): Promise<void> {
	const { summaries, error } = await readStats(session, nodesWithVolumes(s.pods ?? []));
	for (const v of volumesIn(summaries)) {
		const share = v.used / v.capacity;
		if (share >= VOLUME_WARN) out.add('volumeFull', share >= VOLUME_FULL ? 'high' : 'medium', { type: TYPES.claims, namespace: v.namespace, name: v.claim }, `${Math.floor(share * 100)} %`);
	}
	if (error) failures.push(`volumes: ${error}`);
}

// ---- security ----

/** These give a container (almost) the whole node. */
const ROOT_CAPABILITIES = new Set(['ALL', 'SYS_ADMIN', 'SYS_MODULE', 'SYS_PTRACE', 'DAC_READ_SEARCH', 'BPF', 'SYS_RAWIO']);
const STRONG_CAPABILITIES = new Set(['NET_ADMIN', 'DAC_OVERRIDE', 'SYS_BOOT', 'SYS_TIME', 'SYSLOG']);
/** Host folders that hold the keys to the node. */
const CRITICAL_PATH = /^\/$|^\/(etc|root|proc|var\/run|run|var\/lib\/(kubelet|docker|containerd))(\/|$)/;
const SECRET_NAME = /(PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|CREDENTIALS)$/i;
/** Services that are never meant for everybody. */
const INTERNAL_PORTS: Record<number, string> = {
	22: 'SSH',
	1433: 'SQL Server',
	2375: 'Docker',
	2379: 'etcd',
	3306: 'MySQL',
	5432: 'PostgreSQL',
	5672: 'RabbitMQ',
	6379: 'Redis',
	9092: 'Kafka',
	9200: 'Elasticsearch',
	11211: 'Memcached',
	27017: 'MongoDB',
};
const PRIVATE_IP = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|169\.254\.|f[cd])/i;

/** No tag, or one that means something else tomorrow. */
function isFloating(image: string): boolean {
	if (image.includes('@')) return false;
	const tag = /:([^/:]+)$/.exec(image)?.[1];
	return !tag || tag === 'latest';
}

function workloadSecurity(out: Collector, w: Workload): void {
	const pod = w.spec.securityContext ?? {};
	const containers = allContainers(w);
	const having = (test: (c: Any) => boolean): Any[] => containers.filter(test);

	const privileged = having(c => c.securityContext?.privileged === true);
	if (privileged.length) out.add('privileged', 'high', w.ref, named(w, privileged));

	const host = [w.spec.hostPID && 'hostPID', w.spec.hostIPC && 'hostIPC', w.spec.hostNetwork && 'hostNetwork'].filter(Boolean) as string[];
	const paths = ((w.spec.volumes ?? []) as Any[]).flatMap(v => v.hostPath?.path ?? []) as string[];
	if (host.length || paths.length) out.add('hostAccess', w.spec.hostPID || paths.some(p => CRITICAL_PATH.test(p)) ? 'high' : 'medium', w.ref, [...host, ...paths].join(', '));

	const added = [...new Set(containers.flatMap(c => (c.securityContext?.privileged ? [] : (c.securityContext?.capabilities?.add ?? []))).map(c => String(c).replace(/^CAP_/, '')))];
	const strong = added.filter(c => ROOT_CAPABILITIES.has(c) || STRONG_CAPABILITIES.has(c));
	if (strong.length) out.add('capabilities', strong.some(c => ROOT_CAPABILITIES.has(c)) ? 'high' : 'medium', w.ref, strong.join(', '));

	const userOf = (c: Any): number | undefined => c.securityContext?.runAsUser ?? pod.runAsUser;
	const asRoot = having(c => userOf(c) === 0);
	const undecided = having(c => userOf(c) === undefined && !(c.securityContext?.runAsNonRoot ?? pod.runAsNonRoot));
	if (asRoot.length) out.add('runsAsRoot', 'medium', w.ref, [named(w, asRoot), 'runAsUser: 0'].filter(Boolean).join(' · '));
	else if (undecided.length) out.add('runsAsRoot', 'low', w.ref, named(w, undecided));

	// Only the names leave this process.
	const plain = [
		...new Set(
			containers.flatMap(c =>
				((c.env ?? []) as Any[]).filter(e => SECRET_NAME.test(e.name) && typeof e.value === 'string' && e.value.length >= 6 && !/^(true|false|\d+|\/.*|https?:\/\/[^@]*|.*\$\(.*)$/i.test(e.value)).map(e => e.name as string),
			),
		),
	];
	if (plain.length) out.add('secretInEnv', 'medium', w.ref, plain.join(', '));

	const floating = having(c => isFloating(c.image ?? ''));
	if (floating.length) out.add('floatingImage', 'low', w.ref, [...new Set(floating.map(c => c.image))].join(', '));
}

function access(out: Collector, s: Snapshot): void {
	const builtIn = (o: KubeObject): boolean => o.metadata.labels?.['kubernetes.io/bootstrapping'] === 'rbac-defaults';
	/** Groups nearly everyone is in: nothing that is only between a provider and its parts. */
	const EVERYONE = /^system:(anonymous|unauthenticated|authenticated|serviceaccounts(:.*)?)$/;
	/** Made by Kubernetes or the provider: by its name, or because only their accounts have it. */
	const providers = (o: KubeObject, subjects: Any[] = []): boolean =>
		/^(system:|gke-|gce:|gcp:|eks:|aks-|kubelet-|cluster-admin$)/.test(o.metadata.name) ||
		(subjects.length > 0 && subjects.every(x => (x.kind === 'ServiceAccount' ? isSystemNamespace(x.namespace) : /^system:/.test(x.name) && !EVERYONE.test(x.name))));
	const nameOf = (x: Any): string => (x.kind === 'ServiceAccount' ? `${x.namespace}/${x.name}` : x.name);
	const bindings = [...(s.clusterRoleBindings ?? []).map(b => ({ b, type: TYPES.clusterRoleBindings })), ...(s.roleBindings ?? []).map(b => ({ b, type: TYPES.roleBindings }))].filter(({ b }) => !builtIn(b));
	const bound = new Map<string, string[]>();
	for (const { b, type } of bindings) {
		const subjects = (b.subjects ?? []) as Any[];
		const system = isSystemNamespace(b.metadata.namespace) || providers(b, subjects);
		const open = subjects.filter(x => ['system:anonymous', 'system:unauthenticated'].includes(x.name));
		if (open.length) out.add('anonymousAccess', 'high', refOf(type, b), b.roleRef?.name ?? '', { system });
		if (b.roleRef?.kind === 'ClusterRole' && b.roleRef.name === 'cluster-admin' && type === TYPES.clusterRoleBindings) {
			const all = subjects.some(x => ['system:authenticated', 'system:serviceaccounts'].includes(x.name) || /^system:serviceaccounts:/.test(x.name));
			if (subjects.length) out.add('clusterAdmin', all ? 'high' : 'medium', refOf(type, b), subjects.map(nameOf).join(', '), { system });
		}
		const role = `${b.roleRef?.kind}/${b.roleRef?.kind === 'Role' ? b.metadata.namespace : ''}/${b.roleRef?.name}`;
		bound.set(role, [...(bound.get(role) ?? []), ...subjects.map(nameOf)]);
	}
	for (const [type, kind, roles] of [
		[TYPES.clusterRoles, 'ClusterRole', s.clusterRoles],
		[TYPES.roles, 'Role', s.roles],
	] as const)
		for (const role of roles ?? []) {
			// A role nobody has does no harm.
			const holders = bound.get(`${kind}/${kind === 'Role' ? role.metadata.namespace : ''}/${role.metadata.name}`);
			if (!holders?.length || builtIn(role) || role.metadata.name === 'cluster-admin') continue;
			const any = (list: string[] | undefined): boolean => !!list?.includes('*');
			if (!(role.rules ?? []).some((r: Any) => any(r.verbs) && any(r.resources) && any(r.apiGroups))) continue;
			out.add('wildcardRole', kind === 'ClusterRole' ? 'medium' : 'low', refOf(type, role), [...new Set(holders)].join(', '), { system: isSystemNamespace(role.metadata.namespace) || providers(role) });
		}
}

const INTERNAL_ANNOTATIONS: [string, RegExp][] = [
	['networking.gke.io/load-balancer-type', /internal/i],
	['cloud.google.com/load-balancer-type', /internal/i],
	['service.beta.kubernetes.io/aws-load-balancer-internal', /true|0\.0\.0\.0/],
	['service.beta.kubernetes.io/aws-load-balancer-scheme', /^internal$/],
	['service.beta.kubernetes.io/azure-load-balancer-internal', /true/],
];

function network(out: Collector, s: Snapshot, workloads: Workload[]): void {
	for (const service of s.services ?? []) {
		if (service.spec?.type !== 'LoadBalancer') continue;
		const addresses = ((service.status?.loadBalancer?.ingress ?? []) as Any[]).map(i => i.ip ?? i.hostname).filter(Boolean) as string[];
		const annotations = service.metadata.annotations ?? {};
		const ranges = (service.spec.loadBalancerSourceRanges ?? []) as string[];
		const limited = ranges.length > 0 && !ranges.includes('0.0.0.0/0');
		const internal = INTERNAL_ANNOTATIONS.some(([key, value]) => value.test(annotations[key] ?? '')) || (addresses.length > 0 && addresses.every(a => PRIVATE_IP.test(a)));
		if (!addresses.length || limited || internal) continue;
		const ports = ((service.spec.ports ?? []) as Any[]).map(p => p.port as number);
		const sensitive = ports.filter(p => INTERNAL_PORTS[p]);
		out.add('publicService', sensitive.length ? 'high' : 'low', refOf('services', service), `${addresses[0]} · ${ports.map(p => (INTERNAL_PORTS[p] ? `${p} (${INTERNAL_PORTS[p]})` : p)).join(', ')}`);
	}
	// Policies of Cilium count as well; one for the whole cluster covers every namespace.
	if (!s.policies || !s.ciliumPolicies || s.ciliumClusterPolicies?.length) return;
	const covered = new Set([...s.policies, ...s.ciliumPolicies].map(p => p.metadata.namespace));
	for (const name of new Set(workloads.map(w => w.ref.namespace!))) if (!covered.has(name)) out.add('noNetworkPolicy', 'low', { type: 'namespaces', name }, '', { system: isSystemNamespace(name) });
}

/** Policies that choose nothing, and workloads that cannot look up names because of them. */
async function policies(out: Collector, session: KubeSession, s: Snapshot, workloads: Workload[]): Promise<void> {
	if (!s.policies?.length || !s.pods || !s.deployments || !s.statefulsets || !s.daemonsets || !s.cronjobs || !s.jobs) return;
	for (const policy of s.policies) {
		const chosen = (namespace: string | undefined, labels: Record<string, string> | undefined): boolean => namespace === policy.metadata.namespace && selects(policy.spec?.podSelector ?? {}, labels);
		// One for the whole namespace waits for whatever comes.
		if (!selectorText(policy.spec?.podSelector) || workloads.some(w => chosen(w.ref.namespace, w.labels)) || s.pods.some(p => chosen(p.metadata.namespace, p.metadata.labels))) continue;
		out.add('policyNoPods', 'low', refOf(TYPES.policies, policy), selectorText(policy.spec?.podSelector));
	}
	// Those of Cilium may allow it, and are not read here.
	if (!s.ciliumPolicies || s.ciliumPolicies.length || !s.ciliumClusterPolicies || s.ciliumClusterPolicies.length) return;
	const spaces = await readMeta(session, 'namespaces').catch(() => null);
	if (!spaces) return;
	const place = { labels: new Map(spaces.map(n => [n.metadata.name, (n.metadata.labels ?? {}) as Record<string, string>])) };
	const dns = s.pods
		.filter(p => p.metadata.namespace === 'kube-system' && p.status?.phase === 'Running')
		.map(p => endOf(place, p))
		.filter(isDns);
	const policiesIn = Map.groupBy(s.policies, p => p.metadata.namespace as string);
	for (const w of workloads) {
		const own = policiesIn.get(w.ref.namespace ?? '');
		if (!own) continue;
		const end = endOf(place, w.object);
		if (isCutFromDns(own, w.object, end, dns))
			out.add(
				'dnsBlocked',
				'medium',
				w.ref,
				own
					.filter(p => applies(p, end, 'egress'))
					.map(p => p.metadata.name)
					.join(', '),
			);
	}
}

// ---- resilience ----

function resilience(out: Collector, s: Snapshot, workloads: Workload[], important: boolean): void {
	const nodes = new Map((s.nodes ?? []).map(n => [n.metadata.name, nodeInfo(n.metadata.labels)]));
	const zones = new Set([...nodes.values()].map(n => n.zone).filter(Boolean));
	for (const budget of s.budgets ?? []) {
		const { disruptionsAllowed, expectedPods, currentHealthy, desiredHealthy } = budget.status ?? {};
		// With everything healthy it still allows nothing: a node with such a pod can not be emptied.
		if (expectedPods > 0 && disruptionsAllowed === 0 && currentHealthy >= expectedPods) out.add('budgetBlocks', 'medium', refOf(TYPES.budgets, budget), `${desiredHealthy}/${expectedPods}`);
	}
	for (const w of workloads) {
		const lasting = ['deployments.apps', 'statefulsets.apps'].includes(w.ref.type);
		const running = w.pods.filter(p => p.status?.phase === 'Running' && !p.metadata.deletionTimestamp);
		if (lasting && w.replicas === 1) out.add('singleReplica', important ? 'medium' : 'low', w.ref, w.autoscaler ? `HPA ${w.autoscaler.spec?.minReplicas ?? 1}–${w.autoscaler.spec?.maxReplicas}` : '');
		if (lasting && (w.replicas ?? 0) > 1) {
			const on = new Set(running.map(p => p.spec.nodeName as string));
			const inZones = new Set([...on].map(n => nodes.get(n)?.zone));
			if (running.length > 1 && on.size === 1 && nodes.size > 1) out.add('sameNode', 'medium', w.ref, [...on][0]);
			else if (running.length > 1 && zones.size > 1 && inZones.size === 1 && !inZones.has(undefined)) out.add('sameZone', 'low', w.ref, [...inZones][0]);
			if (s.budgets && !s.budgets.some(b => b.metadata.namespace === w.ref.namespace && selects(b.spec?.selector, w.labels))) out.add('noBudget', 'low', w.ref, `${w.replicas}`);
		}
		// Without one, a service sends requests to pods that are still starting.
		const serves = (s.services ?? []).some(x => x.metadata.namespace === w.ref.namespace && Object.keys(x.spec?.selector ?? {}).length && selects({ matchLabels: x.spec.selector }, w.labels));
		if (lasting && serves && !mainContainers(w).some(c => c.readinessProbe)) out.add('noReadiness', 'medium', w.ref);
		// What runs only for a moment does not need to plan that carefully.
		if (!lasting && w.ref.type !== 'daemonsets.apps') continue;
		const missing = (kind: 'requests' | 'limits', key: string): Any[] => mainContainers(w).filter(c => c.resources?.[kind]?.[key] === undefined && !(kind === 'requests' && c.resources?.limits?.[key] !== undefined));
		const [cpu, memory] = [missing('requests', 'cpu'), missing('requests', 'memory')];
		if (cpu.length || memory.length) out.add('noRequests', 'medium', w.ref, [named(w, [...new Set([...cpu, ...memory])]), [cpu.length && 'CPU', memory.length && 'RAM'].filter(Boolean).join(', ')].filter(Boolean).join(' · '));
		const limitless = missing('limits', 'memory').filter(c => !memory.includes(c));
		if (limitless.length) out.add('noMemoryLimit', 'low', w.ref, named(w, limitless));
	}
}

// ---- waste ----

function waste(out: Collector, s: Snapshot, workloads: Workload[]): void {
	if (s.pods && s.claims) {
		const used = new Set<string>();
		for (const w of workloads) {
			for (const spec of [w.spec, ...w.pods.map(p => p.spec)]) for (const v of spec.volumes ?? []) if (v.persistentVolumeClaim) used.add(`${w.ref.namespace}/${v.persistentVolumeClaim.claimName}`);
		}
		// A set scaled down keeps its volumes for when it comes back.
		const kept = workloads.filter(w => w.ref.type === 'statefulsets.apps').flatMap(w => ((w.object.spec?.volumeClaimTemplates ?? []) as Any[]).map(t => `${w.ref.namespace}/${t.metadata.name}-${w.ref.name}-`));
		for (const claim of s.claims) {
			const key = `${claim.metadata.namespace}/${claim.metadata.name}`;
			if (claim.status?.phase !== 'Bound' || used.has(key) || kept.some(k => key.startsWith(k) && /^\d+$/.test(key.slice(k.length)))) continue;
			if (Date.now() - Date.parse(claim.metadata.creationTimestamp) > DAY) out.add('unusedVolume', 'low', refOf(TYPES.claims, claim), claim.status?.capacity?.storage ?? '');
		}
	}
	for (const volume of s.volumes ?? [])
		if (volume.status?.phase === 'Released' && volume.spec?.persistentVolumeReclaimPolicy === 'Retain')
			out.add('releasedVolume', 'low', refOf(TYPES.volumes, volume), volume.spec.capacity?.storage ?? '', { system: isSystemNamespace(volume.spec.claimRef?.namespace) });
	if (s.pods)
		for (const service of s.services ?? []) {
			const selector = service.spec?.selector;
			if (service.spec?.type !== 'LoadBalancer' || !service.status?.loadBalancer?.ingress?.length || !Object.keys(selector ?? {}).length) continue;
			if (!s.pods.some(p => p.metadata.namespace === service.metadata.namespace && selects({ matchLabels: selector }, p.metadata.labels))) out.add('unusedLoadBalancer', 'low', refOf('services', service));
		}
}

/** What the last look found out about the workloads, for comparing it with their usage. */
const looked = new WeakMap<KubeSession, Workload[]>();

export async function findings(id: string): Promise<FindingsReport> {
	const session = sessionOf(id);
	const failures: string[] = [];
	const snapshot = await read(session, failures);
	const workloads = workloadsOf(snapshot);
	looked.set(session, workloads);
	const out = new Collector();
	const environment = clusterOf(id).environment;
	const important = [...(getVaultData().environments ?? []), ...DEFAULT_ENVIRONMENTS].find(e => e.id === environment)?.confirm === true;
	problems(out, snapshot);
	for (const w of workloads) {
		const both =
			w.vertical && w.autoscaler
				? collisionsOf(
						w.vertical,
						w.autoscaler,
						mainContainers(w).map(c => c.name),
					)
				: [];
		if (both.length) out.add('autoscalersCollide', 'medium', w.ref, both.map(r => (r === 'cpu' ? 'CPU' : 'RAM')).join(', '));
	}
	access(out, snapshot);
	for (const w of workloads) workloadSecurity(out, w);
	network(out, snapshot, workloads);
	resilience(out, snapshot, workloads, important);
	waste(out, snapshot, workloads);
	await Promise.all([policies(out, session, snapshot, workloads), certificates(out, session, snapshot, failures), volumes(out, session, snapshot, failures)]);
	return { findings: out.findings, failures };
}

// ---- compared with the usage of the last days ----

/** Room above the highest usage seen. */
const HEADROOM = 1.2;
/** Smaller savings are not worth a change: cores and bytes over all pods. */
const WORTH = { cpu: 0.1, memory: 256 * 2 ** 20 };
const LEAST = { cpu: 0.01, memory: 32 * 2 ** 20 };
const STEPS = { cpu: [0.005, 0.01, 0.05, 0.1, 0.25], memory: [8, 16, 32, 64, 128, 256].map(n => n * 2 ** 20) };

/** Rounded up to a number people would write. */
function tidy(value: number, resource: 'cpu' | 'memory'): number {
	const steps = STEPS[resource];
	const step = steps.findLast(x => x <= value / 5) ?? steps[0];
	return Math.max(LEAST[resource], Number((Math.ceil(value / step - 1e-9) * step).toFixed(3)));
}

const CONTROLLERS: Record<string, string> = { Deployment: 'deployments.apps', StatefulSet: 'statefulsets.apps', DaemonSet: 'daemonsets.apps' };

/** Requests far above, and limits right at, what was really used in the last seven days. */
export async function usageFindings(id: string): Promise<UsageFindings> {
	const session = sessionOf(id);
	if (!googleCluster(id)) return { available: false, findings: [] };
	const peaks = await googlePeaks(id);
	const out = new Collector();
	const byKey = new Map((looked.get(session) ?? []).map(w => [keyOf(w.ref), w]));
	for (const p of peaks) {
		const w = byKey.get(`${CONTROLLERS[p.kind]}/${p.namespace}/${p.name}`);
		const container = w && mainContainers(w).find(c => c.name === p.container);
		// What is new has not shown yet how much it needs.
		// Nor does it help to change what a vertical autoscaler sets anyway.
		if (w?.vertical && modeOf(w.vertical) !== 'Off' && controls(w.vertical, p.container, p.resource)) continue;
		if (!w || !container || Date.now() - Date.parse(w.object.metadata.creationTimestamp) < 2 * DAY) continue;
		const limit = parseQuantity(container.resources?.limits?.[p.resource]);
		if (p.resource === 'memory' && limit && p.peak >= limit * 0.9) out.add('memoryNearLimit', 'medium', w.ref, [named(w, [container]), `${Math.round((p.peak / limit) * 100)} %`].filter(Boolean).join(' · '));
		const request = parseQuantity(container.resources?.requests?.[p.resource]);
		const replicas = w.replicas ?? w.pods.length;
		const suggested = tidy(p.peak * HEADROOM, p.resource);
		if (!request || !replicas || request < suggested * 1.5 || (request - suggested) * replicas < WORTH[p.resource]) continue;
		const autoscaled = ((w.autoscaler?.spec?.metrics ?? []) as Any[]).some(m => [m.resource, m.containerResource].some(r => r?.name === p.resource && r.target?.type === 'Utilization'));
		out.add('oversized', request >= suggested * 4 ? 'medium' : 'low', w.ref, '', { saving: { container: p.container, resource: p.resource, request, peak: p.peak, suggested, replicas, autoscaled } });
	}
	return { available: true, findings: out.findings };
}
