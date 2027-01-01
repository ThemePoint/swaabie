<script setup lang="ts">
	import type { Cluster } from '../../../shared/ipc';
	import type { ObjectRef } from '../../../shared/k8s';
	import ObjectUsage from './ObjectUsage.vue';
	import { useUsage } from '../../composables/useUsage';
	import { openObject } from '../../composables/useResourceActions';

	/** An autoscaler has no usage of its own: this is the one of the workload it looks after. */
	const props = defineProps<{ cluster: Cluster; workload: ObjectRef; kind: string; /** Values are collected. */ active: boolean; /** And looked at. */ visible: boolean; measured: boolean }>();
	const { usage, stats, history, loaded, error } = useUsage(
		// The panel makes a new one for another workload.
		// eslint-disable-next-line vue/no-setup-props-reactivity-loss
		props.cluster.id,
		// eslint-disable-next-line vue/no-setup-props-reactivity-loss
		props.workload,
		() => props.active,
		() => props.measured,
	);
</script>

<template>
	<div class="overflow-y-auto">
		<p class="px-4 pt-4 text-xs text-zinc-500"
			>{{ kind }} <button type="button" class="text-zinc-800 underline decoration-zinc-300 underline-offset-2 hover:text-zinc-900" @click="openObject(cluster, workload)">{{ workload.name }}</button></p
		>
		<ObjectUsage :cluster="cluster" :target="workload" :usage="usage" :stats="stats" :history="history" :visible="visible" :loaded="loaded" :error="error" />
	</div>
</template>
