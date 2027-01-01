<script setup lang="ts">
	import { computed, ref, shallowRef, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Search } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import { HELM_RELEASES, type ResourceGraph } from '../../../shared/insights';
	import type { ObjectRef } from '../../../shared/k8s';
	import type { NetworkMarks } from '../../../shared/netpol';
	import ResourceMap from '../graph/ResourceMap.vue';
	import { componentsOf } from '../graph/layout';
	import NamespaceSelect from '../resources/NamespaceSelect.vue';
	import ObjectPanel from '../resources/ObjectPanel.vue';
	import NotConnected from '../workspace/NotConnected.vue';
	import UiCheckbox from '../ui/UiCheckbox.vue';
	import { accessSoon } from '../../composables/useAccess';
	import { useClusters } from '../../composables/useClusters';
	import { useContextMenu } from '../../composables/useContextMenu';
	import { usePolling } from '../../composables/usePolling';
	import { actionItems, changes, openObject, runItem } from '../../composables/useResourceActions';
	import { useSidePanel } from '../../composables/useSidePanel';
	import { useView } from '../../composables/useView';
	import { cleanError } from '../../errors';
	import { formatCount } from '../../format';

	/** What a namespace consists of and how it hangs together. */
	const props = defineProps<{ cluster: Cluster }>();
	const { t } = useI18n();
	const { statusOf, namespaceOf, setNamespace } = useClusters();
	const { showContextMenu } = useContextMenu();
	const { view } = useView();
	const connected = computed(() => statusOf(props.cluster.id) === 'connected');
	const namespace = computed(() => namespaceOf(props.cluster.id));

	const graph = shallowRef<ResourceGraph | null>(null);
	const error = ref<string | null>(null);
	let request = 0;
	async function load(): Promise<void> {
		const own = ++request;
		try {
			const result = await window.api.k8s.graph(props.cluster.id, { namespace: namespace.value || undefined });
			if (own !== request) return;
			graph.value = result;
			void loadMarks();
			error.value = null;
		} catch (err) {
			if (own === request && connected.value) error.value = cleanError(err);
		}
	}
	// ---- what NetworkPolicies restrict ----
	const RULES_KEY = 'swaabie.map.rules';
	const withRules = ref<boolean>(localStorage.getItem(RULES_KEY) === '1');
	const marks = shallowRef<NetworkMarks | null>(null);
	async function loadMarks(): Promise<void> {
		if (!withRules.value) return;
		const asked = namespace.value;
		try {
			const found = await window.api.netpol.marks(props.cluster.id, asked);
			if (asked === namespace.value) marks.value = found;
		} catch (err) {
			if (asked === namespace.value && connected.value) error.value = cleanError(err);
		}
	}
	watch(withRules, on => {
		localStorage.setItem(RULES_KEY, on ? '1' : '0');
		if (on && connected.value) void loadMarks();
	});
	defineExpose({ load });
	usePolling(load, () => connected.value && view.value === 'workspace', 15_000);
	watch(changes, () => connected.value && void load());
	const map = ref<InstanceType<typeof ResourceMap> | null>(null);
	watch(namespace, () => {
		graph.value = null;
		marks.value = null;
		selected.value = null;
		void load();
	});

	// ---- what of it is shown ----
	const CONFIG_KEY = 'swaabie.map.config';
	const withConfig = ref<boolean>(localStorage.getItem(CONFIG_KEY) !== '0');
	watch(withConfig, on => localStorage.setItem(CONFIG_KEY, on ? '1' : '0'));
	const onlyProblems = ref<boolean>(false);
	const query = ref<string>('');
	/** More than this is a carpet, not a picture. */
	const MAX_CARDS = 400;
	const nodes = computed(() => {
		const all = graph.value?.nodes ?? [];
		// What is missing shows even without the rest of the configuration.
		const shown = withConfig.value ? all : all.filter(n => n.layer !== 'config' || n.problems.length);
		const words = query.value.toLowerCase().split(/\s+/).filter(Boolean);
		if (!words.length && !onlyProblems.value) return shown;
		const matches = (text: string): boolean => words.every(w => text.toLowerCase().includes(w));
		// Whole groups: a card alone would not say what it belongs to.
		return componentsOf(shown, graph.value!.edges)
			.filter(g => (!onlyProblems.value || g.some(n => n.problems.length)) && (!words.length || g.some(n => matches(`${n.ref?.name ?? ''} ${n.status} ${(n.rows ?? []).map(r => r.ref.name).join(' ')}`))))
			.flat();
	});
	const problems = computed(() => (graph.value?.nodes ?? []).reduce((n, x) => n + x.problems.length, 0));
	const perNamespace = computed(() => [...Map.groupBy(nodes.value, n => n.namespace)].map(([name, own]) => ({ name, count: own.length, bad: own.some(n => n.problems.length) })));
	watch([onlyProblems, query, withConfig], () => map.value?.restart());

	// ---- the object next to it ----
	const area = ref<HTMLElement | null>(null);
	const panel = useSidePanel('map', area, 460);
	const selected = ref<ObjectRef | null>(null);
	const missing = computed(() => new Set((graph.value?.nodes ?? []).flatMap(n => [...(n.missing && n.ref ? [n.ref] : []), ...(n.rows ?? []).filter(r => r.missing).map(r => r.ref)]).map(r => `${r.type}/${r.namespace}/${r.name}`)));
	function select(ref: ObjectRef): void {
		if (missing.value.has(`${ref.type}/${ref.namespace}/${ref.name}`)) return;
		const same = selected.value?.type === ref.type && selected.value.name === ref.name && selected.value.namespace === ref.namespace;
		selected.value = same ? null : ref;
	}
	async function menu(event: MouseEvent, target: ObjectRef): Promise<void> {
		if (target.type === HELM_RELEASES || missing.value.has(`${target.type}/${target.namespace}/${target.name}`)) return;
		await accessSoon(props.cluster.id, [target]);
		await runItem(props.cluster, target, await showContextMenu(event, actionItems(props.cluster, target)));
	}
