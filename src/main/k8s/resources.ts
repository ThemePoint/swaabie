import { parseAllDocuments, stringify } from 'yaml';
import {
	includes,
	parseQuantity,
	REPLICAS_BEFORE,
	type ExportResult,
	RESTARTABLE,
	SCALABLE,
	selectorOf,
	VERSIONED,
	type ApplyResult,
	type Cell,
	type KubeEvent,
	type KubeObject,
	type ListRequest,
	type ObjectRef,
	type ObjectResult,
	type ResourceAction,
	type ResourceTable,
	type ResourceType,
	type TableColumn,
	type TableRow,
	type Usage,
} from '../../shared/k8s';
import { HPA, targetsOf, VPA } from '../../shared/autoscaling';
import { PAUSED, PAUSED_REPLICAS, SCALED_JOB, SCALED_OBJECT } from '../../shared/keda';
import { SYNCED } from '../../shared/gitops';
import { managerOf, type Manager } from '../../shared/managers';
import { nodeInfo } from '../../shared/providers';
import { pooled } from '../clusters/cloudTools';
import { connectionLog } from '../logger';
import { explain } from './http';
import { readAll } from './overview';
import { addVerticalColumns } from './autoscaling';
import { sync } from './gitops';
import { managersOf } from './owners';
import { rollbackPatch } from './revisions';
import { sessionOf, typeOf, writableSession, type KubeSession } from './sessions';
import { volumeFills } from './stats';

const TABLE = 'application/json;as=Table;v=v1;g=meta.k8s.io,application/json';
const PAGE = 500;
/** Rows read at most; more than anyone scrolls through. */
const MAX_ROWS = 5000;

/** The URL path of a type, or of one object of it. Every part is encoded, so names can not leave their place. */
export function pathOf(type: ResourceType, namespace?: string, name?: string, sub?: string): string {
	const parts = [type.group ? `/apis/${encodeURIComponent(type.group)}` : '/api', encodeURIComponent(type.version)];
	if (type.namespaced && namespace) parts.push('namespaces', encodeURIComponent(namespace));
	parts.push(type.plural);
	if (name !== undefined) parts.push(encodeURIComponent(name));
	if (sub) parts.push(sub);
	return parts.join('/');
}

export function pathOfRef(session: KubeSession, ref: ObjectRef, sub?: string): string {
	const type = typeOf(session, ref.type);
	if (!ref.name || (type.namespaced && !ref.namespace)) throw new Error('The object needs a name and a namespace');
	return pathOf(type, ref.namespace, ref.name, sub);
}

interface RawTable {
	kind?: string;
	metadata?: { continue?: string };
	columnDefinitions?: { name: string; type: string; description?: string; priority: number }[];
	rows?: { cells: Cell[]; object?: { metadata?: Record<string, string> } }[];
	items?: KubeObject[];
}

interface RawMetrics {
	items: { metadata: { name: string; namespace?: string }; usage?: Record<string, string>; containers?: { usage: Record<string, string> }[] }[];
}

/** What pods or nodes use right now, by `namespace/name`; null without a metrics server. */
export async function usageOf(session: KubeSession, kind: 'pods' | 'nodes', namespace?: string): Promise<Map<string, Usage> | null> {
	try {
		const scope = namespace && kind === 'pods' ? `/namespaces/${encodeURIComponent(namespace)}` : '';
		const list = await session.http.json<RawMetrics>(`/apis/metrics.k8s.io/v1beta1${scope}/${kind}`, { timeoutMs: 8000 });
		return new Map(
			list.items.map(item => {
				const usages = item.usage ? [item.usage] : (item.containers ?? []).map(c => c.usage);
				const sum = (key: string): number => usages.reduce((n, u) => n + parseQuantity(u[key]), 0);
				return [`${item.metadata.namespace ?? ''}/${item.metadata.name}`, { cpu: sum('cpu'), memory: sum('memory') }];
			}),
		);
	} catch {
		return null;
	}
}

/** A list does not wait for slow nodes: what comes later is there the next time. Null: not allowed, or not yet. */
const soon = <T>(run: Promise<T>): Promise<T | null> => Promise.race([run.catch(() => null), new Promise<null>(resolve => setTimeout(() => resolve(null), 2500))]);

