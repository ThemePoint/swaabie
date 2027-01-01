<script setup lang="ts">
	import { computed, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { RefreshCw } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import { gitopsState, type GitopsPart } from '../../../shared/gitops';
	import type { KubeObject, ObjectRef } from '../../../shared/k8s';
	import { may, titleOf } from '../../composables/useAccess';
	import { useClusters } from '../../composables/useClusters';
	import { now } from '../../composables/useNow';
	import { openObject, runAction } from '../../composables/useResourceActions';
	import { formatAge, formatDateTime } from '../../format';
	import { SYNC_TONE, statusTone, TONE_DOT, TONE_TEXT, type Tone } from '../../resourceInfo';

	/** How an application of Argo CD or an object of Flux stands against its source, and which of its objects differ. */
	const props = defineProps<{ cluster: Cluster; target: ObjectRef; object: KubeObject }>();
	const { t, te } = useI18n();
	const { sessions } = useClusters();
	const state = computed(() => gitopsState(props.target.type, props.object));
	const healthOf = (h: string): string => (te(`gitops.health.${h}`) ? t(`gitops.health.${h}`) : h);

	const SHOWN = 300;
	const all = ref<boolean>(false);
	const odd = (p: GitopsPart): boolean => p.sync === 'differs' || p.sync === 'extra' || (!!p.health && p.health !== 'Healthy');
	/** What is not as it should be; everything on request, or when there is nothing of that kind. */
	const parts = computed(() => (all.value || !state.value.parts.some(odd) ? state.value.parts : state.value.parts.filter(odd)));
	const toneOf = (p: GitopsPart): Tone => (statusTone(p.health) === 'bad' || p.health === 'Missing' ? 'bad' : odd(p) ? 'warn' : p.sync || p.health ? 'good' : 'idle');
	const wordsOf = (p: GitopsPart): string => [p.sync && p.sync !== 'same' && t(`gitops.part.${p.sync}`), p.health && p.health !== 'Healthy' && healthOf(p.health)].filter(Boolean).join(', ') || (p.sync ? t(`gitops.part.${p.sync}`) : '');
	function refOf(p: GitopsPart): ObjectRef | null {
		const type = sessions.get(props.cluster.id)?.types.find(x => x.kind === p.kind && x.group === p.group);
		return type ? { type: type.key, ...(type.namespaced ? { namespace: p.namespace ?? props.target.namespace } : {}), name: p.name } : null;
	}
	function open(p: GitopsPart): void {
		const ref = refOf(p);
		if (ref) openObject(props.cluster, ref);
	}
</script>

<template>
	<section data-gitops>
		<div class="mb-2 flex min-h-7 items-center gap-2">
			<h3 class="font-medium text-zinc-900">{{ state.tool === 'argo' ? 'Argo CD' : 'Flux' }}</h3>
			<button
				v-if="!cluster.readOnly"
				type="button"
				class="btn-secondary ml-auto h-7! gap-1.5 rounded-md! px-2.5! text-xs"
				:title="titleOf(cluster.id, target, 'sync', t('actions.sync'))"
				:disabled="state.sync === 'running' || state.sync === 'suspended' || !may(cluster.id, target, 'sync')"
				@click="runAction(cluster, target, { kind: 'sync' })"
				><RefreshCw class="size-3.5" :class="{ 'animate-spin': state.sync === 'running' }" />{{ t('actions.sync') }}</button
			>
		</div>
		<dl class="facts" data-selectable>
			<dt>{{ t('gitops.status') }}</dt>
			<dd class="flex items-center gap-2"
				><span class="size-1.5 shrink-0 rounded-full" :class="TONE_DOT[SYNC_TONE[state.sync]]" /><span
					>{{ t(`gitops.state.${state.sync}`) }}<span v-if="state.health" :class="state.health === 'Healthy' ? 'text-zinc-500' : TONE_TEXT[statusTone(state.health) ?? 'idle']">, {{ healthOf(state.health) }}</span></span
				></dd
			>
			<template v-for="(s, i) in state.sources.filter(x => x.from)" :key="i">
				<dt>{{ i ? '' : t('gitops.source') }}</dt>
				<dd class="break-all"
					>{{ s.from }}<span v-if="s.detail" class="block text-zinc-500">{{ s.detail }}</span></dd
				>
			</template>
			<template v-if="state.revision">
				<dt>{{ t('gitops.revision') }}</dt>
				<dd class="break-all">{{ state.revision }}</dd>
			</template>
			<dt>{{ t('gitops.mode') }}</dt>
			<dd>{{ t(state.automatic ? 'gitops.automatic' : 'gitops.manual') }}</dd>
			<template v-if="state.last">
				<dt>{{ t(state.tool === 'argo' ? 'gitops.last' : 'gitops.lastChange') }}</dt>
				<dd :title="formatDateTime(state.last)">{{ formatAge(state.last, now) }}</dd>
			</template>
		</dl>
		<p v-if="state.message" class="mt-3 max-h-40 overflow-y-auto rounded-md bg-danger-soft px-3 py-2 break-words whitespace-pre-wrap text-danger" data-selectable>{{ state.message }}</p>
		<template v-if="state.parts.length">
			<h3 class="mt-5 mb-1 font-medium text-zinc-900"
				>{{ t('gitops.parts') }} <span class="font-normal text-zinc-400 tabular-nums">{{ parts.length === state.parts.length ? parts.length : `${parts.length} / ${state.parts.length}` }}</span></h3
			>
			<ul>
				<li v-for="p in parts.slice(0, SHOWN)" :key="`${p.group}/${p.kind}/${p.namespace}/${p.name}`">
					<component :is="refOf(p) ? 'button' : 'div'" type="button" class="flex min-h-8 w-full items-center gap-3 rounded px-1 text-left" :class="{ 'hover:bg-zinc-50': refOf(p) }" @click="open(p)">
						<span class="size-1.5 shrink-0 rounded-full" :class="TONE_DOT[toneOf(p)]" />
						<span class="w-32 shrink-0 truncate text-zinc-500" :title="p.kind">{{ p.kind }}</span>
						<span class="min-w-0 flex-1 truncate font-medium text-zinc-800" :title="[p.namespace, p.name].filter(Boolean).join(' / ')">{{ p.name }}</span>
						<span class="shrink-0" :class="odd(p) ? TONE_TEXT[toneOf(p)] : 'text-zinc-400'">{{ wordsOf(p) }}</span>
					</component>
					<p v-if="p.message && odd(p)" class="mb-1 pl-5.5 break-words text-zinc-500" data-selectable>{{ p.message }}</p>
				</li>
			</ul>
			<p v-if="parts.length > SHOWN" class="px-1 text-zinc-500">{{ t('gitops.more', { n: parts.length - SHOWN }) }}</p>
			<button v-if="parts.length < state.parts.length" type="button" class="mt-1 px-1 text-zinc-500 underline decoration-zinc-300 underline-offset-2 hover:text-zinc-900" @click="all = true">{{
				t('gitops.showAll', { n: state.parts.length })
			}}</button>
		</template>
	</section>
</template>

<style scoped>
	@reference '../../style.css';

	.facts {
		@apply grid grid-cols-[7rem_minmax(0,1fr)] gap-x-4 gap-y-1.5;
	}
	.facts dt {
		@apply truncate text-zinc-500;
	}
	.facts dd {
		@apply min-w-0 font-mono text-zinc-800;
	}
</style>
