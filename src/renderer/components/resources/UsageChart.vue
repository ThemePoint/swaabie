<script setup lang="ts">
	import { computed } from 'vue';
	import { useI18n } from 'vue-i18n';
	import type { UsagePoint } from '../../../shared/k8s';
	import { LEVEL_LINE, levelOf, type Bound, type Level, type Mark, type Scaling } from '../../usageLevels';

	/** The course of one measure. Charts below each other share their time and pointer. */
	const props = defineProps<{
		label: string;
		points: UsagePoint[];
		format: (value: number) => string;
		bounds: Bound[];
		start: number;
		end: number;
		/** Longer pauses are left open. */
		gap: number;
		/** How a time is written below the chart. */
		clock: (at: number) => string;
		/** Whole numbers that jump, such as pods. */
		stepped?: boolean;
		scalings?: Scaling[];
		marks?: Mark[];
		/** Shown in place of the peak. */
		summary?: string;
	}>();
	/** The time pointed at, in any of the charts. */
	const pointer = defineModel<number | null>('pointer', { required: true });
	const { t } = useI18n();

	// ---- scaled to itself; a bound joins in once it is near ----
	const isUpper = (b: Bound): boolean => b.key === 'limit' || b.key === 'max' || b.key === 'capacity';
	const peak = computed(() => Math.max(...props.points.map(p => p.value), 0));
	const drawn = computed(() => props.bounds.filter(b => b.value <= peak.value * (props.stepped ? 2.5 : 1.6)));
	const max = computed(() => Math.max(peak.value, ...drawn.value.map(b => b.value)) * 1.15 || 1);
	const x = (at: number): number => ((at - props.start) / (props.end - props.start)) * 100;
	const y = (value: number): number => 100 - (value / max.value) * 100;
	const path = (points: UsagePoint[]): string => points.map((p, i) => (!i ? `M${x(p.at)} ${y(p.value)}` : props.stepped ? `H${x(p.at)}V${y(p.value)}` : `L${x(p.at)} ${y(p.value)}`)).join('');
	const area = (points: UsagePoint[]): string => `${path(points)}L${x(points.at(-1)!.at)} 100L${x(points[0].at)} 100Z`;

	/** Cut at pauses, and where the level changes; neighbours share a point there, so the line stays closed. */
	const pieces = computed(() => {
		const found: { level: Level; points: UsagePoint[] }[] = [];
		props.points.forEach((p, i) => {
			const level = levelOf(p.value, props.bounds);
			const last = found.at(-1);
			const previous = props.points[i - 1];
			if (!last || p.at - previous.at > props.gap) found.push({ level, points: [p] });
			else if (last.level === level) last.points.push(p);
			else if (props.stepped) {
				// The old number holds until the jump, which belongs to the new one.
				const before = { at: p.at, value: previous.value };
				last.points.push(before);
				found.push({ level, points: [before, p] });
			} else found.push({ level, points: [previous, p] });
		});
		return found;
	});

	function point(event: PointerEvent): void {
		const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
		pointer.value = props.start + Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) * (props.end - props.start);
	}
	const hovered = computed(() => {
		const at = pointer.value;
		return at === null ? null : props.points.reduce<UsagePoint | null>((best, p) => (!best || Math.abs(p.at - at) < Math.abs(best.at - at) ? p : best), null);
	});
	/** Moved back by its own share, so the time stands below the pointer and is never cut off at the edges. */
	const timeAt = computed(() => (hovered.value ? { left: `${x(hovered.value.at)}%`, transform: `translateX(-${x(hovered.value.at)}%)` } : {}));
	const marked = computed(() => hovered.value ?? props.points.at(-1) ?? null);
	const hoveredScaling = computed(() => props.scalings?.find(s => s.at === hovered.value?.at));
	const shownMarks = computed(() => (props.marks ?? []).filter(m => m.at >= props.start && m.at <= props.end));
	/** The one pointed at, give or take a little. */
	const hoveredMark = computed(() => {
		const at = pointer.value;
		const near = at === null ? [] : shownMarks.value.filter(m => Math.abs(m.at - at) < (props.end - props.start) * 0.015);
		return near.length ? near.reduce((a, b) => (Math.abs(a.at - at!) < Math.abs(b.at - at!) ? a : b)) : undefined;
	});
	const aside = computed(() => props.summary ?? t('usage.peak', { value: props.format(peak.value) }));
