<script setup lang="ts">
	import { computed, h, onBeforeUnmount, onMounted, ref, watch, type Component } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { ChevronDown, ChevronRight, Eye, EyeOff, Filter, Import, Plus, Search, Star, X } from 'lucide-vue-next';
	import type { CategoryColor } from '../../../shared/ipc';
	import CategoryDot from '../ui/CategoryDot.vue';
	import ExplorerViews from '../views/ExplorerViews.vue';
	import ClusterTreeItem from './ClusterTreeItem.vue';
	import { onTreeKeydown } from './treeKeyboard';
	import { useClusters, type CategoryFilter } from '../../composables/useClusters';
	import { useContextMenu } from '../../composables/useContextMenu';
	import { environmentName, environments, environmentShort } from '../../composables/useEnvironments';
	import { showEmpty } from '../../composables/useExplorer';
	import { useView } from '../../composables/useView';

	const { t } = useI18n();
	const { categories, clusters, onlyConnected, search, activeCategory, activeEnvironment, countIn, countInEnvironment, groupedClusters, visibleClusters } = useClusters();
	const { openClusterDialog, openImportDialog } = useView();
	const { showContextMenu } = useContextMenu();

	const searchInput = ref<HTMLInputElement | null>(null);
	const tree = ref<HTMLElement | null>(null);

	// Category groups fold. A search shows every match, and a single picked category has no heading.
	const FOLDED_KEY = 'swaabie.explorer.foldedCategories';
	const folded = ref<string[]>([]);
	try {
		const saved = JSON.parse(localStorage.getItem(FOLDED_KEY) ?? '[]') as unknown;
		if (Array.isArray(saved)) folded.value = saved.filter((x): x is string => typeof x === 'string');
	} catch {
		// Damaged: nothing folded.
	}
	watch(folded, value => localStorage.setItem(FOLDED_KEY, JSON.stringify(value)));
	const headings = computed(() => activeCategory.value === 'all' || activeCategory.value === 'favorites');
	const isFolded = (id: string): boolean => headings.value && !search.value.trim() && folded.value.includes(id);
	const toggleFold = (id: string): void => void (folded.value = folded.value.includes(id) ? folded.value.filter(x => x !== id) : [...folded.value, id]);

	/** Tab into the tree: on to the selected row, or the first. */
	function enterTree(event: FocusEvent): void {
		if (event.target !== tree.value) return;
		(tree.value?.querySelector<HTMLElement>('[data-tree-row][data-selected]') ?? tree.value?.querySelector<HTMLElement>('[data-tree-row]'))?.focus();
	}

	// "/" focuses the search from anywhere, Escape clears it.
	function onKeydown(event: KeyboardEvent): void {
		const target = event.target as HTMLElement | null;
		if (event.key !== '/' || event.metaKey || event.ctrlKey || target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.isContentEditable) return;
		event.preventDefault();
		searchInput.value?.focus();
	}
	onMounted(() => window.addEventListener('keydown', onKeydown));
	onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown));
	function onSearchKeydown(event: KeyboardEvent): void {
		if (event.key === 'ArrowDown') {
			event.preventDefault();
			tree.value?.querySelector<HTMLElement>('[data-tree-row]')?.focus();
		} else if (event.key === 'Escape') {
			search.value = '';
			searchInput.value?.blur();
		}
	}

	const setCategory = (filter: CategoryFilter): void => void (activeCategory.value = activeCategory.value === filter ? 'all' : filter);
	const pickedCategory = computed(() => categories.value.find(c => c.id === activeCategory.value) ?? null);
	const pickedEnvironment = computed(() => environments.value.find(e => e.id === activeEnvironment.value) ?? null);
	const dot =
		(color: CategoryColor | undefined): Component =>
		() =>
			h(CategoryDot, { color });
	// Categories and environments sit in menus instead of a chip each, so the row stays one line however many there are.
	async function chooseCategory(event: MouseEvent): Promise<void> {
		const id = await showContextMenu(
			event,
			categories.value.map(c => ({ id: c.id, label: c.name, icon: dot(c.color), detail: String(countIn(c.id)), checked: activeCategory.value === c.id })),
		);
		if (id) activeCategory.value = id;
	}
	async function chooseEnvironment(event: MouseEvent): Promise<void> {
		const id = await showContextMenu(
			event,
			environments.value.map(e => ({ id: e.id, label: environmentName(e), icon: dot(e.color), detail: String(countInEnvironment(e.id)), checked: activeEnvironment.value === e.id })),
		);
		if (id) activeEnvironment.value = id;
	}
	async function add(event: MouseEvent): Promise<void> {
		const id = await showContextMenu(event, [
			{ id: 'import', label: t('explorer.importClusters'), icon: Import },
			{ id: 'new', label: t('explorer.newCluster'), icon: Plus },
		]);
		if (id === 'import') openImportDialog();
		else if (id === 'new') openClusterDialog();
	}
