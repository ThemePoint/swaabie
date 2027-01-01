<script setup lang="ts">
	import { computed, shallowRef } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { TriangleAlert } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import { includes, VERSIONED, type KubeObject, type ObjectRef } from '../../../shared/k8s';
	import { kedaTriggersOf, SCALED_JOB, SCALED_OBJECT, type KedaTrigger } from '../../../shared/keda';
	import { HPA, SCALED, shareOf, VPA, type Advice, type AutoscalingReport } from '../../../shared/autoscaling';
	import ResizeDialog from './ResizeDialog.vue';
	import { may, titleOf } from '../../composables/useAccess';
	import { useClusters } from '../../composables/useClusters';
	import { usePolling } from '../../composables/usePolling';
	import { openObject } from '../../composables/useResourceActions';
	import { formatCpu, formatMemory } from '../../format';
	import { isOver, targetText } from '../../scaleTargets';
	import { LEVEL_BAR, LEVEL_TEXT } from '../../usageLevels';

	/** What the vertical autoscaler advises against what the pods ask for, and whether the horizontal one gets in its way. */
	const props = defineProps<{ cluster: Cluster; target: ObjectRef; object: KubeObject; visible: boolean }>();
	const { t } = useI18n();
	const { statusOf } = useClusters();
	const report = shallowRef<AutoscalingReport | null>(null);
	usePolling(
		async () => void (report.value = await window.api.k8s.autoscaling(props.cluster.id, { ...props.target }).catch(() => report.value)),
		() => props.visible && includes(SCALED, props.target.type) && statusOf(props.cluster.id) === 'connected',
		15_000,
	);

	/** What KEDA watches, with the values its autoscaler has of it. */
	const triggers = computed(() => (props.target.type === SCALED_OBJECT || props.target.type === SCALED_JOB ? kedaTriggersOf(props.object, report.value?.hpa?.targets ?? []) : []));
	const stateOf = (x: KedaTrigger): 'failing' | 'active' | 'idle' | null => (x.failures ? 'failing' : x.active === null ? null : x.active ? 'active' : 'idle');
	/** On a workload: what scales it. */
	const scalers = computed(() => {
		const { hpa, vpa, keda } = report.value ?? {};
		return props.target.type === HPA || props.target.type === VPA || !(hpa || keda)
			? []
			: [
					...(keda && props.target.type !== SCALED_OBJECT ? [{ ref: keda.ref, label: 'KEDA', note: keda.paused ? t('autoscaling.keda.paused') : '' }] : []),
					...(hpa ? [{ ref: hpa.ref, label: 'HPA', note: '' }] : []),
					...(vpa && props.target.type === SCALED_OBJECT ? [{ ref: vpa.ref, label: 'VPA', note: '' }] : []),
				];
	});
	const vpa = computed(() => report.value?.vpa ?? null);
	const collision = computed(() => report.value?.collisions.map(r => (r === 'cpu' ? 'CPU' : 'RAM')).join(t('autoscaling.and')) ?? '');
	const groups = computed(() => [...Map.groupBy(vpa.value?.advice ?? [], a => a.container)]);
	const amount = (a: Advice, n: number | null): string => (n === null ? '–' : a.resource === 'cpu' ? formatCpu(n) : formatMemory(n));
	/** The workload can take the advice over where it asks for something else. */
	const workload = computed(() => (report.value?.workload && includes(VERSIONED, report.value.workload.type) ? report.value.workload : null));
	const appliable = computed(() => !props.cluster.readOnly && !!workload.value && !!vpa.value?.advice.some(a => a.set && (a.set.request === null || Math.abs(a.set.request - a.target) > a.target * 0.02)));
	const resizing = shallowRef<{ target: ObjectRef; advice: Advice[] } | null>(null);
	/** As the autoscaler sees it: between its bounds a request is fine. */
	const verdict = (a: Advice): 'none' | 'low' | 'high' | 'fits' => (a.request === null ? 'none' : a.lower !== null && a.request < a.lower ? 'low' : a.upper !== null && a.request > a.upper ? 'high' : 'fits');
</script>