</script>

<template>
	<section>
		<p class="flex items-baseline gap-2 text-[11px] text-zinc-500 tabular-nums">
			<span class="mr-auto shrink-0 text-zinc-700">{{ label }}</span>
			<template v-if="hovered">
				<span v-if="hoveredMark" class="min-w-0 truncate text-zinc-700">{{ hoveredMark.text }}</span>
				<span v-else-if="hoveredScaling">{{ t('usage.scaled', { from: hoveredScaling.from, to: hoveredScaling.to }) }}</span>
				<span class="font-medium text-zinc-900">{{ format(hovered.value) }}</span>
			</template>
			<span v-else>{{ aside }}</span>
		</p>
		<div class="relative mt-2 border-b border-zinc-200" :class="stepped ? 'h-14' : 'h-20'" role="img" :aria-label="`${label}, ${aside}`" @pointermove="point" @pointerleave="pointer = null">
			<svg viewBox="0 0 100 100" preserveAspectRatio="none" class="absolute inset-0 size-full overflow-visible" aria-hidden="true">
				<g v-for="p in pieces" :key="`${p.points[0].at}${p.level}`" :class="LEVEL_LINE[p.level]" :data-level="p.level">
					<path :d="area(p.points)" fill="currentColor" :fill-opacity="p.level === 'ok' ? 0.12 : 0.22" />
					<path :d="path(p.points)" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke" />
				</g>
			</svg>
			<span v-for="m in shownMarks" :key="`${m.at}${m.text}`" class="absolute inset-y-0 border-l border-dashed" :class="m === hoveredMark ? 'border-zinc-900' : 'border-zinc-400'" :style="{ left: `${x(m.at)}%` }" data-mark />
			<div v-for="b in drawn" :key="b.key" class="absolute inset-x-0 border-t border-zinc-400" :class="isUpper(b) ? 'border-dashed' : 'border-dotted'" :style="{ top: `${y(b.value)}%` }">
				<span class="absolute z-10 rounded-sm bg-white px-1 text-[10px] leading-3.5 text-zinc-600 tabular-nums" :class="[isUpper(b) || y(b.value) > 70 ? 'bottom-0' : 'top-0', b.key === 'target' || b.key === 'advice' ? 'right-0' : 'left-0']"
					>{{ b.name }} {{ format(b.value) }}</span
				>
			</div>
			<span
				v-for="s in scalings"
				:key="s.at"
				class="absolute -translate-x-1/2 -translate-y-full pb-0.5 text-[8px] leading-none"
				:class="s.to > s.from ? 'text-zinc-700' : 'text-zinc-400'"
				:style="{ left: `${x(s.at)}%`, top: `${y(Math.max(s.from, s.to))}%` }"
				:title="t('usage.scaled', { from: s.from, to: s.to })"
				data-scaling
				>{{ s.to > s.from ? '▲' : '▼' }}</span
			>
			<template v-if="marked">
				<span v-if="hovered" class="absolute inset-y-0 w-px bg-zinc-400" :style="{ left: `${x(marked.at)}%` }" />
				<span class="absolute size-2 -translate-1/2 rounded-full bg-current ring-2 ring-white" :class="LEVEL_LINE[levelOf(marked.value, bounds)]" :style="{ left: `${x(marked.at)}%`, top: `${y(marked.value)}%` }" />
			</template>
		</div>
		<div class="relative mt-1 flex h-3.5 justify-between text-[10px] leading-3.5 text-zinc-500 tabular-nums">
			<span :class="{ invisible: hovered }">{{ clock(start) }}</span>
			<span :class="{ invisible: hovered }">{{ clock(end) }}</span>
			<span v-if="hovered" class="absolute top-0 font-medium whitespace-nowrap text-zinc-900" :style="timeAt" data-time>{{ clock(hovered.at) }}</span>
		</div>
	</section>
</template>
