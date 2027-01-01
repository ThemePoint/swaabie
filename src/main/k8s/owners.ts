import type { KubeObject, ObjectRef } from '../../shared/k8s';
import { isCustom, managerOf, type Manager } from '../../shared/managers';
import { readMeta, type Any } from './read';
import { pathOfRef } from './resources';
import type { KubeSession } from './sessions';

/**
 * What Kubernetes makes out of a workload, such as its pods, carries no mark of the tool that brought the
 * workload. So what looks after an object is looked up at the top of its owners.
 */

const KINDS: Record<string, string> = { ReplicaSet: 'replicasets.apps', Deployment: 'deployments.apps', StatefulSet: 'statefulsets.apps', DaemonSet: 'daemonsets.apps', Job: 'jobs.batch', CronJob: 'cronjobs.batch' };
const KEEP_MS = 60_000;

interface Known {
	manager: Manager | null;
	owner: { kind: string; uid: string } | null;
}
interface Listing {
	at: number;
	items: Promise<Map<string, Known>>;
}
const listings = new WeakMap<KubeSession, Map<string, Listing>>();

/** An owner of Kubernetes itself; those of operators are known to `managerOf` already. */
function ownerOf(metadata: Any): { kind: string; name: string; uid: string } | null {
	const owner = ((metadata.ownerReferences ?? []) as Any[]).find(o => o.controller);
	return owner && KINDS[owner.kind] && !isCustom(owner.apiVersion) ? owner : null;
}

/** All objects of a kind, kept a moment: lists are read again every few seconds. */
function listing(session: KubeSession, kind: string, namespace: string | undefined, wanted: string): Promise<Map<string, Known>> {
	const kept = listings.get(session) ?? new Map<string, Listing>();
	listings.set(session, kept);
	const key = `${kind}|${namespace ?? ''}`;
	const read = (): Promise<Map<string, Known>> => {
		const items = readMeta(session, KINDS[kind], namespace)
			.then(list => new Map(list.map(o => [o.metadata.uid as string, { manager: managerOf(o.metadata), owner: ownerOf(o.metadata) }])))
			// Not everyone may read them.
			.catch(() => new Map<string, Known>());
		kept.set(key, { at: Date.now(), items });
		return items;
	};
	const hit = kept.get(key);
	if (!hit || Date.now() - hit.at > KEEP_MS) return read();
	// Something made since then; but not again and again for one that is gone.
	return hit.items.then(items => (items.has(wanted) || Date.now() - hit.at < 5000 ? items : kept.get(key) === hit ? read() : kept.get(key)!.items));
}

/** The manager of the topmost owner that has one; null when it has to be told by the object itself. */
async function inherited(session: KubeSession, metadata: Any, namespace: string | undefined): Promise<Manager | null> {
	let owner: Known['owner'] = ownerOf(metadata);
	let found: Manager | null = null;
	for (let depth = 0; owner && depth < 3; depth++) {
		const known: Known | undefined = (await listing(session, owner.kind, namespace, owner.uid)).get(owner.uid);
		if (!known) break;
		found = known.manager ?? found;
		owner = known.owner;
	}
	return found;
}

/** In the order of what is given. */
export async function managersOf(session: KubeSession, metadata: object[], namespace?: string): Promise<(Manager | null)[]> {
	return Promise.all(metadata.map(async m => (await inherited(session, m, namespace)) ?? managerOf(m)));
}

/** The object at the top of the owners: the one a tool brought. */
export async function topOf(session: KubeSession, ref: ObjectRef): Promise<{ ref: ObjectRef; object: KubeObject }> {
	let here = { ref, object: await session.http.json<KubeObject>(pathOfRef(session, ref)) };
	for (let depth = 0; depth < 3; depth++) {
		const owner = ownerOf(here.object.metadata);
		if (!owner) break;
		const next: ObjectRef = { type: KINDS[owner.kind], namespace: ref.namespace, name: owner.name };
		const object = await session.http.json<KubeObject>(pathOfRef(session, next)).catch(() => null);
		if (!object) break;
		here = { ref: next, object };
	}
	return here;
}
