<script setup lang="ts">
	import { computed, nextTick, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { ChevronDown, Unplug } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import ClusterBadge from './ClusterBadge.vue';
	import { usePopover } from './usePopover';
	import { useClusters } from '../../composables/useClusters';

	/** Clusters a page over several of them leaves out until they are connected: a button in its header, or `plain` the list itself where there is nothing else to show. */
	const props = defineProps<{ clusters: Cluster[]; plain?: boolean }>();
	const { t } = useI18n();
	const { statusOf, connect } = useClusters();
	const isBusy = (c: Cluster): boolean => statusOf(c.id) === 'connecting';
	const idle = computed(() => props.clusters.filter(c => !isBusy(c)));
	const connectAll = (): void => idle.value.forEach(c => void connect(c.id));

	const open = ref<boolean>(false);
	const button = ref<HTMLElement | null>(null);
	const { pop, style, place } = usePopover(button, { width: 320, height: 280 }, () => (open.value = false));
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
	watch(
		() => props.clusters.length,
		n => !n && (open.value = false),
	);
</script>

<template>
	<template v-if="clusters.length">
		<button v-if="!plain" ref="button" type="button" class="chip" :class="{ 'bg-zinc-100 text-zinc-900': open }" aria-haspopup="dialog" :aria-expanded="open" data-other-clusters @click="toggle">
			<Unplug class="size-3.5" />{{ t('otherClusters.count', { n: clusters.length }, clusters.length) }}<ChevronDown class="size-3" />
		</button>
		<Teleport to="body" :disabled="plain">
			<div
				v-if="plain || open"
				ref="pop"
				class="text-xs outline-none"
				:class="plain ? '-mx-2 max-w-md' : 'fixed z-50 rounded-xl border border-zinc-200 bg-white p-1.5 shadow-lg'"
				:style="plain ? undefined : style"
				:role="plain ? undefined : 'dialog'"
				:aria-label="plain ? undefined : t('otherClusters.hint')"
				tabindex="-1"
				@keydown.esc.stop="close"
			>
				<div class="flex min-h-8 items-center gap-3 px-2 text-zinc-500">
					<span class="mr-auto">{{ t(plain ? 'otherClusters.none' : 'otherClusters.hint') }}</span>
					<button v-if="clusters.length > 1" type="button" class="link" :disabled="!idle.length" @click="connectAll">{{ t('otherClusters.all') }}</button>
				</div>
				<ul class="max-h-60 overflow-y-auto">
					<li v-for="c in clusters" :key="c.id" class="flex h-8 items-center gap-2 rounded-md px-2 hover:bg-zinc-50">
						<ClusterBadge :cluster="c" />
						<span class="min-w-0 flex-1 truncate text-zinc-800" :title="c.name">{{ c.name }}</span>
						<button type="button" class="link" :disabled="isBusy(c)" @click="connect(c.id)">{{ t(isBusy(c) ? 'status.connecting' : 'overview.connect') }}</button>
					</li>
				</ul>
			</div>
		</Teleport>
	</template>
</template>

<style scoped>
	@reference '../../style.css';

	.chip {
		@apply inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs text-zinc-500 outline-none hover:bg-zinc-100 hover:text-zinc-900 focus-visible:ring-2 focus-visible:ring-zinc-400;
	}
	.link {
		@apply shrink-0 rounded font-medium text-zinc-700 outline-none hover:text-zinc-900 hover:underline focus-visible:ring-2 focus-visible:ring-zinc-400 disabled:no-underline disabled:opacity-50;
	}
</style>
