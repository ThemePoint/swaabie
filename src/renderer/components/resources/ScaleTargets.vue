<script setup lang="ts">
	import { computed } from 'vue';
	import { shareOf, type ScaleTarget } from '../../../shared/autoscaling';
	import { isOver, shortName, targetsText, targetText } from '../../scaleTargets';
	import { LEVEL_BAR, LEVEL_TEXT } from '../../usageLevels';

	/** What an autoscaler watches, each against its target. Bars, CPU and memory stand below each other from row to row. */
	const props = defineProps<{ targets: ScaleTarget[] }>();
	const SHOWN = 2;
	const shown = computed(() => props.targets.slice(0, SHOWN));
	const rest = computed(() => props.targets.slice(SHOWN));
	const width = (t: ScaleTarget): string => `${Math.min(100, (shareOf(t) ?? 0) * 100)}%`;
	/** Memory keeps to its side also without CPU; a long name alone gets the whole width. */
	const sideOf = (t: ScaleTarget): string => (props.targets.length > 1 ? '' : t.name === 'memory' ? 'col-start-2' : t.name === 'cpu' ? '' : 'col-span-2');
</script>

<template>
	<span class="flex min-w-0 items-center gap-2" :title="targetsText(targets)">
		<span class="grid min-w-0 flex-1 grid-cols-2 gap-x-3">
			<span v-for="(m, i) in shown" :key="i" class="flex min-w-0 items-center gap-2 whitespace-nowrap" :class="sideOf(m)">
				<span class="h-1.5 w-8 shrink-0 rounded-full bg-zinc-200" aria-hidden="true">
					<span v-if="m.current" class="block h-full min-w-1 rounded-full" :class="LEVEL_BAR[isOver(m) ? 'warn' : 'ok']" :style="{ width: width(m) }" />
				</span>
				<span class="text-zinc-500" :class="m.name === 'cpu' || m.name === 'memory' ? 'w-7 shrink-0' : 'truncate'">{{ shortName(m) }}</span>
				<span class="shrink-0 tabular-nums" :class="m.current === null ? 'text-zinc-400' : LEVEL_TEXT[isOver(m) ? 'warn' : 'ok']">{{ targetText(m) }}</span>
			</span>
		</span>
		<span class="w-5 shrink-0 text-right tabular-nums" :class="rest.some(isOver) ? 'text-amber-700' : 'text-zinc-500'">{{ rest.length ? `+${rest.length}` : '' }}</span>
	</span>
</template>
