<script setup lang="ts">
	import { computed } from 'vue';
	import { LEVEL_BAR, levelOf, type Bound } from '../../usageLevels';

	/** How full something is: up to its limit, with a tick at the request. Pods: up to the maximum, ticked at the minimum. */
	const props = defineProps<{ value: number; bounds: Bound[] }>();
	const upper = computed(() => props.bounds.find(b => b.key === 'limit' || b.key === 'max' || b.key === 'capacity')?.value);
	const lower = computed(() => props.bounds.find(b => b.key === 'request' || b.key === 'min')?.value);
	// Without a limit there is no end, so a little room is left behind the request.
	const full = computed(() => upper.value ?? (lower.value ? Math.max(lower.value, props.value) * 1.25 : 0));
	const share = (value: number): string => `${Math.min(100, (value / full.value) * 100)}%`;
</script>

<template>
	<div v-if="full" class="relative h-1.5 rounded-full bg-zinc-200" aria-hidden="true">
		<div class="h-full min-w-1.5 rounded-full" :class="LEVEL_BAR[levelOf(value, bounds)]" :style="{ width: share(value) }" />
		<span v-if="lower" class="absolute -inset-y-0.5 w-0.5 -translate-x-1/2 rounded-full bg-zinc-700 ring-1 ring-white" :style="{ left: share(lower) }" />
	</div>
</template>
