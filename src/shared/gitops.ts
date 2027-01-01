import type { KubeObject, ObjectRef } from './k8s';

/** What Argo CD and Flux say about the things they bring into the cluster. */

export const ARGO_APP = 'applications.argoproj.io';
export const KUSTOMIZATION = 'kustomizations.kustomize.toolkit.fluxcd.io';
export const HELM_RELEASE = 'helmreleases.helm.toolkit.fluxcd.io';
/** Where Flux reads from. */
export const FLUX_SOURCES = ['gitrepositories', 'ocirepositories', 'helmrepositories', 'helmcharts', 'buckets'].map(x => `${x}.source.toolkit.fluxcd.io`);
/** What can be told to look again and put things in place. */
export const SYNCED = [ARGO_APP, KUSTOMIZATION, HELM_RELEASE, ...FLUX_SOURCES];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
export interface GitopsPart {
	group: string;
	kind: string;
	namespace?: string;
	name: string;
	/** Argo CD only: whether it is as in the source. `extra`: no longer in the source. */
	sync: 'same' | 'differs' | 'extra' | null;
	health: string;
	message: string;
}
export interface GitopsState {
	tool: 'argo' | 'flux';
	sync: 'synced' | 'differs' | 'failed' | 'running' | 'suspended' | 'unknown';
	/** As Argo CD calls it: `Healthy`, `Degraded` … */
	health: string;
	/** Where it comes from, and which state of it. */
	sources: { from: string; detail: string }[];
	revision: string;
	/** Whether it puts changes in place by itself. */
	automatic: boolean;
	message: string;
	last: string | null;
	parts: GitopsPart[];
}

/** An address as it can be shown: it may have a password in it. */
const shownUrl = (url: string): string => url.replace(/^([a-z+]+:\/\/)[^/@]*@/i, '$1');
/** `main@sha1:4f2c…` → `main@4f2c9ab`, a full commit → its first seven. */
export const shortRevision = (r: string): string => r.replace(/sha(1|256):/, '').replace(/\b([0-9a-f]{7})[0-9a-f]{33,57}\b/, '$1');

const PART_RANK = { differs: 0, extra: 1, same: 3 };
const rank = (p: GitopsPart): number => (/^(Degraded|Missing)$/.test(p.health) ? -1 : p.sync ? PART_RANK[p.sync] : 2);

function argoState({ spec = {}, status = {}, operation }: KubeObject): GitopsState {
	const op = status.operationState;
	const running = !!operation || op?.phase === 'Running' || op?.phase === 'Terminating';
	const failed = op?.phase === 'Failed' || op?.phase === 'Error';
	const differs = status.sync?.status === 'OutOfSync';
	const sources: Any[] = spec.sources ?? (spec.source ? [spec.source] : []);
	const results = new Map<string, string>(((op?.syncResult?.resources ?? []) as Any[]).filter(r => r.status && r.status !== 'Synced').map(r => [`${r.group ?? ''}/${r.kind}/${r.namespace ?? ''}/${r.name}`, r.message ?? '']));
	return {
		tool: 'argo',
		sync: running ? 'running' : failed && differs ? 'failed' : differs ? 'differs' : status.sync?.status === 'Synced' ? 'synced' : 'unknown',
		health: status.health?.status ?? '',
		sources: sources.map(s => ({ from: shownUrl(s.repoURL ?? ''), detail: [s.chart ?? s.path, s.targetRevision].filter(Boolean).join(' @ ') })),
		revision: [status.sync?.revision ?? status.sync?.revisions ?? []].flat().map(shortRevision).join(', '),
		automatic: !!spec.syncPolicy?.automated && spec.syncPolicy.automated.enabled !== false,
		message: [failed ? op.message : '', ...((status.conditions ?? []) as Any[]).filter(c => /Error/.test(c.type)).map(c => c.message)].filter(Boolean).join('\n'),
		last: op?.finishedAt ?? null,
		parts: ((status.resources ?? []) as Any[])
			.map((r): GitopsPart => ({
				group: r.group ?? '',
				kind: r.kind,
				namespace: r.namespace,
				name: r.name,
				sync: r.requiresPruning ? 'extra' : r.status === 'OutOfSync' ? 'differs' : r.status === 'Synced' ? 'same' : null,
				health: r.health?.status ?? '',
				message: r.health?.message || results.get(`${r.group ?? ''}/${r.kind}/${r.namespace ?? ''}/${r.name}`) || '',
			}))
			.sort((a, b) => rank(a) - rank(b)),
	};
}

function fluxState(object: KubeObject): GitopsState {
	const { spec = {}, status = {}, kind, metadata } = object;
	const find = (type: string): Any => ((status.conditions ?? []) as Any[]).find(c => c.type === type);
	const ready = find('Ready');
	// Asked again, and not answered yet.
	const asked = metadata.annotations?.['reconcile.fluxcd.io/requestedAt'];
	const waiting = (!!asked && asked !== status.lastHandledReconcileAt) || find('Reconciling')?.status === 'True' || ready?.status === 'Unknown';
	const from: Any = spec.sourceRef ?? spec.chartRef ?? spec.chart?.spec?.sourceRef;
	return {
		tool: 'flux',
		sync: spec.suspend ? 'suspended' : ready?.status === 'False' && !waiting ? 'failed' : waiting ? 'running' : ready?.status === 'True' ? 'synced' : 'unknown',
		health: '',
		sources: [
			spec.url
				? { from: shownUrl(spec.url), detail: spec.ref ? Object.values(spec.ref as Record<string, string>).join(' ') : '' }
				: { from: from ? `${from.kind} ${from.name}` : '', detail: [spec.path, spec.chart?.spec?.chart, spec.chart?.spec?.version].filter(Boolean).join(' @ ') },
		],
		revision: shortRevision(status.lastAppliedRevision ?? status.artifact?.revision ?? (kind === 'HelmRelease' ? (status.history?.[0]?.chartVersion ?? '') : '')),
		automatic: !spec.suspend,
		message: ready?.status === 'False' ? (ready.message ?? '') : '',
		last: ready?.lastTransitionTime ?? null,
		// `<namespace>_<name>_<group>_<kind>`
		parts: ((status.inventory?.entries ?? []) as Any[]).flatMap((e): GitopsPart[] => {
			const [namespace, name, group, partKind] = String(e.id).split('_');
			return partKind ? [{ group, kind: partKind, ...(namespace ? { namespace } : {}), name: name.replaceAll('__', ':'), sync: null, health: '', message: '' }] : [];
		}),
	};
}

export const gitopsState = (type: string, object: KubeObject): GitopsState => (type === ARGO_APP ? argoState(object) : fluxState(object));

/** What brought an object here, and what it thinks of it. */
export interface GitopsOwner {
	ref: ObjectRef;
	tool: GitopsState['tool'];
	sync: GitopsState['sync'];
	/** About the object itself. */
	part: GitopsPart['sync'];
}
