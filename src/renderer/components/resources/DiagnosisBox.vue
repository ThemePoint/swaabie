<script setup lang="ts">
	import { computed, ref, shallowRef, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import type { Cluster } from '../../../shared/ipc';
	import type { Diagnosis } from '../../../shared/insights';
	import type { ObjectRef } from '../../../shared/k8s';
	import { useClusters } from '../../composables/useClusters';
	import { askCopilot, copilotConfigured } from '../../composables/useCopilot';
	import { usePolling } from '../../composables/usePolling';
	import { changes, openLogs, openObject } from '../../composables/useResourceActions';

	/** Why something does not run, in one sentence, with what the cluster says about it. */
	const props = defineProps<{ cluster: Cluster; target: ObjectRef; kind: string; visible: boolean }>();
	const { t } = useI18n();
	const { statusOf } = useClusters();
	const active = (): boolean => props.visible && statusOf(props.cluster.id) === 'connected';

	const found = shallowRef<Diagnosis | null>(null);
	async function load(): Promise<void> {
		// Without the right to read events or nodes there is simply no answer.
		found.value = await window.api.k8s.diagnose(props.cluster.id, { ...props.target }).catch(() => found.value);
	}
	usePolling(load, active, 8000);
	watch(changes, () => active() && void load());

	const title = computed(() => (found.value ? t(`diagnose.causes.${found.value.code}.title`, found.value.params) : ''));
	const text = computed(() => (found.value ? t(`diagnose.causes.${found.value.code}.text`, found.value.params) : ''));
	const DOT = { bad: 'bg-rose-500', wait: 'bg-amber-500', off: 'bg-zinc-400' } as const;
	const crashed = computed(() => ['crash', 'exited', 'outOfMemory', 'liveness', 'startup', 'commandMissing', 'commandDenied'].includes(found.value?.code ?? ''));
	const wide = ref<boolean>(false);
	const ask = (): void =>
		askCopilot(t('diagnose.askText', { kind: props.kind, name: [props.target.namespace, props.target.name].filter(Boolean).join('/'), cause: [title.value, text.value, found.value?.message].filter(Boolean).join('. ') }), props.cluster.id);
</script>

<template>
	<section v-if="found" class="rounded-lg border border-zinc-200 px-3 py-2.5" data-diagnosis>
		<div class="flex items-start gap-2.5">
			<span class="mt-[5px] size-1.5 shrink-0 rounded-full" :class="DOT[found.tone]" />
			<div class="min-w-0 flex-1">
				<h3 class="font-medium text-zinc-900" data-selectable>{{ title }}</h3>
				<p class="mt-0.5 leading-relaxed break-words text-zinc-600" data-selectable>{{ text }}</p>
				<p v-if="found.pod || found.container || found.pods" class="mt-1 flex flex-wrap items-center gap-x-3 text-zinc-500">
					<span v-if="found.pods" class="tabular-nums">{{ t('diagnose.pods', found.pods) }}</span>
					<button v-if="found.pod" type="button" class="max-w-full truncate underline decoration-zinc-300 underline-offset-2 hover:text-zinc-900" @click="openObject(cluster, found.pod)">{{ found.pod.name }}</button>
					<span v-if="found.container">{{ t('diagnose.container', { name: found.container }) }}</span>
				</p>
				<button
					v-if="found.message"
					type="button"
					class="mt-1.5 block w-full text-left font-mono text-[11px] leading-relaxed break-words text-zinc-500"
					:class="{ 'line-clamp-3': !wide }"
					:aria-expanded="wide"
					data-selectable
					@click="wide = !wide"
					>{{ found.message }}</button
				>
				<template v-if="found.log.length">
					<h4 class="mt-2.5 mb-1 text-zinc-500">{{ t(crashed ? 'diagnose.log' : 'diagnose.logNow') }}</h4>
					<pre class="max-h-44 overflow-auto rounded-md bg-zinc-50 px-2.5 py-2 font-mono text-[11px] leading-relaxed break-all whitespace-pre-wrap text-zinc-700" data-selectable>{{ found.log.join('\n') }}</pre>
				</template>
				<div v-if="found.links.length || found.log.length || (copilotConfigured && found.tone === 'bad')" class="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
					<button v-for="l in found.links" :key="`${l.type}/${l.name}`" type="button" class="link" @click="openObject(cluster, l)">{{ l.name }}</button>
					<button v-if="found.log.length" type="button" class="link" @click="openLogs(cluster, found.pod ?? target, found.container)">{{ t('diagnose.allLogs') }}</button>
					<button v-if="copilotConfigured && found.tone === 'bad'" type="button" class="link" @click="ask">{{ t('diagnose.ask') }}</button>
				</div>
			</div>
		</div>
	</section>
</template>

<style scoped>
	@reference '../../style.css';

	.link {
		@apply max-w-full truncate font-medium text-zinc-700 underline decoration-zinc-300 underline-offset-2 hover:text-zinc-900;
	}
</style>
