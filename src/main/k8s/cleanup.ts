import { isSystemNamespace } from '../../shared/findings';
import type { CleanupReport, Leftover, LeftoverType } from '../../shared/care';
import type { KubeObject } from '../../shared/k8s';
import { managerOf } from '../../shared/managers';
import { pooled } from '../clusters/cloudTools';
import { MAX_ITEMS } from './overview';
import { podSpecOf, readKind, readMeta, refOf, usesOf, type Any } from './read';
import { sessionOf } from './sessions';

/**
 * What nobody seems to need any more. Being wrong here costs someone their data, so everything that could be
 * a mention counts as a use, and where something could not be read nothing is offered at all.
 */

const DAY = 24 * 3_600_000;
const WORKLOADS = ['deployments.apps', 'statefulsets.apps', 'daemonsets.apps', 'replicasets.apps', 'cronjobs.batch', 'jobs.batch', 'pods'];
const MENTIONS = ['ingresses.networking.k8s.io', 'services', 'serviceaccounts', 'storageclasses.storage.k8s.io', 'persistentvolumes'];
const ROLES = ['roles.rbac.authorization.k8s.io', 'clusterroles.rbac.authorization.k8s.io'];
/** Custom resources that only report about others, and may be many. */
const REPORTS = /(^|\.)(metrics\.k8s\.io|cilium\.io|projectcalico\.org|wgpolicyk8s\.io|reports\.kyverno\.io|aquasecurity\.github\.io|custom\.metrics\.k8s\.io|external\.metrics\.k8s\.io)$/;
/** Made and read by the cluster or a program, without anything naming them. */
const SECRET_TYPES = /^(kubernetes\.io\/service-account-token|helm\.sh\/release\.v1|bootstrap\.kubernetes\.io\/token)$/;
const KNOWN_LABELS = /^(argocd\.argoproj\.io\/secret-type|grafana_(dashboard|datasource|alert|folder)|sealedsecrets\.bitnami\.com\/.*)$/;
const KNOWN_NAMES = /^(kube-root-ca\.crt|istio-ca-root-cert|openshift-service-ca\.crt)$|(^|[-.])(leader|lock|election)([-.]|$)/;

/** Every word in an object that could be the name of another one. */
export function wordsIn(value: unknown, into: Set<string>, depth: number = 0): void {
	if (typeof value === 'string') {
		for (const word of value.toLowerCase().split(/[^a-z0-9.-]+/)) if (word && word.length <= 253) into.add(word.replace(/^[.-]+|[.-]+$/g, ''));
	} else if (value && typeof value === 'object' && depth < 40) for (const x of Object.values(value)) wordsIn(x, into, depth + 1);
}

