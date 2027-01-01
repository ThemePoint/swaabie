<script setup lang="ts">
	import { computed, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { ChevronRight, Lock, Pin, PinOff, Puzzle, Star } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import ClusterBadge from '../ui/ClusterBadge.vue';
	import EnvironmentBadge from '../ui/EnvironmentBadge.vue';
	import StatusDot from '../ui/StatusDot.vue';
	import TreeRow from './TreeRow.vue';
	import { useClusterMenu } from './useClusterMenu';
	import { useView } from '../../composables/useView';
	import { useClusters } from '../../composables/useClusters';
	import { useTabs } from '../../composables/useTabs';
	import { useLogs } from '../../composables/useLogs';
	import { changes, openResource } from '../../composables/useResourceActions';
	import type { ResourceType } from '../../../shared/k8s';
	import { useContextMenu } from '../../composables/useContextMenu';
	import { isEmptyType, loadEmptyTypes, pinned, showEmpty, togglePin } from '../../composables/useExplorer';
	import { usePolling } from '../../composables/usePolling';
	import { GROUP_ICONS, groupTypes, iconOf, labelOf, typesIn, type TreeFolder, type TreeGroup } from '../../resourceInfo';

	const props = defineProps<{ cluster: Cluster }>();
	const { t } = useI18n();
	const { view } = useView();
	const { sessions, statusOf, connect, connectIfNeeded, disconnect, isExpanded, setExpanded, selectCluster, selectedClusterId } = useClusters();
	const { activeTab } = useTabs();
	const { showClusterLogs } = useLogs();
	const { openMenu } = useClusterMenu();

	const id = computed(() => props.cluster.id);
	const open = computed(() => isExpanded(id.value));
	const session = computed(() => sessions.get(id.value));
	const status = computed(() => statusOf(id.value));
	const live = computed(() => status.value === 'connected');
	const rowSelected = computed(() => view.value === 'workspace' && selectedClusterId.value === id.value && !activeTab.value);
	const all = computed(() => groupTypes(session.value?.types ?? []));

	// ---- pinned types stand on their own, empty ones are left out ----
	const pins = computed<ResourceType[]>(() => {
		const byKey = new Map(all.value.flatMap(typesIn).map(x => [x.key, x]));
		return pinned.value.flatMap(k => byKey.get(k) ?? []);
	});
	/** What is open stays listed, also when its last object is gone. */
	const isHidden = (type: ResourceType): boolean => !showEmpty.value && isEmptyType(id.value, type.key) && !isSelected(type.key);
	interface Branch {
		group: TreeGroup['group'];
		entries: ({ type: ResourceType; folder?: undefined } | { folder: TreeFolder; type?: undefined })[];
	}
	const groups = computed<Branch[]>(() => {
		const listed = (types: ResourceType[]): ResourceType[] => types.filter(x => !pinned.value.includes(x.key) && !isHidden(x));
		return all.value
			.map((g): Branch => {
				const entries: Branch['entries'] = listed(g.types).map(type => ({ type }));
				for (const f of g.folders ?? []) {
					const types = listed(f.types);
					// A single type needs no folder, except where everything is in folders.
					const added: Branch['entries'] = types.length === 1 && g.types.length ? [{ type: types[0] }] : types.length ? [{ folder: { ...f, types } }] : [];
					const at = f.before ? entries.findIndex(e => e.type?.key === f.before) : -1;
					entries.splice(at < 0 ? entries.length : at, 0, ...added);
				}
				return { group: g.group, entries };
			})
			.filter(g => g.entries.length);
	});
	const hiddenCount = computed(() => all.value.flatMap(typesIn).filter(x => !pinned.value.includes(x.key) && isHidden(x)).length);
	const EVERY_MS = 3 * 60_000;
	usePolling(
		() => loadEmptyTypes(id.value),
		() => live.value && open.value && !showEmpty.value,
		EVERY_MS,
	);
	// Something may have been created from here.
	watch(changes, () => live.value && open.value && !showEmpty.value && void loadEmptyTypes(id.value));

	const { showContextMenu } = useContextMenu();
	async function typeMenu(event: MouseEvent, type: string): Promise<void> {
		const on = pinned.value.includes(type);
		if ((await showContextMenu(event, [{ id: 'pin', label: t(on ? 'explorer.unpin' : 'explorer.pin'), icon: on ? PinOff : Pin }])) === 'pin') togglePin(type);
	}
	const key = (...parts: string[]): string => [id.value, ...parts].join('/');
	const flip = (k: string): void => setExpanded(k, !isExpanded(k));

	/** A click shows the cluster's page, opens its branch and connects. */
	function onRowClick(): void {
		selectCluster(id.value);
		if (!open.value) setExpanded(id.value, true);
		connectIfNeeded(id.value);
	}
	const isSelected = (type: string): boolean => view.value === 'workspace' && activeTab.value?.clusterId === id.value && activeTab.value.type === type;
	function openType(type: string): void {
		openResource(props.cluster, type);
		connectIfNeeded(id.value);
	}
</script>

<template>
	<div>
		<div
			data-tree-row="cluster"
			:data-expanded="String(open)"
			:data-selected="rowSelected || undefined"
			tabindex="-1"
			class="relative flex h-8 items-center gap-1.5 rounded-lg pr-2.5 pl-1 outline-none focus-visible:ring-2 focus-visible:ring-zinc-300 focus-visible:ring-inset"
			:class="rowSelected ? 'bg-zinc-200/70' : 'hover:bg-zinc-200/50'"
			@click="onRowClick"
			@contextmenu.prevent="openMenu($event, cluster)"
		>
			<button type="button" data-tree-toggle tabindex="-1" class="grid size-5 shrink-0 place-items-center rounded text-zinc-400 hover:text-zinc-700" :title="t(open ? 'explorer.collapse' : 'explorer.expand')" @click.stop="flip(id)">
				<ChevronRight class="size-3.5 transition-transform duration-150" :class="{ 'rotate-90': open }" />
			</button>
			<ClusterBadge :cluster="cluster" />
			<span class="truncate font-medium">{{ cluster.name }}</span>
			<EnvironmentBadge v-if="cluster.environment" :environment="cluster.environment" short />
			<Lock v-if="cluster.readOnly" class="size-3 shrink-0 text-zinc-400" :aria-label="t('clusterDialog.readOnly')" />
			<Star v-if="cluster.favorite" class="size-3 shrink-0 fill-amber-400 text-amber-400" />
			<StatusDot class="ml-auto" :status="status" :detail="status === 'error' ? session?.error : null" />
		</div>

		<div v-if="open" data-tree-children class="ml-3.5 border-l border-zinc-200 pl-1.5">
			<p v-if="status === 'disconnected' && !groups.length" class="px-2 py-1.5 text-xs text-zinc-400">
				{{ t('explorer.notConnected') }} ·
				<button type="button" class="font-medium text-zinc-600 underline underline-offset-2 hover:text-zinc-900" @click="connect(id)">{{ t('explorer.connect') }}</button>
			</p>
			<p v-else-if="status === 'connecting' && !groups.length" class="px-2 py-1.5 text-xs text-zinc-400">
				{{ t('explorer.connecting') }} ·
				<button type="button" class="font-medium text-zinc-600 underline underline-offset-2 hover:text-zinc-900" @click="disconnect(id)">{{ t('overview.cancelConnect') }}</button>
			</p>
			<div v-else-if="status === 'error'" class="px-2 py-1.5 text-xs">
				<p class="flex gap-3 font-medium text-zinc-600">
					<span class="font-normal text-danger" :title="session?.error ?? ''">{{ t('explorer.connectionFailed') }}</span>
					<button type="button" class="underline underline-offset-2 hover:text-zinc-900" @click="connect(id)">{{ t('explorer.retry') }}</button>
					<button type="button" class="underline underline-offset-2 hover:text-zinc-900" @click="showClusterLogs(id)">{{ t('logs.show') }}</button>
				</p>
			</div>

			<div v-if="pins.length" class="mb-1 border-b border-zinc-200 pb-1">
				<TreeRow
					v-for="type in pins"
					:key="type.key"
					:label="labelOf(type)"
					:icon="iconOf(type.key)"
					:muted="!live"
					:selected="isSelected(type.key)"
					pinnable
					pinned
					@select="openType(type.key)"
					@pin="togglePin(type.key)"
					@contextmenu="typeMenu($event, type.key)"
				/>
			</div>
			<TreeRow v-for="g in groups" :key="g.group" :label="t(`explorer.groups.${g.group}`)" :icon="GROUP_ICONS[g.group]" :muted="!live" expandable :expanded="isExpanded(key(g.group))" @select="flip(key(g.group))">
				<template v-for="{ type, folder } in g.entries" :key="type?.key ?? folder?.name">
					<TreeRow v-if="type" :label="labelOf(type)" :icon="iconOf(type.key)" :muted="!live" :selected="isSelected(type.key)" pinnable @select="openType(type.key)" @pin="togglePin(type.key)" @contextmenu="typeMenu($event, type.key)" />
					<TreeRow
						v-else-if="folder"
						:label="folder.name"
						:icon="folder.icon ?? Puzzle"
						:count="g.group === 'custom' ? folder.types.length : undefined"
						:chevron-end="g.group !== 'custom'"
						:muted="!live"
						expandable
						:expanded="isExpanded(key(g.group, folder.name))"
						@select="flip(key(g.group, folder.name))"
					>
						<TreeRow
							v-for="inner in folder.types"
							:key="inner.key"
							:label="labelOf(inner)"
							:icon="iconOf(inner.key)"
							:muted="!live"
							:selected="isSelected(inner.key)"
							pinnable
							@select="openType(inner.key)"
							@pin="togglePin(inner.key)"
							@contextmenu="typeMenu($event, inner.key)"
						/>
					</TreeRow>
				</template>
			</TreeRow>
			<button v-if="hiddenCount" type="button" tabindex="-1" class="flex h-7 w-full items-center gap-1 truncate px-2 text-left text-[11px] text-zinc-400 hover:text-zinc-700" @click="showEmpty = true">
				{{ t('explorer.hiddenEmpty', { n: hiddenCount }, hiddenCount) }} · <span class="underline underline-offset-2">{{ t('explorer.show') }}</span>
			</button>
		</div>
	</div>
</template>
