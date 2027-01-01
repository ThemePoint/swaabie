import { controllerOf, reservedBy, Room, ROOM_MAX, type Amounts, type CapacityReport, type Homeless, type Machine, type NodeOutage, type NoRoom, type Outage, type RoomAnswer, type RoomAsk, type RoomReport, type Shape } from '../../shared/capacity';
import { parseQuantity, type KubeObject, type ObjectRef } from '../../shared/k8s';
import { condition } from './overview';
import { podLabelsOf, podSpecOf, readKind, readMeta, refOf, type Any } from './read';
import { pathOfRef } from './resources';
import { sessionOf, type KubeSession } from './sessions';

/** Reads what shared/capacity.ts needs to know from the cluster. Changes nothing. */

const NODES_MAX = 300;
const KINDS: Record<string, string> = { Deployment: 'deployments.apps', ReplicaSet: 'replicasets.apps', StatefulSet: 'statefulsets.apps', Job: 'jobs.batch', ReplicationController: 'replicationcontrollers' };
const keyOf = (r: ObjectRef): string => `${r.type}/${r.namespace ?? ''}/${r.name}`;

interface Known {
	pod: KubeObject;
	shape: Shape;
}
interface Snapshot {
	machines: Machine[];
	/** Pods by node. */
	on: Map<string, Known[]>;
	pods: KubeObject[];
	shapeOf: (namespace: string, labels: Record<string, string>, spec: Any, shared?: boolean) => Shape;
	unsure: boolean;
}

async function read(session: KubeSession): Promise<Snapshot> {
	const failures: string[] = [];
	const [nodes, all, claims, volumes, spaces] = await Promise.all([
		readKind(session, 'nodes', undefined, failures),
		readKind(session, 'pods', undefined, failures),
		readKind(session, 'persistentvolumeclaims'),
		readKind(session, 'persistentvolumes'),
		readMeta(session, 'namespaces').catch((): KubeObject[] => []),
	]);
	if (!nodes || !all) throw new Error(failures.join('\n'));
	const pods = all.filter(p => !['Succeeded', 'Failed'].includes(p.status?.phase));
	const labels = new Map(spaces.map(n => [n.metadata.name, (n.metadata.labels ?? {}) as Record<string, string>]));
	const claimOf = new Map((claims ?? []).map(c => [`${c.metadata.namespace}/${c.metadata.name}`, c]));
	const volumeOf = new Map((volumes ?? []).map(v => [v.metadata.name, v]));
	const claimsOf = (namespace: string, spec: Any): KubeObject[] => ((spec?.volumes ?? []) as Any[]).flatMap(v => claimOf.get(`${namespace}/${v.persistentVolumeClaim?.claimName}`) ?? []);
	/** Where a disk for one node is in use. */
	const usedOn = new Map<string, string>();
	for (const pod of pods)
		for (const claim of pod.spec?.nodeName ? claimsOf(pod.metadata.namespace, pod.spec) : [])
			if (((claim.spec?.accessModes ?? []) as string[]).every(m => m.startsWith('ReadWriteOnce'))) usedOn.set(`${claim.metadata.namespace}/${claim.metadata.name}`, pod.spec.nodeName);

	const shapeOf: Snapshot['shapeOf'] = (namespace, own, spec, shared = false) => {
		const bound = claimsOf(namespace, spec);
		const onlyNode = shared ? bound.map(c => usedOn.get(`${namespace}/${c.metadata.name}`)).find(Boolean) : undefined;
		return {
			namespace,
			namespaceLabels: labels.get(namespace) ?? { 'kubernetes.io/metadata.name': namespace },
			labels: own,
			spec,
			requests: reservedBy(spec),
			priority: spec?.priority ?? 0,
			volumes: bound.flatMap(c => volumeOf.get(c.spec?.volumeName)?.spec?.nodeAffinity?.required ?? []),
			...(onlyNode ? { onlyNode } : {}),
		};
	};
	const on = Map.groupBy(
		pods.filter(p => p.spec?.nodeName).map((pod): Known => ({ pod, shape: shapeOf(pod.metadata.namespace, pod.metadata.labels ?? {}, pod.spec) })),
		k => k.pod.spec.nodeName as string,
	);
	const sizeOf = (node: KubeObject): Amounts => Object.fromEntries(Object.entries((node.status?.allocatable ?? {}) as Record<string, string>).map(([k, v]) => [k, parseQuantity(v)]));
	return {
		machines: nodes.map(n => ({
			name: n.metadata.name,
			labels: n.metadata.labels ?? {},
			taints: n.spec?.taints ?? [],
			cordoned: !!n.spec?.unschedulable,
			ready: condition(n, 'Ready')?.status === 'True',
			size: sizeOf(n),
			pods: (on.get(n.metadata.name) ?? []).map(k => k.shape),
		})),
		on,
		pods,
		shapeOf,
		unsure: !claims || !volumes,
	};
}

/** What a pod belongs to, past the ReplicaSet of a deployment. */
function ownerOf(pod: KubeObject): ObjectRef {
	const owner = controllerOf(pod);
	const namespace = pod.metadata.namespace as string;
	if (!owner || !KINDS[owner.kind]) return refOf('pods', pod);
	const hash = pod.metadata.labels?.['pod-template-hash'] as string | undefined;
	if (owner.kind === 'ReplicaSet' && hash && owner.name.endsWith(`-${hash}`)) return { type: KINDS.Deployment, namespace, name: owner.name.slice(0, -hash.length - 1) };
	return { type: KINDS[owner.kind], namespace, name: owner.name };
}

