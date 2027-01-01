<script setup lang="ts">
	import { computed } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { LoaderCircle } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import { useClusters } from '../../composables/useClusters';

	/** Placeholder for pages that need a live connection; connects, or stops a connect that hangs. */
	const props = defineProps<{ cluster: Cluster }>();
	const { t } = useI18n();
	const { connect, disconnect, sessions, statusOf } = useClusters();
	const status = computed(() => statusOf(props.cluster.id));
</script>

<template>
	<div class="flex h-full min-h-24 flex-col items-center justify-center gap-2 px-6 text-center text-xs text-zinc-400">
		<template v-if="status === 'connecting'">
			<span class="inline-flex items-center gap-1.5"><LoaderCircle class="size-3.5 animate-spin" /> {{ t('status.connecting') }}</span>
			<button type="button" class="font-medium text-zinc-700 underline underline-offset-2" @click="disconnect(cluster.id)">{{ t('overview.cancelConnect') }}</button>
		</template>
		<template v-else>
			<p v-if="status === 'error'" class="max-w-xl text-danger" data-selectable>{{ sessions.get(cluster.id)?.error }}</p>
			<template v-else>{{ t('overview.notConnected') }}</template>
			<button type="button" class="font-medium text-zinc-700 underline underline-offset-2" @click="connect(cluster.id)">{{ t(status === 'error' ? 'explorer.retry' : 'overview.connect') }}</button>
		</template>
	</div>
</template>
