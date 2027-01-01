<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import type { Cluster } from '../../../shared/ipc';
	import type { VolumeFill } from '../../../shared/k8s';
	import FillBar from './FillBar.vue';
	import { openObject } from '../../composables/useResourceActions';
	import { formatMemory, formatPercent } from '../../format';

	/** Volumes and how full each is; a click opens the claim. */
	defineProps<{ cluster: Cluster; volumes: VolumeFill[]; /** Several namespaces are mixed. */ namespaced?: boolean }>();
	const { t } = useI18n();
</script>

<template>
	<ul class="divide-y divide-zinc-100 rounded-lg border border-zinc-200 text-xs">
		<li v-for="v in volumes" :key="`${v.namespace}/${v.claim}`">
			<button
				type="button"
				class="grid w-full grid-cols-[minmax(0,1.5fr)_minmax(6rem,1fr)_8.5rem] items-center gap-3 px-3 py-2 text-left hover:bg-zinc-50"
				:title="v.inodes ? t('usage.inodes', { percent: formatPercent((v.inodesUsed ?? 0) / v.inodes, 0) }) : undefined"
				@click="openObject(cluster, { type: 'persistentvolumeclaims', namespace: v.namespace, name: v.claim })"
			>
				<span class="truncate text-zinc-900" :title="`${v.namespace} / ${v.claim}`"
					><span v-if="namespaced" class="text-zinc-400">{{ v.namespace }} / </span>{{ v.claim }}</span
				>
				<FillBar :used="v.used" :capacity="v.capacity" />
				<span class="text-right text-zinc-600 tabular-nums">{{ t('usage.usedOf', { used: formatMemory(v.used), capacity: formatMemory(v.capacity) }) }}</span>
			</button>
		</li>
	</ul>
</template>
