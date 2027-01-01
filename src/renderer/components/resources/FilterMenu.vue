<script setup lang="ts">
	import { computed, nextTick, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { ListFilter } from 'lucide-vue-next';
	import type { Facets } from '../../../shared/care';
	import type { TableColumn, TableRow } from '../../../shared/k8s';
	import BrandMark from '../ui/BrandMark.vue';
	import UiCheckbox from '../ui/UiCheckbox.vue';
	import UiSelect from '../ui/UiSelect.vue';
	import { usePopover } from '../ui/usePopover';
	import { useFacetNames } from '../../composables/useFacetNames';
	import { formatCount } from '../../format';
	import { rowTone } from '../../resourceInfo';
	import { facetsOf, isProblem, LABEL, MANAGER, matchesFacets, toggled } from '../../tableFilter';

	/** What a list can be narrowed down to: states, tools, nodes and labels, with how many rows each has. */
	const props = defineProps<{ type: string; rows: TableRow[]; columns: TableColumn[] }>();
	const facets = defineModel<Facets>('facets', { required: true });
	const problems = defineModel<boolean>('problems', { required: true });
	const { t } = useI18n();
	const { facetName, valueName } = useFacetNames();
	const count = computed(() => Object.values(facets.value).reduce((n, v) => n + v.length, 0) + Number(problems.value));

	const open = ref<boolean>(false);
	const button = ref<HTMLElement | null>(null);
	const { pop, style, place } = usePopover(button, { width: 300, height: 420 }, () => (open.value = false));
	async function toggle(): Promise<void> {
		open.value = !open.value;
		if (!open.value) return;
		place();
		await nextTick();
		pop.value?.focus();
	}
	function close(): void {
		open.value = false;
		button.value?.focus();
	}

	const SHOWN = 6;
	const whole = ref<Set<string>>(new Set());
	/** Worked out only while it is open. */
	const views = computed(() => (open.value ? facetsOf(props.type, problems.value ? props.rows.filter(r => isProblem(props.type, r, props.columns)) : props.rows, props.columns, facets.value) : []));
	const lists = computed(() =>
		views.value
			.filter(v => v.facet !== LABEL)
			.map(v => {
				const chosen = facets.value[v.facet] ?? [];
				const shown = whole.value.has(v.facet) ? v.values : v.values.filter((x, i) => i < SHOWN || chosen.includes(x.value));
				return { ...v, shown, more: v.values.length - shown.length };
			}),
	);
	const labels = computed(() => (views.value.find(v => v.facet === LABEL)?.values ?? []).map(v => ({ value: v.value, label: v.value, detail: formatCount(v.count) })));
	const tools = computed(() => new Map(props.rows.flatMap(r => (r.manager?.tool ? [[r.manager.label, r.manager.tool] as const, ...(r.manager.release ? [['Helm', 'helm'] as const] : [])] : []))));
	const hasTone = computed(() => open.value && props.rows.some(r => rowTone(props.type, r, props.columns)));
	const bad = computed(() => (open.value ? props.rows.filter(r => isProblem(props.type, r, props.columns) && matchesFacets(props.type, r, props.columns, facets.value)).length : 0));
	const isOn = (facet: string, value: string): boolean => facets.value[facet]?.includes(value) ?? false;
	const pick = (facet: string, value: string): void => void (facets.value = toggled(facets.value, facet, value));
	function clear(): void {
		facets.value = {};
		problems.value = false;
	}
</script>

<template>
	<button ref="button" type="button" class="tool" :class="{ on: open || count }" :title="t('tableFilter.title')" aria-haspopup="dialog" :aria-expanded="open" data-filter @click="toggle">
		<ListFilter class="size-3.5" /><span v-if="count" class="text-[11px] tabular-nums">{{ count }}</span>
	</button>
	<Teleport to="body">
		<div
			v-if="open"
			ref="pop"
			class="fixed z-50 flex max-h-[420px] flex-col rounded-xl border border-zinc-200 bg-white text-xs shadow-lg outline-none"
			:style="style"
			role="dialog"
			:aria-label="t('tableFilter.title')"
			tabindex="-1"
			@keydown.esc.stop="close"
		>
			<div class="min-h-0 flex-1 overflow-y-auto p-1.5">
				<div v-if="hasTone" class="option" @click="problems = !problems">
					<UiCheckbox v-model="problems" :label="t('tableFilter.problems')" /><span class="flex-1 text-zinc-800">{{ t('tableFilter.problems') }}</span
					><span class="count">{{ formatCount(bad) }}</span>
				</div>
				<section v-for="l in lists" :key="l.facet" class="mt-1.5 first:mt-0">
					<h3 class="px-2 pt-1 pb-0.5 text-[11px] text-zinc-500">{{ facetName(l.facet) }}</h3>
					<div v-for="v in l.shown" :key="v.value" class="option" :class="{ 'opacity-50': !v.count && !isOn(l.facet, v.value) }" @click="pick(l.facet, v.value)">
						<UiCheckbox :model-value="isOn(l.facet, v.value)" :label="valueName(l.facet, v.value)" @update:model-value="pick(l.facet, v.value)" />
						<BrandMark v-if="l.facet === MANAGER && tools.has(v.value)" :slug="tools.get(v.value)!" class="size-3.5!" />
						<span class="min-w-0 flex-1 truncate text-zinc-800" :title="valueName(l.facet, v.value)">{{ valueName(l.facet, v.value) }}</span>
						<span class="count">{{ formatCount(v.count) }}</span>
					</div>
					<button v-if="l.more" type="button" class="px-2 py-1 text-zinc-500 hover:text-zinc-900" @click="whole.add(l.facet)">{{ t('tableFilter.more', { n: l.more }) }}</button>
				</section>
				<section v-if="labels.length" class="mt-1.5 px-2 pb-1.5">
					<h3 class="pt-1 pb-1 text-[11px] text-zinc-500">{{ facetName(LABEL) }}</h3>
					<UiSelect model-value="" variant="field" searchable :options="labels" :label="facetName(LABEL)" :placeholder="t('tableFilter.chooseLabel')" @update:model-value="isOn(LABEL, $event) || pick(LABEL, $event)" />
				</section>
				<p v-if="!hasTone && !lists.length && !labels.length" class="px-2 py-3 text-zinc-500">{{ t('tableFilter.nothing') }}</p>
			</div>
			<div v-if="count" class="shrink-0 border-t border-zinc-200 p-1.5">
				<button type="button" class="w-full rounded-md px-2 py-1.5 text-left font-medium text-zinc-700 hover:bg-zinc-50 hover:text-zinc-900" @click="clear">{{ t('tableFilter.clear') }}</button>
			</div>
		</div>
	</Teleport>
</template>

<style scoped>
	@reference '../../style.css';

	.tool {
		@apply inline-flex h-7 min-w-7 shrink-0 items-center justify-center gap-1 rounded-md px-1.5 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900;
	}
	.tool.on {
		@apply bg-zinc-100 text-zinc-900;
	}
	.option {
		@apply flex h-7 cursor-pointer items-center gap-2 rounded-md px-2 hover:bg-zinc-50;
	}
	.count {
		@apply shrink-0 text-zinc-400 tabular-nums;
	}
</style>
