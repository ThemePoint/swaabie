<script setup lang="ts">
	import { computed, shallowRef } from 'vue';
	import { useI18n } from 'vue-i18n';
	import type { Cluster } from '../../../shared/ipc';
	import type { ObjectRef, ObjectStats, ObjectUsage, Termination, UsagePoint, UsageRow } from '../../../shared/k8s';
	import { SCALED, type AutoscalingReport, type ScaleTrigger } from '../../../shared/autoscaling';
	import { includes } from '../../../shared/k8s';
	import { CircleAlert, Lightbulb, TriangleAlert } from 'lucide-vue-next';
	import UsageBar from './UsageBar.vue';
	import UsageTiles, { type Tile } from './UsageTiles.vue';
	import CourseCharts, { type CourseChart } from './CourseCharts.vue';
	import VolumeList from './VolumeList.vue';
	import { useClusters } from '../../composables/useClusters';
	import { usePolling } from '../../composables/usePolling';
	import { targetName } from '../../scaleTargets';
	import { useCourse } from '../../composables/useCourse';
	import { now } from '../../composables/useNow';
	import { openObject } from '../../composables/useResourceActions';
	import { averageOf, type UsageSample } from '../../composables/useUsage';
	import { formatAge, formatCpu, formatDateTime, formatMemory, formatPercent, formatRate } from '../../format';
	import { fillLevel, levelOf, scalingsOf, type Bound, type Level, type Mark } from '../../usageLevels';

	/** What can be measured about an object, now and over time: CPU, memory, pods, network, disks and restarts. */
	const props = defineProps<{ cluster: Cluster; target: ObjectRef; usage: ObjectUsage | null; stats: ObjectStats | null; history: UsageSample[]; loaded: boolean; visible: boolean; error: string | null }>();
	const { t } = useI18n();
	type Measure = 'cpu' | 'memory';
	const MEASURES: Measure[] = ['cpu', 'memory'];
	const NOTE: Record<'ok' | 'warn' | 'bad', string> = { ok: 'bg-zinc-100 text-zinc-700', warn: 'bg-amber-50 text-amber-800', bad: 'bg-rose-50 text-rose-700' };
	interface Note {
		level: Level;
		text: string;
	}
	const HOUR = 3_600_000;
	const isNode = computed(() => props.target.type === 'nodes');
	const isVolume = computed(() => props.target.type === 'persistentvolumeclaims' || props.target.type === 'persistentvolumes');
	const isPod = computed(() => props.target.type === 'pods');
	const limitLabel = computed(() => t(isNode.value ? 'usage.allocatable' : 'usage.limit'));
	const openPod = (name: string): void => openObject(props.cluster, { type: 'pods', namespace: props.target.namespace, name });

	const course = useCourse(
		() => props.cluster.id,
		() => props.target,
		() => props.history,
		() => props.visible,
	);
	const { points } = course;
	const cpu = computed(() => points.value.cpu);
	const memory = computed(() => points.value.memory);
	const scalings = computed(() => (props.usage?.replicas ? scalingsOf(points.value.pods) : []));

	// ---- bounds, and what it means to be beyond them ----
	const average = computed(() => (props.usage ? averageOf(props.usage) : null));
	function boundsOf(row: UsageRow | null, key: Measure): Bound[] {
		const request = row?.[`${key}Request`];
		const limit = row?.[`${key}Limit`];
		return [...(request ? [{ key: 'request' as const, name: t('usage.requested'), value: request }] : []), ...(limit ? [{ key: 'limit' as const, name: limitLabel.value, value: limit }] : [])];
	}
	const cpuBounds = computed(() => boundsOf(average.value, 'cpu'));
	const memoryBounds = computed(() => boundsOf(average.value, 'memory'));
	const podBounds = computed<Bound[]>(() => {
		const { autoscaler, desired } = props.usage?.replicas ?? {};
		if (!autoscaler) return desired ? [{ key: 'min', name: t('usage.desired'), value: desired }] : [];
		const min: Bound = { key: 'min', name: 'min', value: autoscaler.min };
		return autoscaler.max === autoscaler.min ? [min] : [min, { key: 'max', name: 'max', value: autoscaler.max }];
	});

	const formatOf = (key: Measure): ((value: number) => string) => (key === 'cpu' ? formatCpu : formatMemory);
	const shares = (row: UsageRow, key: Measure): string[] => [
		...boundsOf(row, key).map(b => t('usage.of', { percent: formatPercent(row[key] / b.value, 0), name: b.name, value: formatOf(key)(b.value) })),
		...(row[`${key}Limit`] ? [] : [t('usage.noLimit')]),
	];

	function note(key: Measure, points: UsagePoint[], bounds: Bound[], current: number): Note | null {
		const now = levelOf(current, bounds);
		if (now === 'bad') return { level: 'bad', text: t(isNode.value ? 'usage.nodeFull' : key === 'cpu' ? 'usage.cpuAtLimit' : 'usage.memoryAtLimit') };
		if (now === 'warn') return { level: 'warn', text: t(key === 'cpu' ? 'usage.cpuOver' : 'usage.memoryOver') };
		const most = Math.max(0, ...points.map(p => p.value));
		if (levelOf(most, bounds) === 'bad') return { level: 'warn', text: t('usage.wasAtLimit') };
		// Only said after a good while, since a quiet minute proves nothing.
		const request = bounds.find(b => b.key === 'request')?.value;
		if (!request || !points.length || points.at(-1)!.at - points[0].at < 0.9 * HOUR) return null;
		return most < request * 0.5 ? { level: 'ok', text: t('usage.wellBelow', { percent: formatPercent(most / request, 0) }) } : null;
	}

	const podNote = computed<Note | null>(() => {
		const replicas = props.usage?.replicas;
		if (!replicas) return null;
		const { running, desired, autoscaler } = replicas;
		if (desired !== null && running < desired) return { level: 'bad', text: t('usage.podsMissing', { running, desired }) };
		return autoscaler && autoscaler.max > autoscaler.min && running >= autoscaler.max ? { level: 'warn', text: t('usage.atMax') } : null;
	});

	// ---- the page: what stands out, now, the course, the parts ----
	const reasonOf = (x: Termination): string => x.reason || t('usage.exitCode', { code: x.exitCode });
	/** An end long ago is history, not news. */
	const RECENT = 24 * HOUR;
	const restartNote = computed<Note | null>(() => {
		const last = props.stats?.restarts?.last.filter(x => x.at && now.value - Date.parse(x.at) < RECENT) ?? [];
		const killed = last.find(x => x.reason === 'OOMKilled');
		if (killed) return { level: 'bad', text: t('usage.killed', { container: isPod.value ? killed.container : killed.pod, age: formatAge(killed.at, now.value) }) };
		const failed = last.find(x => x.exitCode !== 0);
		return failed ? { level: 'warn', text: t('usage.restarted', { container: isPod.value ? failed.container : failed.pod, age: formatAge(failed.at, now.value), reason: reasonOf(failed) }) } : null;
	});
	const DAY = 24 * HOUR;
	/** When a volume is full if it goes on like this; a guess worth making only from several hours. */
	function fullNote(used: number, capacity: number): Note | null {
		const disk = points.value.disk;
		const [first, last] = [disk[0], disk.at(-1)];
		const perMs = first && last && last.at - first.at >= 5 * HOUR ? (last.value - first.value) / (last.at - first.at) : 0;
		const days = perMs > 0 ? (capacity - used) / perMs / DAY : Infinity;
		return days < 30 ? { level: days < 3 ? 'bad' : 'warn', text: t('usage.fullIn', { n: Math.max(1, Math.round(days)) }, Math.max(1, Math.round(days))) } : null;
	}
	const diskNotes = computed<[string, Note | null][]>(() => {
		const { disk, volumes = [] } = props.stats ?? {};
		const full = (used: number, capacity: number): Note | null => {
			const level = fillLevel(used / capacity);
			return level === 'ok' ? null : { level, text: t('usage.filled', { percent: formatPercent(used / capacity, 0) }) };
		};
		if (!disk?.capacity) return volumes.map(v => [v.claim, full(v.used, v.capacity)]);
		const guess = isVolume.value ? fullNote(disk.used, disk.capacity) : null;
		return [
			[isVolume.value ? 'Volume' : t('usage.disk'), full(disk.used, disk.capacity)],
			[t('usage.forecast'), guess],
		];
	});
	const notes = computed(() => {
		const row = average.value;
		const found: [string, Note | null][] = [
			...(row
				? ([
						['CPU', note('cpu', cpu.value, cpuBounds.value, row.cpu)],
						[t('clusterPage.memory'), note('memory', memory.value, memoryBounds.value, row.memory)],
						['Pods', podNote.value],
					] as [string, Note | null][])
				: []),
			['Restarts', restartNote.value],
			...diskNotes.value,
		];
		const order: Level[] = ['bad', 'warn', 'ok'];
		return found.flatMap(([label, n]) => (n ? [{ label, ...n }] : [])).sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level));
	});
	/** Name and share of each bound: `request 900m` … `13 %`. */
	const rows = (row: UsageRow, key: Measure): [string, string][] => [
		...boundsOf(row, key).map((b): [string, string] => [`${b.name} ${formatOf(key)(b.value)}`, formatPercent(row[key] / b.value, 0)]),
		...(row[`${key}Limit`] ? [] : [[t('usage.noLimit'), ''] as [string, string]]),
	];
	const moreTiles = computed<Tile[]>(() => {
		const s = props.stats;
		if (!s) return [];
		const found: Tile[] = [];
		if (s.disk?.capacity) {
			const { used, capacity } = s.disk;
			const inodes = isVolume.value ? s.volumes[0] : undefined;
			found.push({
				key: 'disk',
				label: t(isVolume.value ? 'usage.used' : 'usage.disk'),
				value: formatMemory(used),
				raw: used,
				bounds: [{ key: 'capacity', name: '', value: capacity }],
				lines: [
					[t('usage.ofCapacity', { capacity: formatMemory(capacity) }), formatPercent(used / capacity, 0)],
					[t('usage.free'), formatMemory(capacity - used)],
					...(inodes?.inodes ? [['Inodes', formatPercent((inodes.inodesUsed ?? 0) / inodes.inodes, 0)] as [string, string]] : []),
				],
			});
		}
		if (!isVolume.value && !s.error)
			found.push({
				key: 'network',
				label: t('usage.network'),
				value: s.received === null ? '…' : formatRate(s.received + (s.sent ?? 0)),
				raw: 0,
				bounds: [],
				lines:
					s.received === null
						? [[t('usage.measuring'), '']]
						: [
								[t('usage.received'), formatRate(s.received)],
								[t('usage.sent'), formatRate(s.sent ?? 0)],
							],
			});
		if (s.restarts) {
			const last = s.restarts.last[0];
			found.push({ key: 'restarts', label: 'Restarts', value: String(s.restarts.count), raw: 0, bounds: [], lines: last ? [[reasonOf(last), formatAge(last.at, now.value)]] : [] });
		}
		if (s.disk && !s.disk.capacity) found.push({ key: 'scratch', label: t('usage.scratch'), value: formatMemory(s.disk.used), raw: 0, bounds: [], lines: [[t('usage.scratchHint'), '']] });
		return found;
	});
	const tiles = computed<Tile[]>(() => {
		const row = average.value;
		const replicas = props.usage?.replicas;
		if (!row) return moreTiles.value;
		const { autoscaler, desired, running } = replicas ?? {};
		return [
			{ key: 'cpu', label: 'CPU', value: formatCpu(row.cpu), raw: row.cpu, bounds: cpuBounds.value, lines: rows(row, 'cpu') },
			{ key: 'memory', label: t('clusterPage.memory'), value: formatMemory(row.memory), raw: row.memory, bounds: memoryBounds.value, lines: rows(row, 'memory') },
			...(replicas
				? [
						{
							key: 'pods',
							label: 'Pods',
							value: String(running),
							raw: running!,
							bounds: podBounds.value,
							lines: [...(typeof desired === 'number' ? [[t('usage.desired'), String(desired)]] : []), ...(autoscaler ? [['Autoscaler', `${autoscaler.min}–${autoscaler.max}`]] : [])] as [string, string][],
						},
					]
				: []),
			...moreTiles.value,
		];
	});
	const scalingCount = computed(() => t('usage.scalings', { n: scalings.value.length }, scalings.value.length));
	// ---- what autoscalers aim at, and when they acted ----
	const { statusOf } = useClusters();
	const scaling = shallowRef<AutoscalingReport | null>(null);
	usePolling(
		async () => void (scaling.value = await window.api.k8s.autoscaling(props.cluster.id, { ...props.target }).catch(() => scaling.value)),
		() => props.visible && includes(SCALED, props.target.type) && statusOf(props.cluster.id) === 'connected',
		15_000,
	);
	const scaledAt = (key: Measure): Bound[] => {
		const wanted = scaling.value?.hpa?.targets.find(x => x.name === key);
		const request = average.value?.[`${key}Request`];
		const value = !wanted ? null : wanted.unit !== 'percent' ? wanted.target : request ? (request * wanted.target) / 100 : null;
		const advice = (scaling.value?.vpa?.advice ?? []).filter(a => a.resource === key).reduce((n, a) => n + a.target, 0);
		return [...(value ? [{ key: 'target' as const, name: 'HPA', value }] : []), ...(advice ? [{ key: 'advice' as const, name: 'VPA', value: advice }] : [])];
	};
	function triggerText(x: ScaleTrigger): string {
		if (x.by === 'vpa') return t(`autoscaling.triggers.${x.why === 'resized' ? 'resized' : 'evicted'}`, { pod: x.pod ?? '' });
		const size = x.size ?? '?';
		if (x.by === 'keda') return t(`autoscaling.triggers.${x.why === 'stopped' ? 'stopped' : x.metric ? 'startedBy' : 'started'}`, { from: x.from ?? '?', size, metric: x.metric ?? '' });
		if (x.why === 'above' && x.metric) return t('autoscaling.triggers.above', { size, metric: targetName({ name: x.metric, unit: 'number', current: null, target: 0 }) });
		return x.why === 'below' || x.why === 'min' || x.why === 'max' ? t(`autoscaling.triggers.${x.why}`, { size }) : `HPA: ${x.message}`;
	}
	const marks = computed<Mark[]>(() => (scaling.value?.triggers ?? []).map(x => ({ at: x.at, text: triggerText(x) })));

	const perPod = (label: string): string => (props.usage?.replicas ? `${label} ${t('usage.perPod')}` : label);

	const charts = computed<CourseChart[]>(() => [
		{ key: 'cpu', label: perPod('CPU'), format: formatCpu, bounds: [...cpuBounds.value, ...scaledAt('cpu')] },
		{ key: 'memory', label: perPod(t('clusterPage.memory')), format: formatMemory, bounds: [...memoryBounds.value, ...scaledAt('memory')] },
		...(props.usage?.replicas ? [{ key: 'pods' as const, label: 'Pods', format: String, bounds: podBounds.value, stepped: true, scalings: scalings.value, summary: scalings.value.length ? scalingCount.value : t('usage.notScaled') }] : []),
		{ key: 'received', label: t('usage.networkIn'), format: formatRate },
		{ key: 'sent', label: t('usage.networkOut'), format: formatRate },
		{
			key: 'disk',
			label: t(isVolume.value ? 'usage.used' : props.stats?.disk?.capacity ? 'usage.disk' : 'usage.scratch'),
			format: formatMemory,
			bounds: props.stats?.disk?.capacity ? [{ key: 'capacity', name: t('usage.capacity'), value: props.stats.disk.capacity }] : [],
		},
	]);
	const hasCourse = computed(() => Object.values(points.value).some(p => p.length));
