<script setup lang="ts">
	import { computed, ref, shallowRef } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Loader2, X } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import { NO_POOL, NODE_POOLS, type Load, type NodeLoad } from '../../../shared/k8s';
	import CourseCharts, { type CourseChart } from './CourseCharts.vue';
	import UsageBar from './UsageBar.vue';
	import UsageTiles, { type Tile } from './UsageTiles.vue';
	import { useClusters } from '../../composables/useClusters';
	import { useCourse } from '../../composables/useCourse';
	import { usePolling } from '../../composables/usePolling';
	import { openObject } from '../../composables/useResourceActions';
	import { addSample, MEASURE_MS, samplesOf } from '../../composables/useUsage';
	import { cleanError } from '../../errors';
	import { formatCpu, formatMemory, formatPercent, formatRate } from '../../format';
	import { poolsOf, sumOf } from '../../nodePools';
	import { TONE_DOT, TONE_TEXT, type Tone } from '../../resourceInfo';
	import type { Bound } from '../../usageLevels';

	/** A node pool next to the list, built like the panel of an object. It has no YAML and no events, since Kubernetes does not know it. */
	const props = defineProps<{ cluster: Cluster; name: string; visible: boolean }>();
	const emit = defineEmits<{ close: [] }>();
	const { t } = useI18n();
	const { statusOf } = useClusters();
	const SECTIONS = ['overview', 'usage'] as const;
	const section = ref<(typeof SECTIONS)[number]>('overview');
	const active = (): boolean => props.visible && statusOf(props.cluster.id) === 'connected';

	const nodes = shallowRef<NodeLoad[] | null>(null);
	const error = ref<string | null>(null);
	const pool = computed(() => poolsOf(nodes.value ?? []).find(p => p.name === props.name) ?? null);
	const traffic = (key: 'received' | 'sent'): number | null => sumOf(pool.value?.nodes ?? [], n => n[key]);
	const sampleKey = `${props.cluster.id}/${NODE_POOLS}/${props.name}`;
	// Measured from the start, so there is a course to see once the tab is opened.
	usePolling(
		async () => {
			try {
				nodes.value = (await window.api.k8s.observability(props.cluster.id)).nodes;
				error.value = null;
				const p = pool.value;
				if (p) addSample(sampleKey, { at: Date.now(), cpu: p.cpu.used, memory: p.memory.used, received: traffic('received'), sent: traffic('sent'), disk: p.disk?.used });
			} catch (err) {
				if (active()) error.value = cleanError(err);
			}
		},
		active,
		MEASURE_MS,
	);

	// ---- overview ----
	const facts = computed<{ label: string; value: string; tone?: Tone }[]>(() => {
		const p = pool.value;
		if (!p) return [];
		const ready = p.nodes.filter(n => n.ready).length;
		return [
			{ label: 'Ready', value: `${ready}/${p.nodes.length}`, tone: ready === p.nodes.length ? ('good' as const) : ready ? ('warn' as const) : ('bad' as const) },
			{ label: 'Machine', value: [p.machines.join(', '), p.spot ? 'Spot' : ''].filter(Boolean).join(' · ') },
			{ label: 'Zone', value: [...p.zones].sort().join(', ') },
			{ label: 'Version', value: p.versions.join(', ') },
			{ label: 'Pods', value: `${p.pods} / ${p.podLimit}` },
		].filter(f => f.value);
	});
	const toneOf = (n: NodeLoad): Tone => (!n.ready ? 'bad' : n.cordoned ? 'warn' : 'good');
	const statusOfNode = (n: NodeLoad): string => (!n.ready ? 'NotReady' : n.cordoned ? 'SchedulingDisabled' : 'Ready');
	/** What all of its nodes have in common. */
	const labels = computed(() => {
		const [first, ...rest] = pool.value?.nodes ?? [];
		return Object.entries(first?.labels ?? {})
			.filter(([k, v]) => rest.every(n => n.labels[k] === v))
			.sort(([a], [b]) => a.localeCompare(b));
	});

	// ---- observability ----
	/** As for a node: full is what counts. Using more than requested is no problem while there is room. */
	const boundsOf = (load: Load): Bound[] => (load.allocatable ? [{ key: 'limit', name: t('usage.allocatable'), value: load.allocatable }] : []);
	const loadTile = (key: 'cpu' | 'memory', label: string, load: Load, format: (n: number) => string): Tile => ({
		key,
		label,
		value: load.used === null ? '–' : format(load.used),
		raw: load.used ?? 0,
		bounds: boundsOf(load),
		lines: load.allocatable
			? [
					[`${t('usage.allocatable')} ${format(load.allocatable)}`, load.used === null ? '' : formatPercent(load.used / load.allocatable, 0)],
					[`${t('observability.reserved')} ${format(load.requested)}`, formatPercent(load.requested / load.allocatable, 0)],
				]
			: [],
	});
	const tiles = computed<Tile[]>(() => {
		const p = pool.value;
		if (!p) return [];
		const [received, sent] = [traffic('received'), traffic('sent')];
		return [
			loadTile('cpu', 'CPU', p.cpu, formatCpu),
			loadTile('memory', t('clusterPage.memory'), p.memory, formatMemory),
			{
				key: 'pods',
				label: 'Pods',
				value: String(p.pods),
				raw: p.pods,
				bounds: [{ key: 'limit', name: '', value: p.podLimit }],
				lines: [[t('usage.ofCapacity', { capacity: p.podLimit }), formatPercent(p.podLimit ? p.pods / p.podLimit : 0, 0)]],
			},
			...(p.disk
				? [
						{
							key: 'disk',
							label: t('usage.disk'),
							value: formatMemory(p.disk.used),
							raw: p.disk.used,
							bounds: [{ key: 'capacity' as const, name: '', value: p.disk.capacity }],
							lines: [[t('usage.ofCapacity', { capacity: formatMemory(p.disk.capacity) }), formatPercent(p.disk.used / p.disk.capacity, 0)], ...(p.nodes.length > 1 ? [[t('observability.fullest'), '']] : [])] as [string, string][],
						},
					]
				: []),
			{
				key: 'network',
				label: t('usage.network'),
				value: received === null ? '…' : formatRate(received + (sent ?? 0)),
				raw: 0,
				bounds: [],
				lines:
					received === null
						? [[t('usage.measuring'), '']]
						: [
								[t('usage.received'), formatRate(received)],
								[t('usage.sent'), formatRate(sent ?? 0)],
							],
			},
		];
	});
	const course = useCourse(
		() => props.cluster.id,
		() => ({ type: NODE_POOLS, name: props.name || NO_POOL }),
		() => samplesOf(sampleKey),
		() => active() && section.value === 'usage',
	);
	const { points } = course;
	const hasCourse = computed(() => Object.values(points.value).some(p => p.length));
	const charts = computed<CourseChart[]>(() => {
		const p = pool.value;
		return [
			{ key: 'cpu', label: 'CPU', format: formatCpu, bounds: p ? boundsOf(p.cpu) : [] },
			{ key: 'memory', label: t('clusterPage.memory'), format: formatMemory, bounds: p ? boundsOf(p.memory) : [] },
			{ key: 'received', label: t('usage.networkIn'), format: formatRate },
			{ key: 'sent', label: t('usage.networkOut'), format: formatRate },
			{ key: 'disk', label: `${t('usage.disk')}${p && p.nodes.length > 1 ? ` (${t('observability.fullest')})` : ''}`, format: formatMemory, bounds: p?.disk ? [{ key: 'capacity', name: t('usage.capacity'), value: p.disk.capacity }] : [] },
		];
	});
	const MEASURES = [
		['cpu', formatCpu],
		['memory', formatMemory],
	] as const;
	const openNode = (name: string): void => openObject(props.cluster, { type: 'nodes', name });
