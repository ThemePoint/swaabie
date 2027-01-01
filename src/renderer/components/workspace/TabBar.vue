<script setup lang="ts">
	import { computed, nextTick, ref, watch, type Component } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Bug, AlignLeft, ArrowLeftRight, Columns2, PanelRight, SquareTerminal, X } from 'lucide-vue-next';
	import CategoryDot from '../ui/CategoryDot.vue';
	import { useClusters } from '../../composables/useClusters';
	import { useContextMenu } from '../../composables/useContextMenu';
	import { useTabs, type Tab } from '../../composables/useTabs';
	import { mayDiscard } from '../../composables/useUnsaved';
	import { HELM_TYPE, iconOf, labelOf } from '../../resourceInfo';

	const { t } = useI18n();
	const { tabs, activeKey, mainKey, sideKey, activate, openToSide, closeSide, swapSides, close: closeNow } = useTabs();
	const close = async (keys: string[]): Promise<void> => void ((await mayDiscard(keys)) && closeNow(keys));
	const { clusterById, categoryById, sessions } = useClusters();
	const { showContextMenu } = useContextMenu();

	/** With tabs of several clusters open, each says which one it belongs to. */
	const mixed = computed(() => new Set(tabs.value.map(x => x.clusterId)).size > 1);
	const clusterName = (tab: Tab): string => clusterById(tab.clusterId)?.name ?? '';
	const clusterColor = (tab: Tab) => categoryById(clusterById(tab.clusterId)?.categoryId ?? null)?.color;
	const tabIcon = (tab: Tab): Component => (tab.kind === 'logs' ? AlignLeft : tab.debugImage ? Bug : tab.kind === 'shell' ? SquareTerminal : iconOf(tab.type));
	function label(tab: Tab): string {
		if (tab.kind !== 'resource') return `${tab.name ?? ''}${tab.more?.length ? ` +${tab.more.length}` : ''}`;
		const type = tab.type === HELM_TYPE.key ? HELM_TYPE : sessions.get(tab.clusterId)?.types.find(x => x.key === tab.type);
		const plural = tab.type.split('.')[0];
		return type ? labelOf(type) : plural.charAt(0).toUpperCase() + plural.slice(1);
	}
	const title = (tab: Tab): string => [clusterName(tab), tab.namespace, tab.kind === 'resource' ? null : tab.type, label(tab)].filter(Boolean).join(' / ');
	const visible = (tab: Tab): boolean => tab.key === mainKey.value || tab.key === sideKey.value;

	const strip = ref<HTMLElement | null>(null);
	watch(activeKey, () => void nextTick(() => strip.value?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })));

	async function menu(event: MouseEvent, tab: Tab): Promise<void> {
		const at = tabs.value.findIndex(x => x.key === tab.key);
		const others = tabs.value.filter(x => x.key !== tab.key);
		const right = tabs.value.slice(at + 1);
		const choice = await showContextMenu(event, [
			{ id: 'side', label: t('tabs.openToSide'), icon: PanelRight, enabled: tab.key !== sideKey.value && tabs.value.length > 1 },
			{ type: 'separator' },
			{ id: 'close', label: t('tabs.close') },
			{ id: 'others', label: t('tabs.closeOthers'), enabled: others.length > 0 },
			{ id: 'right', label: t('tabs.closeRight'), enabled: right.length > 0 },
			{ id: 'all', label: t('tabs.closeAll') },
		]);
		if (choice === 'side') openToSide(tab.key);
		else if (choice === 'close') void close([tab.key]);
		else if (choice === 'others') void close(others.map(x => x.key));
		else if (choice === 'right') void close(right.map(x => x.key));
		else if (choice === 'all') void close(tabs.value.map(x => x.key));
	}
</script>

<template>
	<div class="flex h-9 shrink-0 border-b border-zinc-200 bg-zinc-50">
		<div ref="strip" class="flex min-w-0 flex-1 items-end overflow-x-auto [scrollbar-width:none]" role="tablist">
			<div
				v-for="tab in tabs"
				:key="tab.key"
				role="tab"
				:aria-selected="tab.key === activeKey"
				class="group relative -mb-px flex h-9 max-w-60 min-w-0 shrink-0 cursor-default items-center gap-1.5 border-r border-zinc-200 pr-1.5 pl-3 transition-colors"
				:class="visible(tab) ? 'border-b border-b-white bg-white text-zinc-900' : 'text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800'"
				:title="title(tab)"
				@mousedown.left="activate(tab)"
				@mousedown.middle.prevent="close([tab.key])"
				@contextmenu.prevent="menu($event, tab)"
			>
				<component :is="tabIcon(tab)" class="size-3.5 shrink-0 opacity-60" />
				<PanelRight v-if="tab.key === sideKey" class="size-3 shrink-0 text-zinc-400" :aria-label="t('tabs.openToSide')" />
				<span v-if="mixed" class="inline-flex h-[18px] max-w-28 min-w-0 shrink-0 items-center gap-1 rounded px-1.5 text-[11px] font-medium" :class="visible(tab) ? 'bg-zinc-100 text-zinc-600' : 'bg-zinc-200/60 text-zinc-500'">
					<CategoryDot :color="clusterColor(tab)" class="size-1.5!" />
					<span class="truncate">{{ clusterName(tab) }}</span>
				</span>
				<span class="truncate">{{ label(tab) }}</span>
				<button
					type="button"
					class="grid size-5 shrink-0 place-items-center rounded text-zinc-400 hover:bg-zinc-200 hover:text-zinc-900"
					:class="visible(tab) ? '' : 'opacity-0 group-hover:opacity-100'"
					:title="t('tabs.close')"
					@mousedown.stop
					@click.stop="close([tab.key])"
				>
					<X class="size-3.5" />
				</button>
			</div>
		</div>
		<div class="flex shrink-0 items-center gap-0.5 border-l border-zinc-200 px-1.5">
			<template v-if="sideKey">
				<button type="button" class="tool" :title="t('tabs.swapSides')" :disabled="!mainKey" @click="swapSides"><ArrowLeftRight class="size-3.5" /></button>
				<button type="button" class="tool" :title="t('tabs.closeSplit')" @click="closeSide"><X class="size-3.5" /></button>
			</template>
			<button v-else type="button" class="tool" :title="t('tabs.split')" :disabled="!mainKey || tabs.length < 2" @click="mainKey && openToSide(mainKey)"><Columns2 class="size-3.5" /></button>
		</div>
	</div>
</template>

<style scoped>
	@reference '../../style.css';

	.tool {
		@apply grid size-6 place-items-center rounded text-zinc-500 hover:bg-zinc-200 hover:text-zinc-900 disabled:opacity-40;
	}
</style>