function outage(s: Snapshot, names: string[], barred: ConstructorParameters<typeof Room>[1]): Outage {
	const room = new Room(
		s.machines.filter(m => !names.includes(m.name)),
		barred,
	);
	// Pods of a DaemonSet and static ones belong to the node.
	const concerned = names.flatMap(n => s.on.get(n) ?? []).filter(({ pod }) => !pod.metadata.deletionTimestamp && !['DaemonSet', 'Node'].includes(controllerOf(pod)?.kind ?? '') && !pod.metadata.annotations?.['kubernetes.io/config.mirror']);
	const moving = concerned.filter(k => controllerOf(k.pod));
	const weight = (k: Known): number => (k.shape.requests.memory ?? 0) / 2 ** 30 + (k.shape.requests.cpu ?? 0);
	// The important ones first, as the scheduler does, then the large ones, which are harder to place.
	moving.sort((a, b) => b.shape.priority - a.shape.priority || weight(b) - weight(a));
	const homeless = new Map<string, Homeless>();
	for (const { pod, shape } of moving) {
		const found = room.place(shape);
		if ('node' in found) continue;
		const ref = ownerOf(pod);
		const known = homeless.get(keyOf(ref));
		if (known) known.pods++;
		else homeless.set(keyOf(ref), { ref, pods: 1, reason: found });
	}
	return { moving: moving.length, homeless: [...homeless.values()].sort((a, b) => b.pods - a.pods || a.ref.name.localeCompare(b.ref.name)), alone: concerned.filter(k => !controllerOf(k.pod)).map(k => refOf('pods', k.pod)) };
}
/** What becomes of the pods when these nodes are emptied together. */
export async function outageOf(id: string, names: string[]): Promise<Outage> {
	return outage(await read(sessionOf(id)), names, new WeakMap());
}

/** Something adds nodes when pods wait: the cluster autoscaler, which writes down its state, or Karpenter. */
async function grows(session: KubeSession): Promise<boolean> {
	if (session.types.has('nodepools.karpenter.sh') || session.types.has('provisioners.karpenter.sh')) return true;
	return session.http.json('/api/v1/namespaces/kube-system/configmaps/cluster-autoscaler-status').then(
		() => true,
		() => false,
	);
}

export async function capacity(id: string): Promise<CapacityReport> {
	const session = sessionOf(id);
	const [s, growing, deployments, sets] = await Promise.all([read(session), grows(session), readMeta(session, 'deployments.apps').catch((): KubeObject[] => []), readMeta(session, 'statefulsets.apps').catch((): KubeObject[] => [])]);
	const barred: ConstructorParameters<typeof Room>[1] = new WeakMap();
	const nodes: NodeOutage[] = [];
	for (const m of s.machines.slice(0, NODES_MAX)) {
		nodes.push({ node: m.name, ready: m.ready, ...outage(s, [m.name], barred) });
		// Other windows and clusters want their turn as well.
		await new Promise(resolve => setImmediate(resolve));
	}
	return {
		nodes,
		skipped: s.machines.length - nodes.length,
		workloads: [...deployments.map(o => refOf('deployments.apps', o)), ...sets.map(o => refOf('statefulsets.apps', o))].sort((a, b) => keyOf({ ...a, type: '' }).localeCompare(keyOf({ ...b, type: '' }))),
		grows: growing,
		unsure: s.unsure,
	};
}

/** Whether more pods of these workloads find a node, one after the other. */
export async function room(id: string, asks: RoomAsk[]): Promise<RoomReport> {
	const session = sessionOf(id);
	const [s, growing, ...objects] = await Promise.all([read(session), grows(session), ...asks.map(a => session.http.json<KubeObject>(pathOfRef(session, a.ref)))]);
	const trial = new Room(s.machines);
	const answers = asks.map(({ ref, more }, i): RoomAnswer => {
		// A running pod also has what was added to it on the way in, such as sidecars and default requests.
		const [newest] = s.pods.filter(p => keyOf(ownerOf(p)) === keyOf(ref) && !p.metadata.deletionTimestamp).sort((a, b) => Date.parse(b.metadata.creationTimestamp) - Date.parse(a.metadata.creationTimestamp));
		const object = newest ?? objects[i];
		// Each pod of a StatefulSet gets volumes of its own.
		const templates = ((objects[i].spec?.volumeClaimTemplates ?? []) as Any[]).map(t => t.metadata.name as string);
		const spec = podSpecOf(object);
		const shape = s.shapeOf(ref.namespace!, podLabelsOf(object), templates.length ? { ...spec, volumes: ((spec?.volumes ?? []) as Any[]).filter(v => !templates.includes(v.name)) } : spec, true);
		const places = new Map<string, number>();
		const wanted = Math.min(Math.max(0, more), ROOM_MAX);
		const upTo = asks.length === 1 ? ROOM_MAX : wanted;
		let reason: NoRoom | null = null;
		let found = 0;
		while (found < upTo && !reason) {
			const answer = trial.place(shape);
			if (!('node' in answer)) reason = answer;
			else {
				if (found < wanted) places.set(answer.node, (places.get(answer.node) ?? 0) + 1);
				found++;
			}
		}
		return { ref, fits: Math.min(found, wanted), ...(asks.length === 1 ? { room: found } : {}), reason, places: [...places].map(([node, pods]) => ({ node, pods })).sort((a, b) => b.pods - a.pods || a.node.localeCompare(b.node)) };
	});
	return { answers, grows: growing };
}
