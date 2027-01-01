<script setup lang="ts">
	import { computed, ref, shallowRef, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import type { Cluster } from '../../../shared/ipc';
	import { WHOLE_CLUSTER, type ClusterObservability, type NodeLoad, type WorkloadLoad } from '../../../shared/k8s';
	import NotConnected from '../workspace/NotConnected.vue';
	import CourseCharts, { type CourseChart } from '../resources/CourseCharts.vue';
	import NodePools from './NodePools.vue';
	import VolumeList from '../resources/VolumeList.vue';
	import { useClusters } from '../../composables/useClusters';
	import { useCourse } from '../../composables/useCourse';
	import { usePolling } from '../../composables/usePolling';
	import { openObject } from '../../composables/useResourceActions';
	import { addSample, MEASURE_MS, samplesOf } from '../../composables/useUsage';
	import { useView } from '../../composables/useView';
	import { cleanError } from '../../errors';
	import { sumOf } from '../../nodePools';
	import { formatCount, formatCpu, formatMemory, formatRate } from '../../format';
	import { iconOf } from '../../resourceInfo';

	/** How busy the cluster is: over time, by node pool, by workload, and how full its volumes are. */
	const props = defineProps<{ cluster: Cluster }>();
	const { t } = useI18n();
	const { statusOf } = useClusters();
	const { view } = useView();
	const connected = computed(() => statusOf(props.cluster.id) === 'connected');
	const active = (): boolean => connected.value && view.value === 'workspace';

	const data = shallowRef<ClusterObservability | null>(null);
	const error = ref<string | null>(null);
	const total = (pick: (n: NodeLoad) => number | null): number | null => sumOf(data.value?.nodes ?? [], pick);
	async function load(): Promise<void> {
		const { id } = props.cluster;
		try {
			const found = await window.api.k8s.observability(id);
			if (id !== props.cluster.id) return;
			data.value = found;
			error.value = null;
			addSample(`${id}/cluster`, { at: Date.now(), cpu: total(n => n.cpu.used), memory: total(n => n.memory.used), received: found.received, sent: found.sent });
		} catch (err) {
			if (id === props.cluster.id && connected.value) error.value = cleanError(err);
		}
	}
	usePolling(load, active, MEASURE_MS);
	watch(
		() => props.cluster.id,
		() => {
			data.value = null;
			error.value = null;
			if (active()) void load();
		},
	);
	defineExpose({ load });

	const course = useCourse(
		() => props.cluster.id,
		() => WHOLE_CLUSTER,
		() => samplesOf(`${props.cluster.id}/cluster`),
		active,
	);
	const { points } = course;
	const charts = computed<CourseChart[]>(() => {
		const all = (pick: (n: NodeLoad) => number): CourseChart['bounds'] => [{ key: 'limit', name: t('usage.capacity'), value: total(pick) ?? 0 }];
		return [
			{ key: 'cpu', label: 'CPU', format: formatCpu, bounds: all(n => n.cpu.allocatable) },
			{ key: 'memory', label: t('clusterPage.memory'), format: formatMemory, bounds: all(n => n.memory.allocatable) },
			{ key: 'received', label: t('usage.networkIn'), format: formatRate },
			{ key: 'sent', label: t('usage.networkOut'), format: formatRate },
		];
	});
	const hasCourse = computed(() => Object.values(points.value).some(p => p.length));

	// ---- who uses the most ----
	type Measure = 'cpu' | 'memory' | 'traffic' | 'restarts';
	const MEASURES: Measure[] = ['cpu', 'memory', 'traffic', 'restarts'];
	const MEASURE_LABEL = computed<Record<Measure, string>>(() => ({ cpu: 'CPU', memory: t('clusterPage.memory'), traffic: t('usage.network'), restarts: 'Restarts' }));
	const MEASURE_FORMAT: Record<Measure, (n: number) => string> = { cpu: formatCpu, memory: formatMemory, traffic: formatRate, restarts: formatCount };
	const measure = ref<Measure>('cpu');
	const TOP = 10;
	const top = computed(() =>
		(data.value?.workloads ?? [])
			.filter(w => w[measure.value])
			.sort((a, b) => b[measure.value]! - a[measure.value]!)
			.slice(0, TOP),
	);
	const most = computed(() => top.value[0]?.[measure.value] ?? 1);
	function requestOf(w: WorkloadLoad): string {
		if (measure.value !== 'cpu' && measure.value !== 'memory') return '';
		const request = w[`${measure.value}Request`];
		return request ? `${t('usage.requested')} ${MEASURE_FORMAT[measure.value](request)}` : t('observability.noRequest');
	}
	const VOLUMES_SHOWN = 20;
</script>

<template>
	<div class="h-full overflow-y-auto">
		<NotConnected v-if="!connected && !data" :cluster="cluster" />
		<p v-else-if="error && !data" class="px-6 py-5 font-mono text-xs text-danger" data-selectable>{{ error }}</p>
		<p v-else-if="!data" class="px-6 py-5 text-xs text-zinc-400">{{ t('common.loading') }}</p>
		<div v-else class="@container flex max-w-6xl flex-col gap-8 px-6 py-5 text-xs">
			<ul v-if="!data.measured || data.failures.length" class="flex flex-col gap-1 text-zinc-500" data-selectable>
				<li v-if="!data.measured">{{ t('observability.noMetrics') }}</li>
				<li v-for="f in data.failures" :key="f">{{ t('clusterPage.attention.failed', { detail: f }) }}</li>
			</ul>

			<CourseCharts v-if="hasCourse" :course="course" :charts="charts" />

			<section v-if="data.nodes.length">
				<h3 class="title">{{ t(data.nodes.some(n => n.pool) ? 'observability.pools' : 'observability.nodesTitle') }}</h3>
				<NodePools :cluster="cluster" :nodes="data.nodes" />
			</section>

			<section>
				<div class="mb-2 flex h-7 items-center">
					<h3 class="font-medium text-zinc-900">{{ t('observability.top') }}</h3>
					<div class="ml-auto flex rounded-lg bg-zinc-100 p-0.5" role="radiogroup" :aria-label="t('observability.top')">
						<button
							v-for="m in MEASURES"
							:key="m"
							type="button"
							role="radio"
							:aria-checked="measure === m"
							class="h-6 rounded-md px-2 text-[11px] transition-colors"
							:class="measure === m ? 'bg-white font-medium text-zinc-900 shadow-sm' : 'text-zinc-500 hover:text-zinc-900'"
							@click="measure = m"
						>
							{{ MEASURE_LABEL[m] }}
						</button>
					</div>
				</div>
				<ol v-if="top.length" class="divide-y divide-zinc-100 rounded-lg border border-zinc-200">
					<li v-for="w in top" :key="`${w.ref.type}/${w.ref.namespace}/${w.ref.name}`">
						<button type="button" class="grid h-9 w-full grid-cols-[minmax(0,1fr)_minmax(3rem,10rem)_5rem_8rem_3.5rem] items-center gap-3 px-3 text-left hover:bg-zinc-50" @click="openObject(cluster, w.ref)">
							<span class="flex min-w-0 items-center gap-2"
								><component :is="iconOf(w.ref.type)" class="size-3.5 shrink-0 text-zinc-400" /><span class="truncate text-zinc-900" :title="`${w.ref.namespace} / ${w.ref.name}`"
									><span class="text-zinc-400">{{ w.ref.namespace }} / </span>{{ w.ref.name }}</span
								></span
							>
							<span class="h-1.5 rounded-full bg-zinc-200" aria-hidden="true"><span class="block h-full min-w-1 rounded-full bg-sky-600" :style="{ width: `${(w[measure]! / most) * 100}%` }" /></span>
							<span class="text-right text-zinc-900 tabular-nums">{{ MEASURE_FORMAT[measure](w[measure]!) }}</span>
							<span class="truncate text-right text-zinc-500 tabular-nums">{{ requestOf(w) }}</span>
							<span class="text-right text-zinc-500 tabular-nums">{{ t('clusterPage.podCount', { n: w.pods }, w.pods) }}</span>
						</button>
					</li>
				</ol>
				<p v-else class="rounded-lg border border-zinc-200 px-3 py-3 text-zinc-500">{{ t(measure === 'restarts' ? 'observability.noRestarts' : 'usage.measuring') }}</p>
			</section>

			<section v-if="data.volumes.length">
				<h3 class="title"
					>Volumes <span class="font-normal text-zinc-500">{{ data.volumes.length }}</span></h3
				>
				<VolumeList :cluster="cluster" :volumes="data.volumes.slice(0, VOLUMES_SHOWN)" namespaced />
				<p v-if="data.volumes.length > VOLUMES_SHOWN" class="mt-2 text-[11px] text-zinc-500">{{ t('observability.fullestVolumes', { n: VOLUMES_SHOWN }) }}</p>
			</section>
		</div>
	</div>
</template>

<style scoped>
	@reference '../../style.css';

	.title {
		@apply mb-2 font-medium text-zinc-900;
	}
</style>
