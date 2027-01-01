import { NO_POOL, NODE_POOLS, selectorOf, USAGE_RANGES, type KubeObject, type ObjectRef, type UsageHistory, type UsagePoint, type UsageRange } from '../../shared/k8s';
import { pathOfRef } from '../k8s/resources';
import { clusterOf, sessionOf } from '../k8s/sessions';
import { findTool } from './cloudTools';
import { googleGet } from './googleApi';

/** GKE reports the usage of every container to Cloud Monitoring, which keeps it for weeks; the cluster only knows the present. */

interface TimeSeries {
	timeSeries?: { points: { interval: { endTime: string }; value: { doubleValue?: number; int64Value?: string } }[] }[];
}

/** New values show up there after up to four minutes; before that a sum would miss some containers. */
const DELAY_MS = 4 * 60_000;
const SAMPLE_MS = 60_000;
const quote = (value: string): string => JSON.stringify(value);

/** The time series of an object. By label rather than by name, so pods from before the last rollout count too. */
async function filterOf(id: string, ref: ObjectRef): Promise<{ scope: 'node' | 'container'; filter: string } | null> {
	if (ref.type === 'cluster') return { scope: 'node', filter: '' };
	// By label as well: nodes the autoscaler has taken away since still count.
	if (ref.type === NODE_POOLS) return ref.name === NO_POOL ? null : { scope: 'node', filter: `metadata.user_labels."cloud.google.com/gke-nodepool"=${quote(ref.name)}` };
	if (ref.type === 'nodes') return { scope: 'node', filter: `resource.labels.node_name=${quote(ref.name)}` };
	const inNamespace = `resource.labels.namespace_name=${quote(ref.namespace ?? '')}`;
	if (ref.type === 'pods') return { scope: 'container', filter: `${inNamespace} AND resource.labels.pod_name=${quote(ref.name)}` };
	const session = sessionOf(id);
	const object = await session.http.json<KubeObject>(pathOfRef(session, ref));
	const raw = object.spec?.selector;
	// Selectors with expressions have no counterpart there.
	if (!selectorOf(object) || raw.matchExpressions?.length) return null;
	const labels = Object.entries((raw.matchLabels ?? raw) as Record<string, string>);
	return { scope: 'container', filter: [inNamespace, ...labels.map(([k, v]) => `metadata.user_labels.${quote(k)}=${quote(v)}`)].join(' AND ') };
}

/** Where a cluster is in Google Cloud; null when it is not on GKE or gcloud is missing. */
export function googleCluster(id: string): { project: string; location: string; name: string } | null {
	// `gcloud container clusters get-credentials` and the import name contexts like this.
	const [, project, location, name] = /^gke_([^_]+)_([^_]+)_(.+)$/.exec(clusterOf(id).context ?? '') ?? [];
	return project && findTool('gcloud') ? { project, location, name } : null;
}

/** Null: the cluster is not on GKE, gcloud is missing, or the object can not be found there. */
export async function googleUsage(id: string, ref: ObjectRef, range: UsageRange): Promise<UsageHistory | null> {
	const cluster = googleCluster(id);
	if (!cluster || !(range in USAGE_RANGES)) return null;
	const { project, location, name } = cluster;

	const { spanMs, stepMs } = USAGE_RANGES[range];
	const end = Math.floor((Date.now() - DELAY_MS) / stepMs) * stepMs;
	const read = async (scope: 'node' | 'container' | 'pod', metric: string, aligner: string, filter: string, more: Record<string, string> = {}): Promise<UsagePoint[]> => {
		const query = new URLSearchParams({
			filter: [`metric.type="kubernetes.io/${scope}/${metric}" AND resource.type="k8s_${scope}" AND resource.labels.cluster_name=${quote(name)} AND resource.labels.location=${quote(location)}`, filter].filter(Boolean).join(' AND '),
			'interval.startTime': new Date(end - spanMs).toISOString(),
			'interval.endTime': new Date(end).toISOString(),
			'aggregation.alignmentPeriod': `${stepMs / 1000}s`,
			'aggregation.perSeriesAligner': aligner,
			'aggregation.crossSeriesReducer': 'REDUCE_SUM',
			...more,
		});
		const found = await googleGet<TimeSeries>(`https://monitoring.googleapis.com/v3/projects/${encodeURIComponent(project)}/timeSeries?${query}`, project);
		// Newest first, as it comes.
		return (found.timeSeries?.[0]?.points ?? []).map(p => ({ at: Date.parse(p.interval.endTime), value: p.value.doubleValue ?? Number(p.value.int64Value ?? 0) })).reverse();
	};
	if (ref.type === 'persistentvolumeclaims' || ref.type === 'persistentvolumes') {
		const claim = ref.type === 'persistentvolumes' ? (await sessionOf(id).http.json<KubeObject>(pathOfRef(sessionOf(id), ref))).spec?.claimRef : ref;
		if (!claim) return null;
		// Several pods may report the same volume.
		const filter = `metric.labels.persistentvolumeclaim_namespace=${quote(claim.namespace ?? '')} AND metric.labels.persistentvolumeclaim_name=${quote(claim.name)}`;
		return { cpu: [], memory: [], pods: [], received: [], sent: [], disk: await read('pod', 'volume/used_bytes', 'ALIGN_MEAN', filter, { 'aggregation.crossSeriesReducer': 'REDUCE_MAX' }) };
	}
	const series = await filterOf(id, ref);
	if (!series) return null;
	const { scope, filter } = series;
	const onNode = scope === 'node';
	// First each pod for itself, then all of them together.
	const acrossPods = (reducer: string): Record<string, string> =>
		onNode
			? {}
			: {
					'aggregation.groupByFields': 'resource.labels.pod_name',
					'secondaryAggregation.alignmentPeriod': `${stepMs / 1000}s`,
					'secondaryAggregation.perSeriesAligner': 'ALIGN_MEAN',
					'secondaryAggregation.crossSeriesReducer': reducer,
				};
	// The rest is worth showing without.
	const optional = (run: Promise<UsagePoint[]>): Promise<UsagePoint[]> => run.catch(() => []);
	const [cpu, memory, reports, received, sent, disk] = await Promise.all([
		read(scope, 'cpu/core_usage_time', 'ALIGN_RATE', filter, acrossPods('REDUCE_MEAN')),
		// What can not be freed on demand: the same the metrics server counts.
		read(scope, 'memory/used_bytes', 'ALIGN_MEAN', [filter, 'metric.labels.memory_type="non-evictable"'].filter(Boolean).join(' AND '), acrossPods('REDUCE_MEAN')),
		// Every running pod reports once a minute, so the reports of a step give the average number of pods in it.
		onNode ? [] : optional(read(scope, 'uptime', 'ALIGN_COUNT', filter, { ...acrossPods('REDUCE_SUM'), 'aggregation.crossSeriesReducer': 'REDUCE_MAX' })),
		optional(read(onNode ? 'node' : 'pod', 'network/received_bytes_count', 'ALIGN_RATE', filter)),
		optional(read(onNode ? 'node' : 'pod', 'network/sent_bytes_count', 'ALIGN_RATE', filter)),
		// Of a pool the fullest node, since a sum would hide it.
		ref.type === 'nodes' || ref.type === NODE_POOLS ? optional(read('node', 'ephemeral_storage/used_bytes', 'ALIGN_MEAN', filter, { 'aggregation.crossSeriesReducer': 'REDUCE_MAX' })) : [],
	]);
	return { cpu, memory, pods: reports.map(p => ({ at: p.at, value: Math.round(p.value / (stepMs / SAMPLE_MS)) })), received, sent, disk };
}

