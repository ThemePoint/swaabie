import { ACCESS_VERBS, type AccessReport, type AccessVerb, type GuardedAction, type Permissions } from '../../shared/insights';
import { SYNCED } from '../../shared/gitops';
import { SCALED_JOB, SCALED_OBJECT } from '../../shared/keda';
import { includes, RESTARTABLE, SCALABLE, VERSIONED } from '../../shared/k8s';
import { pooled } from '../clusters/cloudTools';
import { sessionOf, type KubeSession } from './sessions';

/** Asks the cluster what the signed-in user may do. It knows best: roles, cloud permissions and webhooks all count. */

interface Question {
	verb: string;
	group?: string;
	resource: string;
	sub?: string;
}
const KEEP_MS = 5 * 60_000;
const answers = new WeakMap<KubeSession, Map<string, { at: number; answer: Promise<boolean | null> }>>();

/** Null: the cluster did not say. */
function may(session: KubeSession, namespace: string, q: Question): Promise<boolean | null> {
	const known = answers.get(session) ?? new Map();
	answers.set(session, known);
	const key = [namespace, q.verb, q.group ?? '', q.resource, q.sub ?? ''].join('|');
	const hit = known.get(key);
	if (hit && Date.now() - hit.at < KEEP_MS) return hit.answer;
	const answer = session.http
		.json<{ status?: { allowed?: boolean } }>('/apis/authorization.k8s.io/v1/selfsubjectaccessreviews', {
			method: 'POST',
			body: {
				apiVersion: 'authorization.k8s.io/v1',
				kind: 'SelfSubjectAccessReview',
				spec: { resourceAttributes: { verb: q.verb, group: q.group ?? '', resource: q.resource, ...(q.sub ? { subresource: q.sub } : {}), ...(namespace ? { namespace } : {}) } },
			},
			timeoutMs: 10_000,
		})
		.then(r => r.status?.allowed ?? null)
		.catch((): null => {
			known.delete(key);
			return null;
		});
	known.set(key, { at: Date.now(), answer });
	return answer;
}

const split = (key: string): { resource: string; group: string } => {
	const dot = key.indexOf('.');
	return dot < 0 ? { resource: key, group: '' } : { resource: key.slice(0, dot), group: key.slice(dot + 1) };
};
const PODS = { resource: 'pods' };
const exec = (verb: string, sub: string): Question => ({ ...PODS, verb, sub });

/** Each entry is a way to do it; one that is allowed is enough. Shells and forwards ask with either verb, depending on the cluster's version. */
function ways(type: string): Partial<Record<GuardedAction, Question[][]>> {
	const own = split(type);
	const patch: Question = { ...own, verb: 'patch' };
	const hasPods = type === 'pods' || type === 'services' || includes(VERSIONED, type) || includes(SCALABLE, type) || type === 'jobs.batch';
	return {
		...(hasPods ? { logs: [[exec('get', 'log')]], forward: [[exec('create', 'portforward')], [exec('get', 'portforward')]] } : {}),
		...(type === 'pods' ? { shell: [[exec('create', 'exec')], [exec('get', 'exec')]] } : {}),
		...(includes(SCALABLE, type) ? { scale: [[{ ...patch, sub: 'scale' }]] } : {}),
		...(includes(RESTARTABLE, type) ? { restart: [[type === 'pods' ? { ...PODS, verb: 'delete' } : patch]] } : {}),
		...(includes(VERSIONED, type) ? { rollback: [[patch]] } : {}),
		...(type === 'cronjobs.batch' ? { trigger: [[{ verb: 'create', group: 'batch', resource: 'jobs' }]], suspend: [[patch]] } : {}),
		...(type === SCALED_OBJECT || type === SCALED_JOB ? { pause: [[patch]] } : {}),
		...(SYNCED.includes(type) ? { sync: [[patch]] } : {}),
		...(type === 'pods'
			? {
					debug: [
						[exec('patch', 'ephemeralcontainers'), exec('create', 'exec')],
						[exec('patch', 'ephemeralcontainers'), exec('get', 'exec')],
					],
				}
			: {}),
		...(type === 'nodes' ? { cordon: [[patch]], drain: [[patch, exec('create', 'eviction')]] } : {}),
		delete: [[{ ...own, verb: 'delete' }]],
		save: [[{ ...own, verb: 'update' }]],
	};
}

