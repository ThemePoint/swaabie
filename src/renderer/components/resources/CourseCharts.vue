<script setup lang="ts">
	import { ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { USAGE_RANGES, type UsageRange } from '../../../shared/k8s';
	import UsageChart from './UsageChart.vue';
	import type { Course } from '../../composables/useCourse';
	import type { Series } from '../../composables/useUsage';
	import type { Bound, Mark, Scaling } from '../../usageLevels';

	/** The course of several measures below each other, with one time range and one pointer. */
	export interface CourseChart {
		key: Series;
		label: string;
		format: (value: number) => string;
		bounds?: Bound[];
		stepped?: boolean;
		scalings?: Scaling[];
		summary?: string;
	}
	const props = defineProps<{ course: Course; charts: CourseChart[]; marks?: Mark[] }>();
	const { t, locale } = useI18n();
	// The course lives as long as the page it was made for.
	// eslint-disable-next-line vue/no-setup-props-reactivity-loss
	const { range, past, pastLoaded, pastError, gap, points, start, end } = props.course;
	const RANGES = Object.keys(USAGE_RANGES) as UsageRange[];
	const pointer = ref<number | null>(null);
	const DAY = 86_400_000;
	const clock = (at: number): string => new Date(at).toLocaleString(locale.value, { ...(end.value - start.value >= DAY ? { weekday: 'short', day: 'numeric', month: 'short' } : {}), hour: '2-digit', minute: '2-digit' });
</script>

<template>
	<section>
		<div class="mb-3 flex h-7 items-center">
			<h3 class="text-xs font-medium text-zinc-900">{{ t('usage.course') }}</h3>
			<div v-if="past" class="ml-auto flex rounded-lg bg-zinc-100 p-0.5" role="radiogroup" :aria-label="t('usage.range')">
				<button
					v-for="r in RANGES"
					:key="r"
					type="button"
					role="radio"
					:aria-checked="range === r"
					class="h-6 rounded-md px-2 text-[11px] tabular-nums transition-colors"
					:class="range === r ? 'bg-white font-medium text-zinc-900 shadow-sm' : 'text-zinc-500 hover:text-zinc-900'"
					@click="range = r"
				>
					{{ t(`usage.ranges.${r}`) }}
				</button>
			</div>
		</div>
		<div class="grid grid-cols-1 gap-x-6 gap-y-4 @3xl:grid-cols-2">
			<template v-for="c in charts" :key="c.key">
				<UsageChart
					v-if="points[c.key].length"
					v-model:pointer="pointer"
					:label="c.label"
					:points="points[c.key]"
					:format="c.format"
					:bounds="c.bounds ?? []"
					:start="start"
					:end="end"
					:gap="gap"
					:clock="clock"
					:stepped="c.stepped"
					:scalings="c.scalings"
					:marks="marks"
					:summary="c.summary"
				/>
			</template>
		</div>
		<p class="mt-2 text-[11px] text-zinc-500">{{ t(past ? 'usage.fromGoogle' : pastLoaded ? 'usage.since' : 'usage.loadingPast') }}</p>
		<p v-if="pastError" class="mt-1 text-[11px] text-amber-700" data-selectable>{{ t('usage.noGoogle', { error: pastError }) }}</p>
	</section>
</template>