/** A list as the API server prints it for kubectl, so every kind comes with its own columns. */
export async function list(id: string, request: ListRequest): Promise<ResourceTable> {
	const session = sessionOf(id);
	const type = typeOf(session, request.type);
	const usage = request.type === 'pods' || request.type === 'nodes' ? usageOf(session, request.type, request.namespace) : Promise.resolve(null);
	const fills = request.type === 'persistentvolumeclaims' || request.type === 'persistentvolumes' ? soon(volumeFills(session)) : null;
	// The printed column leaves out which metric it is, and cuts off after two.
	const scalers = request.type === HPA || request.type === VPA ? soon(readAll(session, pathOf(type, request.namespace))) : null;
	let columns: TableColumn[] = [];
	const rows: TableRow[] = [];
	const labels: (Record<string, string> | undefined)[] = [];
	const metadata: object[] = [];
	let next: string | undefined;
	do {
		const page = await session.http.json<RawTable>(pathOf(type, request.namespace), {
			accept: TABLE,
			query: { limit: PAGE, continue: next, labelSelector: request.labelSelector || undefined, fieldSelector: request.fieldSelector || undefined },
		});
		if (page.kind === 'Table') {
			// Later pages may leave the definitions out.
			if (page.columnDefinitions?.length) columns = page.columnDefinitions.map(c => ({ name: c.name, type: c.type, description: c.description, priority: c.priority }));
			for (const row of page.rows ?? []) {
				rows.push(toRow(row.object?.metadata ?? {}, row.cells));
				metadata.push(row.object?.metadata ?? {});
				labels.push(row.object?.metadata?.labels as unknown as Record<string, string> | undefined);
			}
		} else {
			// Aggregated APIs that do not know tables.
			columns = [
				{ name: 'Name', type: 'string', priority: 0 },
				{ name: 'Age', type: 'string', priority: 0 },
			];
			for (const item of page.items ?? []) {
				rows.push(toRow(item.metadata, [item.metadata.name, '']));
				metadata.push(item.metadata);
			}
		}
		next = page.metadata?.continue || undefined;
	} while (next && rows.length < MAX_ROWS);
	if (request.type === 'nodes') addNodeColumns(columns, rows, labels);
	(await soon(managersOf(session, metadata, request.namespace)))?.forEach((manager, i) => {
		if (manager) rows[i].manager = manager;
	});
	const used = await usage;
	if (used) for (const row of rows) row.usage = used.get(`${row.namespace ?? ''}/${row.name}`);
	const filled = await fills;
	if (filled) {
		const byClaim = new Map(filled.map(v => [`${v.namespace}/${v.claim}`, { used: v.used, capacity: v.capacity }]));
		const claim = columns.findIndex(c => c.name === 'Claim');
		for (const row of rows) row.fill = byClaim.get(request.type === 'persistentvolumes' ? String(row.cells[claim]) : `${row.namespace}/${row.name}`);
	}
	const autoscalers = (await scalers) ?? [];
	if (request.type === VPA) addVerticalColumns(columns, rows, autoscalers);
	const scaled = new Map(autoscalers.map(h => [h.metadata.uid as string, targetsOf(h)]));
	for (const row of rows) if (scaled.get(row.uid)?.length) row.targets = scaled.get(row.uid);
	return { columns, rows, truncated: !!next, hasUsage: !!used, hasFill: !!filled };
}

/** Where the cloud runs a node and on what: kubectl only shows that with extra labels. */
function addNodeColumns(columns: TableColumn[], rows: TableRow[], labels: (Record<string, string> | undefined)[]): void {
	const infos = labels.map(l => nodeInfo(l));
	// In a cloud no node has a role; the room is better used for the rest.
	const roles = columns.find(c => c.name === 'Roles');
	if (roles && rows.every(row => row.cells[columns.indexOf(roles)] === '<none>')) roles.priority = 1;
	const add = (name: string, value: (i: number) => string | undefined): void => {
		if (!infos.some((_, i) => value(i))) return;
		columns.push({ name, type: 'string', priority: 0 });
		rows.forEach((row, i) => row.cells.push(value(i) ?? ''));
	};
	add('Pool', i => infos[i].pool);
	add('Machine', i => [infos[i].machine, infos[i].spot && 'Spot'].filter(Boolean).join(' · '));
	add('Zone', i => infos[i].zone);
}

