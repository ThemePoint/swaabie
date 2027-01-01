<script setup lang="ts">
	import { computed } from 'vue';
	import type { Cluster } from '../../../shared/ipc';
	import { useClusters } from '../../composables/useClusters';
	import { brandOf } from '../../clusterBrand';
	import BrandMark from './BrandMark.vue';

	const props = defineProps<{ cluster?: Cluster }>();
	const { sessions } = useClusters();
	const brand = computed(() => (props.cluster ? brandOf(props.cluster, sessions.get(props.cluster.id)?.distribution) : 'kubernetes'));
</script>

<template>
	<span class="grid size-4 shrink-0 place-items-center" :title="cluster?.server"><BrandMark :slug="brand" :data-brand="brand" /></span>
</template>
