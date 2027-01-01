<script setup lang="ts">
	import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { ArrowDown, ArrowUp, BookmarkPlus, Columns3, Copy, FileUp, Lock, RefreshCw, Search, X } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import type { Facets } from '../../../shared/care';
	import { HELM_RELEASES } from '../../../shared/insights';
	import { shareOf } from '../../../shared/autoscaling';
	import { NO_POOL, NODE_POOLS, parseQuantity, type Cell, type ObjectRef, type ResourceTable, type TableRow } from '../../../shared/k8s';
	import BrandMark from '../ui/BrandMark.vue';
	import UiCheckbox from '../ui/UiCheckbox.vue';
	import FilterChips from './FilterChips.vue';
	import FilterMenu from './FilterMenu.vue';
	import NamespaceSelect from './NamespaceSelect.vue';
	import FillBar from './FillBar.vue';
	import ScaleTargets from './ScaleTargets.vue';
	import HelmPanel from './HelmPanel.vue';
	import NodePoolPanel from './NodePoolPanel.vue';
	import ObjectPanel from './ObjectPanel.vue';
	import NotConnected from '../workspace/NotConnected.vue';
	import { useClusters } from '../../composables/useClusters';
	import { accessSoon, guardOf, may } from '../../composables/useAccess';
	import { copyToClipboard } from '../../composables/useClipboard';
	import { useContextMenu } from '../../composables/useContextMenu';
	import { usePolling } from '../../composables/usePolling';
	import { useSidePanel } from '../../composables/useSidePanel';
	import { actionItems, bulkActions, changes, HARMLESS, openObject, runBulk, runItem, wantedFilter, wantedRow, type BulkAction } from '../../composables/useResourceActions';
	import { mayDiscard } from '../../composables/useUnsaved';
	import { viewDialog } from '../../composables/useViews';
	import { useView } from '../../composables/useView';
	import { now } from '../../composables/useNow';
	import { isProblem, matchesFacets } from '../../tableFilter';
	import { cleanError } from '../../errors';
	import { formatAge, formatCount, formatCpu, formatMemory } from '../../format';
	import { iconOf, labelOf, HELM_TYPE, NODE_POOL_TYPE, rowTone, statusTone, TONE_DOT, TONE_TEXT } from '../../resourceInfo';

	const props = defineProps<{ cluster: Cluster; type: string; visible: boolean; tabKey: string }>();
	const { t } = useI18n();
	const { sessions, statusOf, namespaceOf, refreshNamespaces } = useClusters();
	const { showContextMenu } = useContextMenu();
	const { openApplyDialog } = useView();

	const connected = computed(() => statusOf(props.cluster.id) === 'connected');
	/** Node pools are no objects: they have no YAML, no tab of their own and nothing to tick. */
	const isPools = computed(() => props.type === NODE_POOLS);
	/** Helm releases neither. */
	const isHelm = computed(() => props.type === HELM_RELEASES);
	const madeUp = computed(() => isPools.value || isHelm.value);
	const type = computed(() => (isPools.value ? NODE_POOL_TYPE : isHelm.value ? HELM_TYPE : sessions.get(props.cluster.id)?.types.find(x => x.key === props.type)));
	const title = computed(() => (type.value ? labelOf(type.value) : props.type));
	const namespace = computed(() => (type.value?.namespaced ? namespaceOf(props.cluster.id) : ''));

	// ---- loading ----
	const table = shallowRef<ResourceTable | null>(null);
	const error = ref<string | null>(null);
	const loading = ref<boolean>(false);
	let request = 0;
	async function load(): Promise<void> {
		if (!type.value) {
			if (connected.value) error.value = t('resources.unknownType', { type: props.type });
			return;
		}
		const own = ++request;
		try {
			const result = await window.api.k8s.list(props.cluster.id, { type: props.type, namespace: namespace.value || undefined });
			// Another namespace was chosen meanwhile.
			if (own !== request) return;
			table.value = result;
			error.value = null;
		} catch (err) {
			if (own === request && connected.value) error.value = cleanError(err);
		}
	}
	async function reload(): Promise<void> {
		loading.value = true;
		await load();
		loading.value = false;
	}
	usePolling(load, () => connected.value && props.visible);
	watch(namespace, () => {
		picked.value = new Set();
		table.value = null;
		void reload();
	});
	watch(changes, () => connected.value && props.visible && void load());
	watch(
		() => props.visible && connected.value,
		on => on && void refreshNamespaces(props.cluster.id),
		{ immediate: true },
	);

	// ---- columns: what the API server prints, plus namespace, usage and a live age ----
	const wide = ref<boolean>(false);
	interface Column {
		key: string;
		label: string;
		title?: string;
		numeric: boolean;
		width: string;
		value: (row: TableRow) => Cell;
		text?: (row: TableRow) => string;
	}
	const NUMBER = /^(integer|number)$/;
	/** Short columns stay narrow, so names and hosts get the room. */
	const NARROW = new Set(['Ready', 'Restarts', 'Up-to-date', 'Available', 'Desired', 'Current', 'Completions', 'Duration', 'Data', 'Suspend', 'Active', 'Type', 'Status', 'Keys', 'Secrets', 'Count']);
	const SMALL = new Set(['Ready', 'MinPods', 'MaxPods', 'Replicas']);
	const NODE_WIDTHS: Record<string, string> = { Roles: 'w-28', Version: 'w-44', Pool: 'w-32', Machine: 'w-40', Zone: 'w-32' };
	const columns = computed<Column[]>(() => {
		const source = table.value;
		if (!source) return [];
		const own = source.columns
			.map((c, i) => ({ c, i }))
			.filter(({ c }) => c.name !== 'Name' && c.name !== 'Age' && (wide.value || c.priority === 0))
			.map(({ c, i }): Column => ({
				key: `c:${c.name}`,
				label: c.name,
				title: c.description?.split('\n')[0].slice(0, 200),
				numeric: NUMBER.test(c.type),
				width:
					c.name === 'Targets' && source.rows.some(row => row.targets)
						? 'w-96'
						: (props.type === 'nodes' || isPools.value) && NODE_WIDTHS[c.name]
							? NODE_WIDTHS[c.name]
							: SMALL.has(c.name)
								? 'w-20'
								: NUMBER.test(c.type) || NARROW.has(c.name)
									? 'w-28'
									: '',
				// By how close it is to scaling up.
				value: row => (c.name === 'Targets' && row.targets ? Math.max(...row.targets.map(x => shareOf(x) ?? -1)) : row.cells[i]),
			}));
		const usage: Column[] = source.hasUsage
			? [
					{ key: 'cpu', label: 'CPU', numeric: true, width: 'w-20', value: (row: TableRow): Cell => row.usage?.cpu ?? null, text: (row: TableRow): string => (row.usage ? formatCpu(row.usage.cpu) : '–') },
					{ key: 'memory', label: t('clusterPage.memory'), numeric: true, width: 'w-24', value: (row: TableRow): Cell => row.usage?.memory ?? null, text: (row: TableRow): string => (row.usage ? formatMemory(row.usage.memory) : '–') },
				]
			: [];
		const fill: Column[] = source.hasFill ? [{ key: 'fill', label: t('usage.used'), title: t('usage.usedHint'), numeric: false, width: 'w-40', value: (row: TableRow): Cell => (row.fill ? row.fill.used / row.fill.capacity : null) }] : [];
		const eventLike = props.type === 'events';
		return [
			...(eventLike ? [] : [{ key: 'name', label: 'Name', numeric: false, width: '', value: (row: TableRow): Cell => row.name }]),
			...(type.value?.namespaced && !namespace.value ? [{ key: 'namespace', label: 'Namespace', numeric: false, width: 'w-36', value: (row: TableRow): Cell => row.namespace ?? '' }] : []),
			// These have many columns, and how busy or full they are matters most.
			...(props.type === 'nodes' || isPools.value || fill.length ? [...own.slice(0, 1), ...(fill.length ? fill : usage), ...own.slice(1)] : own),
			...(props.type === 'nodes' || isPools.value ? [] : usage),
			...(source.rows.some(row => row.manager)
				? [{ key: 'manager', label: t('resources.managedBy'), numeric: false, width: source.rows.some(row => row.manager?.release && row.manager.tool !== 'helm') ? 'w-40' : 'w-32', value: (row: TableRow): Cell => row.manager?.label ?? null }]
				: []),
			...(eventLike || isPools.value
				? []
				: [{ key: 'age', label: t(isHelm.value ? 'helm.updated' : 'resources.age'), numeric: true, width: 'w-20', value: (row: TableRow): Cell => row.createdAt, text: (row: TableRow): string => formatAge(row.createdAt, now.value) }]),
		];
	});
	/** In rem: the name always stays readable; what does not fit next to the panel scrolls sideways. */
	const minWidth = computed(() => columns.value.reduce((sum, c, i) => sum + (i === 0 ? 17 : c.width ? Number(c.width.slice(2)) / 4 : 9), 0));
	const hasWide = computed(() => table.value?.columns.some(c => c.priority > 0) ?? false);
	const textOf = (value: Cell): string => (value === null || value === undefined || value === '' ? '–' : String(value));
	/** Short values are never cut off, so they need no tooltip. */
	const hint = (value: Cell): string | undefined => (textOf(value).length > 12 ? textOf(value) : undefined);

	// ---- search and order ----
	const search = ref<string>('');
	const facets = ref<Facets>({});
	const onlyProblems = ref<boolean>(false);
	const filtered = computed(() => onlyProblems.value || Object.keys(facets.value).length > 0);
	function clearFilter(): void {
		facets.value = {};
		onlyProblems.value = false;
	}
	const sort = ref<{ key: string; desc: boolean } | null>(null);
	const sortBy = (c: Column): void => void (sort.value = sort.value?.key !== c.key ? { key: c.key, desc: false } : sort.value.desc ? null : { key: c.key, desc: true });
	const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
	function compare(a: Cell, b: Cell): number {
		const empty = (v: Cell): boolean => v === null || v === undefined || v === '' || v === '<none>';
		if (empty(a) || empty(b)) return Number(empty(a)) - Number(empty(b));
		if (typeof a === 'number' && typeof b === 'number') return a - b;
		// Quantities (`10Gi`, `500Mi`) by size, everything else as people read it (pod-2 before pod-10).
		const unit = /^\d+(\.\d+)?([KMGTP]i?|m)$/;
		if (unit.test(String(a)) && unit.test(String(b))) return parseQuantity(a) - parseQuantity(b);
		return collator.compare(String(a), String(b));
	}
	const rows = computed<TableRow[]>(() => {
		let list = table.value?.rows ?? [];
		const source = table.value?.columns ?? [];
		if (filtered.value) list = list.filter(row => (!onlyProblems.value || isProblem(props.type, row, source)) && matchesFacets(props.type, row, source, facets.value));
		const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
		if (words.length)
			list = list.filter(row => {
				const text = [row.name, row.namespace, row.manager?.label, row.manager?.source, ...row.cells].join(' ').toLowerCase();
				return words.every(w => text.includes(w));
			});
		const order = sort.value;
		const column = order && columns.value.find(c => c.key === order.key);
		if (!order || !column) return list;
		// Age counts the other way round: ascending means the youngest first.
		const sign = (order.desc ? -1 : 1) * (order.key === 'age' ? -1 : 1);
		return [...list].sort((a, b) => sign * compare(column.value(a), column.value(b)));
	});

	// ---- only the rows in view are rendered, so thousands of pods stay quick ----
	const ROW = 32;
	const OVERSCAN = 12;
	const scroller = ref<HTMLElement | null>(null);
	const top = ref<number>(0);
	const height = ref<number>(800);
	const first = computed(() => Math.max(0, Math.min(Math.floor(top.value / ROW) - OVERSCAN, rows.value.length - 1)));
	const last = computed(() => Math.min(rows.value.length, Math.ceil((top.value + height.value) / ROW) + OVERSCAN));
	const inView = computed(() => rows.value.slice(first.value, last.value));
	const observer = new ResizeObserver(([entry]) => entry.contentRect.height && (height.value = entry.contentRect.height));
	watch(scroller, el => {
		observer.disconnect();
		if (el) observer.observe(el);
	});
	onBeforeUnmount(() => observer.disconnect());
	watch([search, sort, facets, onlyProblems], () => scroller.value?.scrollTo({ top: 0 }));

	// ---- selection and the panel next to the list ----
	const area = ref<HTMLElement | null>(null);
	const panel = useSidePanel('resource', area, 520);
	const selected = ref<ObjectRef | null>(null);
	const refOf = (row: TableRow): ObjectRef => ({ type: props.type, ...(row.namespace ? { namespace: row.namespace } : {}), name: row.name });
	const isSelected = (row: TableRow): boolean => selected.value?.name === row.name && selected.value.namespace === row.namespace;
	/** Shows an object in the panel (null closes it), asking first when edited YAML would be lost. */
	async function show(target: ObjectRef | null): Promise<void> {
		if (await mayDiscard([props.tabKey])) selected.value = target;
	}
	const select = (row: TableRow): void => void show(isSelected(row) ? null : refOf(row));

	// ---- several rows at once: boxes, ⌘-click, ⇧-click for a range, ⌘A for all ----
	const bulk = computed(() => (props.type === 'events' || madeUp.value ? [] : bulkActions(props.type, !!type.value?.verbs.includes('delete')).filter(a => HARMLESS.includes(a.id) || !props.cluster.readOnly)));
	const picked = ref<Set<string>>(new Set());
	/** Only what the list shows right now: nobody deletes what a filter hides. */
	const pickedRows = computed(() => (picked.value.size ? rows.value.filter(row => picked.value.has(row.uid)) : []));
	let anchor: string | null = null;
	function pick(row: TableRow, range: boolean = false): void {
		const next = new Set(picked.value);
		const from = range ? rows.value.findIndex(r => r.uid === anchor) : -1;
		if (from >= 0) {
			const to = rows.value.indexOf(row);
			for (const r of rows.value.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(r.uid);
		} else {
			if (!next.delete(row.uid)) next.add(row.uid);
			anchor = row.uid;
		}
		picked.value = next;
	}
	const pickAll = (on: boolean): void => void (picked.value = new Set(on ? rows.value.map(r => r.uid) : []));
	function click(event: MouseEvent, row: TableRow): void {
		if (bulk.value.length && (event.metaKey || event.ctrlKey || event.shiftKey)) {
			// A range from the open object, when nothing is ticked yet.
			if (event.shiftKey && !picked.value.size) anchor = rows.value.find(isSelected)?.uid ?? null;
			pick(row, event.shiftKey);
		} else select(row);
	}
	const working = ref<boolean>(false);
	async function runPicked(id: BulkAction): Promise<void> {
		if (!pickedRows.value.length || working.value) return;
		const chosen = pickedRows.value.map(row => ({ uid: row.uid, target: refOf(row) }));
		working.value = true;
		try {
			const done = await runBulk(
				props.cluster,
				chosen.map(c => c.target),
				id,
			);
			// What failed stays ticked, for another try.
			if (done) picked.value = new Set(chosen.filter(c => !done.includes(c.target)).map(c => c.uid));
		} finally {
			working.value = false;
		}
	}

	// ---- what the cluster allows ----
	watch(
		() => [props.visible && connected.value && !madeUp.value, namespace.value, ...new Set(pickedRows.value.map(r => r.namespace))].join('|'),
		() => {
			if (!props.visible || !connected.value || madeUp.value) return;
			void accessSoon(
				props.cluster.id,
				[{ type: props.type, namespace: namespace.value || undefined }, ...pickedRows.value].map(x => ({ type: props.type, namespace: x.namespace })),
			);
		},
		{ immediate: true },
	);
	/** Greyed out only when none of the ticked ones would work. */
	const mayBulk = (id: BulkAction): boolean => {
		const guard = guardOf(id);
		return !guard || !pickedRows.value.length || pickedRows.value.some(row => may(props.cluster.id, refOf(row), guard));
	};
	// Opened from elsewhere for one row of it.
	watch(
		() => wantedRow.value && table.value && wantedRow.value.clusterId === props.cluster.id && wantedRow.value.target.type === props.type,
		on => {
			if (!on || !wantedRow.value) return;
			const { target } = wantedRow.value;
			wantedRow.value = null;
			search.value = '';
			clearFilter();
			void show(target);
		},
		{ immediate: true },
	);

	// Opened from elsewhere for a part of it.
	watch(
		() => wantedFilter.value?.clusterId === props.cluster.id && wantedFilter.value.type === props.type,
		on => {
			if (!on || !wantedFilter.value) return;
			facets.value = wantedFilter.value.facets;
			onlyProblems.value = false;
			search.value = '';
			wantedFilter.value = null;
		},
		{ immediate: true },
	);

	async function menu(event: MouseEvent, row: TableRow): Promise<void> {
		if (pickedRows.value.length > 1 && picked.value.has(row.uid)) {
			const chosen = await showContextMenu(
				event,
				bulk.value.map(a => ({ id: a.id, label: t(`actions.${a.id}`), icon: a.icon, danger: a.id === 'delete', ...(mayBulk(a.id) ? {} : { enabled: false, detail: t('access.denied') }) })),
			);
			if (chosen) await runPicked(chosen as BulkAction);
			return;
		}
		if (madeUp.value) {
			if (await showContextMenu(event, [{ id: 'copyName', label: t('actions.copyName'), icon: Copy }])) await copyToClipboard(row.name);
			return;
		}
		const target = refOf(row);
		const cell = (name: string): string => String(row.cells[table.value?.columns.findIndex(c => c.name === name) ?? -1] ?? '');
		const state = { cordoned: cell('Status').includes('SchedulingDisabled'), suspended: /true/i.test(cell('Suspend')), paused: cell('Paused') === 'True' };
		await accessSoon(props.cluster.id, [target]);
		await runItem(props.cluster, target, await showContextMenu(event, actionItems(props.cluster, target, state)));
	}

	const root = ref<HTMLElement | null>(null);
	const searchInput = ref<HTMLInputElement | null>(null);
	function onKey(event: KeyboardEvent): void {
		if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f' && !(event.target as HTMLElement).closest('.cm-editor')) {
			event.preventDefault();
			searchInput.value?.select();
			return;
		}
		if ((event.target as HTMLElement).closest('aside, input')) return;
		if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a' && bulk.value.length) {
			event.preventDefault();
			pickAll(true);
		} else if (event.key === 'Escape' && picked.value.size) pickAll(false);
		else if (event.key === 'Escape' && selected.value) void show(null);
		else if (event.key === 'Enter' && selected.value && !madeUp.value) openObject(props.cluster, selected.value);
		else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault();
			const at = rows.value.findIndex(isSelected);
			const next = rows.value[at < 0 ? 0 : at + (event.key === 'ArrowDown' ? 1 : -1)];
			if (!next) return;
			void show(refOf(next));
			const y = rows.value.indexOf(next) * ROW;
			const el = scroller.value;
			if (el && y < el.scrollTop) el.scrollTop = y;
			else if (el && y + ROW * 2 > el.scrollTop + el.clientHeight) el.scrollTop = y + ROW * 2 - el.clientHeight;
		}
	}
	onMounted(() => void nextTick(() => root.value?.focus({ preventScroll: true })));