/** Different for every copy, so nobody would look for them. */
const OWN_LABELS = /^(pod-template-hash|controller-revision-hash|pod-template-generation|(batch\.kubernetes\.io\/)?(controller-uid|job-name)|statefulset\.kubernetes\.io\/pod-name|kubernetes\.io\/hostname)$/;
const toRow = (meta: Record<string, unknown>, cells: Cell[], manager: Manager | null = managerOf(meta)): TableRow => ({
	uid: String(meta.uid ?? `${meta.namespace ?? ''}/${meta.name}`),
	name: String(meta.name ?? cells[0] ?? ''),
	...(meta.namespace ? { namespace: String(meta.namespace) } : {}),
	createdAt: meta.creationTimestamp ? String(meta.creationTimestamp) : null,
	deleting: !!meta.deletionTimestamp,
	cells,
	...(manager ? { manager } : {}),
	...(meta.labels ? { labels: Object.fromEntries(Object.entries(meta.labels as Record<string, string>).filter(([k]) => !OWN_LABELS.test(k))) } : {}),
});

/** YAML as people edit it: without the managed fields. Strings that YAML 1.1 would read as something else are quoted. */
function toYaml(object: KubeObject): string {
	const metadata = { ...object.metadata };
	delete metadata.managedFields;
	return stringify({ ...object, metadata }, { lineWidth: 0, version: '1.1', aliasDuplicateObjects: false });
}

/** What the cluster adds on its own; without it the YAML can be applied again, here or elsewhere. */
function portable(object: KubeObject): KubeObject {
	const copy = structuredClone(object);
	delete copy.status;
	const { metadata, spec } = copy;
	for (const key of ['managedFields', 'uid', 'resourceVersion', 'generation', 'creationTimestamp', 'deletionTimestamp', 'deletionGracePeriodSeconds', 'selfLink', 'ownerReferences']) delete metadata[key];
	for (const key of Object.keys(metadata.annotations ?? {})) if (/^(kubectl\.kubernetes\.io\/last-applied-configuration|deployment\.kubernetes\.io\/.*|pv\.kubernetes\.io\/.*)$/.test(key)) delete metadata.annotations![key];
	if (metadata.annotations && !Object.keys(metadata.annotations).length) delete metadata.annotations;
	if (copy.kind === 'Service' && spec?.clusterIP !== 'None') for (const key of ['clusterIP', 'clusterIPs']) delete spec?.[key];
	if (copy.kind === 'PersistentVolumeClaim') delete spec?.volumeName;
	if (copy.kind === 'Pod' && spec) {
		delete spec.nodeName;
		// The token volume every pod is given.
		const given = (x: { name: string }): boolean => !x.name.startsWith('kube-api-access-');
		if (spec.volumes) spec.volumes = spec.volumes.filter(given);
		for (const c of [...(spec.containers ?? []), ...(spec.initContainers ?? [])]) if (c.volumeMounts) c.volumeMounts = c.volumeMounts.filter(given);
	}
	if (copy.kind === 'Job' && spec && !spec.manualSelector) {
		delete spec.selector;
		for (const labels of [metadata.labels, spec.template?.metadata?.labels]) for (const key of ['controller-uid', 'batch.kubernetes.io/controller-uid', 'job-name', 'batch.kubernetes.io/job-name']) delete labels?.[key];
	}
	return copy;
}

/** Several objects as one YAML file. What cannot be read is named and left out. */
export async function exportYaml(id: string, refs: ObjectRef[]): Promise<ExportResult> {
	const session = sessionOf(id);
	const results = await pooled(refs, 5, async ref => toYaml(portable(await session.http.json<KubeObject>(pathOfRef(session, ref)))));
	return {
		yaml: results.flatMap(r => (r.status === 'fulfilled' ? [r.value] : [])).join('---\n'),
		failed: results.flatMap((r, i) => (r.status === 'rejected' ? [{ ref: refs[i], message: (r.reason as Error).message }] : [])),
	};
}

