import { DATA_KEY, type DataChange, type DataUse, type DataUser, type DataUsers } from '../../shared/care';
import type { KubeObject, ObjectRef, ObjectResult } from '../../shared/k8s';
import { dataSourceOf, isSourced } from '../../shared/managers';
import { connectionLog } from '../logger';
import { allContainers, podSpecOf, readKind, refOf, type Any } from './read';
import { get, pathOfRef } from './resources';
import { sessionOf, writableSession } from './sessions';

/** Single keys of ConfigMaps and Secrets, and who reads them. Values are never logged. */

const EDITABLE = ['configmaps', 'secrets'];

export async function saveData(id: string, ref: ObjectRef, changes: DataChange[]): Promise<ObjectResult> {
	const session = writableSession(id);
	if (!EDITABLE.includes(ref.type)) throw new Error(`${ref.type} have no data to edit`);
	if (!changes.length) throw new Error('There is nothing to save');
	const path = pathOfRef(session, ref);
	const object = await session.http.json<KubeObject>(path);
	if (object.immutable) throw new Error(`${ref.name} is immutable`);
	const source = dataSourceOf(object.metadata);
	// A null prototype, so that a key such as `constructor` is only ever a key.
	const data: Record<string, string> = Object.assign(Object.create(null), object.data);
	const binary: Record<string, string> = Object.assign(Object.create(null), object.binaryData);
	for (const { key, before, after } of changes) {
		if (!DATA_KEY.test(key)) throw new Error(`"${key}" is not a valid key`);
		if (isSourced(source, key)) throw new Error(`"${key}" is set by ${source!.label}, which would put it back`);
		// Somebody else's change to the same key is not overwritten; changes to other keys do not matter.
		if ((data[key] ?? binary[key] ?? null) !== before) throw new Error(`"${key}" was changed in the cluster meanwhile. Discard your change to see the new value.`);
		delete data[key];
		delete binary[key];
		if (after !== null) data[key] = after;
	}
	object.data = data;
	if (object.binaryData) object.binaryData = binary;
	// The resourceVersion goes along, so a change in this very moment is refused too.
	await session.http.json(path, { method: 'PUT', body: object, query: { fieldManager: 'swaabie' } });
	connectionLog(id).info(`Saved ${changes.length} keys of ${ref.type}/${ref.name} in ${ref.namespace}`);
	return get(id, ref);
}

/** How a pod reads a ConfigMap or Secret; the way that needs a restart counts. */
function useOf(spec: Any, type: string, name: string): DataUse | null {
	const secret = type === 'secrets';
	for (const c of allContainers(spec)) {
		if ((c.envFrom ?? []).some((e: Any) => (secret ? e.secretRef : e.configMapRef)?.name === name)) return 'start';
		if ((c.env ?? []).some((e: Any) => (secret ? e.valueFrom?.secretKeyRef : e.valueFrom?.configMapKeyRef)?.name === name)) return 'start';
	}
	const volumes = ((spec?.volumes ?? []) as Any[]).filter(v => (secret ? v.secret?.secretName : v.configMap?.name) === name || (v.projected?.sources ?? []).some((s: Any) => (secret ? s.secret : s.configMap)?.name === name));
	if (volumes.length) {
		// A single file mounted with subPath never changes while the container runs.
		const fixed = allContainers(spec).some(c => (c.volumeMounts ?? []).some((m: Any) => (m.subPath || m.subPathExpr) && volumes.some(v => v.name === m.name)));
		return fixed ? 'start' : 'live';
	}
	return secret && (spec?.imagePullSecrets ?? []).some((s: Any) => s.name === name) ? 'pull' : null;
}

const WORKLOADS = ['deployments.apps', 'statefulsets.apps', 'daemonsets.apps', 'cronjobs.batch', 'replicasets.apps', 'jobs.batch', 'pods'];

export async function dataUsers(id: string, ref: ObjectRef): Promise<DataUsers> {
	const session = sessionOf(id);
	const failures: string[] = [];
	const read = async (type: string): Promise<KubeObject[]> => (await readKind(session, type, ref.namespace, failures)) ?? [];
	const [ingresses, accounts, ...workloads] = await Promise.all([
		ref.type === 'secrets' ? read('ingresses.networking.k8s.io') : Promise.resolve<KubeObject[]>([]),
		ref.type === 'secrets' ? read('serviceaccounts') : Promise.resolve<KubeObject[]>([]),
		...WORKLOADS.map(read),
	]);
	const kindOf = (type: string): string => session.types.get(type)?.kind ?? type;
	const users: DataUser[] = WORKLOADS.flatMap((type, i) =>
		workloads[i].flatMap((o): DataUser[] => {
			// What a workload made is covered by the workload.
			if (o.metadata.ownerReferences?.some((r: Any) => r.controller)) return [];
			const use = useOf(podSpecOf(o), ref.type, ref.name);
			return use ? [{ ref: refOf(type, o), kind: kindOf(type), use }] : [];
		}),
	);
	for (const i of ingresses) if ((i.spec?.tls ?? []).some((x: Any) => x.secretName === ref.name)) users.push({ ref: refOf('ingresses.networking.k8s.io', i), kind: 'Ingress', use: 'tls' });
	for (const a of accounts) if ((a.imagePullSecrets ?? []).some((x: Any) => x.name === ref.name)) users.push({ ref: refOf('serviceaccounts', a), kind: 'ServiceAccount', use: 'pull' });
	return { users, failures };
}