</script>

<template>
	<div class="@container px-4 py-4 text-xs">
		<p v-if="error" class="mb-4 font-mono text-danger" data-selectable>{{ error }}</p>
		<p v-if="!loaded" class="text-zinc-400">{{ t('common.loading') }}</p>
		<p v-else-if="isVolume && !stats?.disk && !error" class="py-6 text-center text-zinc-500">{{ t('usage.notMounted') }}</p>
		<p v-else-if="!tiles.length && !error" class="py-6 text-center text-zinc-400">{{ t('usage.none') }}</p>
		<div v-else-if="tiles.length" class="flex flex-col gap-6">
			<ul v-if="notes.length" class="flex flex-col gap-1.5" data-selectable>
				<li v-for="n in notes" :key="n.label" class="flex items-start gap-2 rounded-lg px-3 py-2" :class="NOTE[n.level]">
					<component :is="n.level === 'bad' ? CircleAlert : n.level === 'warn' ? TriangleAlert : Lightbulb" class="mt-px size-3.5 shrink-0" />
					<span
						><span class="font-medium">{{ n.label }}:</span> {{ n.text }}</span
					>
				</li>
			</ul>

			<section>
				<h3 class="section-title">
					{{ t('usage.now') }}<span v-if="usage?.replicas && usage.parts.length > 1" class="ml-1.5 font-normal text-zinc-500">{{ t('usage.averageOf', { n: usage.parts.length }) }}</span>
				</h3>
				<UsageTiles :tiles="tiles" />
			</section>

			<p v-if="stats?.error" class="-mt-4 text-[11px] text-zinc-500" data-selectable>{{ t('usage.noKubelet', { error: stats.error }) }}</p>

			<CourseCharts v-if="hasCourse" :course="course" :charts="charts" :marks="marks" />

			<section v-if="scaling?.hpa || scaling?.vpa || scaling?.keda">
				<h3 class="section-title">{{ t('autoscaling.triggers.title') }}</h3>
				<p v-if="!marks.length" class="text-zinc-500">{{ t('autoscaling.triggers.none') }}</p>
				<ul v-else class="divide-y divide-zinc-100 rounded-lg border border-zinc-200" data-selectable>
					<li v-for="m in marks" :key="`${m.at}${m.text}`" class="flex items-center gap-3 px-3 py-2">
						<span class="min-w-0 flex-1 break-words text-zinc-900">{{ m.text }}</span>
						<span class="shrink-0 text-zinc-500 tabular-nums" :title="formatDateTime(new Date(m.at).toISOString())">{{ formatAge(new Date(m.at).toISOString(), now) }}</span>
					</li>
				</ul>
			</section>

			<section v-if="stats?.volumes.length && !isVolume">
				<h3 class="section-title"
					>Volumes <span class="font-normal text-zinc-500">{{ stats.volumes.length }}</span></h3
				>
				<VolumeList :cluster="cluster" :volumes="stats.volumes" />
			</section>

			<section v-if="stats?.restarts?.last.length">
				<h3 class="section-title">{{ t('usage.lastEnds') }}</h3>
				<ul class="divide-y divide-zinc-100 rounded-lg border border-zinc-200" data-selectable>
					<li v-for="x in stats.restarts.last" :key="`${x.pod}/${x.container}`" class="flex items-center gap-3 px-3 py-2">
						<span class="min-w-0 truncate text-zinc-900" :title="`${x.pod} / ${x.container}`">{{ isPod ? x.container : x.pod }}</span>
						<span class="ml-auto shrink-0" :class="x.reason === 'OOMKilled' ? 'text-rose-600' : x.exitCode ? 'text-amber-700' : 'text-zinc-500'"
							>{{ reasonOf(x) }}<template v-if="x.reason && x.exitCode"> ({{ x.exitCode }})</template></span
						>
						<span class="w-20 shrink-0 text-right text-zinc-500 tabular-nums">{{ t('object.restarts', { n: x.restarts }, x.restarts) }}</span>
						<span class="w-12 shrink-0 text-right text-zinc-500 tabular-nums">{{ formatAge(x.at, now) }}</span>
					</li>
				</ul>
			</section>

			<section v-if="usage?.parts.length">
				<h3 class="section-title"
					>{{ isPod ? 'Container' : 'Pods' }} <span class="font-normal text-zinc-500">{{ usage.parts.length }}</span></h3
				>
				<ul class="divide-y divide-zinc-100 rounded-lg border border-zinc-200" data-selectable>
					<li v-for="p in usage.parts" :key="p.name" class="grid grid-cols-1 gap-x-4 gap-y-1.5 px-3 py-2 @xl:grid-cols-2 @xl:items-center">
						<span v-if="isPod" class="truncate text-zinc-900" :title="p.name">{{ p.name }}</span>
						<button v-else type="button" class="truncate text-left text-zinc-900 hover:underline" :title="p.name" @click="openPod(p.name)">{{ p.name }}</button>
						<span class="grid grid-cols-2 gap-4">
							<span v-for="key in MEASURES" :key="key" class="flex items-center gap-2" :title="shares(p, key).join(' · ')">
								<UsageBar class="min-w-0 flex-1" :value="p[key]" :bounds="boundsOf(p, key)" />
								<span class="w-14 shrink-0 text-right whitespace-nowrap text-zinc-700 tabular-nums">{{ formatOf(key)(p[key]) }}</span>
							</span>
						</span>
					</li>
				</ul>
			</section>
		</div>
	</div>
</template>

<style scoped>
	@reference '../../style.css';

	.section-title {
		@apply mb-2 text-xs font-medium text-zinc-900;
	}
</style>