export async function get(id: string, ref: ObjectRef): Promise<ObjectResult> {
	const session = sessionOf(id);
	const object = await session.http.json<KubeObject>(pathOfRef(session, ref));
	const [manager] = (await soon(managersOf(session, [object.metadata], ref.namespace))) ?? [managerOf(object.metadata)];
	return { object, yaml: toYaml(object), manager };
}

interface RawEvent {
	metadata: { uid: string; namespace?: string; creationTimestamp?: string };
	type?: string;
	reason?: string;
	message?: string;
	count?: number;
	series?: { count?: number; lastObservedTime?: string };
	lastTimestamp?: string | null;
	eventTime?: string | null;
	reportingComponent?: string;
	source?: { component?: string };
	involvedObject?: { kind: string; namespace?: string; name: string };
}
export const toEvent = (e: RawEvent): KubeEvent => ({
	uid: e.metadata.uid,
	type: e.type ?? 'Normal',
	reason: e.reason ?? '',
	message: e.message ?? '',
	count: e.series?.count ?? e.count ?? 1,
	lastSeen: e.series?.lastObservedTime ?? e.lastTimestamp ?? e.eventTime ?? e.metadata.creationTimestamp ?? null,
	source: e.reportingComponent || e.source?.component || '',
	...(e.involvedObject?.name ? { object: { kind: e.involvedObject.kind, namespace: e.involvedObject.namespace, name: e.involvedObject.name } } : {}),
});

export async function readEvents(session: KubeSession, namespace: string | undefined, fieldSelector: string): Promise<KubeEvent[]> {
	const scope = namespace ? `/namespaces/${encodeURIComponent(namespace)}` : '';
	const found = await session.http.json<{ items: RawEvent[] }>(`/api/v1${scope}/events`, { query: { fieldSelector, limit: 500 } });
	return found.items.map(toEvent).sort((a, b) => (b.lastSeen ?? '').localeCompare(a.lastSeen ?? ''));
}

/** Events about one object, newest first. */
export function events(id: string, ref: ObjectRef): Promise<KubeEvent[]> {
	const session = sessionOf(id);
	const { kind } = typeOf(session, ref.type);
	return readEvents(session, ref.namespace, `involvedObject.name=${ref.name},involvedObject.kind=${kind}`);
}

// ---- changes ----

const describe = (ref: ObjectRef): string => `${ref.type}/${ref.name}${ref.namespace ? ` in ${ref.namespace}` : ''}`;

function parseDocuments(yaml: string): KubeObject[] {
	const objects: KubeObject[] = [];
	for (const doc of parseAllDocuments(yaml)) {
		if (doc.errors?.length) throw new Error(doc.errors[0].message);
		const value = doc.toJS() as KubeObject | null;
		if (value === null || value === undefined) continue;
		if (typeof value !== 'object' || Array.isArray(value)) throw new Error('Each YAML document must be a Kubernetes object');
		if (value.kind === 'List' && Array.isArray(value.items)) objects.push(...(value.items as KubeObject[]));
		else objects.push(value);
	}
	return objects;
}

/** Saves an edited object. Its resourceVersion goes along, so changes made by others in between are not overwritten. */
export async function replace(id: string, ref: ObjectRef, yaml: string): Promise<ObjectResult> {
	const session = writableSession(id);
	const path = pathOfRef(session, ref);
	const [object, ...more] = parseDocuments(yaml);
	if (!object || more.length) throw new Error('The editor must hold exactly one object');
	if (object.metadata?.name !== ref.name || (object.metadata?.namespace ?? ref.namespace) !== ref.namespace) throw new Error('Name and namespace of an object cannot be changed');
	if (!object.metadata.resourceVersion) throw new Error('metadata.resourceVersion is missing. Reload the object and edit it again.');
	const saved = await session.http.json<KubeObject>(path, { method: 'PUT', body: object, query: { fieldManager: 'swaabie' } });
	connectionLog(id).info(`Saved ${describe(ref)}`);
	return { object: saved, yaml: toYaml(saved) };
}

