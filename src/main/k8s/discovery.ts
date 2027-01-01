import type { ResourceType } from '../../shared/k8s';
import type { KubeHttp } from './http';

/** Kubernetes' own API groups; everything else comes from CustomResourceDefinitions or aggregated APIs. */
const BUILT_IN = new Set(['', 'apps', 'batch', 'autoscaling', 'policy', 'extensions', 'events.k8s.io']);
const isBuiltIn = (group: string): boolean =>
	BUILT_IN.has(group) ||
	/^(networking|rbac\.authorization|storage|scheduling|coordination|node|discovery|certificates|admissionregistration|apiextensions|apiregistration|flowcontrol\.apiserver|authentication|authorization|resource|internal\.apiserver)\.k8s\.io$/.test(
		group,
	);

const AGGREGATED = 'application/json;g=apidiscovery.k8s.io;v=v2;as=APIGroupDiscoveryList,application/json;g=apidiscovery.k8s.io;v=v2beta1;as=APIGroupDiscoveryList,application/json';

interface AggregatedList {
	kind?: string;
	items?: {
		metadata?: { name?: string };
		versions?: { version: string; freshness?: string; resources?: { resource: string; scope: string; verbs: string[]; responseKind?: { kind: string } }[] }[];
	}[];
}
interface GroupList {
	groups?: { name: string; preferredVersion: { version: string; groupVersion: string } }[];
}
interface ResourceList {
	resources?: { name: string; kind: string; namespaced: boolean; verbs: string[] }[];
}

const entry = (group: string, version: string, plural: string, kind: string, namespaced: boolean, verbs: string[]): ResourceType => ({
	key: group ? `${plural}.${group}` : plural,
	group,
	version,
	plural,
	kind,
	namespaced,
	verbs,
	custom: !isBuiltIn(group),
});

/** A group's resources: each in the first (preferred) version that serves it. */
function fromAggregated(list: AggregatedList): ResourceType[] {
	return (list.items ?? []).flatMap(item => {
		const group = item.metadata?.name ?? '';
		const seen = new Map<string, ResourceType>();
		for (const version of item.versions ?? [])
			for (const r of version.resources ?? []) if (!seen.has(r.resource)) seen.set(r.resource, entry(group, version.version, r.resource, r.responseKind?.kind ?? r.resource, r.scope === 'Namespaced', r.verbs));
		return [...seen.values()];
	});
}

/** All kinds the cluster serves that can be listed. */
export async function discover(http: KubeHttp, signal?: AbortSignal): Promise<ResourceType[]> {
	const [core, groups] = await Promise.all([http.json<AggregatedList>('/api', { accept: AGGREGATED, signal }), http.json<AggregatedList & GroupList>('/apis', { accept: AGGREGATED, signal })]);
	let types: ResourceType[];
	if (groups.kind === 'APIGroupDiscoveryList' && core.kind === 'APIGroupDiscoveryList') types = [...fromAggregated(core), ...fromAggregated(groups)];
	else {
		// Before Kubernetes 1.27: one request per group.
		const wanted = [{ name: '', version: 'v1', path: '/api/v1' }, ...(groups.groups ?? []).map(g => ({ name: g.name, version: g.preferredVersion.version, path: `/apis/${g.preferredVersion.groupVersion}` }))];
		const lists = await Promise.all(
			wanted.map(async g => {
				// One broken aggregated API (its service is down) must not hide the rest.
				const list: ResourceList = await http.json<ResourceList>(g.path, { signal }).catch((err): ResourceList => {
					if (!g.name) throw err;
					return {};
				});
				return (list.resources ?? []).filter(r => !r.name.includes('/')).map(r => entry(g.name, g.version, r.name, r.kind, r.namespaced, r.verbs));
			}),
		);
		types = lists.flat();
	}
	// Events are served twice; the core ones are enough.
	return types.filter(t => t.verbs.includes('list') && t.key !== 'events.events.k8s.io').sort((a, b) => a.kind.localeCompare(b.kind) || a.key.localeCompare(b.key));
}
