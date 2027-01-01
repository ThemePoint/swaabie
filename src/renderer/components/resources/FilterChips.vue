<script setup lang="ts">
	import { computed } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { X } from 'lucide-vue-next';
	import type { Facets } from '../../../shared/care';
	import { useFacetNames } from '../../composables/useFacetNames';
	import { LABEL, toggled } from '../../tableFilter';

	/** The filters in use, each to be taken out again. */
	const facets = defineModel<Facets>('facets', { required: true });
	const problems = defineModel<boolean>('problems', { default: false });
	const { t } = useI18n();
	const { facetName, valueName } = useFacetNames();
	const chips = computed(() => Object.entries(facets.value).flatMap(([facet, values]) => values.map(value => ({ facet, value, text: facet === LABEL ? value : `${facetName(facet)}: ${valueName(facet, value)}` }))));
</script>

<template>
	<button v-if="problems" type="button" class="chip" @click="problems = false">{{ t('tableFilter.problems') }}<X class="size-3 shrink-0" /></button>
	<button v-for="c in chips" :key="`${c.facet}|${c.value}`" type="button" class="chip" :title="c.text" @click="facets = toggled(facets, c.facet, c.value)"
		><span class="truncate">{{ c.text }}</span
		><X class="size-3 shrink-0"
	/></button>
</template>

<style scoped>
	@reference '../../style.css';

	.chip {
		@apply inline-flex h-6 max-w-72 items-center gap-1 rounded-md bg-zinc-100 pr-1.5 pl-2 text-xs text-zinc-700 hover:bg-zinc-200 hover:text-zinc-900;
	}
</style>
