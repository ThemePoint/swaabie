<script setup lang="ts">
	import type { Component } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { ChevronRight, Pin, PinOff } from 'lucide-vue-next';

	/** One row of the explorer tree below a cluster; children go into the default slot. */
	withDefaults(
		defineProps<{
			label: string;
			icon?: Component;
			count?: number;
			detail?: string;
			/** Shows a chevron; children are rendered while `expanded`. */
			expandable?: boolean;
			expanded?: boolean;
			/** Known from the last connect, not live. */
			muted?: boolean;
			selected?: boolean;
			/** Leaves the chevron's space empty, so the row lines up with expandable siblings. */
			inset?: boolean;
			/** The row opens something itself: only its chevron expands it (`toggle`). */
			split?: boolean;
			/** The chevron stands at the end, so the row lines up with siblings that have none. */
			chevronEnd?: boolean;
			/** Offers to pin the row, or to take the pin away. */
			pinnable?: boolean;
			pinned?: boolean;
		}>(),
		{ icon: undefined, count: undefined, detail: undefined },
	);
	defineEmits<{ select: []; toggle: []; pin: []; contextmenu: [event: MouseEvent] }>();
	const { t } = useI18n();
</script>

<template>
	<div
		data-tree-row="item"
		:data-expanded="expandable ? String(!!expanded) : undefined"
		:data-selected="selected || undefined"
		tabindex="-1"
		class="group/row flex h-7 items-center gap-1.5 rounded-md pr-2 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-zinc-300 focus-visible:ring-inset"
		:class="[(expandable && !chevronEnd) || inset ? 'pl-1' : 'pl-2', selected ? 'bg-zinc-200/70 font-medium text-zinc-900' : muted ? 'text-zinc-400 hover:bg-zinc-200/50' : 'text-zinc-700 hover:bg-zinc-200/50']"
		@click="$emit('select')"
		@contextmenu.prevent.stop="$emit('contextmenu', $event)"
	>
		<button v-if="expandable && split" type="button" data-tree-toggle tabindex="-1" class="-my-1 -ml-1 grid size-5 shrink-0 place-items-center rounded text-zinc-400 hover:bg-zinc-300/50 hover:text-zinc-700" @click.stop="$emit('toggle')">
			<ChevronRight class="size-3 transition-transform duration-150" :class="{ 'rotate-90': expanded }" />
		</button>
		<ChevronRight v-else-if="expandable && !chevronEnd" class="size-3 shrink-0 text-zinc-400 transition-transform duration-150" :class="{ 'rotate-90': expanded }" />
		<span v-if="inset && !expandable" class="size-3 shrink-0" />
		<component :is="icon" v-if="icon" class="size-3.5 shrink-0 opacity-60" />
		<span class="truncate">{{ label }}</span>
		<span v-if="detail" class="min-w-0 truncate text-[11px] text-zinc-400">{{ detail }}</span>
		<span v-if="count !== undefined" class="ml-auto pl-2 text-[11px] text-zinc-400 tabular-nums">{{ count }}</span>
		<ChevronRight v-if="expandable && chevronEnd" class="ml-auto size-3 shrink-0 text-zinc-400 transition-transform duration-150" :class="{ 'rotate-90': expanded }" />
		<button
			v-if="pinnable"
			type="button"
			tabindex="-1"
			class="-mr-1 ml-auto hidden size-5 shrink-0 place-items-center rounded text-zinc-400 group-hover/row:grid hover:bg-zinc-300/50 hover:text-zinc-700"
			:title="t(pinned ? 'explorer.unpin' : 'explorer.pin')"
			@click.stop="$emit('pin')"
		>
			<component :is="pinned ? PinOff : Pin" class="size-3" />
		</button>
	</div>
	<div v-if="expandable && expanded" data-tree-children class="border-l border-zinc-200 pl-1.5" :class="chevronEnd ? 'ml-3.5' : 'ml-2.5'">
		<slot />
	</div>
</template>
