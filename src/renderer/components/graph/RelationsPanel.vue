<script setup lang="ts">
	import { computed, ref, shallowRef, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import type { Cluster } from '../../../shared/ipc';
	import type { ResourceGraph } from '../../../shared/insights';
	import type { ObjectRef } from '../../../shared/k8s';
	import ResourceMap from './ResourceMap.vue';
	import { accessSoon } from '../../composables/useAccess';
	import { useClusters } from '../../composables/useClusters';
	import { useContextMenu } from '../../composables/useContextMenu';
	import { usePolling } from '../../composables/usePolling';
	import { actionItems, changes, openObject, runItem } from '../../composables/useResourceActions';
	import { cleanError } from '../../errors';

	/** The way to one object and on from it, with the places where it breaks. */
	const props = defineProps<{ cluster: Cluster; target: ObjectRef; visible: boolean }>();
	const { t } = useI18n();
	const { statusOf } = useClusters();
	const { showContextMenu } = useContextMenu();
	const active = (): boolean => props.visible && statusOf(props.cluster.id) === 'connected';

	const graph = shallowRef<ResourceGraph | null>(null);
	const error = ref<string | null>(null);
	async function load(): Promise<void> {
		try {
			graph.value = await window.api.k8s.graph(props.cluster.id, { ref: { ...props.target } });
			error.value = null;
		} catch (err) {
			if (active()) error.value = cleanError(err);
		}
	}
	usePolling(load, active, 10_000);
	watch(changes, () => active() && void load());

	const problems = computed(() => (graph.value?.nodes ?? []).flatMap(n => n.problems.map(p => ({ ...p, bad: n.tone === 'bad', ref: n.ref ?? n.rows?.find(r => r.tone === 'bad')?.ref ?? n.rows?.[0]?.ref }))));
	const isConfig = computed(() => ['configmaps', 'secrets', 'persistentvolumeclaims'].includes(props.target.type));
	const same = (a: ObjectRef): boolean => a.type === props.target.type && a.name === props.target.name;
	const open = (ref: ObjectRef): void => void (same(ref) || openObject(props.cluster, ref));
	async function menu(event: MouseEvent, target: ObjectRef): Promise<void> {
		await accessSoon(props.cluster.id, [target]);
		await runItem(props.cluster, target, await showContextMenu(event, actionItems(props.cluster, target)));
	}
</script>

<template>
	<div class="flex h-full min-h-0 flex-col text-xs">
		<p v-if="error" class="shrink-0 border-b border-zinc-200 bg-danger-soft px-4 py-2 font-mono text-danger" data-selectable>{{ error }}</p>
		<p v-if="!graph" class="px-4 py-4 text-zinc-400">{{ error ? '' : t('graph.loading') }}</p>
		<p v-else-if="!graph.nodes.length || (isConfig && !graph.edges.length)" class="px-4 py-6 text-center text-zinc-500">{{ t(isConfig ? 'graph.unusedConfig' : 'graph.unused') }}</p>
		<template v-else>
			<div class="max-h-40 shrink-0 overflow-y-auto border-b border-zinc-200 px-4 py-3">
				<h3 class="font-medium text-zinc-900">{{ t(problems.length ? 'graph.broken' : 'graph.fine') }}</h3>
				<ul v-if="problems.length" class="mt-1">
					<li v-for="(p, i) in problems" :key="i" class="flex min-h-6 items-center gap-2" data-selectable>
						<span class="size-1.5 shrink-0 rounded-full" :class="p.bad ? 'bg-rose-500' : 'bg-amber-500'" />
						<button v-if="p.ref && !same(p.ref)" type="button" class="max-w-[40%] shrink-0 truncate text-zinc-500 hover:text-zinc-900 hover:underline" @click="open(p.ref)">{{ p.ref.name }}</button>
						<span class="min-w-0 text-zinc-800">{{ t(`graph.problem.${p.code}`, p.params, Number(p.params.n ?? 1)) }}</span>
					</li>
				</ul>
			</div>
			<ResourceMap class="min-h-0 flex-1" direction="down" :nodes="graph.nodes" :edges="graph.edges" :selected="target" @select="open" @open="open" @menu="menu" />
		</template>
	</div>
</template>