</script>

<template>
	<div ref="root" class="flex h-full min-h-0 flex-col outline-none focus-visible:outline-none" tabindex="-1" @keydown="onKey">
		<div class="@container flex h-10 shrink-0 items-center gap-2 border-b border-zinc-200 pr-2 pl-3">
			<template v-if="pickedRows.length">
				<button type="button" class="icon-button" :title="t('resources.clearSelection')" @click="pickAll(false)"><X class="size-3.5" /></button>
				<span class="shrink-0 font-medium text-zinc-900 tabular-nums" role="status">{{ t('resources.selected', { n: formatCount(pickedRows.length) }) }}</span>
				<button
					v-for="a in bulk"
					:key="a.id"
					type="button"
					class="action"
					:class="{ 'text-danger! hover:text-danger!': a.id === 'delete' }"
					:title="mayBulk(a.id) ? t(`actions.${a.id}`) : t('access.deniedHint', { action: t(`actions.${a.id}`) })"
					:aria-label="t(`actions.${a.id}`)"
					:disabled="!connected || working || !mayBulk(a.id)"
					@click="runPicked(a.id)"
				>
					<component :is="a.icon" class="size-3.5" /><span v-if="a.id !== 'copyNames' && a.id !== 'exportYaml'" class="hidden" :class="props.type === 'nodes' ? '@5xl:inline' : '@4xl:inline'">{{
						t(a.id === 'cordonOn' || a.id === 'cordonOff' ? `actions.confirm.${a.id}.confirm` : `actions.${a.id}`)
					}}</span>
				</button>
			</template>
			<template v-else>
				<component :is="iconOf(props.type)" class="size-4 shrink-0 text-zinc-400" />
				<span class="truncate font-medium text-zinc-900">{{ title }}</span>
				<span v-if="table" class="shrink-0 rounded bg-zinc-100 px-1 text-[11px] text-zinc-600 tabular-nums">{{ formatCount(table.rows.length) }}{{ table.truncated ? '+' : '' }}</span>
				<NamespaceSelect v-if="type?.namespaced" :cluster="cluster" />
			</template>
			<div class="ml-auto flex shrink-0 items-center gap-1.5 pl-2">
				<label class="relative flex w-28 items-center @2xl:w-44 @4xl:w-56">
					<Search class="pointer-events-none absolute left-2 size-3.5 text-zinc-400" />
					<input
						ref="searchInput"
						v-model="search"
						type="search"
						class="h-7 w-full rounded-md border border-zinc-200 bg-white pr-2 pl-7 text-xs outline-none placeholder:text-zinc-400 focus:border-zinc-400"
						:placeholder="t('resources.search')"
						spellcheck="false"
						@keydown.esc.stop="search = ''"
					/>
				</label>
				<FilterMenu v-if="table" v-model:facets="facets" v-model:problems="onlyProblems" :type="props.type" :rows="table.rows" :columns="table.columns" />
				<button v-if="hasWide" type="button" class="icon-button" :class="{ 'bg-zinc-100 text-zinc-900': wide }" :aria-pressed="wide" :title="t('resources.moreColumns')" @click="wide = !wide"><Columns3 class="size-3.5" /></button>
				<button
					v-if="!madeUp && props.type !== 'events'"
					type="button"
					class="icon-button"
					:title="t('views.save')"
					@click="
						viewDialog = {
							view: { name: '', type: props.type, scope: { kind: 'clusters', ids: [cluster.id] }, ...(namespace ? { namespace } : {}), filter: search, ...(Object.keys(facets).length ? { facets } : {}), problems: onlyProblems },
						}
					"
					><BookmarkPlus class="size-3.5"
				/></button>
				<button type="button" class="icon-button" :title="`${t('common.refresh')} · ${t('resources.auto')}`" :disabled="!connected" @click="reload()"><RefreshCw class="size-3.5" :class="{ 'animate-spin': loading }" /></button>
				<button v-if="!cluster.readOnly && !pickedRows.length" type="button" class="action" :disabled="!connected" @click="openApplyDialog(cluster.id)">
					<FileUp class="size-3.5" /><span class="hidden @3xl:inline">{{ t('apply.open') }}</span>
				</button>
				<span v-else-if="cluster.readOnly" class="flex h-7 items-center gap-1.5 rounded-md bg-zinc-100 px-2 text-xs text-zinc-600" :title="t('clusterDialog.readOnlyHint')"
					><Lock class="size-3" /><span class="hidden @3xl:inline">{{ t('clusterDialog.readOnly') }}</span></span
				>
			</div>
		</div>

		<div v-if="filtered" class="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-zinc-200 px-3 py-1.5" data-filter-chips>
			<FilterChips v-model:facets="facets" v-model:problems="onlyProblems" />
			<button type="button" class="ml-1 text-xs text-zinc-500 hover:text-zinc-900" @click="clearFilter">{{ t('tableFilter.clear') }}</button>
		</div>

		<p v-if="error && connected" class="shrink-0 border-b border-zinc-200 bg-danger-soft px-4 py-2 font-mono text-xs text-danger" data-selectable>{{ error }}</p>
		<NotConnected v-if="!connected && !table" :cluster="cluster" />

		<div v-else ref="area" class="flex min-h-0 flex-1">
			<div class="flex min-w-0 flex-1 flex-col">
				<div ref="scroller" class="min-h-0 flex-1 overflow-auto" @scroll.passive="top = ($event.target as HTMLElement).scrollTop">
					<table class="w-full table-fixed text-xs" :style="{ minWidth: `${minWidth}rem` }">
						<thead class="sticky top-0 z-10 bg-white text-[11px] text-zinc-500">
							<tr>
								<th v-if="bulk.length" class="w-9 pr-0!"
									><UiCheckbox
										:model-value="rows.length > 0 && pickedRows.length === rows.length"
										:indeterminate="pickedRows.length > 0 && pickedRows.length < rows.length"
										:label="t('resources.selectAll')"
										@update:model-value="pickAll(pickedRows.length < rows.length)"
								/></th>
								<th v-for="c in columns" :key="c.key" :class="[c.width, c.numeric ? 'text-right' : 'text-left']" :aria-sort="sort?.key === c.key ? (sort.desc ? 'descending' : 'ascending') : undefined">
									<button type="button" class="inline-flex max-w-full items-center gap-1 hover:text-zinc-900" :class="{ 'text-zinc-900': sort?.key === c.key, 'flex-row-reverse': c.numeric }" :title="c.title" @click="sortBy(c)">
										<span class="truncate">{{ c.label }}</span><component :is="sort.desc ? ArrowDown : ArrowUp" v-if="sort?.key === c.key" class="size-3 shrink-0" />
									</button>
								</th>
							</tr>
						</thead>
						<tbody>
							<tr v-if="first > 0" aria-hidden="true" :style="{ height: `${first * ROW}px` }" />
							<tr
								v-for="row in inView"
								:key="row.uid"
								class="row"
								:class="{ selected: isSelected(row) || picked.has(row.uid), 'opacity-50': row.deleting }"
								:aria-selected="isSelected(row)"
								@click="click($event, row)"
								@mousedown="$event.shiftKey && $event.preventDefault()"
								@dblclick="madeUp || openObject(cluster, refOf(row))"
								@contextmenu.prevent="menu($event, row)"
							>
								<td v-if="bulk.length" class="pr-0!" @click.stop="pick(row, $event.shiftKey)" @dblclick.stop>
									<span class="pointer-events-none block"><UiCheckbox :model-value="picked.has(row.uid)" :label="row.name" tabindex="-1" /></span>
								</td>
								<td v-for="(c, i) in columns" :key="c.key" :class="c.numeric ? 'num' : ''">
									<span v-if="i === 0" class="flex min-w-0 items-center gap-2">
										<span v-if="table && rowTone(props.type, row, table.columns)" class="size-1.5 shrink-0 rounded-full" :class="TONE_DOT[rowTone(props.type, row, table.columns)!]" />
										<span class="truncate font-medium text-zinc-900" :title="textOf(c.value(row))">{{ textOf(c.value(row)) }}</span>
									</span>
									<span v-else-if="c.key === 'manager' && row.manager" class="flex min-w-0 items-center gap-1.5 text-zinc-600" :title="[row.manager.label, row.manager.source].filter(Boolean).join(' · ')">
										<template v-if="row.manager.release && row.manager.tool !== 'helm'"><BrandMark slug="helm" class="size-3.5!" /><span>Helm</span></template>
										<BrandMark v-if="row.manager.tool" :slug="row.manager.tool" class="size-3.5!" /><span class="truncate">{{ row.manager.label }}</span>
									</span>
									<FillBar v-else-if="c.key === 'fill' && row.fill" :used="row.fill.used" :capacity="row.fill.capacity" :title="t('usage.usedOf', { used: formatMemory(row.fill.used), capacity: formatMemory(row.fill.capacity) })" />
									<ScaleTargets v-else-if="c.key === 'c:Targets' && row.targets" :targets="row.targets" />
									<span
										v-else
										class="block truncate"
										:class="statusTone(c.value(row)) ? TONE_TEXT[statusTone(c.value(row))!] : 'text-zinc-600'"
										:title="c.key === 'age' ? (row.createdAt ? new Date(row.createdAt).toLocaleString() : '') : hint(c.value(row))"
										>{{ row.deleting && c.key === 'c:Status' ? 'Terminating' : c.text ? c.text(row) : textOf(c.value(row)) }}</span
									>
								</td>
							</tr>
							<tr v-if="last < rows.length" aria-hidden="true" :style="{ height: `${(rows.length - last) * ROW}px` }" />
							<tr v-if="table && !rows.length">
								<td :colspan="columns.length + (bulk.length ? 1 : 0)" class="py-10 text-center text-zinc-400">{{
									search || filtered ? t('resources.noMatch') : namespace ? t('resources.emptyIn', { namespace }) : t('resources.empty')
								}}</td>
							</tr>
						</tbody>
					</table>
					<p v-if="!table && !error" class="py-10 text-center text-xs text-zinc-400">{{ t('common.loading') }}</p>
				</div>
				<div class="flex h-9 shrink-0 items-center gap-4 overflow-hidden border-t border-zinc-200 px-3 text-[11px] whitespace-nowrap text-zinc-500 tabular-nums">
					<span>{{ search || filtered ? t('resources.shown', { shown: formatCount(rows.length), n: formatCount(table?.rows.length ?? 0) }) : t('resources.count', { n: formatCount(rows.length) }, rows.length) }}</span>
					<span v-if="table?.truncated" class="text-amber-700">{{ t('resources.truncated') }}</span>
					<span v-if="!connected" class="ml-auto text-amber-700">{{ t('resources.stale') }}</span>
				</div>
			</div>
			<aside v-if="selected && connected" class="relative shrink-0 border-l border-zinc-200 bg-white" :style="{ width: `${panel.width.value}px`, maxWidth: 'calc(100% - 10rem)' }">
				<div class="panel-edge" @pointerdown.prevent="panel.startResize" @dblclick="panel.reset" />
				<NodePoolPanel v-if="isPools" :key="selected.name" :cluster="cluster" :name="selected.name === NO_POOL ? '' : selected.name" :visible="visible" @close="show(null)" />
				<HelmPanel v-else-if="isHelm" :key="`${selected.namespace}/${selected.name}`" :cluster="cluster" :target="selected" :visible="visible" @close="show(null)" />
				<ObjectPanel v-else :key="`${selected.namespace}/${selected.name}`" :cluster="cluster" :target="selected" :visible="visible" :tab-key="tabKey" @close="show(null)" />
			</aside>
		</div>
	</div>
</template>

<style scoped>
	@reference '../../style.css';

	.icon-button {
		@apply grid size-7 shrink-0 place-items-center rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-40;
	}
	.action {
		@apply inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-zinc-200 bg-white px-2.5 text-xs font-medium whitespace-nowrap text-zinc-700 transition-colors hover:border-zinc-300 hover:text-zinc-900 disabled:opacity-40;
	}
	th {
		@apply h-8 border-b border-zinc-200 px-3 font-medium;
	}
	.row {
		@apply h-8 cursor-default border-b border-zinc-100 hover:bg-zinc-50;
	}
	.row.selected {
		@apply bg-zinc-100 hover:bg-zinc-100;
	}
	.row td {
		@apply px-3;
	}
	.num {
		@apply text-right tabular-nums;
	}
	.panel-edge {
		@apply absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize hover:bg-zinc-300/50 active:bg-zinc-400/50;
	}
</style>