</script>

<template>
	<aside class="flex min-h-0 flex-col">
		<div class="px-3 pb-3">
			<label class="flex h-8 items-center gap-2 rounded-lg border border-zinc-200 bg-white px-2.5 focus-within:border-zinc-400">
				<Search class="size-3.5 shrink-0 text-zinc-400" />
				<input ref="searchInput" v-model="search" type="text" spellcheck="false" :placeholder="t('explorer.searchPlaceholder')" class="min-w-0 flex-1 bg-transparent outline-none placeholder:text-zinc-400" @keydown="onSearchKeydown" />
				<button v-if="search" type="button" class="text-zinc-400 hover:text-zinc-700" :title="t('explorer.clearSearch')" @click="search = ''"><X class="size-3.5" /></button>
				<kbd v-else class="rounded border border-zinc-200 px-1.5 font-mono text-[10px] text-zinc-400">/</kbd>
			</label>
		</div>

		<nav class="flex min-w-0 items-center gap-1 px-3" :aria-label="t('explorer.categories')">
			<button type="button" class="chip" :class="{ active: activeCategory === 'all' }" :title="t('explorer.withCount', { name: t('explorer.all'), n: countIn('all') })" @click="setCategory('all')">{{ t('explorer.all') }}</button>
			<button type="button" class="chip" :class="{ active: activeCategory === 'favorites' }" :title="t('explorer.withCount', { name: t('explorer.favorites'), n: countIn('favorites') })" @click="setCategory('favorites')">
				<Star class="size-3 fill-amber-400 text-amber-400" />
			</button>
			<!-- The picked category as a chip of its own (× resets); otherwise the menu to pick one. -->
			<span v-if="pickedCategory" class="chip active min-w-0 pr-1" :title="t('explorer.withCount', { name: pickedCategory.name, n: countIn(pickedCategory.id) })">
				<CategoryDot :color="pickedCategory.color" />
				<button type="button" class="min-w-0 truncate" @click="chooseCategory">{{ pickedCategory.name }}</button>
				<button type="button" class="grid size-4 shrink-0 place-items-center rounded text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700" :title="t('explorer.clearCategory')" @click="setCategory('all')"><X class="size-3" /></button>
			</span>
			<button v-else-if="categories.length" type="button" class="chip text-zinc-500" :title="t('explorer.categories')" @click="chooseCategory">
				{{ t('explorer.category') }}
				<ChevronDown class="size-3" />
			</button>
			<span v-if="pickedEnvironment" class="chip active shrink-0 pr-1" :title="environmentName(pickedEnvironment)">
				<CategoryDot :color="pickedEnvironment.color" />
				<button type="button" @click="chooseEnvironment">{{ environmentShort(pickedEnvironment) }}</button>
				<button type="button" class="grid size-4 shrink-0 place-items-center rounded text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700" :title="t('explorer.clearEnvironment')" @click="activeEnvironment = null"><X class="size-3" /></button>
			</span>
			<button v-else-if="environments.length" type="button" class="chip text-zinc-500" :title="t('explorer.environments')" @click="chooseEnvironment">
				{{ t('explorer.environment') }}
				<ChevronDown class="size-3" />
			</button>
		</nav>

		<ExplorerViews class="mt-2" />
		<div class="flex shrink-0 items-center justify-between px-5 pt-2 pb-1">
			<span class="text-xs font-medium text-zinc-500">{{ t('explorer.clusters') }}</span>
			<div class="flex min-w-0 items-center gap-0.5">
				<button type="button" :title="t(showEmpty ? 'explorer.hideEmpty' : 'explorer.showEmpty')" class="grid size-5 place-items-center rounded text-zinc-400 hover:bg-zinc-200 hover:text-zinc-800" @click="showEmpty = !showEmpty">
					<component :is="showEmpty ? Eye : EyeOff" class="size-3" />
				</button>
				<button
					type="button"
					:title="t('explorer.filterConnected')"
					class="grid size-5 place-items-center rounded hover:bg-zinc-200 hover:text-zinc-800"
					:class="onlyConnected ? 'bg-zinc-200 text-zinc-800' : 'text-zinc-400'"
					:aria-pressed="onlyConnected"
					@click="onlyConnected = !onlyConnected"
				>
					<Filter class="size-3" />
				</button>
				<button type="button" :title="t('explorer.addCluster')" class="grid size-5 place-items-center rounded text-zinc-500 hover:bg-zinc-200 hover:text-zinc-800" aria-haspopup="menu" @click="add">
					<Plus class="size-3.5" />
				</button>
			</div>
		</div>

		<div class="min-h-0 flex-1 overflow-y-auto overscroll-contain">
			<!-- Focusable as a whole (Tab lands on the selected row or the first one); arrow keys walk the rows. -->
			<div ref="tree" role="tree" tabindex="0" class="px-3 pb-3 outline-none" @focus="enterTree" @keydown="onTreeKeydown($event, tree)">
				<button v-if="!clusters.length" type="button" class="flex h-7 w-full items-center gap-1.5 rounded-md px-2 text-left text-zinc-400 transition-colors hover:bg-zinc-200/50 hover:text-zinc-700" @click="openImportDialog()">
					<Import class="size-3.5 shrink-0" />{{ t('explorer.importClusters') }}
				</button>
				<p v-else-if="!visibleClusters.length" class="px-2 py-3 text-xs text-zinc-400">{{ search ? t('explorer.noMatches', { query: search }) : t('explorer.noneInFilter') }}</p>
				<template v-for="group in groupedClusters" :key="group.category?.id ?? 'uncategorized'">
					<div
						v-if="headings"
						data-tree-row="category"
						:data-expanded="String(!isFolded(group.category?.id ?? ''))"
						:aria-expanded="!isFolded(group.category?.id ?? '')"
						tabindex="-1"
						class="mt-1 flex cursor-default items-center gap-1.5 rounded-md px-1 pt-1 pb-1 text-[11px] text-zinc-400 outline-none transition-colors hover:text-zinc-700 focus-visible:ring-2 focus-visible:ring-zinc-300 focus-visible:ring-inset"
						@click="toggleFold(group.category?.id ?? '')"
					>
						<ChevronRight class="size-3 shrink-0 transition-transform duration-150" :class="{ 'rotate-90': !isFolded(group.category?.id ?? '') }" />
						<CategoryDot :color="group.category?.color" />
						<span class="min-w-0 truncate">{{ group.category?.name ?? t('explorer.uncategorized') }}</span>
						<span v-if="isFolded(group.category?.id ?? '')" class="text-zinc-400 tabular-nums">{{ group.clusters.length }}</span>
					</div>
					<template v-if="!isFolded(group.category?.id ?? '')">
						<ClusterTreeItem v-for="cluster in group.clusters" :key="cluster.id" :cluster="cluster" />
					</template>
				</template>
			</div>
		</div>
	</aside>
</template>

<style scoped>
	@reference '../../style.css';

	.chip {
		@apply flex h-6 items-center gap-1.5 rounded-md border border-transparent px-2 text-xs text-zinc-600 hover:bg-zinc-200/60;
	}
	.chip.active {
		@apply border-zinc-200 bg-white font-medium text-zinc-900 shadow-xs;
	}
</style>
