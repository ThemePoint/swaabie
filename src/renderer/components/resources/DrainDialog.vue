<script setup lang="ts">
	import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Check, Loader2, TriangleAlert } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import type { DrainPlan, DrainStep, ObjectRef } from '../../../shared/k8s';
	import UiDialog from '../ui/UiDialog.vue';
	import { useConfirm } from '../../composables/useConfirm';
	import { useNoRoom } from '../../composables/useNoRoom';
	import { isProtected } from '../../composables/useEnvironments';
	import { changes } from '../../composables/useResourceActions';
	import { cleanError } from '../../errors';

	/** Empties nodes one after the other. It goes on only while the dialog is open. */
	const props = defineProps<{ cluster: Cluster; targets: ObjectRef[] }>();
	const emit = defineEmits<{ close: [] }>();
	const { t } = useI18n();
	const { confirm } = useConfirm();
	const dialog = ref<InstanceType<typeof UiDialog> | null>(null);

	const plan = ref<DrainPlan | null>(null);
	const reasonOf = useNoRoom();
	const homeless = computed(() => plan.value?.homeless?.reduce((n, h) => n + h.pods, 0) ?? 0);
	const error = ref<string | null>(null);
	const phase = ref<'plan' | 'running' | 'stopped' | 'done'>('plan');
	interface NodeState {
		name: string;
		state: 'waiting' | 'working' | 'empty' | 'failed';
		step?: DrainStep;
		error?: string;
	}
	const nodes = reactive<NodeState[]>(props.targets.map(x => ({ name: x.name, state: 'waiting' })));

	onMounted(async () => {
		try {
			plan.value = await window.api.k8s.drainPlan(
				props.cluster.id,
				nodes.map(n => n.name),
			);
		} catch (err) {
			error.value = cleanError(err);
		}
	});
	let open = true;
	onBeforeUnmount(() => (open = false));
	const going = (): boolean => open && phase.value === 'running';

	const EVERY_MS = 2000;
	async function start(): Promise<void> {
		if (isProtected(props.cluster)) {
			const ok = await confirm({
				title: t('drain.title', { n: nodes.length }, nodes.length),
				message: t('drain.confirm'),
				detail: [props.cluster.name, '', ...nodes.map(n => n.name)].join('\n'),
				confirmLabel: t('drain.start'),
				cancelLabel: t('common.cancel'),
				typeToConfirm: props.cluster.name,
				typeLabel: t('actions.confirm.type', { name: props.cluster.name }),
			});
			if (!ok) return;
		}
		phase.value = 'running';
		error.value = null;
		const todo = nodes.filter(n => n.state !== 'empty');
		// All of them first, so no pod moves to a node that is emptied next.
		for (const node of todo) {
			if (!going()) return;
			try {
				await window.api.k8s.action(props.cluster.id, { type: 'nodes', name: node.name }, { kind: 'cordon', on: true });
				Object.assign(node, { state: 'waiting', error: undefined, step: undefined });
			} catch (err) {
				Object.assign(node, { state: 'failed', error: cleanError(err) });
			}
		}
		changes.value++;
		for (const node of todo.filter(n => n.state === 'waiting')) {
			node.state = 'working';
			while (going()) {
				try {
					node.step = await window.api.k8s.drainStep(props.cluster.id, node.name);
				} catch (err) {
					Object.assign(node, { state: 'failed', error: cleanError(err) });
					break;
				}
				if (!node.step.remaining) {
					node.state = 'empty';
					break;
				}
				await new Promise(resolve => setTimeout(resolve, EVERY_MS));
			}
			changes.value++;
			if (!going()) return;
		}
		phase.value = 'done';
	}
	function stop(): void {
		phase.value = 'stopped';
		for (const n of nodes) if (n.state === 'working') n.state = 'waiting';
	}
	function textOf(n: NodeState): string {
		if (n.error) return n.error;
		if (n.state === 'empty') return n.step?.alone ? t('drain.left', { n: n.step.alone }, n.step.alone) : t('drain.empty');
		if (n.step) return t('drain.remaining', { n: n.step.remaining }, n.step.remaining);
		return n.state === 'working' ? '' : phase.value === 'plan' ? '' : t('drain.waiting');
	}
	const unfinished = computed(() => nodes.some(n => n.state !== 'empty'));
</script>

