<script setup lang="ts">
	import { computed, reactive, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Pencil, RefreshCw, Search, X } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import type { SavedView } from '../../../shared/care';
	import type { ObjectRef, ResourceTable, TableRow } from '../../../shared/k8s';
	import ClusterBadge from '../ui/ClusterBadge.vue';
	import OtherClusters from '../ui/OtherClusters.vue';
	import ScaleTargets from '../resources/ScaleTargets.vue';
	import ObjectPanel from '../resources/ObjectPanel.vue';
	import { accessSoon } from '../../composables/useAccess';
	import { useClusters } from '../../composables/useClusters';
	import { useContextMenu } from '../../composables/useContextMenu';
	import { now } from '../../composables/useNow';
	import { usePolling } from '../../composables/usePolling';
	import { actionItems, changes, openObject, runItem } from '../../composables/useResourceActions';
	import { useSidePanel } from '../../composables/useSidePanel';
	import { useView } from '../../composables/useView';
	import { inScope, viewDialog } from '../../composables/useViews';
	import { matchesFacets } from '../../tableFilter';
	import { cleanError } from '../../errors';
	import { formatAge, formatCount } from '../../format';
	import { iconOf, rowTone, statusTone, TONE_DOT, TONE_TEXT } from '../../resourceInfo';

	/** One list of a kind of object over several clusters. */
	const props = defineProps<{ view: SavedView }>();
	const { t } = useI18n();
	const { clusters, sessions, statusOf } = useClusters();
	const { closeSettings } = useView();
	const { showContextMenu } = useContextMenu();

	const mine = computed(() => clusters.value.filter(c => inScope(props.view, c)));
	const connected = computed(() => mine.value.filter(c => statusOf(c.id) === 'connected'));
	const others = computed(() => mine.value.filter(c => statusOf(c.id) !== 'connected'));
	const known = (c: Cluster): boolean => !!sessions.get(c.id)?.types.some(x => x.key === props.view.type);

	// ---- loading, each cluster on its own ----
	const answers = reactive(new Map<string, { table: ResourceTable | null; error: string | null }>());
	async function load(): Promise<void> {
		const { type, namespace } = props.view;
		await Promise.all(
			connected.value.filter(known).map(async c => {
				try {
					answers.set(c.id, { table: await window.api.k8s.list(c.id, { type, namespace }), error: null });
				} catch (err) {
					answers.set(c.id, { table: answers.get(c.id)?.table ?? null, error: cleanError(err) });
				}
			}),
		);
	}
	const loading = ref<boolean>(false);
	async function reload(): Promise<void> {
		loading.value = true;
		await load();
		loading.value = false;
	}
	usePolling(load, () => connected.value.length > 0, 10_000);
	watch([(): string => connected.value.map(c => c.id).join(), changes], () => void load());

	// ---- rows and columns: what the clusters print, side by side by name ----
	interface Line {
		cluster: Cluster;
		row: TableRow;
		tone: ReturnType<typeof rowTone>;
		cells: Map<string, string>;
	}
	const query = ref<string>('');
	const MAX = 500;
	const columns = computed(() => {
		const names = new Map<string, boolean>();
		for (const c of connected.value) for (const x of answers.get(c.id)?.table?.columns ?? []) if (!x.priority && x.name !== 'Name' && x.name !== 'Age') names.set(x.name, /^(integer|number)$/.test(x.type));
		return [...names].slice(0, 6).map(([name, numeric]) => ({ name, numeric }));
	});
	const lines = computed<Line[]>(() => {
		const words = `${props.view.filter} ${query.value}`.toLowerCase().split(/\s+/).filter(Boolean);
		return connected.value.flatMap(cluster => {
			const table = answers.get(cluster.id)?.table;
			return (table?.rows ?? []).flatMap((row): Line[] => {
				const tone = rowTone(props.view.type, row, table!.columns);
				if (props.view.problems && tone !== 'bad' && tone !== 'warn') return [];
				if (props.view.facets && !matchesFacets(props.view.type, row, table!.columns, props.view.facets)) return [];
				if (words.length) {
					const text = [cluster.name, row.name, row.namespace, row.manager?.label, ...row.cells].join(' ').toLowerCase();
					if (!words.every(w => text.includes(w))) return [];
				}
				return [{ cluster, row, tone, cells: new Map(table!.columns.map((c, i) => [c.name, String(row.cells[i] ?? '')])) }];
			});
		});
	});
	const first = computed(() => !connected.value.some(c => answers.has(c.id)) && connected.value.some(known));
	const refOf = (row: TableRow): ObjectRef => ({ type: props.view.type, ...(row.namespace ? { namespace: row.namespace } : {}), name: row.name });

	// ---- the object next to it ----
	const area = ref<HTMLElement | null>(null);
	const panel = useSidePanel('view', area, 480);
	const selected = ref<{ clusterId: string; target: ObjectRef } | null>(null);
	const selectedCluster = computed(() => connected.value.find(c => c.id === selected.value?.clusterId));
	const isSelected = (l: Line): boolean => selected.value?.clusterId === l.cluster.id && selected.value.target.name === l.row.name && selected.value.target.namespace === l.row.namespace;
	async function menu(event: MouseEvent, l: Line): Promise<void> {
		const target = refOf(l.row);
		await accessSoon(l.cluster.id, [target]);
		await runItem(l.cluster, target, await showContextMenu(event, actionItems(l.cluster, target)));
	}
