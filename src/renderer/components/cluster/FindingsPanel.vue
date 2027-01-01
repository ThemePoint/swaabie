<script setup lang="ts">
	import { computed, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Check, ChevronRight } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import { FINDING_CATEGORIES, FINDING_LEVELS, type Finding, type FindingCategory, type FindingCheck, type FindingLevel, type Saving } from '../../../shared/findings';
	import NamespaceSelect from '../resources/NamespaceSelect.vue';
	import NotConnected from '../workspace/NotConnected.vue';
	import UiCheckbox from '../ui/UiCheckbox.vue';
	import { useClusters } from '../../composables/useClusters';
	import { categoryOf, findingsOf, isHidden } from '../../composables/useFindings';
	import { openObject } from '../../composables/useResourceActions';
	import { now } from '../../composables/useNow';
	import { formatCount, formatCpu, formatMemory } from '../../format';

	/** Everything worth a look in a cluster, by check, the most urgent first. */
	const props = defineProps<{ cluster: Cluster }>();
	const { t, locale } = useI18n();
	const { statusOf, namespaceOf } = useClusters();
	const connected = computed(() => statusOf(props.cluster.id) === 'connected');
	const state = computed(() => findingsOf(props.cluster.id));
	const namespace = computed(() => namespaceOf(props.cluster.id));

	const all = computed(() => [...(state.value.findings ?? []), ...(state.value.usage ?? [])]);
	const inNamespace = computed(() => all.value.filter(f => !namespace.value || f.ref.namespace === namespace.value || (f.ref.type === 'namespaces' && f.ref.name === namespace.value)));
	const visible = computed(() => inNamespace.value.filter(f => !isHidden(f, state.value.system)));
	const hiddenCount = computed(() => inNamespace.value.filter(f => isHidden(f, false)).length);
	const countOf = (category: FindingCategory | 'all'): number => (category === 'all' ? visible.value.length : visible.value.filter(f => categoryOf(f) === category).length);

	const rank = (level: FindingLevel): number => FINDING_LEVELS.indexOf(level);
	interface Group {
		check: FindingCheck;
		category: FindingCategory;
		level: FindingLevel;
		items: Finding[];
	}
	const groups = computed<Group[]>(() => {
		const byCheck = new Map<FindingCheck, Finding[]>();
		for (const f of visible.value) if (state.value.category === 'all' || categoryOf(f) === state.value.category) byCheck.set(f.check, [...(byCheck.get(f.check) ?? []), f]);
		return [...byCheck]
			.map(([check, items]) => {
				items.sort((a, b) => rank(a.level) - rank(b.level) || gain(b) - gain(a) || (a.ref.namespace ?? '').localeCompare(b.ref.namespace ?? '') || a.ref.name.localeCompare(b.ref.name));
				return { check, category: categoryOf(items[0]), level: items[0].level, items };
			})
			.sort((a, b) => rank(a.level) - rank(b.level) || FINDING_CATEGORIES.indexOf(a.category) - FINDING_CATEGORIES.indexOf(b.category) || b.items.length - a.items.length);
	});
	const DOT: Record<FindingLevel, string> = { high: 'bg-rose-500', medium: 'bg-amber-500', low: 'bg-zinc-400' };

	function toggle(check: string): void {
		if (!state.value.open.delete(check)) state.value.open.add(check);
	}
	/** Long lists show their start first. */
	const SHOWN = 50;
	const complete = ref<Set<string>>(new Set());
	const shown = (g: Group): Finding[] => (complete.value.has(g.check) ? g.items : g.items.slice(0, SHOWN));

	// ---- savings ----
	const amount = (s: Saving, value: number): string => (s.resource === 'cpu' ? formatCpu(value) : formatMemory(value));
	/** As a share of what was asked for, so cores and bytes can be compared. */
	const gain = (f: Finding): number => (f.saving ? (f.saving.request - f.saving.suggested) / f.saving.request : 0);
	const savings = computed(() => {
		const sum = (resource: Saving['resource']): number => visible.value.reduce((n, { saving: s }) => (s?.resource === resource ? n + (s.request - s.suggested) * s.replicas : n), 0);
		const [cpu, memory] = [sum('cpu'), sum('memory')];
		return [cpu && t('findings.cores', { n: formatCpu(cpu) }), memory && t('findings.memory', { n: formatMemory(memory) })].filter(Boolean).join(` ${t('findings.and')} `);
	});
	function detailOf(f: Finding): string {
		if (f.until) {
			const days = Math.floor((Date.parse(f.until) - now.value) / 86_400_000);
			const ends = days < 0 ? t('findings.expired', { date: new Date(f.until).toLocaleDateString(locale.value) }) : t('findings.expires', { n: days }, days);
			return [f.detail, ends].filter(Boolean).join(' · ');
		}
		const s = f.saving;
		return s ? t('findings.saving', { what: `${s.container} ${s.resource === 'cpu' ? 'CPU' : t('clusterPage.memory')}`, request: amount(s, s.request), peak: amount(s, s.peak), suggested: amount(s, s.suggested) }) : f.detail;
	}
	const savingsShown = computed(() => state.value.category === 'savings' || state.value.category === 'all');
</script>

