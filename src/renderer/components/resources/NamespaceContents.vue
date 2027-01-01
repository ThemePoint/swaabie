<script setup lang="ts">
	import { computed, reactive, ref, shallowRef } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { ArrowUpRight, ChevronRight } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import type { ResourceCount, ResourceTable, ResourceType } from '../../../shared/k8s';
	import { useClusters } from '../../composables/useClusters';
	import { now } from '../../composables/useNow';
	import { usePolling } from '../../composables/usePolling';
	import { openObject, openResource } from '../../composables/useResourceActions';
	import { cleanError } from '../../errors';
	import { formatAge, formatCount } from '../../format';
	import { groupTypes, iconOf, labelOf, rowTone, TONE_DOT, typesIn } from '../../resourceInfo';

	/** What is in a namespace, by type; a type opens to its objects. */
	const props = defineProps<{ cluster: Cluster; namespace: string; visible: boolean }>();
	const { t } = useI18n();
	const { sessions, statusOf, setNamespace } = useClusters();

	const counts = shallowRef<ResourceCount[] | null>(null);
	const error = ref<string | null>(null);
	const open = reactive(new Map<string, ResourceTable | null>());
	const list = async (type: string): Promise<void> => void open.set(type, await window.api.k8s.list(props.cluster.id, { type, namespace: props.namespace }));
	usePolling(
		async () => {
			try {
				counts.value = await window.api.k8s.contents(props.cluster.id, props.namespace);
				await Promise.all([...open.keys()].map(list));
				error.value = null;
			} catch (err) {
				error.value = cleanError(err);
			}
		},
		() => props.visible && statusOf(props.cluster.id) === 'connected',
		30_000,
	);
	/** In the order of the tree on the left. */
	const entries = computed(() => {
		const byType = new Map(counts.value?.map(c => [c.type, c.count]));
		return groupTypes(sessions.get(props.cluster.id)?.types ?? [])
			.flatMap(typesIn)
			.flatMap((type: ResourceType) => (byType.has(type.key) ? [{ type, count: byType.get(type.key)! }] : []));
	});
	async function toggle(type: string): Promise<void> {
		if (open.delete(type)) return;
		open.set(type, null);
		try {
			await list(type);
		} catch (err) {
			open.delete(type);
			error.value = cleanError(err);
		}
	}
	function openList(type: string): void {
		setNamespace(props.cluster.id, props.namespace);
		openResource(props.cluster, type);
	}
	const SHOWN = 50;
</script>

<template>
	<section>
		<h3 class="mb-2 text-xs font-medium text-zinc-900">{{ t('object.contents') }}</h3>
		<p v-if="error" class="mb-2 break-words text-danger" data-selectable>{{ error }}</p>
		<p v-if="!counts && !error" class="text-zinc-400">{{ t('common.loading') }}</p>
		<p v-else-if="counts && !entries.length" class="text-zinc-500">{{ t('object.emptyNamespace') }}</p>
		<ul v-else-if="entries.length" class="divide-y divide-zinc-100 rounded-lg border border-zinc-200">
			<li v-for="{ type, count } in entries" :key="type.key">
				<div class="group flex h-8 items-center pr-1 hover:bg-zinc-50">
					<button type="button" class="flex h-full min-w-0 flex-1 items-center gap-2 pl-2 text-left" :aria-expanded="open.has(type.key)" @click="toggle(type.key)">
						<ChevronRight class="size-3.5 shrink-0 text-zinc-400 transition-transform" :class="{ 'rotate-90': open.has(type.key) }" />
						<component :is="iconOf(type.key)" class="size-3.5 shrink-0 text-zinc-400" />
						<span class="truncate text-zinc-900" :title="type.key">{{ labelOf(type) }}</span>
						<span class="ml-auto pr-2 text-zinc-500 tabular-nums">{{ formatCount(count) }}</span>
					</button>
					<button type="button" class="grid size-6 shrink-0 place-items-center rounded-md text-zinc-400 hover:bg-zinc-100 hover:text-zinc-900" :title="t('object.openList')" @click="openList(type.key)"
						><ArrowUpRight class="size-3.5"
					/></button>
				</div>
				<ul v-if="open.get(type.key)" class="pb-1">
					<li v-for="row in open.get(type.key)!.rows.slice(0, SHOWN)" :key="row.uid">
						<button type="button" class="flex h-7 w-full items-center gap-2 pr-3 pl-8 text-left hover:bg-zinc-50" @click="openObject(cluster, { type: type.key, namespace, name: row.name })">
							<span class="size-1.5 shrink-0 rounded-full" :class="TONE_DOT[rowTone(type.key, row, open.get(type.key)!.columns) ?? 'idle']" />
							<span class="min-w-0 flex-1 truncate text-zinc-700" :title="row.name">{{ row.name }}</span>
							<span class="shrink-0 text-zinc-400 tabular-nums">{{ formatAge(row.createdAt, now) }}</span>
						</button>
					</li>
					<li v-if="open.get(type.key)!.rows.length > SHOWN"
						><button type="button" class="h-7 pl-8 text-zinc-500 hover:text-zinc-900" @click="openList(type.key)">{{ t('object.moreObjects', { n: formatCount(open.get(type.key)!.rows.length - SHOWN) }) }}</button></li
					>
				</ul>
			</li>
		</ul>
	</section>
</template>
