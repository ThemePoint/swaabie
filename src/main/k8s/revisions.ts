import { templateChanges, type Revision } from '../../shared/findings';
import type { KubeObject, ObjectRef } from '../../shared/k8s';
import { pathOf, pathOfRef } from './resources';
import { sessionOf, typeOf, type KubeSession } from './sessions';

/** The versions of a workload, as `kubectl rollout history` knows them. */

interface Version {
	number: number;
	createdAt: string | null;
	template: KubeObject['spec'];
	pods: number | null;
	cause?: string;
	/** The patch that brings it back. */
	undo: { contentType: string; body: unknown };
}

const REVISION = 'deployment.kubernetes.io/revision';
const CAUSE = 'kubernetes.io/change-cause';

async function versionsOf(session: KubeSession, ref: ObjectRef): Promise<{ object: KubeObject; versions: Version[]; current: number }> {
	const object = await session.http.json<KubeObject>(pathOfRef(session, ref));
	const owned = async (type: string): Promise<KubeObject[]> => {
		const list = await session.http.json<{ items: KubeObject[] }>(pathOf(typeOf(session, type), ref.namespace));
		return list.items.filter(x => x.metadata.ownerReferences?.some((o: { uid: string }) => o.uid === object.metadata.uid));
	};
	if (ref.type === 'deployments.apps') {
		const versions = (await owned('replicasets.apps')).map((set): Version => {
			const template = structuredClone(set.spec.template);
			delete template.metadata?.labels?.['pod-template-hash'];
			return {
				number: Number(set.metadata.annotations?.[REVISION] ?? 0),
				createdAt: set.metadata.creationTimestamp ?? null,
				template,
				pods: set.status?.replicas ?? 0,
				cause: set.metadata.annotations?.[CAUSE],
				undo: { contentType: 'application/json-patch+json', body: [{ op: 'replace', path: '/spec/template', value: template }] },
			};
		});
		return { object, versions, current: Number(object.metadata.annotations?.[REVISION] ?? 0) };
	}
	const versions = (await owned('controllerrevisions.apps')).map((r): Version => ({
		number: Number(r.revision),
		createdAt: r.metadata.creationTimestamp ?? null,
		template: r.data?.spec?.template,
		pods: null,
		cause: r.metadata.annotations?.[CAUSE],
		// It is stored as the patch that restores it.
		undo: { contentType: 'application/strategic-merge-patch+json', body: r.data },
	}));
	return { object, versions, current: Math.max(0, ...versions.map(v => v.number)) };
}

/** Newest first. */
export async function revisions(id: string, ref: ObjectRef): Promise<Revision[]> {
	const { versions, current } = await versionsOf(sessionOf(id), ref);
	versions.sort((a, b) => b.number - a.number);
	return versions.map((v, i) => ({
		number: v.number,
		createdAt: v.createdAt,
		current: v.number === current,
		pods: v.pods,
		images: (v.template?.spec?.containers ?? []).map((c: { image?: string }) => c.image ?? ''),
		...(v.cause ? { cause: v.cause } : {}),
		changes: versions[i + 1] ? templateChanges(versions[i + 1].template, v.template) : null,
	}));
}

/** The patch that puts the pods of an earlier version back in place. */
export async function rollbackPatch(session: KubeSession, ref: ObjectRef, number: number): Promise<Version['undo']> {
	const { object, versions, current } = await versionsOf(session, ref);
	const version = versions.find(v => v.number === number);
	if (!version) throw new Error(`Revision ${number} no longer exists`);
	if (number === current) throw new Error(`Revision ${number} is already the current one`);
	if (object.spec?.paused) throw new Error('The rollout is paused. Resume it first.');
	return version.undo;
}
