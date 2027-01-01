<script setup lang="ts">
	import { computed } from 'vue';
	import { formatPercent } from '../../format';
	import { fillLevel, LEVEL_BAR, LEVEL_TEXT } from '../../usageLevels';

	/** A share of something with an end, such as a disk: bar and percent. */
	const props = defineProps<{ used: number | null; capacity: number; /** What is reserved of it, as a tick. */ reserved?: number }>();
	const share = computed(() => (props.used === null || !props.capacity ? null : props.used / props.capacity));
	const width = (part: number): string => `${Math.min(100, part * 100)}%`;
</script>

<template>
	<span class="flex min-w-0 items-center gap-2">
		<span class="relative h-1.5 min-w-6 flex-1 rounded-full bg-zinc-200" aria-hidden="true">
			<span v-if="share !== null" class="block h-full min-w-1 rounded-full" :class="LEVEL_BAR[fillLevel(share)]" :style="{ width: width(share) }" />
			<span v-if="reserved !== undefined && capacity" class="absolute -inset-y-0.5 w-0.5 -translate-x-1/2 rounded-full bg-zinc-700 ring-1 ring-white" :style="{ left: width(reserved / capacity) }" />
		</span>
		<span class="w-10 shrink-0 text-right whitespace-nowrap tabular-nums" :class="share === null ? 'text-zinc-400' : LEVEL_TEXT[fillLevel(share)]">{{ share === null ? '–' : formatPercent(share, 0) }}</span>
	</span>
</template>
