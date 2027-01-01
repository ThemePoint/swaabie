<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import { Copy, ExternalLink, X } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import type { PortForwardInfo } from '../../../shared/k8s';
	import { copyToClipboard } from '../../composables/useClipboard';
	import { openObject } from '../../composables/useResourceActions';

	defineProps<{ cluster: Cluster; forwards: PortForwardInfo[] }>();
	const { t } = useI18n();
	const open = (id: string): void => void window.api.k8s.openForward(id);
	const stop = (id: string): void => void window.api.k8s.stopForward(id);
</script>

<template>
	<div class="h-full overflow-y-auto">
		<div class="max-w-4xl px-6 py-5">
			<p class="mb-3 text-xs text-zinc-500">{{ t('forward.hint') }}</p>
			<p v-if="!forwards.length" class="rounded-xl border border-dashed border-zinc-200 px-4 py-8 text-center text-zinc-400">{{ t('forward.none') }}</p>
			<ul v-else class="border-y border-zinc-200">
				<li v-for="f in forwards" :key="f.id" class="border-b border-zinc-900/[0.06] py-1.5 last:border-b-0">
					<div class="flex h-7 items-center gap-3 px-1">
						<span class="size-1.5 shrink-0 rounded-full" :class="f.error ? 'bg-rose-500' : 'bg-emerald-500'" />
						<button type="button" class="font-mono text-xs text-zinc-900 underline-offset-2 hover:underline" @click="open(f.id)">localhost:{{ f.localPort }}</button>
						<span class="text-zinc-300">→</span>
						<button type="button" class="min-w-0 truncate text-left hover:underline" @click="openObject(cluster, f.ref)"
							><span class="text-zinc-400">{{ f.ref.namespace }} / </span>{{ f.ref.name }}<span class="text-zinc-500">:{{ f.port }}</span></button
						>
						<span v-if="f.ref.type !== 'pods'" class="min-w-0 truncate font-mono text-[11px] text-zinc-400">{{ f.pod }}</span>
						<span class="ml-auto" />
						<button type="button" class="tool" :title="t('forward.openBrowser')" @click="open(f.id)"><ExternalLink class="size-3.5" /></button>
						<button type="button" class="tool" :title="t('common.copy')" @click="copyToClipboard(`localhost:${f.localPort}`)"><Copy class="size-3.5" /></button>
						<button type="button" class="tool" :title="t('forward.stop')" @click="stop(f.id)"><X class="size-3.5" /></button>
					</div>
					<p v-if="f.error" class="px-1 pb-1 pl-5 text-xs text-danger" data-selectable>{{ f.error }}</p>
				</li>
			</ul>
		</div>
	</div>
</template>

<style scoped>
	@reference '../../style.css';

	.tool {
		@apply grid size-7 shrink-0 place-items-center rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900;
	}
</style>
