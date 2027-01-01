import { ARGO_APP, FLUX_SOURCES, gitopsState, HELM_RELEASE, KUSTOMIZATION, type GitopsOwner } from '../../shared/gitops';
import type { KubeObject, ObjectRef } from '../../shared/k8s';
import { managerOf } from '../../shared/managers';
import { topOf } from './owners';
import { readKind, refOf, type Any } from './read';
import { pathOfRef } from './resources';
import { sessionOf, type KubeSession } from './sessions';

const MERGE = 'application/merge-patch+json';

/** The application, kustomization or release an object comes from; null when there is none or it may not be read. */
export async function gitopsOwner(id: string, asked: ObjectRef): Promise<GitopsOwner | null> {
	const session = sessionOf(id);
	// A pod comes from its workload, and that from the tool.
	const { ref, object } = await topOf(session, asked);
	const manager = managerOf(object.metadata);
	if (manager?.tool === 'flux' && manager.source) {
		const type = object.metadata.labels?.['kustomize.toolkit.fluxcd.io/name'] ? KUSTOMIZATION : HELM_RELEASE;
		const [namespace, name] = manager.source.includes('/') ? manager.source.split('/') : [ref.namespace, manager.source];
		if (!session.types.has(type)) return null;
		const owner: ObjectRef = { type, namespace, name };
		const found = await session.http.json<KubeObject>(pathOfRef(session, owner)).catch(() => null);
		return found && { ref: owner, tool: 'flux', sync: gitopsState(type, found).sync, part: null };
	}
	if (manager?.tool !== 'argo' || !manager.source || !session.types.has(ARGO_APP)) return null;
	const kind = session.types.get(ref.type);
	// Applications outside of Argo CD's own namespace are named `<namespace>_<name>` in the marks.
	const apps = ((await readKind(session, ARGO_APP)) ?? []).filter(a => a.metadata.name === manager.source || `${a.metadata.namespace}_${a.metadata.name}` === manager.source);
	for (const app of apps) {
		const state = gitopsState(ARGO_APP, app);
		const part = state.parts.find(p => p.kind === kind?.kind && p.group === kind.group && p.name === ref.name && (p.namespace ?? '') === (ref.namespace ?? ''));
		if (part || apps.length === 1) return { ref: refOf(ARGO_APP, app), tool: 'argo', sync: state.sync, part: part?.sync ?? null };
	}
	return null;
}

/** Tells the tool to look at the source again and put in place what differs. */
export async function sync(session: KubeSession, ref: ObjectRef): Promise<void> {
	const path = pathOfRef(session, ref);
	const object = await session.http.json<KubeObject>(path);
	const patch = async (where: string, body: unknown): Promise<unknown> => session.http.json(where, { method: 'PATCH', contentType: MERGE, body, query: { fieldManager: 'swaabie' } });
	if (ref.type === ARGO_APP) {
		const phase = object.status?.operationState?.phase;
		if (object.operation || phase === 'Running' || phase === 'Terminating') throw new Error('A sync is already running');
		const policy = object.spec?.syncPolicy ?? {};
		// Without pruning: what is no longer in the source stays until someone decides otherwise in Argo CD.
		const operation = { initiatedBy: { username: 'swaabie' }, sync: { syncStrategy: { hook: {} }, ...(policy.syncOptions ? { syncOptions: policy.syncOptions } : {}) }, ...(policy.retry ? { retry: policy.retry } : {}) };
		await patch(path, { metadata: { annotations: { 'argocd.argoproj.io/refresh': 'normal' } }, operation });
		return;
	}
	if (object.spec?.suspend) throw new Error(`${ref.name} is suspended in Flux`);
	const ask = { metadata: { annotations: { 'reconcile.fluxcd.io/requestedAt': new Date().toISOString() } } };
	// The source first, so a new commit is found as well. It may belong to someone else.
	const from: Any = object.spec?.sourceRef ?? object.spec?.chartRef ?? object.spec?.chart?.spec?.sourceRef;
	const type = from && FLUX_SOURCES.find(s => session.types.get(s)?.kind === from.kind);
	if (type) await patch(pathOfRef(session, { type, namespace: from.namespace ?? ref.namespace, name: from.name }), ask).catch(() => undefined);
	await patch(path, ask);
}