<template>
	<div v-if="triggers.length || scalers.length || vpa || collision" class="flex flex-col gap-6" data-autoscaling>
		<div v-if="collision" class="flex gap-2 rounded-lg bg-amber-50 px-3 py-2 leading-relaxed text-amber-800" data-selectable>
			<TriangleAlert class="mt-0.5 size-3.5 shrink-0" />
			<p>
				{{ t('autoscaling.collision', { resources: collision }) }}
				<template v-for="other in [report?.hpa, vpa]" :key="other?.ref.type">
					<button v-if="other && other.ref.type !== target.type" type="button" class="mr-2 underline decoration-amber-400 underline-offset-2" @click="openObject(cluster, other.ref)"
						>{{ other.ref.type === HPA ? 'HPA' : 'VPA' }} {{ other.ref.name }}</button
					>
				</template>
			</p>
		</div>
		<section v-if="triggers.length">
			<h3 class="mb-2 font-medium text-zinc-900">{{ t('autoscaling.keda.title') }}</h3>
			<ul data-selectable>
				<li v-for="(x, i) in triggers" :key="i" class="flex h-8 items-center gap-3 px-1">
					<span class="min-w-0 flex-1 truncate text-zinc-800" :title="[x.type, x.subject].filter(Boolean).join(': ')"
						>{{ x.type }}<span v-if="x.subject" class="ml-2 text-zinc-500">{{ x.subject }}</span></span
					>
					<template v-if="x.value">
						<span class="h-1.5 w-16 shrink-0 rounded-full bg-zinc-200" aria-hidden="true">
							<span v-if="x.value.current" class="block h-full min-w-1 rounded-full" :class="LEVEL_BAR[isOver(x.value) ? 'warn' : 'ok']" :style="{ width: `${Math.min(100, (shareOf(x.value) ?? 0) * 100)}%` }" />
						</span>
						<span class="shrink-0 tabular-nums" :class="x.value.current === null ? 'text-zinc-400' : LEVEL_TEXT[isOver(x.value) ? 'warn' : 'ok']">{{ targetText(x.value) }}</span>
					</template>
					<span
						v-if="stateOf(x)"
						class="w-20 shrink-0 text-right"
						:class="{ failing: 'text-rose-600', active: 'text-zinc-800', idle: 'text-zinc-500' }[stateOf(x)!]"
						:title="x.failures ? t('autoscaling.keda.failingHint', { n: x.failures }) : undefined"
						>{{ t(`autoscaling.keda.${stateOf(x)}`) }}</span
					>
				</li>
			</ul>
		</section>
		<p v-if="scalers.length" class="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-zinc-500">
			<span>{{ t('autoscaling.scaledBy') }}</span>
			<span v-for="s in scalers" :key="s.label"
				>{{ s.label }} <button type="button" class="text-zinc-800 underline decoration-zinc-300 underline-offset-2 hover:text-zinc-900" @click="openObject(cluster, s.ref)">{{ s.ref.name }}</button><span
					v-if="s.note"
					class="ml-1.5 text-amber-700"
					>{{ s.note }}</span
				></span
			>
		</p>
		<section v-if="vpa && target.type !== HPA">
			<h3 class="mb-2 flex min-h-7 min-w-0 items-center gap-2 font-medium text-zinc-900">
				{{ t('autoscaling.advice') }}
				<button v-if="target.type !== VPA" type="button" class="truncate font-normal text-zinc-500 underline decoration-zinc-300 underline-offset-2 hover:text-zinc-900" @click="openObject(cluster, vpa.ref)">VPA {{ vpa.ref.name }}</button>
				<span class="truncate font-normal text-zinc-500">{{ t(`autoscaling.mode.${vpa.mode}`) }}</span>
				<button
					v-if="appliable && workload"
					type="button"
					class="btn-secondary ml-auto h-7! shrink-0 rounded-md! px-2.5! text-xs"
					:title="titleOf(cluster.id, workload, 'save', t('resize.button'))"
					:disabled="!may(cluster.id, workload, 'save')"
					@click="resizing = { target: workload, advice: vpa.advice }"
					>{{ t('resize.button') }}</button
				>
			</h3>
			<p v-if="!vpa.advice.length" class="text-zinc-500">{{ t('autoscaling.noAdvice') }}</p>
			<table v-else class="w-full table-fixed tabular-nums" data-selectable>
				<thead class="text-left text-[11px] text-zinc-500">
					<tr class="h-7">
						<th class="font-normal">{{ groups.length > 1 ? 'Container' : '' }}</th>
						<th class="w-20 text-right font-normal first-letter:uppercase">{{ t('usage.requested') }}</th>
						<th class="w-24 text-right font-normal">{{ t('autoscaling.advised') }}</th>
						<th class="w-32 text-right font-normal">{{ t('autoscaling.verdict') }}</th>
					</tr>
				</thead>
				<tbody v-for="[name, rows] in groups" :key="name">
					<tr v-if="groups.length > 1" class="h-7 border-t border-zinc-900/[0.06]">
						<td colspan="4" class="truncate font-medium text-zinc-900">{{ name }}</td>
					</tr>
					<tr v-for="a in rows" :key="a.resource" class="h-7" :class="{ 'border-t border-zinc-900/[0.06]': groups.length === 1 }">
						<td class="text-zinc-600" :class="{ 'pl-3': groups.length > 1 }">{{ a.resource === 'cpu' ? 'CPU' : 'RAM' }}</td>
						<td class="text-right text-zinc-800">{{ amount(a, a.request) }}</td>
						<td class="text-right font-medium text-zinc-900" :title="a.lower !== null && a.upper !== null ? t('autoscaling.range', { from: amount(a, a.lower), to: amount(a, a.upper) }) : undefined">{{ amount(a, a.target) }}</td>
						<td class="text-right" :class="verdict(a) === 'fits' ? 'text-zinc-500' : 'text-amber-700'">{{ t(`autoscaling.verdicts.${verdict(a)}`) }}</td>
					</tr>
				</tbody>
			</table>
			<ResizeDialog v-if="resizing" :cluster="cluster" v-bind="resizing" @close="resizing = null" />
		</section>
	</div>
</template>
