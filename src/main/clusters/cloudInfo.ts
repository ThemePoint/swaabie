import type { KubeObject } from '../../shared/k8s';
import { nodeInfo, type CloudInfo, type GkeInfo } from '../../shared/providers';
import { readAll } from '../k8s/overview';
import { clusterOf, sessionOf } from '../k8s/sessions';
import { googleGet } from './googleApi';
import { googleCluster } from './googleUsage';

/** Where a cluster runs: from its name, its nodes, and for GKE from Google Cloud itself. */

interface GkeDetails {
	releaseChannel?: { channel?: string };
	autopilot?: { enabled?: boolean };
	nodePools?: { version?: string }[];
	maintenancePolicy?: { window?: { dailyMaintenanceWindow?: { startTime: string }; recurringWindow?: { window?: { startTime: string; endTime: string }; recurrence?: string } } };
}
interface GkeUpgrades {
	minorTargetVersion?: string;
	patchTargetVersion?: string;
	endOfStandardSupportTimestamp?: string;
}

async function gkeInfo(at: { project: string; location: string; name: string }): Promise<GkeInfo> {
	const url = `https://container.googleapis.com/v1/projects/${encodeURIComponent(at.project)}/locations/${encodeURIComponent(at.location)}/clusters/${encodeURIComponent(at.name)}`;
	const [cluster, upgrades] = await Promise.all([googleGet<GkeDetails>(url, at.project), googleGet<GkeUpgrades>(`${url}:fetchClusterUpgradeInfo`, at.project).catch((): GkeUpgrades => ({}))]);
	const { recurringWindow, dailyMaintenanceWindow } = cluster.maintenancePolicy?.window ?? {};
	const maintenance = recurringWindow?.window
		? { start: recurringWindow.window.startTime, end: recurringWindow.window.endTime, rrule: recurringWindow.recurrence }
		: dailyMaintenanceWindow
			? { start: `1970-01-01T${dailyMaintenanceWindow.startTime}:00Z`, rrule: 'FREQ=DAILY' }
			: undefined;
	return {
		autopilot: cluster.autopilot?.enabled === true,
		channel: cluster.releaseChannel?.channel,
		nodeVersions: [...new Set((cluster.nodePools ?? []).flatMap(p => p.version ?? []))].sort(),
		upgradeTo: upgrades.minorTargetVersion || upgrades.patchTargetVersion || undefined,
		endOfSupport: upgrades.endOfStandardSupportTimestamp || undefined,
		maintenance,
	};
}

/** Null: nothing says which cloud it is, e.g. for a cluster of one's own. */
export async function cloudInfo(id: string): Promise<CloudInfo | null> {
	const cluster = clusterOf(id);
	const context = cluster.context ?? '';
	// Without the right to see nodes the name still tells something.
	const nodes: KubeObject[] = await readAll(sessionOf(id), '/api/v1/nodes').catch(() => []);
	const infos = nodes.map(n => nodeInfo(n.metadata.labels));
	const zones = [...new Set(infos.flatMap(n => n.zone ?? []))].sort();
	const types = new Map<string, { type: string; count: number; spot: number }>();
	for (const n of infos) {
		if (!n.machine) continue;
		const entry = types.get(n.machine) ?? { type: n.machine, count: 0, spot: 0 };
		entry.count++;
		if (n.spot) entry.spot++;
		types.set(n.machine, entry);
	}
	const shared = { zones, machines: [...types.values()].sort((a, b) => b.count - a.count) };
	const providerId = (nodes[0]?.spec?.providerID as string | undefined) ?? '';
	const region = nodes[0]?.metadata.labels?.['topology.kubernetes.io/region'] as string | undefined;
	const e = encodeURIComponent;

	const google = /^gke_([^_]+)_([^_]+)_(.+)$/.exec(context);
	if (google || providerId.startsWith('gce://')) {
		const [, project = providerId.split('/')[2], location, name] = google ?? [];
		const info: CloudInfo = { provider: 'google', account: project, region: region ?? location?.replace(/-[a-z]$/, ''), ...shared };
		if (name) info.consoleUrl = `https://console.cloud.google.com/kubernetes/clusters/details/${e(location)}/${e(name)}/details?project=${e(project)}`;
		const known = googleCluster(id);
		if (known) {
			try {
				info.gke = await gkeInfo(known);
			} catch (err) {
				info.error = (err as Error).message;
			}
		}
		return info;
	}

	const arn = /^arn:aws[\w-]*:eks:([^:]+):(\d+):cluster\/(.+)$/.exec(context);
	const host = URL.canParse(cluster.server) ? new URL(cluster.server).hostname : '';
	const eks = /\.([a-z0-9-]+)\.eks\.amazonaws\.com$/.exec(host);
	if (arn || eks || providerId.startsWith('aws://')) {
		const at = arn?.[1] ?? eks?.[1] ?? region;
		return { provider: 'aws', account: arn?.[2], region: at, ...(arn ? { consoleUrl: `https://${at}.console.aws.amazon.com/eks/clusters/${e(arn[3])}?region=${e(arn[1])}` } : {}), ...shared };
	}

	if (/\.azmk8s\.(io|us|cn)$/.test(host) || providerId.startsWith('azure://')) {
		const [, subscription, nodeGroup] = /^azure:\/\/\/subscriptions\/([^/]+)\/resourceGroups\/([^/]+)/i.exec(providerId) ?? [];
		// The nodes live in a group of their own, called MC_<group>_<cluster>_<region>.
		const suffix = `_${context}_${region}`.toLowerCase();
		const group = nodeGroup && /^mc_/i.test(nodeGroup) && nodeGroup.toLowerCase().endsWith(suffix) ? nodeGroup.slice(3, -suffix.length) : undefined;
		return {
			provider: 'azure',
			account: subscription,
			resourceGroup: group ?? nodeGroup,
			region,
			...(group ? { consoleUrl: `https://portal.azure.com/#resource/subscriptions/${e(subscription)}/resourceGroups/${e(group)}/providers/Microsoft.ContainerService/managedClusters/${e(context)}/overview` } : {}),
			...shared,
		};
	}
	return null;
}
