import type { Diagnosis, DiagnosisCode, Params } from '../../shared/insights';
import { parseQuantity, selectorOf, type KubeEvent, type KubeObject, type ObjectRef } from '../../shared/k8s';
import { condition, readAll, requestsOf } from './overview';
import { allContainers, isReady, readKind, refOf, usesOf, type Any } from './read';
import { pathOfRef, readEvents } from './resources';
import { sessionOf, typeOf, type KubeSession } from './sessions';

/** Why something does not run: reads the object, its events and what it needs, and names one cause. */

const LOG_LINES = 12;
/** A container may take a moment before "starting" is worth more than a word. */
const PATIENCE_MS = 90_000;
const STARTING = ['ContainerCreating', 'PodInitializing'];
const TOLD_BY_IMAGE = ['ErrImagePull', 'ImagePullBackOff', 'ErrImageNeverPull', 'InvalidImageName', 'RegistryUnavailable', 'ImageInspectError', 'SignatureValidationFailed'];

type Cause = Pick<Diagnosis, 'code'> & Partial<Omit<Diagnosis, 'code'>>;
const cause = (code: DiagnosisCode, params: Params = {}, more: Partial<Diagnosis> = {}): Cause => ({ code, params, ...more });

const cores = (n: number): string => (n < 1 ? `${Math.round(n * 1000)}m` : String(Math.round(n * 100) / 100));
const bytes = (n: number): string => (n >= 2 ** 30 ? `${Math.round((n / 2 ** 30) * 10) / 10} GiB` : `${Math.round(n / 2 ** 20)} MiB`);

// ---- no node takes it ----

