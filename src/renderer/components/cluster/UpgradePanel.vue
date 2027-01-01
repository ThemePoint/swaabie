<script setup lang="ts">
	import { computed, ref, shallowRef, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { ArrowRight, Check, ChevronRight } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import { minorOf, type UpgradeItem, type UpgradeReport, type UpgradeUse } from '../../../shared/insights';
	import NotConnected from '../workspace/NotConnected.vue';
	import UiSelect from '../ui/UiSelect.vue';
	import { useClusters } from '../../composables/useClusters';
	import { openObject } from '../../composables/useResourceActions';
	import { cleanError } from '../../errors';
	import { formatCount } from '../../format';

	/** What would break with a newer Kubernetes. */
	const props = defineProps<{ cluster: Cluster }>();
	const { t } = useI18n();
	const { statusOf } = useClusters();
	const connected = computed(() => statusOf(props.cluster.id) === 'connected');

	const report = shallowRef<UpgradeReport | null>(null);
	const error = ref<string | null>(null);
	async function load(): Promise<void> {
		if (!connected.value) return;
		try {
			report.value = await window.api.k8s.upgradeCheck(props.cluster.id);
			error.value = null;
		} catch (err) {
			error.value = cleanError(err);
		}
	}
	defineExpose({ load });
	watch(connected, () => void load(), { immediate: true });

	// ---- the version to go to ----
	const AHEAD = 4;
	const chosen = ref<string>('');
	const target = computed<string>({ get: () => chosen.value || String((report.value?.minor ?? 0) + 1), set: v => (chosen.value = v) });
	const options = computed(() => Array.from({ length: AHEAD }, (_, i) => String((report.value?.minor ?? 0) + 1 + i)).map(v => ({ value: v, label: `1.${v}` })));
	const version = computed(() => `1.${target.value}`);

	interface Group {
		id: 'blocking' | 'already' | 'later';
		dot: string;
		items: UpgradeItem[];
	}
	const groups = computed<Group[]>(() => {
		const r = report.value;
		if (!r) return [];
		const gone = (i: UpgradeItem): number => (i.removedIn ? minorOf(i.removedIn) : Infinity);
		const all: Group[] = [
			{ id: 'blocking', dot: 'bg-rose-500', items: r.items.filter(i => gone(i) > r.minor && gone(i) <= Number(target.value)) },
			{ id: 'already', dot: 'bg-amber-500', items: r.items.filter(i => gone(i) <= r.minor) },
			{ id: 'later', dot: 'bg-zinc-400', items: r.items.filter(i => gone(i) > Number(target.value)) },
		];
		return all.filter(g => g.items.length);
	});
	const blocking = computed(() => groups.value.find(g => g.id === 'blocking')?.items.length ?? 0);
	/** A kubelet may be three versions behind. */
	const SKEW = 3;
	const oldNodes = computed(() => (report.value?.nodes ?? []).filter(n => n.minor && Number(target.value) - n.minor > SKEW));

	const open = ref<Set<string>>(new Set());
	const keyOf = (i: UpgradeItem): string => `${i.apiVersion}/${i.kind}`;
	function toggle(i: UpgradeItem): void {
		if (!open.value.delete(keyOf(i))) open.value.add(keyOf(i));
	}
	const SHOWN = 50;
	const complete = ref<Set<string>>(new Set());
	const shown = (i: UpgradeItem): UpgradeUse[] => (complete.value.has(keyOf(i)) ? i.uses : i.uses.slice(0, SHOWN));
</script>

<template>
	<NotConnected v-if="!connected && !report" :cluster="cluster" />
	<div v-else class="h-full overflow-y-auto">
		<div class="flex max-w-5xl flex-col gap-6 px-6 py-5 text-xs">
			<p v-if="error && connected" class="rounded-md bg-danger-soft px-3 py-2 text-danger" data-selectable>{{ error }}</p>
			<p v-if="!report" class="text-zinc-400">{{ error ? '' : t('upgrade.loading') }}</p>
			<template v-else>
				<div>
					<div class="flex items-center gap-3">
						<span class="text-zinc-500">{{ t('upgrade.target') }}</span>
						<UiSelect v-model="target" :options="options" :label="t('upgrade.target')" />
						<span class="text-zinc-400" data-selectable>{{ t('upgrade.current', { version: report.version }) }}</span>
					</div>
					<p class="mt-4 flex items-center gap-2 text-[13px] text-zinc-900">
						<Check v-if="!blocking && !oldNodes.length" class="size-4 text-emerald-600" />
						<span v-else class="size-1.5 rounded-full bg-rose-500" />
						{{ blocking ? t('upgrade.blocked', { n: blocking, version }, blocking) : oldNodes.length ? t('upgrade.nodes') : t('upgrade.ready', { version }) }}
					</p>
					<p class="mt-1.5 max-w-2xl leading-relaxed text-zinc-500">{{ t('upgrade.intro') }}</p>
				</div>

				<section v-for="g in groups" :key="g.id">
					<h3 class="font-medium text-zinc-900">{{ t(`upgrade.${g.id}`) }}</h3>
					<p v-if="g.id !== 'blocking'" class="mt-0.5 max-w-2xl text-zinc-500">{{ t(`upgrade.${g.id}Hint`) }}</p>
					<ul class="mt-2 border-y border-zinc-200">
						<li v-for="i in g.items" :key="keyOf(i)" class="border-b border-zinc-900/[0.06] last:border-b-0">
							<button
								type="button"
								class="flex min-h-10 w-full items-center gap-3 px-1 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 enabled:hover:bg-zinc-50"
								:aria-expanded="open.has(keyOf(i))"
								:disabled="!i.uses.length"
								@click="toggle(i)"
							>
								<ChevronRight class="size-3.5 shrink-0 text-zinc-400 transition-transform" :class="{ 'rotate-90': open.has(keyOf(i)), invisible: !i.uses.length }" />
								<span class="size-1.5 shrink-0 rounded-full" :class="g.dot" />
								<span class="shrink-0 text-zinc-900">{{ i.kind }}</span>
								<span class="flex min-w-0 items-center gap-1.5 font-mono text-[11px]">
									<span class="truncate text-zinc-500">{{ i.apiVersion }}</span>
									<ArrowRight class="size-3 shrink-0 text-zinc-400" />
									<span class="truncate text-zinc-900">{{ i.instead ?? t('upgrade.noReplacement') }}</span>
								</span>
								<span v-if="i.uses.length" class="text-zinc-500 tabular-nums">{{ formatCount(i.uses.length) }}</span>
								<span v-if="i.requested" class="shrink-0 rounded bg-zinc-100 px-1.5 py-px text-[11px] text-zinc-600" :title="t('upgrade.requestedHint')">{{ t('upgrade.requested') }}</span>
								<span class="ml-auto shrink-0 text-zinc-400">{{ i.removedIn ? t('upgrade.removedIn', { version: i.removedIn }) : t('upgrade.deprecated') }}</span>
							</button>
							<ul v-if="open.has(keyOf(i))" class="pb-3 pl-7">
								<li v-for="(u, n) in shown(i)" :key="n">
									<button type="button" class="group flex min-h-8 w-full items-center gap-3 rounded px-2 py-1 text-left hover:bg-zinc-50" :disabled="!u.ref" @click="u.ref && openObject(cluster, u.ref)">
										<span class="max-w-[55%] min-w-0 shrink-0 truncate text-zinc-800"
											><span v-if="u.ref?.namespace" class="text-zinc-400">{{ u.ref.namespace }} / </span>{{ u.ref?.name }}</span
										>
										<span v-if="u.source === 'helm'" class="shrink-0 rounded bg-zinc-100 px-1.5 py-px text-[11px] text-zinc-600">Helm</span>
										<span class="ml-auto min-w-0 truncate text-zinc-500" :title="u.by">{{ t(u.source === 'helm' ? 'upgrade.inChart' : 'upgrade.by', { by: u.by }) }}</span>
										<ChevronRight class="size-3.5 shrink-0 text-zinc-300 group-hover:text-zinc-500" />
									</button>
								</li>
								<button v-if="i.uses.length > shown(i).length" type="button" class="mt-1 rounded px-2 py-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900" @click="complete.add(keyOf(i))">{{
									t('upgrade.showAll', { n: formatCount(i.uses.length) })
								}}</button>
							</ul>
						</li>
					</ul>
				</section>

				<section v-if="oldNodes.length">
					<h3 class="font-medium text-zinc-900">{{ t('upgrade.nodes') }}</h3>
					<p class="mt-0.5 max-w-2xl text-zinc-500">{{ t('upgrade.nodesHint') }}</p>
					<ul class="mt-2 border-y border-zinc-200">
						<li v-for="n in oldNodes" :key="n.name" class="border-b border-zinc-900/[0.06] last:border-b-0">
							<button type="button" class="flex h-9 w-full items-center gap-3 px-1 text-left hover:bg-zinc-50" @click="openObject(cluster, { type: 'nodes', name: n.name })">
								<span class="min-w-0 flex-1 truncate text-zinc-900">{{ n.name }}</span><span class="font-mono text-zinc-500">{{ n.version }}</span>
							</button>
						</li>
					</ul>
				</section>

				<div class="text-zinc-500">
					<p>{{ t('upgrade.checked', { objects: formatCount(report.checked), releases: formatCount(report.releases) }) }}</p>
					<p v-if="!report.metrics" class="mt-1">{{ t('upgrade.noMetrics') }}</p>
				</div>
				<section v-if="report.failures.length" class="text-zinc-500" data-selectable>
					<h3 class="mb-1 font-medium">{{ t('upgrade.failures') }}</h3>
					<p v-for="f in report.failures" :key="f" class="break-words">{{ f }}</p>
				</section>
			</template>
		</div>
	</div>
</template>