<template>
	<UiDialog ref="dialog" :title="t('drain.title', { n: targets.length }, targets.length)" :close-label="t('common.close')" width="max-w-lg" :persistent="phase === 'running'" @close="emit('close')">
		<p v-if="error" class="mb-3 text-danger" data-selectable>{{ error }}</p>
		<template v-if="phase === 'plan'">
			<p v-if="!plan && !error" class="text-zinc-400">{{ t('common.loading') }}</p>
			<template v-else-if="plan">
				<p class="leading-relaxed text-zinc-600">{{ t('drain.explain', { n: plan.pods }, plan.pods) }}</p>
				<ul class="mt-3 flex flex-col gap-2 text-xs text-zinc-600">
					<li v-if="!plan.otherNodes" class="flex gap-2"><TriangleAlert class="mt-px size-3.5 shrink-0 text-amber-600" />{{ t('drain.noOther') }}</li>
					<li v-if="plan.otherNodes && plan.homeless?.length" class="flex gap-2" data-homeless>
						<TriangleAlert class="mt-px size-3.5 shrink-0 text-amber-600" />
						<div class="min-w-0" data-selectable>
							{{ t('capacity.drain', { n: homeless }, homeless) }}
							<p v-for="h in plan.homeless.slice(0, 5)" :key="`${h.ref.type}/${h.ref.namespace}/${h.ref.name}`" class="mt-0.5 break-words text-zinc-500">{{ h.ref.namespace }} / {{ h.ref.name }}: {{ reasonOf(h.reason) }}</p>
							<p v-if="plan.homeless.length > 5" class="mt-0.5 text-zinc-500">{{ t('netpol.more', { n: plan.homeless.length - 5 }) }}</p>
						</div>
					</li>
					<li v-if="plan.scratch" class="flex gap-2"><TriangleAlert class="mt-px size-3.5 shrink-0 text-amber-600" />{{ t('drain.scratch', { n: plan.scratch }, plan.scratch) }}</li>
					<li v-if="plan.alone.length" class="flex gap-2">
						<TriangleAlert class="mt-px size-3.5 shrink-0 text-amber-600" /><span class="break-words" data-selectable>{{ t('drain.alone', { names: plan.alone.map(x => `${x.namespace} / ${x.name}`).join(', ') }) }}</span>
					</li>
				</ul>
			</template>
		</template>
		<ul class="divide-y divide-zinc-100 text-xs" :class="{ 'mt-4': phase === 'plan' }" aria-live="polite">
			<li v-for="n in nodes" :key="n.name" class="py-2">
				<div class="flex items-center gap-2">
					<span v-if="phase !== 'plan'" class="grid size-4 shrink-0 place-items-center">
						<Loader2 v-if="n.state === 'working'" class="size-3.5 animate-spin text-zinc-500" />
						<Check v-else-if="n.state === 'empty'" class="size-3.5 text-emerald-600" />
						<TriangleAlert v-else-if="n.state === 'failed'" class="size-3.5 text-rose-600" />
						<span v-else class="size-1.5 rounded-full border border-zinc-400" />
					</span>
					<span class="min-w-0 truncate font-mono text-zinc-900" :title="n.name">{{ n.name }}</span>
					<span class="ml-auto shrink-0 text-zinc-500 tabular-nums" :class="{ 'max-w-[60%] shrink! break-words text-danger': n.error }">{{ textOf(n) }}</span>
				</div>
				<p v-for="b in n.state === 'empty' ? [] : (n.step?.blocked ?? []).slice(0, 5)" :key="b.ref.name" class="mt-1 pl-6 break-words text-amber-700" data-selectable
					>{{ b.ref.namespace }} / {{ b.ref.name }}: {{ b.budget ? t('drain.budget') : b.message }}</p
				>
			</li>
		</ul>
		<p v-if="phase === 'done' || phase === 'stopped'" class="mt-3 text-xs text-zinc-600">{{ t(phase === 'done' && !unfinished ? 'drain.done' : 'drain.stopped') }}</p>
		<template #footer>
			<template v-if="phase === 'running'"
				><button type="button" class="btn-secondary" @click="stop">{{ t('drain.stop') }}</button></template
			>
			<template v-else>
				<button type="button" class="btn-secondary" @click="dialog?.close()">{{ t(phase === 'plan' ? 'common.cancel' : 'common.close') }}</button>
				<button v-if="unfinished" type="button" class="btn-primary" :disabled="!plan" @click="start">{{ t(phase === 'plan' ? 'drain.start' : 'drain.resume') }}</button>
			</template>
		</template>
	</UiDialog>
</template>
