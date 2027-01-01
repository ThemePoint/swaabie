<script setup lang="ts">
	import { ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { BookmarkPlus, Copy, ExternalLink, X } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import type { ForwardProfile } from '../../../shared/forwards';
	import type { PortForwardInfo } from '../../../shared/k8s';
	import ForwardProfileDialog from '../streams/ForwardProfileDialog.vue';
	import ForwardProfiles from '../streams/ForwardProfiles.vue';
	import { copyToClipboard } from '../../composables/useClipboard';
	import { useClusters } from '../../composables/useClusters';
	import { openObject } from '../../composables/useResourceActions';

	defineProps<{ cluster: Cluster; forwards: PortForwardInfo[] }>();
	const { t } = useI18n();
	/** Of every cluster: a profile may span several. */
	const { forwards: running } = useClusters();
	const naming = ref<{ profile?: ForwardProfile } | null>(null);
	const open = (id: string): void => void window.api.k8s.openForward(id);
	const stop = (id: string): void => void window.api.k8s.stopForward(id);
</script>

<template>
	<div class="h-full overflow-y-auto">
		<div class="max-w-4xl px-6 py-5">
			<div class="mb-3 flex min-h-7 items-center gap-3">
				<p class="text-xs text-zinc-500">{{ t('forward.hint') }}</p>
				<button v-if="running.length" type="button" class="btn-secondary ml-auto h-8 shrink-0 px-3" @click="naming = {}"><BookmarkPlus class="size-3.5" />{{ t('forwardProfiles.save') }}</button>
			</div>
			<p v-if="!forwards.length" class="rounded-xl border border-dashed border-zinc-200 px-4 py-8 text-center text-zinc-400">{{ t('forward.none') }}</p>
			<ul v-else class="border-y border-zinc-200">
				<li v-for="f in forwards" :key="f.id" class="border-b border-zinc-900/[0.06] py-1.5 last:border-b-0">
					<div class="flex h-7 items-center gap-3 px-1">
						<span class="size-1.5 shrink-0 rounded-full" :class="f.error ? 'bg-rose-500' : f.state === 'waiting' ? 'bg-amber-500' : 'bg-emerald-500'" />
						<button type="button" class="font-mono text-xs text-zinc-900 underline-offset-2 hover:underline" @click="open(f.id)">localhost:{{ f.localPort }}</button>
						<span class="text-zinc-300">→</span>
						<button type="button" class="min-w-0 truncate text-left hover:underline" @click="openObject(cluster, f.ref)"
							><span class="text-zinc-400">{{ f.ref.namespace }} / </span>{{ f.ref.name }}<span class="text-zinc-500">:{{ f.port }}</span></button
						>
						<span v-if="f.state === 'waiting' && f.ref.type !== 'pods'" class="min-w-0 truncate text-xs text-amber-600">{{ t('forwardProfiles.waiting') }}</span>
						<span v-else-if="f.ref.type !== 'pods'" class="min-w-0 truncate font-mono text-[11px] text-zinc-400">{{ f.pod }}</span>
						<span class="ml-auto" />
						<button type="button" class="tool" :title="t('forward.openBrowser')" @click="open(f.id)"><ExternalLink class="size-3.5" /></button>
						<button type="button" class="tool" :title="t('common.copy')" @click="copyToClipboard(`localhost:${f.localPort}`)"><Copy class="size-3.5" /></button>
						<button type="button" class="tool" :title="t('forward.stop')" @click="stop(f.id)"><X class="size-3.5" /></button>
					</div>
					<p v-if="f.error" class="px-1 pb-1 pl-5 text-xs text-danger" data-selectable>{{ f.error }}</p>
				</li>
			</ul>
			<ForwardProfiles @rename="profile => (naming = { profile })" />
		</div>
		<ForwardProfileDialog v-if="naming" v-bind="naming" @close="naming = null" />
	</div>
</template>

<style scoped>
	@reference '../../style.css';

	.tool {
		@apply grid size-7 shrink-0 place-items-center rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900;
	}
</style>
