<script setup lang="ts">
	import { computed, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { ChevronRight } from 'lucide-vue-next';
	import type { KubeObject } from '../../../shared/k8s';
	import { now } from '../../composables/useNow';
	import { formatAge } from '../../format';

	/** What an object says about its own state, in plain words where there are any: what is wrong, and the rest as one line that opens. */
	const props = defineProps<{ object: KubeObject }>();
	const { t, te } = useI18n();
	interface Condition {
		type: string;
		status?: string;
		reason?: string;
		message?: string;
		lastTransitionTime?: string;
	}
	type State = 'bad' | 'idle' | 'ok';
	/** Fine when they are not true. */
	const NEGATIVE = /Pressure|Unavailable|Failure|Failed|Stalled|Degraded|DisruptionTarget|Limited|LowConfidence|NoPodsMatched|ConfigUnsupported|ConfigDeprecated|FetchingHistory|Suspended|Paused|Fallback|Resiz|ResizePending/;
	/** Neither good nor bad: finished, switched off or nothing to do. */
	const IDLE = /^(PodCompleted|ScalingDisabled|ScalerNotActive|TooFewReplicas)$/;
	const QUIET = /^(Suspended|Paused|Resizing|PodResizeInProgress|FetchingHistory)$/;
	function stateOf(c: Condition): State {
		// Argo CD only lists what is worth saying, without a yes or no.
		if (!c.status) return /Error|Warning/.test(c.type) ? 'bad' : 'idle';
		if (NEGATIVE.test(c.type) ? c.status !== 'True' : c.status === 'True') return 'ok';
		return IDLE.test(c.reason ?? '') || QUIET.test(c.type) ? 'idle' : 'bad';
	}
	/** Checks others add to a pod, such as the load balancer of the provider. */
	const isGate = (type: string): boolean => ((props.object.spec?.readinessGates ?? []) as { conditionType: string }[]).some(g => g.conditionType === type);
	const LOAD_BALANCER = /load-balancer|^target-health\./;
	/** By reason if that says more, otherwise by yes or no. */
	function wordsOf(c: Condition): string {
		const answer = c.status === 'True' ? 'yes' : c.status === 'False' || NEGATIVE.test(c.type) ? 'no' : 'unknown';
		const key = [c.reason, answer].map(x => `conditions.${props.object.kind}.${c.type}.${x}`).find(k => te(k));
		if (key) return t(key);
		if (!isGate(c.type)) return '';
		const gate = c.status === 'True' ? 'yes' : 'no';
		return LOAD_BALANCER.test(c.type) ? t(`conditionList.loadBalancer.${gate}`) : t(`conditionList.gate.${gate}`, { name: c.type });
	}
	const DOT: Record<State, string> = { bad: 'bg-amber-500', idle: 'bg-zinc-300', ok: 'bg-emerald-500' };
	const ORDER: State[] = ['bad', 'idle', 'ok'];
	/** A pod goes through them one after the other; the checks of others come right before the end. */
	const STEPS = ['PodScheduled', 'PodReadyToStartContainers', 'Initialized', 'ContainersReady', '', 'Ready'];
	const stepOf = (type: string): number => (props.object.kind !== 'Pod' ? 0 : STEPS.includes(type) ? STEPS.indexOf(type) : STEPS.indexOf(''));
	const rows = computed(() => {
		const list = props.object.status?.conditions;
		return (
			(Array.isArray(list) ? (list as Condition[]) : [])
				// Nothing is known and nothing is said about it.
				.filter(c => c.status !== 'Unknown' || c.reason || c.message)
				.map(c => ({ ...c, state: stateOf(c), words: wordsOf(c), raw: [c.status ? `${c.type}: ${c.status}` : c.type, c.reason].filter(Boolean).join(' · ') }))
				.sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || stepOf(a.type) - stepOf(b.type))
		);
	});
	const fine = computed(() => rows.value.filter(c => c.state === 'ok'));
	const open = ref<boolean>(false);
	/** One alone is shown as it is. */
	const folds = computed(() => fine.value.length > 1);
	/** All of them have been fine since the last one became so. */
	const since = computed(
		() =>
			fine.value
				.flatMap(c => c.lastTransitionTime ?? [])
				.sort()
				.at(-1) ?? null,
	);
</script>

<template>
	<section v-if="rows.length">
		<h3 class="mb-2 text-xs font-medium text-zinc-900">{{ t('object.conditions') }}</h3>
		<ul data-selectable>
			<li v-for="(c, i) in rows.filter(x => !folds || x.state !== 'ok')" :key="`${c.type}${i}`" class="flex gap-3 rounded px-1 py-1.5">
				<span class="mt-1.5 size-1.5 shrink-0 rounded-full" :class="DOT[c.state]" />
				<div class="min-w-0 flex-1">
					<div class="flex gap-3">
						<span class="min-w-0 break-words text-zinc-800" :title="c.raw">{{ c.words || c.raw }}</span>
						<span class="ml-auto shrink-0 text-zinc-400 tabular-nums">{{ c.lastTransitionTime ? formatAge(c.lastTransitionTime, now) : '' }}</span>
					</div>
					<p v-if="c.message && c.state === 'bad'" class="mt-0.5 break-words text-zinc-500">{{ c.message }}</p>
				</div>
			</li>
			<li v-if="folds">
				<button type="button" class="flex w-full items-center gap-3 rounded px-1 py-1.5 text-left hover:bg-zinc-50" :aria-expanded="open" @click="open = !open">
					<span class="size-1.5 shrink-0 rounded-full" :class="DOT.ok" />
					<span class="text-zinc-800">{{ fine.length === rows.length ? t('conditionList.fine') : t('conditionList.rest', { n: fine.length }, fine.length) }}</span>
					<ChevronRight class="size-3 shrink-0 text-zinc-400 transition-transform" :class="{ 'rotate-90': open }" />
					<span v-if="!open" class="ml-auto shrink-0 text-zinc-400 tabular-nums">{{ since ? formatAge(since, now) : '' }}</span>
				</button>
			</li>
			<li v-for="(c, i) in folds && open ? fine : []" :key="`${c.type}${i}`" class="flex gap-3 rounded py-1.5 pr-1 pl-5.5">
				<div class="min-w-0 flex-1">
					<div class="flex gap-3">
						<span class="min-w-0 break-words text-zinc-800" :title="c.raw">{{ c.words || c.raw }}</span>
						<span class="ml-auto shrink-0 text-zinc-400 tabular-nums">{{ c.lastTransitionTime ? formatAge(c.lastTransitionTime, now) : '' }}</span>
					</div>
					<p v-if="c.message && c.state === 'bad'" class="mt-0.5 break-words text-zinc-500">{{ c.message }}</p>
				</div>
			</li>
		</ul>
	</section>
</template>