/** Creates or updates every document (server-side apply, as `kubectl apply --server-side`). Stops at the first failure. */
export async function apply(id: string, yaml: string, namespace: string): Promise<ApplyResult> {
	const session = writableSession(id);
	const objects = parseDocuments(yaml);
	if (!objects.length) throw new Error('There is no object in this YAML');
	const applied: ObjectRef[] = [];
	for (const object of objects) {
		try {
			const [group, version] = object.apiVersion?.includes('/') ? object.apiVersion.split('/') : ['', object.apiVersion];
			if (!version || !object.kind) throw new Error('apiVersion or kind is missing');
			if (!object.metadata?.name) throw new Error('metadata.name is missing');
			const known = [...session.types.values()].find(t => t.group === group && t.kind === object.kind) ?? (await servedType(session, group, version, object.kind));
			if (!known) throw new Error(`The cluster does not know ${object.kind} in ${object.apiVersion}`);
			// In the version the document is written in, which may not be the preferred one.
			const type = { ...known, version };
			const ns = type.namespaced ? object.metadata.namespace || namespace : undefined;
			if (type.namespaced) object.metadata.namespace = ns;
			delete object.metadata.managedFields;
			await session.http.json(pathOf(type, ns, object.metadata.name), { method: 'PATCH', contentType: 'application/apply-patch+yaml', body: object, query: { fieldManager: 'swaabie' } });
			const ref = { type: known.key, ...(ns ? { namespace: ns } : {}), name: object.metadata.name };
			applied.push(ref);
			connectionLog(id).info(`Applied ${describe(ref)}`);
		} catch (err) {
			return { applied, error: `${object.kind ?? '?'} ${object.metadata?.name ?? '?'}: ${explain(err, session.server)}` };
		}
	}
	return { applied };
}

/** A kind added since connecting (a CRD applied just before, in the same file). */
async function servedType(session: KubeSession, group: string, version: string, kind: string): Promise<ResourceType | undefined> {
	if (!group) return undefined;
	for (let attempt = 0; attempt < 5; attempt++) {
		const found = await session.http.json<{ resources?: { name: string; kind: string; namespaced: boolean; verbs: string[] }[] }>(`/apis/${encodeURIComponent(group)}/${encodeURIComponent(version)}`).catch(() => null);
		const r = found?.resources?.find(x => x.kind === kind && !x.name.includes('/'));
		if (r) {
			const type: ResourceType = { key: `${r.name}.${group}`, group, version, plural: r.name, kind, namespaced: r.namespaced, verbs: r.verbs, custom: true };
			session.types.set(type.key, type);
			return type;
		}
		await new Promise(resolve => setTimeout(resolve, 600));
	}
	return undefined;
}

const MERGE = 'application/merge-patch+json';

