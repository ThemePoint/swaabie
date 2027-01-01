import { ARGO_APP, HELM_RELEASE, KUSTOMIZATION } from '../../shared/gitops';
import { HELM_RELEASES } from '../../shared/insights';
import { BY_SYSTEM, NO_TOOL, toolsOf, type ToolKind, type ToolsReport, type ToolView } from '../../shared/tools';
import { managersOf } from './owners';
import { readMeta } from './read';
import { sessionOf } from './sessions';

/** What people put into a cluster; the rest is made out of it. */
const COUNTED = [
	'namespaces',
	'deployments.apps',
	'statefulsets.apps',
	'daemonsets.apps',
	'cronjobs.batch',
	'services',
	'ingresses.networking.k8s.io',
	'networkpolicies.networking.k8s.io',
	'horizontalpodautoscalers.autoscaling',
	'persistentvolumeclaims',
	'configmaps',
	'secrets',
];
const OWN: { tool: NonNullable<ToolView['tool']>; label: string; types: string[] }[] = [
	{ tool: 'argo', label: 'Argo CD', types: [ARGO_APP, 'applicationsets.argoproj.io'] },
	{ tool: 'kargo', label: 'Kargo', types: ['stages.kargo.akuity.io', 'warehouses.kargo.akuity.io'] },
	{ tool: 'flux', label: 'Flux', types: [KUSTOMIZATION, HELM_RELEASE] },
	{ tool: 'pulumi', label: 'Pulumi', types: ['stacks.pulumi.com'] },
	{ tool: 'terraform', label: 'Terraform', types: ['workspaces.app.terraform.io'] },
];

/** Only names, labels and who wrote them are read, never values. */
export async function tools(id: string): Promise<ToolsReport> {
	const session = sessionOf(id);
	const unread: string[] = [];
	const read = (type: string): ReturnType<typeof readMeta> =>
		readMeta(session, type).catch(() => {
			unread.push(type);
			return [];
		});
	const found = new Map<string, ToolView>();
	const viewOf = (label: string, tool?: ToolView['tool']): ToolView => {
		const view = found.get(label) ?? { label, total: 0, kinds: [], own: [] };
		if (tool) view.tool = tool;
		found.set(label, view);
		return view;
	};
	const releases = new Set<string>();
	const [lists] = await Promise.all([
		Promise.all(
			COUNTED.map(async type => {
				const objects = (await read(type)).map(o => o.metadata);
				return { type, objects, managers: await managersOf(session, objects) };
			}),
		),
		Promise.all(
			OWN.flatMap(o =>
				o.types.map(async type => {
					const count = (await read(type)).length;
					if (count) viewOf(o.label, o.tool).own.push({ type, count });
				}),
			),
		),
	]);
	for (const { type, objects, managers } of lists) {
		const counts = new Map<string, number>();
		objects.forEach((metadata, i) => {
			const manager = managers[i];
			for (const label of toolsOf(manager, type, metadata.namespace, metadata.name)) {
				counts.set(label, (counts.get(label) ?? 0) + 1);
				if (label === 'Helm') viewOf(label, 'helm');
				else if (manager?.tool) viewOf(label, manager.tool);
			}
			if (manager?.release) releases.add(`${manager.release.namespace ?? metadata.namespace}/${manager.release.name}`);
		});
		for (const [label, count] of counts) {
			const view = viewOf(label);
			view.total += count;
			view.kinds.push({ type, count });
		}
	}
	if (releases.size) viewOf('Helm', 'helm').own.push({ type: HELM_RELEASES, count: releases.size });
	const bySize = (a: ToolKind, b: ToolKind): number => b.count - a.count;
	for (const view of found.values()) {
		view.kinds.sort(bySize);
		view.own.sort(bySize);
	}
	const none = found.get(NO_TOOL) ?? { label: NO_TOOL, total: 0, kinds: [], own: [] };
	return {
		// The tools known by name before operators and labels.
		tools: [...found.values()].filter(v => v.label !== NO_TOOL && v.label !== BY_SYSTEM).sort((a, b) => Number(!!b.tool) - Number(!!a.tool) || b.total - a.total || a.label.localeCompare(b.label)),
		none,
		unread,
	};
}
