<script setup lang="ts">
	import { computed } from 'vue';
	import { BRAND_ICONS, KUBERNETES_ICON } from './brandIcons';

	/** A brand's logo in its colour. */
	const props = defineProps<{ slug: string }>();
	const icon = computed(() => BRAND_ICONS.find(i => i.slug === props.slug) ?? KUBERNETES_ICON);
</script>

<template>
	<svg viewBox="0 0 24 24" class="engine-mark size-4 shrink-0" fill="var(--brand-shown)" :style="{ '--brand': icon.hex }" aria-hidden="true"><path :d="icon.path" /></svg>
</template>