export async function action(id: string, ref: ObjectRef, request: ResourceAction): Promise<ObjectRef | null> {
	const session = writableSession(id);
	const path = pathOfRef(session, ref);
	const refuse = (): never => {
		throw new Error(`${request.kind} is not possible for ${ref.type}`);
	};
	const patch = (body: unknown, sub: string = ''): Promise<unknown> => session.http.json(path + sub, { method: 'PATCH', contentType: MERGE, body, query: { fieldManager: 'swaabie' } });
	let created: ObjectRef | null = null;
	switch (request.kind) {
		case 'delete':
			await session.http.json(path, { method: 'DELETE', body: { kind: 'DeleteOptions', apiVersion: 'v1', propagationPolicy: 'Background', ...(request.force ? { gracePeriodSeconds: 0 } : {}) } });
			break;
		case 'scale':
			if (!includes(SCALABLE, ref.type)) refuse();
			{
				const object = await session.http.json<KubeObject>(path);
				const now = object.spec?.replicas ?? 1;
				const noted = object.metadata.annotations?.[REPLICAS_BEFORE] as string | undefined;
				const replicas = request.replicas === 'before' ? Number(noted) : request.replicas;
				if (!Number.isInteger(replicas) || replicas < 0 || replicas > 10_000) throw new Error(request.replicas === 'before' ? `It is not known how many pods ${ref.name} had` : 'The number of replicas must be a whole number from 0');
				// Scaling may be allowed where changing the rest is not; then it works without the note.
				const note = (value: string | null): Promise<unknown> =>
					patch({ metadata: { annotations: { [REPLICAS_BEFORE]: value } } }).catch(err => connectionLog(id).warn(`The former number of pods could not be noted: ${(err as Error).message}`));
				if (replicas === 0 && now > 0) await note(String(now));
				await patch({ spec: { replicas } }, '/scale');
				if (replicas > 0 && noted) await note(null);
			}
			break;
		case 'restart':
			if (!includes(RESTARTABLE, ref.type)) refuse();
			if (ref.type === 'pods') {
				const pod = await session.http.json<KubeObject>(path);
				const owner = pod.metadata.ownerReferences?.find((o: { controller?: boolean }) => o.controller);
				if (!owner || owner.kind === 'Job' || owner.kind === 'Node') throw new Error(`Nothing would start ${ref.name} again, so it can not be restarted`);
				// Only this very pod: one of a StatefulSet comes back under the same name.
				await session.http.json(path, { method: 'DELETE', body: { kind: 'DeleteOptions', apiVersion: 'v1', preconditions: { uid: pod.metadata.uid } } });
				break;
			}
			// The annotation kubectl rollout restart sets.
			await patch({ spec: { template: { metadata: { annotations: { 'kubectl.kubernetes.io/restartedAt': new Date().toISOString() } } } } });
			break;
		case 'rollback': {
			if (!includes(VERSIONED, ref.type)) refuse();
			const undo = await rollbackPatch(session, ref, request.revision);
			await session.http.json(path, { method: 'PATCH', ...undo, query: { fieldManager: 'swaabie' } });
			break;
		}
		case 'cordon':
			if (ref.type !== 'nodes') refuse();
			await patch({ spec: { unschedulable: request.on ? true : null } });
			break;
		case 'suspend':
			if (ref.type !== 'cronjobs.batch') refuse();
			await patch({ spec: { suspend: request.on } });
			break;
		case 'pause':
			if (ref.type !== SCALED_OBJECT && ref.type !== SCALED_JOB) refuse();
			await patch({ metadata: { annotations: request.on ? { [PAUSED]: 'true' } : { [PAUSED]: null, [PAUSED_REPLICAS]: null } } });
			break;
		case 'sync':
			if (!SYNCED.includes(ref.type)) refuse();
			await sync(session, ref);
			break;
		case 'trigger': {
			if (ref.type !== 'cronjobs.batch') refuse();
			const cron = await session.http.json<KubeObject>(path);
			const template = cron.spec.jobTemplate;
			const name = `${ref.name.slice(0, 46).replace(/[-.]+$/, '')}-manual-${Date.now().toString(36)}`;
			await session.http.json(pathOf(typeOf(session, 'jobs.batch'), ref.namespace), {
				method: 'POST',
				body: {
					apiVersion: 'batch/v1',
					kind: 'Job',
					metadata: {
						name,
						namespace: ref.namespace,
						labels: template.metadata?.labels,
						annotations: { ...template.metadata?.annotations, 'cronjob.kubernetes.io/instantiate': 'manual' },
						ownerReferences: [{ apiVersion: 'batch/v1', kind: 'CronJob', name: ref.name, uid: cron.metadata.uid, controller: true }],
					},
					spec: template.spec,
				},
			});
			created = { type: 'jobs.batch', namespace: ref.namespace, name };
			break;
		}
	}
	connectionLog(id).info(
		`${request.kind}${'on' in request ? ` ${request.on ? 'on' : 'off'}` : ''}${request.kind === 'scale' ? ` to ${request.replicas === 'before' ? 'the former number' : request.replicas}` : request.kind === 'rollback' ? ` to revision ${request.revision}` : ''}: ${describe(ref)}`,
	);
	return created;
}

/** The pods behind a workload or service (a pod itself: just that one). */
export async function podsOf(session: KubeSession, ref: ObjectRef): Promise<KubeObject[]> {
	const object = await session.http.json<KubeObject>(pathOfRef(session, ref));
	if (ref.type === 'pods') return [object];
	const labelSelector = selectorOf(object);
	if (!labelSelector) throw new Error(`${describe(ref)} selects no pods`);
	const found = await session.http.json<{ items: KubeObject[] }>(`/api/v1/namespaces/${encodeURIComponent(ref.namespace ?? '')}/pods`, { query: { labelSelector, limit: 500 } });
	return found.items;
}