/** The most a container of a workload used in the last seven days, in the busiest of its pods. */
export interface Peak {
	namespace: string;
	kind: string;
	name: string;
	container: string;
	resource: 'cpu' | 'memory';
	peak: number;
}
interface PeakSeries {
	timeSeries?: { resource: { labels: Record<string, string> }; metadata?: { systemLabels?: Record<string, string> }; points: { value: { doubleValue?: number; int64Value?: string } }[] }[];
	nextPageToken?: string;
}

const WEEK_MS = 7 * 24 * 3_600_000;
/** A week changes little within this time. */
const PEAKS_MS = 30 * 60_000;
const peaks = new Map<string, { at: number; found: Promise<Peak[]> }>();

/** All workloads of a cluster with one question per resource: averages over five minutes, and of those the highest. */
export function googlePeaks(id: string): Promise<Peak[]> {
	const cluster = googleCluster(id);
	if (!cluster) return Promise.resolve([]);
	const { project, location, name } = cluster;
	const key = `${project}/${location}/${name}`;
	const known = peaks.get(key);
	if (known && Date.now() - known.at < PEAKS_MS) return known.found;
	const end = Math.floor((Date.now() - DELAY_MS) / 300_000) * 300_000;
	const read = async (resource: Peak['resource'], metric: string, aligner: string, extra: string = ''): Promise<Peak[]> => {
		const query = new URLSearchParams({
			filter: `metric.type="kubernetes.io/container/${metric}"${extra} AND resource.type="k8s_container" AND resource.labels.cluster_name=${quote(name)} AND resource.labels.location=${quote(location)}`,
			'interval.startTime': new Date(end - WEEK_MS).toISOString(),
			'interval.endTime': new Date(end).toISOString(),
			'aggregation.alignmentPeriod': '300s',
			'aggregation.perSeriesAligner': aligner,
			'aggregation.crossSeriesReducer': 'REDUCE_MAX',
			'secondaryAggregation.alignmentPeriod': `${WEEK_MS / 1000}s`,
			'secondaryAggregation.perSeriesAligner': 'ALIGN_MAX',
		});
		for (const field of ['resource.labels.namespace_name', 'metadata.system_labels.top_level_controller_type', 'metadata.system_labels.top_level_controller_name', 'resource.labels.container_name'])
			query.append('aggregation.groupByFields', field);
		const found: Peak[] = [];
		let page = '';
		do {
			if (page) query.set('pageToken', page);
			const answer = await googleGet<PeakSeries>(`https://monitoring.googleapis.com/v3/projects/${encodeURIComponent(project)}/timeSeries?${query}`, project);
			for (const s of answer.timeSeries ?? []) {
				const { top_level_controller_type: kind, top_level_controller_name: owner } = s.metadata?.systemLabels ?? {};
				const peak = Math.max(...s.points.map(p => p.value.doubleValue ?? Number(p.value.int64Value ?? 0)));
				if (kind && owner && Number.isFinite(peak)) found.push({ namespace: s.resource.labels.namespace_name, kind, name: owner, container: s.resource.labels.container_name, resource, peak });
			}
			page = answer.nextPageToken ?? '';
		} while (page);
		return found;
	};
	const found = Promise.all([read('cpu', 'cpu/core_usage_time', 'ALIGN_RATE'), read('memory', 'memory/used_bytes', 'ALIGN_MAX', ' AND metric.labels.memory_type="non-evictable"')]).then(r => r.flat());
	const entry = { at: Date.now(), found };
	peaks.set(key, entry);
	found.catch(() => peaks.get(key) === entry && peaks.delete(key));
	return found;
}
