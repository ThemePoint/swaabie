<script setup lang="ts">
	import { computed, ref, shallowRef, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { ChevronRight, Minus, Plus } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import { homelessPods, ROOM_MAX, type CapacityReport, type NodeOutage, type RoomAnswer } from '../../../shared/capacity';
	import NotConnected from '../workspace/NotConnected.vue';
	import UiSelect from '../ui/UiSelect.vue';
	import { useClusters } from '../../composables/useClusters';
	import { useNoRoom } from '../../composables/useNoRoom';
	import { openObject } from '../../composables/useResourceActions';
	import { cleanError } from '../../errors';
	import { iconOf } from '../../resourceInfo';

	/** Whether more pods fit, and whether all of them still do when a node fails. */
	const props = defineProps<{ cluster: Cluster }>();
	const { t } = useI18n();
	const reasonOf = useNoRoom();
	const { statusOf } = useClusters();
	const connected = computed(() => statusOf(props.cluster.id) === 'connected');

	const report = shallowRef<CapacityReport | null>(null);
	const error = ref<string | null>(null);
	async function load(): Promise<void> {
		if (!connected.value) return;
		const { id } = props.cluster;
		try {
			const found = await window.api.k8s.capacity(id);
			if (id !== props.cluster.id) return;
			report.value = found;
			error.value = null;
			await ask();
		} catch (err) {
			if (id === props.cluster.id) error.value = cleanError(err);
		}
	}
	defineExpose({ load });

	// ---- more pods ----
	const chosen = ref<string>('');
	const more = ref<number>(1);
	const keyOf = (r: { type: string; namespace?: string; name: string }): string => `${r.type}/${r.namespace}/${r.name}`;
	const options = computed(() => (report.value?.workloads ?? []).map(r => ({ value: keyOf(r), label: `${r.namespace} / ${r.name}`, detail: r.type === 'statefulsets.apps' ? 'StatefulSet' : 'Deployment' })));
	const answer = shallowRef<RoomAnswer | null>(null);
	const askError = ref<string | null>(null);
	const valid = computed(() => Number.isInteger(more.value) && more.value >= 1 && more.value <= ROOM_MAX);
	let asked = 0;
	async function ask(): Promise<void> {
		const target = report.value?.workloads.find(r => keyOf(r) === chosen.value);
		const turn = ++asked;
		if (!target || !valid.value) return void (answer.value = null);
		try {
			const found = await window.api.k8s.room(props.cluster.id, [{ ref: { ...target }, more: more.value }]);
			if (turn !== asked) return;
			answer.value = found.answers[0];
			askError.value = null;
		} catch (err) {
			if (turn !== asked) return;
			answer.value = null;
			askError.value = cleanError(err);
		}
	}
	let timer: ReturnType<typeof setTimeout> | undefined;
	watch([chosen, more], () => {
		clearTimeout(timer);
		timer = setTimeout(() => void ask(), 250);
	});
	const headline = computed(() => {
		const a = answer.value;
		if (!a) return '';
		if (a.fits >= more.value) return t('capacity.fits', { n: more.value }, more.value);
		return a.fits ? t('capacity.fitsPart', { n: a.fits, of: more.value }) : t('capacity.fitsNone');
	});
	const places = computed(() => answer.value?.places ?? []);

	// ---- a node less ----
	const open = ref<Set<string>>(new Set());
	const toggle = (node: string): void => void (open.value.delete(node) || open.value.add(node));
	const nodes = computed(() => [...(report.value?.nodes ?? [])].sort((a, b) => homelessPods(b) - homelessPods(a) || b.alone.length - a.alone.length || a.node.localeCompare(b.node, undefined, { numeric: true })));
	const worst = computed(() => nodes.value.filter(n => homelessPods(n)).length);
	const dotOf = (n: NodeOutage): string => (homelessPods(n) ? 'bg-rose-500' : n.alone.length ? 'bg-amber-500' : 'bg-emerald-500');
	const hasMore = (n: NodeOutage): boolean => n.homeless.length + n.alone.length > 0;
	function textOf(n: NodeOutage): string {
		const lost = homelessPods(n);
		if (lost) return t('capacity.lost', { n: lost, of: n.moving }, lost);
		const fine = n.moving ? t('capacity.moved', { n: n.moving }, n.moving) : t('capacity.nothing');
		return n.alone.length ? [n.moving ? fine : '', t('capacity.alone', { n: n.alone.length }, n.alone.length)].filter(Boolean).join(', ') : fine;
	}

	watch(
		[() => props.cluster.id, connected],
		([id], [before]) => {
			if (id !== before) {
				report.value = null;
				error.value = null;
				chosen.value = '';
				open.value.clear();
			}
			void load();
		},
		{ immediate: true },
	);
</script>

<template>
	<NotConnected v-if="!connected && !report" :cluster="cluster" />
	<div v-else class="h-full overflow-y-auto">
		<div class="flex max-w-5xl flex-col gap-8 px-6 py-5 text-xs">
			<p v-if="error && connected" class="rounded-md bg-danger-soft px-3 py-2 text-danger" data-selectable>{{ error }}</p>
			<p v-if="!report" class="text-zinc-400">{{ error ? '' : t('capacity.loading') }}</p>
			<template v-else>
				<section data-room>
					<h3 class="mb-2 font-medium text-zinc-900">{{ t('capacity.more') }}</h3>
					<div class="flex flex-wrap items-center gap-2">
						<UiSelect v-model="chosen" searchable :options="options" :label="t('capacity.workload')" :placeholder="t('capacity.choose')" />
						<button type="button" class="step" :aria-label="t('scale.less')" :disabled="more <= 1" @click="more--"><Minus class="size-3.5" /></button>
						<input
							v-model.number="more"
							type="number"
							min="1"
							:max="ROOM_MAX"
							class="h-8 w-16 rounded-md border border-zinc-200 bg-white px-2 text-center tabular-nums outline-none focus:border-zinc-400"
							:aria-label="t('capacity.count')"
						/>
						<button type="button" class="step" :aria-label="t('scale.more')" :disabled="more >= ROOM_MAX" @click="more++"><Plus class="size-3.5" /></button>
						<span class="text-zinc-500">{{ t('capacity.morePods', more) }}</span>
					</div>
					<p v-if="askError" class="mt-3 text-danger" data-selectable>{{ askError }}</p>
					<div v-else-if="answer" class="mt-3 flex items-start gap-2.5 rounded-lg border border-zinc-200 px-3 py-2.5" role="status" data-selectable>
						<span class="mt-[5px] size-1.5 shrink-0 rounded-full" :class="answer.fits >= more ? 'bg-emerald-500' : answer.fits ? 'bg-amber-500' : 'bg-rose-500'" />
						<div class="min-w-0 flex-1">
							<p class="font-medium text-zinc-900">{{ headline }}</p>
							<p v-if="answer.fits < more && answer.reason" class="mt-0.5 text-zinc-600">{{ reasonOf(answer.reason) }}</p>
							<p v-else-if="answer.room !== undefined" class="mt-0.5 text-zinc-600">{{
								answer.room >= ROOM_MAX ? t('capacity.plenty', { n: ROOM_MAX }) : t('capacity.total', { n: answer.room, reason: answer.reason ? reasonOf(answer.reason) : '' })
							}}</p>
							<p v-if="places.length" class="mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5">
								<span v-for="p in places" :key="p.node" class="text-zinc-500 tabular-nums"
									><button type="button" class="font-mono text-zinc-700 underline decoration-zinc-300 underline-offset-2 hover:text-zinc-900" @click="openObject(cluster, { type: 'nodes', name: p.node })">{{ p.node }}</button> +{{
										p.pods
									}}</span
								>
							</p>
						</div>
					</div>
				</section>

				<section data-outage>
					<h3 class="mb-2 font-medium text-zinc-900"
						>{{ t('capacity.outage') }}<span class="ml-2 font-normal text-zinc-500">{{ worst ? t('capacity.worst', { n: worst, of: nodes.length }) : t('capacity.safe') }}</span></h3
					>
					<ul class="border-y border-zinc-200">
						<li v-for="n in nodes" :key="n.node" class="border-b border-zinc-900/[0.06] last:border-b-0">
							<button type="button" class="flex min-h-9 w-full items-center gap-3 px-1 py-1.5 text-left enabled:hover:bg-zinc-50" :aria-expanded="open.has(n.node)" :disabled="!hasMore(n)" @click="toggle(n.node)">
								<ChevronRight class="size-3.5 shrink-0 text-zinc-400 transition-transform" :class="{ 'rotate-90': open.has(n.node), invisible: !hasMore(n) }" />
								<span class="size-1.5 shrink-0 rounded-full" :class="dotOf(n)" />
								<span class="min-w-0 truncate font-mono text-zinc-900" :title="n.node">{{ n.node }}</span>
								<span class="ml-auto shrink-0 text-zinc-500 tabular-nums">{{ textOf(n) }}</span>
							</button>
							<ul v-if="open.has(n.node)" class="pb-2 pl-7">
								<li v-for="h in n.homeless" :key="keyOf(h.ref)">
									<button type="button" class="flex min-h-8 w-full items-center gap-3 rounded px-2 py-1 text-left hover:bg-zinc-50" @click="openObject(cluster, h.ref)">
										<component :is="iconOf(h.ref.type)" class="size-3.5 shrink-0 text-zinc-400" />
										<span class="min-w-0 truncate text-zinc-900" :title="`${h.ref.namespace} / ${h.ref.name}`"
											><span class="text-zinc-400">{{ h.ref.namespace }} / </span>{{ h.ref.name }}</span
										>
										<span class="shrink-0 text-zinc-500 tabular-nums">{{ t('clusterPage.podCount', { n: h.pods }, h.pods) }}</span>
										<span class="ml-auto max-w-[50%] shrink-0 truncate text-zinc-500" :title="reasonOf(h.reason)">{{ reasonOf(h.reason) }}</span>
									</button>
								</li>
								<li v-for="a in n.alone" :key="keyOf(a)">
									<button type="button" class="flex min-h-8 w-full items-center gap-3 rounded px-2 py-1 text-left hover:bg-zinc-50" @click="openObject(cluster, a)">
										<component :is="iconOf('pods')" class="size-3.5 shrink-0 text-zinc-400" />
										<span class="min-w-0 truncate text-zinc-900" :title="`${a.namespace} / ${a.name}`"
											><span class="text-zinc-400">{{ a.namespace }} / </span>{{ a.name }}</span
										>
										<span class="ml-auto shrink-0 text-zinc-500">{{ t('capacity.aloneHint') }}</span>
									</button>
								</li>
							</ul>
						</li>
					</ul>
					<p v-if="report.skipped" class="mt-2 text-zinc-500">{{ t('capacity.skipped', { n: report.skipped }) }}</p>
				</section>

				<div class="max-w-2xl leading-relaxed text-zinc-500">
					<p v-if="report.grows">{{ t('capacity.grows') }}</p>
					<p v-if="report.unsure">{{ t('capacity.unsure') }}</p>
					<p>{{ t('capacity.honest') }}</p>
				</div>
			</template>
		</div>
	</div>
</template>

<style scoped>
	@reference '../../style.css';

	.step {
		@apply grid size-8 shrink-0 place-items-center rounded-md border border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300 hover:text-zinc-900 disabled:opacity-40;
	}
</style>