export async function permissions(id: string, type: string, namespace: string): Promise<Permissions> {
	const session = sessionOf(id);
	const result: Permissions = {};
	await Promise.all(
		(Object.entries(ways(type)) as [GuardedAction, Question[][]][]).map(async ([action, options]) => {
			const verdicts = await Promise.all(options.map(async all => Promise.all(all.map(q => may(session, namespace, q)))));
			if (verdicts.some(v => v.every(x => x === true))) result[action] = true;
			// Without a clear no the action stays open; the cluster decides when it is used.
			else if (verdicts.every(v => v.some(x => x === false))) result[action] = false;
		}),
	);
	return result;
}

const VERBS: Record<AccessVerb, string> = { read: 'list', create: 'create', change: 'patch', delete: 'delete' };
const RBAC = 'rbac.authorization.k8s.io';
const SHOWN = [
	'pods',
	'deployments.apps',
	'statefulsets.apps',
	'daemonsets.apps',
	'jobs.batch',
	'cronjobs.batch',
	'horizontalpodautoscalers.autoscaling',
	'services',
	'ingresses.networking.k8s.io',
	'networkpolicies.networking.k8s.io',
	'configmaps',
	'secrets',
	'persistentvolumeclaims',
	'serviceaccounts',
	`roles.${RBAC}`,
	`rolebindings.${RBAC}`,
	'events',
	'nodes',
	'namespaces',
	'persistentvolumes',
	'storageclasses.storage.k8s.io',
	`clusterroles.${RBAC}`,
	`clusterrolebindings.${RBAC}`,
	'customresourcedefinitions.apiextensions.k8s.io',
];

export async function access(id: string, namespace: string): Promise<AccessReport> {
	const session = sessionOf(id);
	const [user, admin] = await Promise.all([
		session.http
			.json<{ status?: { userInfo?: { username?: string; groups?: string[] } } }>('/apis/authentication.k8s.io/v1/selfsubjectreviews', {
				method: 'POST',
				body: { apiVersion: 'authentication.k8s.io/v1', kind: 'SelfSubjectReview' },
				timeoutMs: 10_000,
			})
			.then(r => (r.status?.userInfo?.username ? { name: r.status.userInfo.username, groups: r.status.userInfo.groups ?? [] } : null))
			// Before Kubernetes 1.28.
			.catch(() => null),
		may(session, namespace, { verb: '*', group: '*', resource: '*' }),
	]);
	const types = SHOWN.flatMap(key => session.types.get(key) ?? []);
	const cells = types.flatMap(type => ACCESS_VERBS.map(verb => ({ type, verb })));
	const ask = async ({ type, verb }: (typeof cells)[number]): Promise<boolean | null> => (admin ? true : may(session, type.namespaced ? namespace : '', { verb: VERBS[verb], group: type.group, resource: type.plural }));
	const verdicts = await pooled(cells, 10, ask);
	const extras: [AccessReport['extras'][number]['id'], Question[]][] = [
		['logs', [exec('get', 'log')]],
		['shell', [exec('create', 'exec'), exec('get', 'exec')]],
		['forward', [exec('create', 'portforward'), exec('get', 'portforward')]],
		['evict', [exec('create', 'eviction')]],
	];
	return {
		user,
		admin: admin === true,
		rows: types.map((type, i) => ({
			type: type.key,
			group: type.group,
			verbs: Object.fromEntries(
				ACCESS_VERBS.map((verb, j) => {
					const r = verdicts[i * ACCESS_VERBS.length + j];
					return [verb, r.status === 'fulfilled' ? r.value : null];
				}),
			) as Record<AccessVerb, boolean | null>,
		})),
		extras: await Promise.all(
			extras.map(async ([key, options]) => {
				const said = admin ? [true] : await Promise.all(options.map(q => may(session, namespace, q)));
				return { id: key, allowed: said.includes(true) ? true : said.every(x => x === false) ? false : null };
			}),
		),
	};
}
