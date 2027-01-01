<script setup lang="ts">
	import { ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { BadgeCheck, ChevronRight, Pencil, Plus, Trash2 } from 'lucide-vue-next';
	import type { SavedView } from '../../../shared/care';
	import TreeRow from '../explorer/TreeRow.vue';
	import { useConfirm } from '../../composables/useConfirm';
	import { useContextMenu } from '../../composables/useContextMenu';
	import { useView } from '../../composables/useView';
	import { currentViewId, removeView, savedViews, viewDialog } from '../../composables/useViews';
	import { iconOf } from '../../resourceInfo';

	/** The explorer's entries that look at several clusters at once. */
	const { t } = useI18n();
	const { view } = useView();
	const { showContextMenu } = useContextMenu();
	const { confirm } = useConfirm();

	const FOLDED_KEY = 'swaabie.explorer.viewsFolded';
	const folded = ref<boolean>(localStorage.getItem(FOLDED_KEY) === '1');
	watch(folded, on => localStorage.setItem(FOLDED_KEY, on ? '1' : '0'));

	function open(id: string): void {
		currentViewId.value = id;
		view.value = 'saved';
	}
	const add = (): void => void (viewDialog.value = { view: { name: '', type: 'pods', scope: { kind: 'all' }, filter: '', problems: true } });
	async function menu(event: MouseEvent, v: SavedView): Promise<void> {
		const id = await showContextMenu(event, [{ id: 'edit', label: t('views.edit'), icon: Pencil }, { type: 'separator' }, { id: 'remove', label: t('views.remove'), icon: Trash2, danger: true }]);
		if (id === 'edit') viewDialog.value = { view: { ...v } };
		if (id !== 'remove' || !(await confirm({ title: t('views.removeTitle', { name: v.name }), message: t('views.removeMessage'), confirmLabel: t('views.remove'), cancelLabel: t('common.cancel'), destructive: true }))) return;
		if ((await removeView(v.id)) && currentViewId.value === v.id) {
			currentViewId.value = null;
			if (view.value === 'saved') view.value = 'workspace';
		}
	}
</script>

<template>
	<div class="shrink-0">
		<div class="flex items-center justify-between px-5 pt-2 pb-1">
			<button type="button" class="group flex items-center gap-1 text-xs font-medium text-zinc-500 hover:text-zinc-800" :aria-expanded="!folded" @click="folded = !folded">
				{{ t('views.title') }}<ChevronRight class="size-3 text-zinc-400 transition-transform duration-150" :class="{ 'rotate-90': !folded }" />
			</button>
			<button type="button" :title="t('views.add')" class="grid size-5 place-items-center rounded text-zinc-500 hover:bg-zinc-200 hover:text-zinc-800" @click="add"><Plus class="size-3.5" /></button>
		</div>
		<div v-if="!folded" class="max-h-52 overflow-y-auto px-3 pb-1">
			<TreeRow :label="t('certificates.title')" :icon="BadgeCheck" :selected="view === 'certificates'" tabindex="0" @select="view = 'certificates'" @keydown.enter="view = 'certificates'" />
			<TreeRow v-for="v in savedViews" :key="v.id" :label="v.name" :icon="iconOf(v.type)" :selected="view === 'saved' && currentViewId === v.id" tabindex="0" @select="open(v.id)" @keydown.enter="open(v.id)" @contextmenu="menu($event, v)" />
		</div>
	</div>
</template>