</script>

<template>
	<div class="flex h-full min-h-0 flex-col">
		<header class="flex shrink-0 items-start gap-1 border-b border-zinc-200 px-4 py-3">
			<div class="min-w-0 flex-1">
				<h2 class="truncate text-[13px] font-semibold text-zinc-900" :title="name" data-selectable>{{ name || t('observability.noPool') }}</h2>
				<p class="mt-1 flex flex-wrap items-center gap-x-3 font-mono text-[11px] text-zinc-500 tabular-nums">
					<span>Nodepool</span>
					<span v-if="pool">{{ t('observability.nodes', { n: pool.nodes.length }, pool.nodes.length) }}</span>
				</p>
			</div>
			<button type="button" class="grid size-7 shrink-0 place-items-center rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900" :title="t('common.close')" @click="emit('close')"><X class="size-3.5" /></button>
		</header>

		<nav class="flex h-9 shrink-0 items-stretch gap-4 overflow-x-auto overflow-y-hidden border-b border-zinc-200 px-4 text-xs [scrollbar-width:none]">
			<button
				v-for="s in SECTIONS"
				:key="s"
				type="button"
				class="inline-flex shrink-0 items-center gap-1.5 border-b-2 outline-none transition-colors focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-zinc-400"
				:class="section === s ? 'border-zinc-900 text-zinc-900' : 'border-transparent text-zinc-500 hover:text-zinc-800'"
				:aria-current="section === s ? 'page' : undefined"
				@click="section = s"
			>
				{{ t(`object.tabs.${s}`) }}
			</button>
		</nav>

		<p v-if="error" class="shrink-0 border-b border-zinc-200 bg-danger-soft px-4 py-2 font-mono text-xs text-danger" data-selectable>{{ error }}</p>
		<div v-if="!nodes" class="grid flex-1 place-items-center text-zinc-400"><Loader2 v-if="!error" class="size-4 animate-spin" /></div>
		<p v-else-if="!pool" class="px-4 py-6 text-center text-xs text-zinc-500">{{ t('observability.poolGone') }}</p>

		<div v-else-if="section === 'overview'" class="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-4 py-4 text-xs">
			<dl class="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-4 gap-y-1.5" data-selectable>
				<template v-for="f in facts" :key="f.label">
					<dt class="truncate text-zinc-500">{{ f.label }}</dt>
					<dd class="min-w-0 truncate font-mono" :class="f.tone ? TONE_TEXT[f.tone] : 'text-zinc-800'" :title="f.value">{{ f.value }}</dd>
				</template>
			</dl>

			<section>
				<h3 class="section-title"
					>Nodes <span class="font-normal text-zinc-400 tabular-nums">{{ pool.nodes.length }}</span></h3
				>
				<ul>
					<li v-for="n in pool.nodes" :key="n.name">
						<button type="button" class="flex h-8 w-full items-center gap-3 rounded px-1 text-left hover:bg-zinc-50" @click="openNode(n.name)">
							<span class="size-1.5 shrink-0 rounded-full" :class="TONE_DOT[toneOf(n)]" />
							<span class="min-w-0 flex-1 truncate font-medium text-zinc-800" :title="n.name">{{ n.name }}</span>
							<span class="shrink-0" :class="TONE_TEXT[toneOf(n)]">{{ statusOfNode(n) }}</span>
							<span class="w-14 shrink-0 text-right text-zinc-500 tabular-nums">{{ t('clusterPage.podCount', { n: n.pods }, n.pods) }}</span>
						</button>
					</li>
				</ul>
			</section>

			<section v-if="labels.length">
				<h3 class="section-title">Labels</h3>
				<div class="flex flex-wrap gap-1.5" data-selectable>
					<span v-for="[k, v] in labels" :key="k" class="max-w-full truncate rounded border border-zinc-200 bg-white px-1.5 py-0.5 font-mono text-[11px] text-zinc-700" :title="`${k}=${v}`"
						><span class="text-zinc-400">{{ k }}=</span>{{ v }}</span
					>
				</div>
			</section>
		</div>

		<div v-else class="min-h-0 flex-1 overflow-y-auto">
			<div class="@container flex flex-col gap-6 px-4 py-4 text-xs">
				<section>
					<h3 class="section-title">{{ t('usage.now') }}</h3>
					<UsageTiles :tiles="tiles" />
				</section>

				<CourseCharts v-if="hasCourse" :course="course" :charts="charts" />

				<section>
					<h3 class="section-title"
						>Nodes <span class="font-normal text-zinc-500">{{ pool.nodes.length }}</span></h3
					>
					<ul class="divide-y divide-zinc-100 rounded-lg border border-zinc-200" data-selectable>
						<li v-for="n in pool.nodes" :key="n.name" class="grid grid-cols-1 gap-x-4 gap-y-1.5 px-3 py-2 @xl:grid-cols-2 @xl:items-center">
							<button type="button" class="truncate text-left text-zinc-900 hover:underline" :title="n.name" @click="openNode(n.name)">{{ n.name }}</button>
							<span class="grid grid-cols-2 gap-4">
								<span v-for="[key, format] in MEASURES" :key="key" class="flex items-center gap-2">
									<UsageBar class="min-w-0 flex-1" :value="n[key].used ?? 0" :bounds="boundsOf(n[key])" />
									<span class="w-14 shrink-0 text-right whitespace-nowrap text-zinc-700 tabular-nums">{{ n[key].used === null ? '–' : format(n[key].used!) }}</span>
								</span>
							</span>
						</li>
					</ul>
				</section>
			</div>
		</div>
	</div>
</template>

<style scoped>
	@reference '../../style.css';

	.section-title {
		@apply mb-2 text-xs font-medium text-zinc-900;
	}
</style>