</script>

<template>
	<div class="flex h-full flex-col" @keydown.esc="selected ? (selected = null) : closeSettings()">
		<div class="flex h-11 shrink-0 items-center gap-2 border-b border-zinc-200 pr-2 pl-4">
			<component :is="iconOf(view.type)" class="size-4 shrink-0 text-zinc-400" />
			<h1 class="truncate font-medium text-zinc-900">{{ view.name }}</h1>
			<span v-if="!first" class="shrink-0 rounded bg-zinc-100 px-1 text-[11px] text-zinc-600 tabular-nums">{{ formatCount(lines.length) }}</span>
			<button type="button" class="tool" :title="t('views.edit')" @click="viewDialog = { view: { ...view } }"><Pencil class="size-3.5" /></button>
			<span class="ml-auto" />
			<OtherClusters v-if="connected.length" :clusters="others" />
			<label class="relative flex w-44 items-center">
				<Search class="pointer-events-none absolute left-2 size-3.5 text-zinc-400" />
				<input
					v-model="query"
					type="search"
					class="h-7 w-full rounded-md border border-zinc-200 bg-white pr-2 pl-7 text-xs outline-none placeholder:text-zinc-400 focus:border-zinc-400"
					:placeholder="t('resources.search')"
					spellcheck="false"
					@keydown.esc.stop="query = ''"
				/>
			</label>
			<button type="button" class="tool" :title="t('common.refresh')" :disabled="!connected.length" @click="reload"><RefreshCw class="size-3.5" :class="{ 'animate-spin': loading }" /></button>
			<button type="button" class="tool" :title="t('views.close')" @click="closeSettings"><X class="size-4" /></button>
		</div>
		<div ref="area" class="flex min-h-0 flex-1">
			<div class="min-w-0 flex-1 overflow-auto">
				<template v-for="c in connected" :key="c.id">
					<p v-if="answers.get(c.id)?.error" class="border-b border-zinc-200 bg-danger-soft px-4 py-2 font-mono text-xs text-danger" data-selectable>{{ c.name }}: {{ answers.get(c.id)!.error }}</p>
					<p v-else-if="!known(c)" class="border-b border-zinc-200 px-4 py-2 text-xs text-zinc-500">{{ t('views.missingType', { cluster: c.name }) }}</p>
				</template>
				<table v-if="lines.length" class="w-full table-fixed text-xs" :style="{ minWidth: `${38 + columns.length * 7}rem` }">
					<thead class="sticky top-0 z-10 bg-white text-left text-[11px] text-zinc-500">
						<tr>
							<th class="w-44">{{ t('views.cluster') }}</th>
							<th>Name</th>
							<th class="w-36">Namespace</th>
							<th v-for="c in columns" :key="c.name" :class="[c.name === 'Targets' ? 'w-96' : 'w-28', { 'text-right': c.numeric }]">{{ c.name }}</th>
							<th class="w-20 text-right">{{ t('resources.age') }}</th>
						</tr>
					</thead>
					<tbody>
						<tr
							v-for="l in lines.slice(0, MAX)"
							:key="`${l.cluster.id}${l.row.uid}`"
							class="h-8 cursor-default border-b border-zinc-100 hover:bg-zinc-50"
							:class="{ 'bg-zinc-100': isSelected(l), 'opacity-50': l.row.deleting }"
							:aria-selected="isSelected(l)"
							@click="selected = isSelected(l) ? null : { clusterId: l.cluster.id, target: refOf(l.row) }"
							@dblclick="openObject(l.cluster, refOf(l.row))"
							@contextmenu.prevent="menu($event, l)"
						>
							<td
								><span class="flex min-w-0 items-center gap-2"
									><ClusterBadge :cluster="l.cluster" /><span class="truncate text-zinc-600" :title="l.cluster.name">{{ l.cluster.name }}</span></span
								></td
							>
							<td
								><span class="flex min-w-0 items-center gap-2"
									><span v-if="l.tone" class="size-1.5 shrink-0 rounded-full" :class="TONE_DOT[l.tone]" /><span class="truncate font-medium text-zinc-900" :title="l.row.name">{{ l.row.name }}</span></span
								></td
							>
							<td class="truncate text-zinc-600" :title="l.row.namespace">{{ l.row.namespace ?? '–' }}</td>
							<td
								v-for="c in columns"
								:key="c.name"
								class="truncate"
								:class="[c.numeric ? 'text-right tabular-nums' : '', statusTone(l.cells.get(c.name)) ? TONE_TEXT[statusTone(l.cells.get(c.name))!] : 'text-zinc-600']"
								:title="c.name === 'Targets' && l.row.targets ? undefined : l.cells.get(c.name)"
								><ScaleTargets v-if="c.name === 'Targets' && l.row.targets" :targets="l.row.targets" /><template v-else>{{ l.cells.get(c.name) || '–' }}</template></td
							>
							<td class="text-right text-zinc-600 tabular-nums">{{ formatAge(l.row.createdAt, now) }}</td>
						</tr>
					</tbody>
				</table>
				<p v-else-if="!mine.length" class="px-6 py-5 text-xs text-zinc-500">{{ t('views.noClusters') }}</p>
				<p v-else-if="first" class="px-6 py-5 text-xs text-zinc-400">{{ t('common.loading') }}</p>
				<p v-else-if="connected.length" class="py-10 text-center text-xs text-zinc-500">{{ t(view.problems && !query ? 'views.fine' : 'views.empty') }}</p>
				<p v-if="lines.length > MAX" class="px-4 py-2 text-xs text-zinc-500">{{ t('views.first', { n: MAX }) }}</p>
				<div v-if="!connected.length" class="px-4 py-4"><OtherClusters :clusters="others" plain /></div>
			</div>
			<aside v-if="selected && selectedCluster" class="relative shrink-0 border-l border-zinc-200 bg-white" :style="{ width: `${panel.width.value}px`, maxWidth: 'calc(100% - 10rem)' }">
				<div class="absolute inset-y-0 -left-1 z-20 w-2 cursor-col-resize" @pointerdown.prevent="panel.startResize" @dblclick="panel.reset" />
				<ObjectPanel :key="`${selected.clusterId}/${selected.target.namespace}/${selected.target.name}`" :cluster="selectedCluster" :target="selected.target" visible :tab-key="`view:${view.id}`" preview @close="selected = null" />
			</aside>
		</div>
	</div>
</template>

<style scoped>
	@reference '../../style.css';

	.tool {
		@apply grid size-7 shrink-0 place-items-center rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-40;
	}
	th {
		@apply h-8 border-b border-zinc-200 px-3 font-medium;
	}
	td {
		@apply px-3;
	}
</style>