export async function cleanup(id: string): Promise<CleanupReport> {
	const session = sessionOf(id);
	const failures: string[] = [];
	const items: Leftover[] = [];
	const skipped = new Set<LeftoverType>();
	const custom = [...session.types.values()].filter(t => t.custom && t.verbs.includes('list') && !REPORTS.test(t.group)).map(t => t.key);
	const keys = [...new Set([...WORKLOADS, ...MENTIONS, ...ROLES, ...custom])];
	const [lists, claims, configmaps, secrets] = await Promise.all([
		pooled(keys, 6, async key => {
			const list = await readKind(session, key, undefined, failures);
			if (!list) throw new Error('not readable');
			// Cut off: what comes after may use something.
			if (list.length >= MAX_ITEMS) {
				failures.push(`${key}: more than ${MAX_ITEMS}`);
				throw new Error('too many');
			}
			return list;
		}),
		readKind(session, 'persistentvolumeclaims', undefined, failures),
		// Without their values.
		...['configmaps', 'secrets'].map(key =>
			readMeta(session, key, undefined, key === 'secrets' ? { fieldSelector: 'type!=helm.sh/release.v1,type!=kubernetes.io/service-account-token,type!=bootstrap.kubernetes.io/token' } : {}).catch((err: Error) => {
				failures.push(`${key}: ${err.message}`);
				return null;
			}),
		),
	]);
	const of = (key: string): KubeObject[] | null => {
		const result = lists[keys.indexOf(key)];
		return result.status === 'fulfilled' ? result.value : null;
	};
	const complete = lists.every(l => l.status === 'fulfilled');

	// ---- who names what ----
	const named = new Map<string, Set<string>>();
	const wordsOf = (namespace: string): Set<string> => named.get(namespace) ?? named.set(namespace, new Set()).get(namespace)!;
	const EVERYWHERE = '';
	for (const key of keys)
		for (const o of of(key) ?? []) {
			const { metadata, ...rest } = o;
			// A volume names its own claim, often in its path too; only the secrets it is mounted with say something.
			if (key === 'persistentvolumes') rest.spec = Object.values((rest.spec ?? {}) as Any).flatMap((x: Any) => (x && typeof x === 'object' ? Object.entries(x).flatMap(([k, v]) => (/secret/i.test(k) ? [v] : [])) : []));
			const words = wordsOf(metadata.namespace ?? EVERYWHERE);
			wordsIn(rest, words);
			wordsIn(metadata.annotations, words);
			// A reference into another namespace names both.
			if (session.types.get(key)?.custom) wordsIn(rest, wordsOf(EVERYWHERE));
		}
	const mentioned = (o: KubeObject): boolean => wordsOf(o.metadata.namespace).has(o.metadata.name) || wordsOf(EVERYWHERE).has(o.metadata.name);

	const old = (date: string | null | undefined, ms: number = DAY): boolean => !!date && Date.now() - Date.parse(date) > ms;
	const add = (type: LeftoverType, o: KubeObject, detail: string, extra: Partial<Leftover> = {}): void => {
		const manager = managerOf(o.metadata);
		items.push({ ref: refOf(type, o), detail, createdAt: o.metadata.creationTimestamp ?? null, ...(manager ? { manager } : {}), ...extra });
	};
	const mine = (o: KubeObject): boolean => !o.metadata.ownerReferences?.length && !o.metadata.deletionTimestamp && !isSystemNamespace(o.metadata.namespace);

	// ---- ConfigMaps and Secrets ----
	for (const [type, list] of [
		['configmaps', configmaps],
		['secrets', secrets],
	] as const) {
		if (!list) continue;
		if (!complete) {
			skipped.add(type);
			continue;
		}
		for (const o of list) {
			const { name, labels = {}, annotations = {}, creationTimestamp } = o.metadata;
			if (
				!mine(o) ||
				!old(creationTimestamp) ||
				KNOWN_NAMES.test(name) ||
				Object.keys(labels).some(k => KNOWN_LABELS.test(k)) ||
				labels['app.kubernetes.io/part-of'] === 'argocd' ||
				annotations['control-plane.alpha.kubernetes.io/leader'] ||
				SECRET_TYPES.test(o.type ?? '')
			)
				continue;
			if (!mentioned(o)) add(type, o, '');
		}
	}

	// ---- volumes ----
	const volumes = of('persistentvolumes');
	const volumeOf = new Map((volumes ?? []).map(v => [v.metadata.name, v]));
	const workloads = WORKLOADS.map(of);
	if (claims && (!complete || workloads.some(w => !w))) skipped.add('persistentvolumeclaims');
	else if (claims) {
		const used = new Set<string>();
		for (const list of workloads) for (const o of list ?? []) for (const u of usesOf(podSpecOf(o))) if (u.type === 'persistentvolumeclaims') used.add(`${o.metadata.namespace}/${u.name}`);
		// A set scaled down, or a pod with its own volume, comes back to them.
		const kept = (of('statefulsets.apps') ?? []).flatMap(s => ((s.spec?.volumeClaimTemplates ?? []) as Any[]).map(t => `${s.metadata.namespace}/${t.metadata.name}-${s.metadata.name}-`));
		for (const claim of claims) {
			const key = `${claim.metadata.namespace}/${claim.metadata.name}`;
			if (!mine(claim) || !old(claim.metadata.creationTimestamp) || used.has(key) || mentioned(claim) || kept.some(k => key.startsWith(k) && /^\d+$/.test(key.slice(k.length)))) continue;
			const policy = volumeOf.get(claim.spec?.volumeName)?.spec?.persistentVolumeReclaimPolicy;
			add('persistentvolumeclaims', claim, claim.status?.capacity?.storage ?? claim.status?.phase ?? '', claim.spec?.volumeName ? { losesData: policy !== 'Retain' } : {});
		}
	}
	// Released with `Retain`: the object goes, the disk in the cloud stays.
	for (const v of volumes ?? [])
		if (['Released', 'Failed'].includes(v.status?.phase) && !v.metadata.deletionTimestamp)
			add('persistentvolumes', v, [v.spec?.capacity?.storage, v.status.phase].filter(Boolean).join(' · '), { losesData: v.spec?.persistentVolumeReclaimPolicy === 'Delete' });

	// ---- what has ended ----
	for (const job of of('jobs.batch') ?? []) {
		const end = (job.status?.conditions ?? []).find((c: Any) => (c.type === 'Complete' || c.type === 'Failed') && c.status === 'True');
		// A CronJob clears up after itself, and so does a job with a time to live.
		if (end && mine(job) && job.spec?.ttlSecondsAfterFinished === undefined && old(end.lastTransitionTime)) add('jobs.batch', job, end.type === 'Complete' ? 'Complete' : 'Failed');
	}
	for (const pod of of('pods') ?? []) {
		if (!['Succeeded', 'Failed'].includes(pod.status?.phase) || pod.metadata.deletionTimestamp || isSystemNamespace(pod.metadata.namespace)) continue;
		// Pods of a job hold its logs and go with it; those a workload lost (evicted, node gone) stay behind for good.
		const owner = (pod.metadata.ownerReferences ?? []).find((r: Any) => r.controller)?.kind;
		if (owner && owner !== 'ReplicaSet') continue;
		const ended = [...(pod.status.containerStatuses ?? [])].map((c: Any) => c.state?.terminated?.finishedAt).find(Boolean) ?? pod.metadata.creationTimestamp;
		if (old(ended)) add('pods', pod, pod.status.reason ?? pod.status.phase);
	}
	return { items, failures, skipped: [...skipped] };
}