</script>

<template>
	<NotConnected v-if="!connected && !graph" :cluster="cluster" />
	<div v-else class="flex h-full min-h-0 flex-col" @keydown.esc="selected = null">
		<div class="flex min-h-10 shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-zinc-200 px-4 py-1.5 text-xs text-zinc-500">
			<NamespaceSelect :cluster="cluster" />
			<label class="flex cursor-pointer items-center gap-2" @click.self="onlyProblems = !onlyProblems">
				<UiCheckbox v-model="onlyProblems" :label="t('graph.problems')" /><span>{{ t('graph.problems') }}</span>
				<span v-if="graph" class="text-[11px] tabular-nums" :class="problems ? 'text-rose-600' : 'text-zinc-400'">{{ formatCount(problems) }}</span>
			</label>
			<label class="flex cursor-pointer items-center gap-2" @click.self="withConfig = !withConfig">
				<UiCheckbox v-model="withConfig" :label="t('graph.config')" /><span>{{ t('graph.config') }}</span>
			</label>
			<label class="flex cursor-pointer items-center gap-2" @click.self="withRules = !withRules">
				<UiCheckbox v-model="withRules" :label="t('netpol.toggle')" /><span>{{ t('netpol.toggle') }}</span>
			</label>
			<label class="relative ml-auto flex w-44 items-center">
				<Search class="pointer-events-none absolute left-2 size-3.5 text-zinc-400" />
				<input
					v-model="query"
					type="search"
					class="h-7 w-full rounded-md border border-zinc-200 bg-white pr-2 pl-7 text-xs text-zinc-900 outline-none placeholder:text-zinc-400 focus:border-zinc-400"
					:placeholder="t('graph.search')"
					spellcheck="false"
					@keydown.esc.stop="query = ''"
				/>
			</label>
		</div>
		<p v-if="error && connected" class="shrink-0 border-b border-zinc-200 bg-danger-soft px-4 py-2 font-mono text-xs text-danger" data-selectable>{{ error }}</p>

		<div ref="area" class="flex min-h-0 flex-1">
			<div class="min-w-0 flex-1">
				<p v-if="!graph" class="px-6 py-5 text-xs text-zinc-400">{{ error ? '' : t('graph.loading') }}</p>
				<p v-else-if="!nodes.length" class="py-10 text-center text-xs text-zinc-500">{{ t(query ? 'resources.noMatch' : onlyProblems ? 'graph.noProblems' : 'graph.empty') }}</p>
				<div v-else-if="nodes.length > MAX_CARDS && !namespace" class="h-full overflow-y-auto px-6 py-5 text-xs">
					<p class="mb-3 text-zinc-600">{{ t('graph.tooMany', { n: formatCount(nodes.length) }) }}</p>
					<ul class="max-w-md border-y border-zinc-200">
						<li v-for="n in perNamespace" :key="n.name" class="border-b border-zinc-900/[0.06] last:border-b-0">
							<button type="button" class="flex h-9 w-full items-center gap-3 px-1 text-left hover:bg-zinc-50" @click="setNamespace(cluster.id, n.name)">
								<span class="size-1.5 shrink-0 rounded-full" :class="n.bad ? 'bg-rose-500' : 'bg-zinc-300'" />
								<span class="min-w-0 flex-1 truncate text-zinc-900">{{ n.name }}</span>
								<span class="text-zinc-400 tabular-nums">{{ formatCount(n.count) }}</span>
							</button>
						</li>
					</ul>
				</div>
				<ResourceMap v-else ref="map" :key="namespace" direction="right" :nodes="nodes" :edges="graph.edges" :marks="withRules ? marks : null" :selected="selected" @select="select" @open="openObject(cluster, $event)" @menu="menu" />
			</div>
			<aside v-if="selected && connected" class="relative shrink-0 border-l border-zinc-200 bg-white" :style="{ width: `${panel.width.value}px`, maxWidth: 'calc(100% - 10rem)' }">
				<div class="absolute inset-y-0 -left-1 z-20 w-2 cursor-col-resize" @pointerdown.prevent="panel.startResize" @dblclick="panel.reset" />
				<ObjectPanel :key="`${selected.type}/${selected.namespace}/${selected.name}`" :cluster="cluster" :target="selected" visible :tab-key="`map:${cluster.id}`" preview @close="selected = null" />
			</aside>
		</div>
	</div>
</template>
