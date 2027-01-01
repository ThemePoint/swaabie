<script setup lang="ts">
	import { computed } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Import, Plus, Star } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import { useClusters } from '../../composables/useClusters';
	import { useView } from '../../composables/useView';
	import { usePalette } from '../palette/usePalette';
	import ClusterBadge from '../ui/ClusterBadge.vue';
	import EnvironmentBadge from '../ui/EnvironmentBadge.vue';
	import { shortcut } from '../../keys';

	/** The workspace before a cluster is picked: the clusters to open (connected first, then favourites), and the ways to add one. */
	const { t } = useI18n();
	const { openClusterDialog, openImportDialog } = useView();
	const { clusters, statusOf, selectCluster, connectIfNeeded, setExpanded } = useClusters();
	const palette = usePalette();

	const SHOWN = 7;
	const rank = (c: Cluster): number => (statusOf(c.id) === 'connected' ? 0 : c.favorite ? 1 : 2);
	const shown = computed(() => [...clusters.value].sort((a, b) => rank(a) - rank(b)).slice(0, SHOWN));
	const more = computed(() => Math.max(0, clusters.value.length - SHOWN));

	function open(c: Cluster): void {
		selectCluster(c.id);
		setExpanded(c.id, true);
		connectIfNeeded(c.id);
	}
</script>

<template>
	<div class="grid h-full place-items-center overflow-auto p-8">
		<div class="w-full max-w-md">
			<template v-if="clusters.length">
				<h1 class="text-base font-medium text-zinc-900">{{ t('empty.title') }}</h1>
				<p class="mt-1 text-zinc-500">{{ t('empty.body') }}</p>

				<ul class="mt-5 flex flex-col gap-0.5">
					<li v-for="c in shown" :key="c.id">
						<button type="button" class="row" @click="open(c)">
							<ClusterBadge :cluster="c" />
							<span class="min-w-0 truncate font-medium text-zinc-900">{{ c.name }}</span>
							<Star v-if="c.favorite" class="size-3 shrink-0 fill-amber-400 text-amber-400" />
							<EnvironmentBadge v-if="c.environment" :environment="c.environment" short />
							<span class="ml-auto min-w-0 truncate pl-3 font-mono text-xs text-zinc-400">{{ c.server.replace(/^https?:\/\//, '') }}</span>
							<span class="size-1.5 shrink-0 rounded-full" :class="statusOf(c.id) === 'connected' ? 'bg-emerald-500' : 'bg-zinc-300'" :title="t(`status.${statusOf(c.id)}`)" />
						</button>
					</li>
				</ul>
				<p v-if="more" class="mt-2 pl-3 text-xs text-zinc-400">{{ t('empty.more', { n: more }, more) }}</p>

				<div class="mt-6 flex items-center gap-2 border-t border-zinc-100 pt-4">
					<button type="button" class="quiet" @click="openImportDialog()"><Import class="size-3.5" />{{ t('explorer.importClusters') }}</button>
					<button type="button" class="quiet" @click="openClusterDialog()"><Plus class="size-3.5" />{{ t('explorer.newCluster') }}</button>
					<button type="button" class="ml-auto flex items-center gap-1.5 text-xs text-zinc-400 hover:text-zinc-600" :title="t('palette.open')" @click="palette.show()">
						<kbd class="keycap">{{ shortcut('Mod-k') }}</kbd>
					</button>
				</div>
			</template>

			<template v-else>
				<h1 class="text-base font-medium text-zinc-900">{{ t('empty.firstTitle') }}</h1>
				<p class="mt-1 text-zinc-500">{{ t('empty.firstBody') }}</p>
				<div class="mt-5 flex items-center gap-2">
					<button type="button" class="btn-primary h-8 px-3" @click="openImportDialog()"><Import class="size-3.5" />{{ t('explorer.importClusters') }}</button>
					<button type="button" class="btn-secondary h-8 px-3" @click="openClusterDialog()"><Plus class="size-3.5" />{{ t('explorer.newCluster') }}</button>
				</div>
			</template>
		</div>
	</div>
</template>

<style scoped>
	@reference '../../style.css';

	.row {
		@apply flex h-10 w-full items-center gap-2.5 rounded-lg px-3 text-left text-[13px] transition-colors hover:bg-zinc-100;
	}
	.quiet {
		@apply inline-flex h-8 items-center gap-2 rounded-lg px-2.5 text-[13px] font-medium text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-900;
	}
	.keycap {
		@apply inline-grid h-5 min-w-5 place-items-center rounded border border-zinc-200 bg-white px-1 font-mono text-[11px] text-zinc-500;
	}
</style>