/** The scheduler lists what each node lacked; the reason most nodes share is not always the one to fix, so numbers of our own decide. */
async function unscheduled(session: KubeSession, pod: KubeObject, said: string, events: KubeEvent[]): Promise<Cause> {
	// What follows is about making room by force, and repeats the reasons.
	const message = said.split(/\s+(?:no new claims to deallocate|preemption:)/)[0].replace(/\.$/, '');
	const claims = usesOf(pod.spec).filter(u => u.type === 'persistentvolumeclaims');
	const missing = /persistentvolumeclaim "([^"]+)" not found/.exec(message)?.[1];
	if (missing) return cause('claimMissing', { name: missing });
	if (/unbound immediate PersistentVolumeClaims|persistentvolumeclaim/i.test(message) && claims.length) {
		for (const claim of claims) {
			const why = await claimCause(session, { type: claim.type, namespace: pod.metadata.namespace, name: claim.name });
			if (why) return why;
		}
	}
	const scaling = events.find(e => e.reason === 'TriggeredScaleUp');
	if (scaling) return cause('starting', {}, { tone: 'wait', message: scaling.message });
	const counts = (pattern: RegExp): number => [...message.matchAll(new RegExp(`(\\d+) (?:node\\(s\\) )?${pattern.source}`, 'g'))].reduce((n, m) => n + Number(m[1]), 0);
	const lacking = [...message.matchAll(/(\d+) Insufficient ([\w./-]+)/g)].map(m => ({ n: Number(m[1]), resource: m[2].replace(/\.$/, '') })).sort((a, b) => b.n - a.n);
	if (/no nodes available/.test(message) || /^0\/0 /.test(message)) return cause('noNodes');
	if (lacking.length) {
		const { resource } = lacking[0];
		const [nodes, pods] = await Promise.all([readKind(session, 'nodes'), readKind(session, 'pods')]);
		const needed = requestsOf(pod, resource);
		const show = (n: number): string => (resource === 'cpu' ? `${cores(n)} CPU` : resource === 'memory' || resource === 'ephemeral-storage' ? `${bytes(n)} ${resource === 'memory' ? 'RAM' : 'Disk'}` : `${n} ${resource}`);
		if (nodes?.length && pods) {
			const room = nodes.map(node => {
				const size = parseQuantity(node.status?.allocatable?.[resource]);
				const taken = pods.filter(p => p.spec?.nodeName === node.metadata.name && !['Succeeded', 'Failed'].includes(p.status?.phase)).reduce((n, p) => n + requestsOf(p, resource), 0);
				return { size, free: Math.max(0, size - taken) };
			});
			const largest = Math.max(...room.map(r => r.size));
			if (needed > largest) return cause('tooBig', { needed: show(needed), largest: show(largest) });
			return cause('clusterFull', { needed: show(needed), free: show(Math.max(...room.map(r => r.free))) });
		}
		return cause('clusterFull', { needed: show(needed), free: '?' });
	}
	const taint = /untolerated taints? \{([^}]*)\}/.exec(message)?.[1];
	const reasons: [number, Cause][] = [
		[counts(/Too many pods/), cause('podLimit')],
		[counts(/had volume node affinity conflict/), cause('volumeZone')],
		[counts(/didn't match Pod's node affinity\/selector/), cause('nodeSelector', { selector: wantedNodes(pod) })],
		[counts(/didn't (?:match pod anti-affinity rules|satisfy existing pods anti-affinity rules|match pod affinity rules)/), cause('affinity')],
		[counts(/didn't match pod topology spread constraints/), cause('spread')],
		[counts(/didn't have free ports for the requested pod ports/), cause('hostPort')],
		[counts(/were unschedulable/), cause('cordoned')],
		[counts(/had untolerated taints?/), cause('taint', { taint: (taint ?? '').replace(/: $/, '') })],
	];
	const [most] = reasons.filter(([n]) => n).sort(([a], [b]) => b - a);
	// A cordoned or unready node is a taint for the scheduler.
	if (most?.[1].code === 'taint' && /node\.kubernetes\.io\/unschedulable/.test(taint ?? '')) return cause('cordoned');
	return most?.[1] ?? cause('unschedulable');
}

function wantedNodes(pod: KubeObject): string {
	const plain = Object.entries((pod.spec?.nodeSelector ?? {}) as Record<string, string>).map(([k, v]) => `${k}=${v}`);
	const terms: Any[] = pod.spec?.affinity?.nodeAffinity?.requiredDuringSchedulingIgnoredDuringExecution?.nodeSelectorTerms ?? [];
	return [...plain, ...terms.flatMap(x => (x.matchExpressions ?? []).map((e: Any) => `${e.key} ${e.operator}${e.values ? ` ${e.values.join(', ')}` : ''}`))].join(', ') || '?';
}

// ---- volumes ----

/** Null: nothing is wrong with the claim. */
async function claimCause(session: KubeSession, ref: ObjectRef): Promise<Cause | null> {
	const claim = await session.http.json<KubeObject>(pathOfRef(session, ref)).catch((err: { status?: number }) => {
		if (err.status === 404) return null;
		throw err;
	});
	if (!claim) return cause('claimMissing', { name: ref.name });
	if (claim.status?.phase === 'Bound') return null;
	const links = [ref];
	const [events, classes] = await Promise.all([readEvents(session, ref.namespace, `involvedObject.name=${ref.name},involvedObject.kind=PersistentVolumeClaim`).catch(() => []), readKind(session, 'storageclasses.storage.k8s.io')]);
	const wanted = claim.spec?.storageClassName as string | undefined;
	if (classes && wanted && !claim.spec?.volumeName && !classes.some(c => c.metadata.name === wanted)) return cause('claimClassMissing', { name: ref.name, class: wanted, has: classes.map(c => c.metadata.name).join(', ') || '–' }, { links });
	if (classes && wanted === undefined && !classes.some(c => c.metadata.annotations?.['storageclass.kubernetes.io/is-default-class'] === 'true')) return cause('claimNoClass', { name: ref.name }, { links });
	const failed = events.find(e => e.reason === 'ProvisioningFailed');
	if (failed) return cause('claimFailed', { name: ref.name }, { links, message: failed.message });
	return cause('claimPending', { name: ref.name }, { links, tone: 'wait', message: events[0]?.message ?? '' });
}

// ---- the image, the settings, the command ----

function imageCause(container: Any, message: string, reason: string): Cause {
	const params = { image: String(container?.image ?? '') };
	if (reason === 'InvalidImageName' || /invalid reference format|couldn't parse image/i.test(message)) return cause('imageName', params);
	if (/toomanyrequests|rate limit|429/i.test(message)) return cause('imageLimit', params);
	if (/no match for platform|no matching manifest/i.test(message)) return cause('imagePlatform', params);
	// Registries answer "denied" for what does not exist as well, and Docker Hub says so in one sentence.
	if (/repository does not exist or may require|pull access denied/i.test(message)) return cause('imageDenied', params);
	if (/not found|manifest unknown|does not exist|404/i.test(message)) return cause('imageNotFound', params);
	if (/unauthorized|denied|forbidden|authentication required|no basic auth|401|403/i.test(message)) return cause('imageDenied', params);
	if (/no such host|timeout|timed out|connection refused|network is unreachable|TLS handshake|dial tcp|x509/i.test(message)) return cause('imageUnreachable', params);
	return cause('imageFailed', params);
}

function configCause(pod: KubeObject, message: string): Cause {
	const namespace = pod.metadata.namespace as string;
	const key = /couldn't find key (\S+) in (ConfigMap|Secret) (?:\S+\/)?(\S+)/.exec(message);
	const link = (kind: string, name: string): ObjectRef[] => [{ type: kind === 'Secret' ? 'secrets' : 'configmaps', namespace, name }];
	if (key) return cause('configKey', { key: key[1], kind: key[2], name: key[3] }, { links: link(key[2], key[3]) });
	const gone = /(secret|configmap) "([^"]+)" not found/i.exec(message) ?? /(secret|configmap) "?([\w.-]+\/)?([\w.-]+)"? not found/i.exec(message);
	if (gone) return cause('configMissing', { kind: gone[1].toLowerCase() === 'secret' ? 'Secret' : 'ConfigMap', name: gone[3] ?? gone[2] });
	return cause('configFailed');
}

function startCause(container: Any, message: string): Cause {
	const file = /exec: "([^"]+)"/.exec(message)?.[1] ?? [...(container?.command ?? []), ...(container?.args ?? [])][0] ?? '';
	if (/executable file not found|no such file or directory/.test(message)) return cause('commandMissing', { command: file });
	if (/permission denied/.test(message)) return cause('commandDenied', { command: file });
	return cause('startFailed');
}

/** The last lines of a container: those of the run that crashed, or of this one. */
async function lastLines(session: KubeSession, pod: KubeObject, container: string, previous: boolean): Promise<string[]> {
	try {
		const response = await session.http.open(pathOfRef(session, refOf('pods', pod), 'log'), { query: { container, previous: previous || undefined, tailLines: LOG_LINES, limitBytes: 16_384 }, timeoutMs: 8000 });
		let text = '';
		for await (const chunk of response) text += String(chunk);
		return text
			.split('\n')
			.map(l => l.trimEnd())
			.filter(Boolean)
			.slice(-LOG_LINES);
	} catch {
		return [];
	}
}

/** How a container came to its end. */
async function crashCause(session: KubeSession, pod: KubeObject, spec: Any, ended: Any, previous: boolean, restarts: number, events: KubeEvent[]): Promise<Cause> {
	const message = String(ended.message ?? '');
	if (ended.reason === 'ContainerCannotRun' || ended.reason === 'StartError') return { ...startCause(spec, message), message };
	const log = await lastLines(session, pod, spec.name, previous);
	const with_ = (c: Cause): Cause => ({ ...c, log, message: c.message ?? message });
	if (ended.reason === 'OOMKilled') return with_(cause('outOfMemory', { limit: spec.resources?.limits?.memory ?? '–', restarts }));
	const probe = (kind: string): KubeEvent | undefined => events.find(e => e.reason === 'Unhealthy' && e.message.startsWith(kind));
	const killed = ended.exitCode === 137 || ended.exitCode === 143;
	// Killed from outside while a probe failed: that is why.
	const startup = probe('Startup probe failed');
	if (killed && startup) return with_(cause('startup', { restarts }, { message: startup.message }));
	const liveness = probe('Liveness probe failed');
	if (killed && liveness) return with_(cause('liveness', { restarts }, { message: liveness.message }));
	if (ended.exitCode === 127) return with_(cause('commandMissing', { command: [...(spec.command ?? []), ...(spec.args ?? [])][0] ?? '' }));
	if (ended.exitCode === 126) return with_(cause('commandDenied', { command: [...(spec.command ?? []), ...(spec.args ?? [])][0] ?? '' }));
	if (ended.exitCode === 0) return with_(cause('exited', { restarts }));
	return with_(cause('crash', { code: ended.exitCode ?? '?', restarts }));
}

// ---- a pod ----

async function podCause(session: KubeSession, pod: KubeObject): Promise<Cause | null> {
	const namespace = pod.metadata.namespace as string;
	const age = Date.now() - Date.parse(pod.metadata.creationTimestamp);
	const phase = pod.status?.phase as string;
	const statuses: Any[] = [...(pod.status?.initContainerStatuses ?? []), ...(pod.status?.containerStatuses ?? [])];
	const unwell = statuses.some(s => s.state?.waiting || (s.state?.terminated && s.state.terminated.exitCode !== 0));
	if (pod.metadata.deletionTimestamp) {
		const since = Date.now() - Date.parse(pod.metadata.deletionTimestamp);
		if (since < 60_000) return null;
		return cause('deleting', { finalizers: (pod.metadata.finalizers ?? []).join(', ') || '–', node: pod.spec?.nodeName ?? '–' }, { links: pod.spec?.nodeName ? [{ type: 'nodes', name: pod.spec.nodeName }] : [] });
	}
	if (phase === 'Succeeded' || (phase === 'Running' && isReady(pod) && !unwell)) return null;
	if (pod.status?.reason === 'Evicted') return cause('evicted', {}, { message: pod.status.message ?? '' });
	if (pod.status?.reason === 'NodeLost' || phase === 'Unknown') return cause('nodeLost', { node: pod.spec?.nodeName ?? '' }, { links: [{ type: 'nodes', name: pod.spec?.nodeName ?? '' }] });

	const events = await readEvents(session, namespace, `involvedObject.name=${pod.metadata.name},involvedObject.kind=Pod`)
		.then(list => list.filter(e => e.reason))
		.catch((): KubeEvent[] => []);
	const scheduled = condition(pod, 'PodScheduled');
	if (!pod.spec?.nodeName) {
		if (pod.spec?.schedulingGates?.length || scheduled?.reason === 'SchedulingGated') return cause('gated', { gates: (pod.spec?.schedulingGates ?? []).map((g: Any) => g.name).join(', ') }, { tone: 'wait' });
		const message = scheduled?.message ?? events.find(e => e.reason === 'FailedScheduling')?.message ?? '';
		if (!message) return cause('starting', {}, { tone: 'wait' });
		const why = await unscheduled(session, pod, message, events);
		return { ...why, message: why.message ?? message };
	}

	const specs = new Map(allContainers(pod.spec).map(c => [c.name as string, c]));
	const warning = (reason: string): KubeEvent | undefined => events.find(e => e.reason === reason);
	for (const status of statuses) {
		const spec = specs.get(status.name) ?? { name: status.name };
		const { waiting, terminated } = status.state ?? {};
		const in_ = (c: Cause): Cause => ({ container: status.name, ...c });
		if (waiting && !STARTING.includes(waiting.reason)) {
			const message = String(waiting.message ?? '');
			if (TOLD_BY_IMAGE.includes(waiting.reason)) {
				// "Back-off pulling image" hides the reason, which the event before it has.
				const told = events.find(e => e.reason === 'Failed' && /pull/i.test(e.message) && !/^Error: /.test(e.message) && e.message.includes(String(spec.image)))?.message;
				const full = /: \S/.test(message.replace(/^Back-off[^:]*(:\S+)?"?/, '')) || !told ? message : told;
				return in_({ ...imageCause(spec, `${full} ${told ?? ''}`, waiting.reason), message: full, links: secretsOf(pod) });
			}
			if (waiting.reason === 'CreateContainerConfigError') return in_({ ...configCause(pod, message), message });
			if (waiting.reason === 'CrashLoopBackOff' && status.lastState?.terminated) return in_(await crashCause(session, pod, spec, status.lastState.terminated, true, status.restartCount ?? 0, events));
			return in_({ ...startCause(spec, message), message });
		}
		if (terminated && terminated.exitCode !== 0) return in_(await crashCause(session, pod, spec, terminated, false, status.restartCount ?? 0, events));
	}

	// Nothing runs yet: what is on the way is in the events.
	if (phase === 'Pending') {
		const mount = warning('FailedMount') ?? warning('FailedAttachVolume');
		if (mount) {
			const why = /not found/.test(mount.message) ? configCause(pod, mount.message) : null;
			if (why && why.code !== 'configFailed') return { ...why, message: mount.message };
			return cause(/Multi-Attach|already (?:used|attached)/i.test(mount.message) ? 'volumeInUse' : 'mount', {}, { message: mount.message });
		}
		const sandbox = warning('FailedCreatePodSandBox');
		if (sandbox) return cause('sandbox', { node: pod.spec.nodeName }, { message: sandbox.message, links: [{ type: 'nodes', name: pod.spec.nodeName }] });
		return cause('starting', {}, { tone: 'wait', message: age > PATIENCE_MS ? (events[0]?.message ?? '') : '' });
	}
	if (phase === 'Failed') return cause('failed', {}, { message: pod.status?.message ?? pod.status?.reason ?? '' });

	// It runs, but is not ready.
	const late = statuses.find(s => !s.ready && s.state?.running) ?? {};
	const node = await session.http.json<KubeObject>(pathOfRef(session, { type: 'nodes', name: pod.spec.nodeName })).catch(() => null);
	if (node && condition(node, 'Ready')?.status !== 'True') return cause('nodeLost', { node: pod.spec.nodeName }, { links: [{ type: 'nodes', name: pod.spec.nodeName }] });
	const probe = events.find(e => e.reason === 'Unhealthy');
	if (probe) {
		const code = probe.message.startsWith('Startup') ? 'startup' : probe.message.startsWith('Liveness') ? 'liveness' : 'readiness';
		return cause(code, { restarts: late.restartCount ?? 0 }, { message: probe.message, container: late.name, log: late.name ? await lastLines(session, pod, late.name, false) : [] });
	}
	return cause('starting', {}, { tone: 'wait' });
}

const secretsOf = (pod: KubeObject): ObjectRef[] => (pod.spec?.imagePullSecrets ?? []).map((s: { name: string }) => ({ type: 'secrets', namespace: pod.metadata.namespace, name: s.name }));

// ---- something that makes pods ----

async function workloadCause(session: KubeSession, ref: ObjectRef, object: KubeObject): Promise<Cause | null> {
	const { spec, status } = object;
	const isJob = ref.type === 'jobs.batch';
	const daemon = ref.type === 'daemonsets.apps';
	if (isJob && condition(object, 'Complete')?.status === 'True') return null;
	if (isJob && spec?.suspend) return cause('paused', {}, { tone: 'off' });
	const wanted: number = daemon ? (status?.desiredNumberScheduled ?? 0) : isJob ? (spec?.parallelism ?? 1) : (spec?.replicas ?? 1);
	if (!wanted) return daemon || isJob ? null : cause('scaledToZero', {}, { tone: 'off' });
	const ready: number = daemon ? (status?.numberReady ?? 0) : (status?.readyReplicas ?? 0);
	// While a rollout hangs, the old pods may all still be there.
	const stuck = condition(object, 'Progressing')?.reason === 'ProgressDeadlineExceeded' || (ref.type === 'deployments.apps' && (status?.updatedReplicas ?? 0) + (status?.unavailableReplicas ?? 0) > wanted) || (status?.unavailableReplicas ?? 0) > 0;
	if (!isJob && ready >= wanted && !stuck) return null;

	const labelSelector = selectorOf(object);
	const pods = labelSelector ? await readAll(session, `/api/v1/namespaces/${encodeURIComponent(ref.namespace ?? '')}/pods`, { labelSelector }) : [];
	const failing = pods.filter(p => !p.metadata.deletionTimestamp && p.status?.phase !== 'Succeeded' && !isReady(p));
	// The newest say what is wrong with the version that should run.
	failing.sort((a, b) => String(b.metadata.creationTimestamp).localeCompare(String(a.metadata.creationTimestamp)));
	const counted = { failing: Math.max(failing.length, isJob ? 0 : wanted - ready), total: isJob ? pods.length : wanted };
	let waiting: Cause | null = null;
	for (const pod of failing.slice(0, 5)) {
		const why = await podCause(session, pod);
		if (!why) continue;
		const named = { ...why, pod: refOf('pods', pod), pods: counted };
		if (why.tone !== 'wait') return named;
		waiting ??= named;
	}
	// No pod at all: whoever was to make them says why.
	if (pods.length < wanted || !failing.length) {
		const makers: ObjectRef[] =
			ref.type === 'deployments.apps'
				? ((await readKind(session, 'replicasets.apps', ref.namespace)) ?? []).filter(r => r.metadata.ownerReferences?.some((o: Any) => o.uid === object.metadata.uid) && r.spec?.replicas).map(r => refOf('replicasets.apps', r))
				: [ref];
		for (const maker of makers) {
			const failed = (await readEvents(session, ref.namespace, `involvedObject.name=${maker.name},involvedObject.kind=${typeOf(session, maker.type).kind}`).catch((): KubeEvent[] => [])).find(e => e.reason === 'FailedCreate');
			if (!failed) continue;
			const { message } = failed;
			const account = /serviceaccount "([^"]+)" not found/.exec(message)?.[1];
			if (account) return cause('accountMissing', { name: account }, { message, pods: counted });
			const quota = /exceeded quota: ([^,]+)/.exec(message)?.[1];
			if (quota) return cause('quota', { name: quota }, { message, pods: counted, links: [{ type: 'resourcequotas', namespace: ref.namespace, name: quota }] });
			return cause('refused', {}, { message, pods: counted });
		}
	}
	if (waiting) return waiting;
	const over = isJob && condition(object, 'Failed');
	if (over && over.status === 'True') return cause('jobFailed', { reason: over.reason ?? '' }, { message: over.message ?? '' });
	if (spec?.paused && ready < wanted) return cause('paused', {}, { tone: 'off' });
	return null;
}

const MAKERS = ['deployments.apps', 'statefulsets.apps', 'daemonsets.apps', 'replicasets.apps', 'jobs.batch'];

/** The cause in one word with its numbers; null when nothing is wrong, or the kind has no pods. */
export async function diagnose(id: string, ref: ObjectRef): Promise<Diagnosis | null> {
	const session = sessionOf(id);
	const own = ref.type === 'pods' || MAKERS.includes(ref.type);
	if (!own && ref.type !== 'persistentvolumeclaims') return null;
	let found: Cause | null;
	if (ref.type === 'persistentvolumeclaims') found = await claimCause(session, ref);
	else {
		const object = await session.http.json<KubeObject>(pathOfRef(session, ref));
		found = ref.type === 'pods' ? await podCause(session, object) : await workloadCause(session, ref, object);
	}
	if (!found) return null;
	const links = (found.links ?? []).filter(l => l.name && !(l.type === ref.type && l.name === ref.name));
	return { params: {}, tone: 'bad', message: '', log: [], ...found, links };
}
