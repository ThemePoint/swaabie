<script setup lang="ts">
	import { computed } from 'vue';
	import { useI18n } from 'vue-i18n';
	import type { KubeObject } from '../../../shared/k8s';
	import { now } from '../../composables/useNow';
	import { formatAge } from '../../format';

	/** What an object says about its own state, in plain words where there are any. What is wrong comes first. */
	const props = defineProps<{ object: KubeObject }>();
	const { t, te } = useI18n();
	interface Condition {
		type: string;
		status: string;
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
		if (NEGATIVE.test(c.type) ? c.status !== 'True' : c.status === 'True') return 'ok';
		return IDLE.test(c.reason ?? '') || QUIET.test(c.type) ? 'idle' : 'bad';
	}
	/** By reason if that says more, otherwise by yes or no. */
	function wordsOf(c: Condition): string {
		const answer = c.status === 'True' ? 'yes' : c.status === 'False' || NEGATIVE.test(c.type) ? 'no' : 'unknown';
		const key = [c.reason, answer].map(x => `conditions.${props.object.kind}.${c.type}.${x}`).find(k => te(k));
		return key ? t(key) : '';
	}
	const DOT: Record<State, string> = { bad: 'bg-amber-500', idle: 'bg-zinc-300', ok: 'bg-emerald-500' };
	const ORDER: State[] = ['bad', 'idle', 'ok'];
	const rows = computed(() => {
		const list = props.object.status?.conditions;
		return (
			(Array.isArray(list) ? (list as Condition[]) : [])
				// Nothing is known and nothing is said about it.
				.filter(c => c.status !== 'Unknown' || c.reason || c.message)
				.map(c => ({ ...c, state: stateOf(c), words: wordsOf(c), raw: [`${c.type}: ${c.status}`, c.reason].filter(Boolean).join(' · ') }))
				.sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state))
		);
	});
</script>

<template>
	<section v-if="rows.length">
		<h3 class="mb-2 text-xs font-medium text-zinc-900">{{ t('object.conditions') }}</h3>
		<ul data-selectable>
			<li v-for="c in rows" :key="c.type" class="flex gap-3 rounded px-1 py-1.5">
				<span class="mt-1.5 size-1.5 shrink-0 rounded-full" :class="DOT[c.state]" />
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