<template>
	<NotConnected v-if="!connected && !state.findings" :cluster="cluster" />
	<div v-else class="flex h-full min-h-0 flex-col">
		<div class="flex min-h-10 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-zinc-200 px-4 py-1.5 text-xs">
			<div class="flex items-center gap-0.5" role="radiogroup" :aria-label="t('findings.category')">
				<button
					v-for="c in ['all', ...FINDING_CATEGORIES] as const"
					:key="c"
					type="button"
					role="radio"
					:aria-checked="state.category === c"
					class="inline-flex h-7 items-center gap-1.5 rounded-md px-2 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-zinc-400"
					:class="state.category === c ? 'bg-zinc-100 text-zinc-900' : 'text-zinc-500 hover:text-zinc-900'"
					@click="state.category = c"
				>
					{{ t(`findings.categories.${c}`) }}<span class="text-[11px] text-zinc-400 tabular-nums">{{ state.findings ? formatCount(countOf(c)) : '' }}</span>
				</button>
			</div>
			<NamespaceSelect :cluster="cluster" />
			<label v-if="hiddenCount" class="ml-auto flex cursor-pointer items-center gap-2 text-zinc-500" :title="t('findings.systemHint')" @click.self="state.system = !state.system">
				<UiCheckbox v-model="state.system" :label="t('findings.system', { n: hiddenCount })" /><span>{{ t('findings.system', { n: hiddenCount }) }}</span>
			</label>
		</div>

		<div class="min-h-0 flex-1 overflow-y-auto">
			<div class="max-w-5xl px-6 py-5">
				<p v-if="state.error && connected" class="mb-4 rounded-md bg-danger-soft px-3 py-2 text-xs text-danger" data-selectable>{{ state.error }}</p>
				<p v-if="!state.findings && !state.error" class="text-xs text-zinc-400">{{ t('findings.checking') }}</p>

				<template v-else-if="state.findings">
					<div v-if="savingsShown && (savings || state.category === 'savings')" class="mb-4 text-xs text-zinc-500">
						<p v-if="savings" class="text-zinc-900">{{ t('findings.savingsSum', { amount: savings }) }}</p>
						<template v-if="state.category === 'savings'">
							<p v-if="!state.usage">{{ t('findings.savingsLoading') }}</p>
							<p v-else-if="state.usageError" data-selectable>{{ t('findings.savingsError', { error: state.usageError }) }}</p>
							<p v-else-if="!state.usageKnown">{{ t('findings.savingsUnknown') }}</p>
							<p v-else :class="{ 'mt-1': savings }">{{ t('findings.savingsSource') }}</p>
						</template>
					</div>

					<ul v-if="groups.length" class="border-y border-zinc-200">
						<li v-for="g in groups" :key="g.check" class="border-b border-zinc-900/[0.06] last:border-b-0">
							<button
								type="button"
								class="flex min-h-10 w-full items-center gap-3 px-1 py-2 text-left outline-none hover:bg-zinc-50 focus-visible:ring-2 focus-visible:ring-zinc-400"
								:aria-expanded="state.open.has(g.check)"
								@click="toggle(g.check)"
							>
								<ChevronRight class="size-3.5 shrink-0 text-zinc-400 transition-transform" :class="{ 'rotate-90': state.open.has(g.check) }" />
								<span class="size-1.5 shrink-0 rounded-full" :class="DOT[g.level]" />
								<span class="min-w-0 truncate text-zinc-900">{{ t(`findings.checks.${g.check}.title`) }}</span>
								<span class="text-xs text-zinc-500 tabular-nums">{{ formatCount(g.items.length) }}</span>
								<span class="ml-auto shrink-0 text-xs text-zinc-400">{{ state.category === 'all' ? `${t(`findings.categories.${g.category}`)} · ` : '' }}{{ t(`findings.levels.${g.level}`) }}</span>
							</button>
							<div v-if="state.open.has(g.check)" class="pb-3 pl-7 text-xs">
								<p class="mb-2 max-w-2xl leading-relaxed text-zinc-600">{{ t(`findings.checks.${g.check}.text`) }}</p>
								<ul>
									<li v-for="(f, i) in shown(g)" :key="`${f.ref.type}/${f.ref.namespace}/${f.ref.name}/${i}`">
										<button type="button" class="group flex min-h-8 w-full items-center gap-3 rounded px-2 py-1 text-left hover:bg-zinc-50" @click="openObject(cluster, f.ref)">
											<span class="size-1.5 shrink-0 rounded-full" :class="DOT[f.level]" :title="t(`findings.levels.${f.level}`)" />
											<span class="max-w-[55%] min-w-0 shrink-0 truncate text-zinc-800" :title="[f.ref.namespace, f.ref.name].filter(Boolean).join(' / ')"
												><span v-if="f.ref.namespace" class="text-zinc-400">{{ f.ref.namespace }} / </span>{{ f.ref.name }}</span
											>
											<span class="ml-auto min-w-0 truncate text-zinc-500 tabular-nums" :title="detailOf(f)">{{ detailOf(f) }}</span>
											<span v-if="f.saving?.autoscaled" class="shrink-0 rounded bg-zinc-100 px-1.5 py-px text-[11px] text-zinc-600" :title="t('findings.autoscaledHint')">{{ t('findings.autoscaled') }}</span>
											<ChevronRight class="size-3.5 shrink-0 text-zinc-300 group-hover:text-zinc-500" />
										</button>
									</li>
								</ul>
								<button v-if="g.items.length > shown(g).length" type="button" class="mt-1 rounded px-2 py-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900" @click="complete.add(g.check)">{{
									t('findings.showAll', { n: formatCount(g.items.length) })
								}}</button>
							</div>
						</li>
					</ul>
					<p v-else class="flex h-9 items-center gap-2 border-y border-zinc-200 px-1 text-zinc-500"><Check class="size-3.5 text-zinc-400" />{{ t('findings.nothing') }}</p>

					<section v-if="state.failures.length" class="mt-6 text-xs text-zinc-500" data-selectable>
						<h3 class="mb-1 font-medium">{{ t('findings.failures') }}</h3>
						<p v-for="f in state.failures" :key="f" class="break-words">{{ f }}</p>
					</section>
				</template>
			</div>
		</div>
	</div>
</template>
