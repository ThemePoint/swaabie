<script setup lang="ts">
	import { computed, ref, shallowRef } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { ChevronRight, CircleDashed, Wrench } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import { HELM_RELEASES } from '../../../shared/insights';
	import { NO_TOOL, type ToolKind, type ToolsReport, type ToolView } from '../../../shared/tools';
	import BrandMark from '../ui/BrandMark.vue';
	import { useClusters } from '../../composables/useClusters';
	import { usePolling } from '../../composables/usePolling';
	import { openResource } from '../../composables/useResourceActions';
	import { formatCount } from '../../format';
	import { labelOf } from '../../resourceInfo';
	import { MANAGER } from '../../tableFilter';

	/** Which tools look after what is in the cluster, and what nobody does. */
	const props = defineProps<{ cluster: Cluster }>();
	const { t } = useI18n();
	const { sessions, statusOf, setNamespace } = useClusters();
	const report = shallowRef<ToolsReport | null>(null);
	const failed = ref<boolean>(false);
	usePolling(
		async () => {
			try {
				report.value = await window.api.k8s.tools(props.cluster.id);
				failed.value = false;
			} catch {
				failed.value = true;
			}
		},
		() => statusOf(props.cluster.id) === 'connected',
		300_000,
	);

	const SHOWN = 8;
	const all = ref<boolean>(false);
	const tools = computed(() => (all.value ? report.value?.tools : report.value?.tools.slice(0, SHOWN)) ?? []);
	const rows = computed(() => [...tools.value, ...(report.value?.none.total ? [report.value.none] : [])]);
	const open = ref<Set<string>>(new Set());
	const toggle = (label: string): void => void (open.value.delete(label) || open.value.add(label));
	function nameOf(type: string): string {
		if (type === HELM_RELEASES) return t('tools.releases');
		const found = sessions.get(props.cluster.id)?.types.find(x => x.key === type);
		return found ? labelOf(found) : type;
	}
	const summary = (v: ToolView): string => (v.total ? t('resources.count', { n: formatCount(v.total) }, v.total) : v.own.map(o => `${formatCount(o.count)} ${nameOf(o.type)}`).join(', '));
	/** The list of this kind, with the tool as its filter. */
	function show(kind: ToolKind, view: ToolView | null): void {
		setNamespace(props.cluster.id, '');
		openResource(props.cluster, kind.type, view ? { [MANAGER]: [view.label] } : {});
	}
</script>

<template>
	<section data-tools>
		<h2 class="heading">{{ t('resources.managedBy') }}</h2>
		<div class="border-y border-zinc-200 text-xs">
			<p v-if="!report" class="flex h-8 items-center px-1 text-zinc-400">{{ failed ? t('tools.failed') : t('common.loading') }}</p>
			<p v-else-if="!rows.length" class="flex h-8 items-center px-1 text-zinc-500">{{ t('tools.nothing') }}</p>
			<div v-for="v in rows" :key="v.label" class="line">
				<button type="button" class="flex h-8 w-full items-center gap-2 px-1 text-left hover:bg-zinc-50" :aria-expanded="open.has(v.label)" @click="toggle(v.label)">
					<ChevronRight class="size-3 shrink-0 text-zinc-400 transition-transform" :class="{ 'rotate-90': open.has(v.label) }" />
					<BrandMark v-if="v.tool && v.tool !== 'kargo'" :slug="v.tool" class="size-3.5!" />
					<component :is="v.label === NO_TOOL ? CircleDashed : Wrench" v-else class="size-3.5 shrink-0 text-zinc-400" />
					<span class="min-w-0 flex-1 truncate" :class="v.label === NO_TOOL ? 'text-zinc-500' : 'text-zinc-800'" :title="v.label === NO_TOOL ? undefined : v.label">{{ v.label === NO_TOOL ? t('tools.none') : v.label }}</span>
					<span class="shrink-0 text-zinc-500 tabular-nums">{{ summary(v) }}</span>
				</button>
				<ul v-if="open.has(v.label)" class="pb-1.5">
					<li v-for="k in [...v.own.map(o => ({ ...o, own: true })), ...v.kinds.map(o => ({ ...o, own: false }))]" :key="`${k.type}${k.own}`">
						<button type="button" class="flex h-7 w-full items-center gap-2 rounded pr-1 pl-6 text-left text-zinc-600 hover:bg-zinc-50 hover:text-zinc-900" @click="show(k, k.own ? null : v)">
							<span class="min-w-0 flex-1 truncate" :class="{ 'font-medium text-zinc-800': k.own }">{{ nameOf(k.type) }}</span><span class="shrink-0 tabular-nums">{{ formatCount(k.count) }}</span>
						</button>
					</li>
				</ul>
			</div>
			<button v-if="report && report.tools.length > tools.length" type="button" class="line flex h-8 w-full items-center px-1 text-zinc-500 hover:bg-zinc-50 hover:text-zinc-900" @click="all = true">{{
				t('tableFilter.more', { n: report.tools.length - tools.length })
			}}</button>
			<p v-if="report?.unread.length" class="line px-1 py-1.5 text-zinc-500">{{ t('tools.unread', { list: report.unread.map(nameOf).join(', ') }) }}</p>
		</div>
	</section>
</template>

<style scoped>
	@reference '../../style.css';

	.heading {
		@apply mb-1.5 flex h-6 items-center gap-2 text-xs font-medium text-zinc-500;
	}
	.line {
		@apply border-b border-zinc-900/[0.06] last:border-b-0;
	}
</style>
