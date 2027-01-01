<script setup lang="ts">
	import UsageBar from './UsageBar.vue';
	import type { Bound } from '../../usageLevels';

	/** The values of right now: one box each, with a bar where there is an end to hold them against. */
	export interface Tile {
		key: string;
		label: string;
		value: string;
		raw: number;
		bounds: Bound[];
		/** Name and value: `request 900m` … `13 %`. */
		lines: [string, string][];
	}
	defineProps<{ tiles: Tile[] }>();
</script>

<template>
	<div class="grid gap-2 grid-cols-2 @md:grid-cols-3 @4xl:grid-cols-6">
		<div v-for="tile in tiles" :key="tile.key" class="min-w-0 rounded-lg border border-zinc-200 px-3 py-2.5">
			<p class="text-[11px] text-zinc-500">{{ tile.label }}</p>
			<p class="mt-0.5 mb-2 truncate text-lg leading-6 font-semibold text-zinc-900 tabular-nums" data-selectable>{{ tile.value }}</p>
			<UsageBar :value="tile.raw" :bounds="tile.bounds" />
			<dl v-if="tile.lines.length" class="mt-2 text-[11px] leading-4 text-zinc-500 tabular-nums">
				<div v-for="[name, value] in tile.lines" :key="name" class="flex justify-between gap-2">
					<dt class="truncate" :title="name">{{ name }}</dt>
					<dd class="shrink-0 text-zinc-700">{{ value }}</dd>
				</div>
			</dl>
		</div>
	</div>
</template>
