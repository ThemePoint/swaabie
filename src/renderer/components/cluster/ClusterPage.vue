<script setup lang="ts">
	import { computed, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { FileUp, Plug, RefreshCw, Unplug, X } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import type { Overview } from '../../../shared/k8s';
	import ClusterBadge from '../ui/ClusterBadge.vue';
	import StatusDot from '../ui/StatusDot.vue';
	import ClusterLogs from '../logs/ClusterLogs.vue';
	import OverviewPanel from './OverviewPanel.vue';
	import ObservabilityPanel from './ObservabilityPanel.vue';
	import FindingsPanel from './FindingsPanel.vue';
	import MapPanel from './MapPanel.vue';
	import CapacityPanel from './CapacityPanel.vue';
	import AccessPanel from './AccessPanel.vue';
	import CleanupPanel from './CleanupPanel.vue';
	import UpgradePanel from './UpgradePanel.vue';
	import ForwardsPanel from './ForwardsPanel.vue';
	import { useClusters } from '../../composables/useClusters';
	import { findingsOf, isHidden, loadFindings } from '../../composables/useFindings';
	import { usePolling } from '../../composables/usePolling';
	import { CLUSTER_SECTIONS, useView } from '../../composables/useView';
	import { cleanError } from '../../errors';

	const props = defineProps<{ cluster: Cluster }>();
	const { t } = useI18n();
	const { sessions, statusOf, connect, disconnect, forwards, refreshNamespaces } = useClusters();
	const { clusterSection, openApplyDialog, view } = useView();

	const session = computed(() => sessions.get(props.cluster.id));
	const status = computed(() => statusOf(props.cluster.id));
	const ownForwards = computed(() => forwards.value.filter(f => f.clusterId === props.cluster.id));

	const observability = ref<InstanceType<typeof ObservabilityPanel> | null>(null);
	/** The pages that read for themselves. */
	const own = ref<{ load: () => Promise<void> } | null>(null);
	const overview = ref<Overview | null>(null);
	const loadError = ref<string | null>(null);
	const loadedAt = ref<Date | null>(null);
	const refreshing = ref<boolean>(false);
	async function load(): Promise<void> {
		try {
			overview.value = await window.api.k8s.overview(props.cluster.id);
			loadedAt.value = new Date();
			loadError.value = null;
		} catch (err) {
			if (status.value === 'connected') loadError.value = cleanError(err);
		}
	}
	async function refresh(): Promise<void> {
		refreshing.value = true;
		await Promise.all([clusterSection.value === 'findings' ? loadFindings(props.cluster.id) : clusterSection.value === 'observability' ? observability.value?.load() : own.value ? own.value.load() : load(), refreshNamespaces(props.cluster.id)]);
		refreshing.value = false;
	}
	// Reads every pod and node, so less often than a list.
	usePolling(load, () => status.value === 'connected' && clusterSection.value === 'overview' && view.value === 'workspace', 15_000);
	// Reads nearly everything there is.
	usePolling(
		() => loadFindings(props.cluster.id),
		() => status.value === 'connected' && clusterSection.value === 'findings' && view.value === 'workspace',
		60_000,
	);
	const urgent = computed(() => findingsOf(props.cluster.id).findings?.filter(f => f.level === 'high' && !isHidden(f, false)).length ?? 0);
</script>

<template>
	<div class="flex h-full flex-col">
		<div class="flex h-10 shrink-0 items-center gap-2 border-b border-zinc-200 pr-2 pl-3">
			<ClusterBadge :cluster="cluster" class="mr-0.5" />
			<p class="flex min-w-0 items-center gap-1.5 text-zinc-500">
				<span class="truncate font-medium text-zinc-900" data-selectable>{{ cluster.name }}</span>
				<template v-if="session?.version">
					<span class="text-zinc-300">/</span>
					<span class="shrink-0">{{ session.distribution ?? 'Kubernetes' }}</span>
					<span class="text-zinc-300">·</span>
					<span class="truncate font-mono text-xs text-zinc-400 tabular-nums" data-selectable>{{ session.version }}</span>
				</template>
			</p>
			<span class="ml-auto" />
			<span class="flex shrink-0 items-center gap-1.5 px-1 text-xs text-zinc-500">
				<StatusDot :status="status" :detail="status === 'error' ? session?.error : null" />
				{{ status === 'connected' ? t('status.connectedLatency', { ms: session?.latencyMs }) : status === 'error' ? t('logs.attempt.fail') : t(`status.${status}`) }}
			</span>
			<button v-if="status === 'connected'" type="button" class="tool" :title="t('common.refresh')" :disabled="refreshing" @click="refresh"><RefreshCw class="size-4" :class="{ 'animate-spin': refreshing }" /></button>
			<span class="mx-1 h-4 w-px bg-zinc-200" />
			<button v-if="!cluster.readOnly" type="button" class="labeled" :disabled="status !== 'connected'" @click="openApplyDialog(cluster.id)"><FileUp class="size-3.5" />{{ t('apply.open') }}</button>
			<button v-if="status === 'connected'" type="button" class="labeled" @click="disconnect(cluster.id)"><Unplug class="size-3.5" />{{ t('overview.disconnect') }}</button>
			<!-- Looks like the disabled connect button. On hover it offers to stop the attempt. -->
			<button v-else-if="status === 'connecting'" type="button" class="primary group relative opacity-50 hover:opacity-100" :title="t('overview.cancelConnect')" @click="disconnect(cluster.id)">
				<span class="inline-flex items-center gap-1.5 group-hover:invisible"><Plug class="size-3.5" />{{ t('status.connecting') }}</span>
				<span class="invisible absolute inset-0 inline-flex items-center justify-center gap-1.5 group-hover:visible"><X class="size-3.5" />{{ t('overview.cancelConnect') }}</span>
			</button>
			<button v-else type="button" class="primary" @click="connect(cluster.id)"><Plug class="size-3.5" />{{ t('overview.connect') }}</button>
		</div>

		<nav class="flex h-9 shrink-0 items-stretch gap-4 overflow-x-auto overflow-y-hidden border-b border-zinc-200 px-4 text-xs [scrollbar-width:none]" :aria-label="cluster.name">
			<button
				v-for="section in CLUSTER_SECTIONS"
				:key="section"
				type="button"
				class="inline-flex shrink-0 items-center gap-1.5 border-b-2 outline-none transition-colors focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-zinc-400"
				:class="clusterSection === section ? 'border-zinc-900 text-zinc-900' : 'border-transparent text-zinc-500 hover:text-zinc-800'"
				:aria-current="clusterSection === section ? 'page' : undefined"
				@click="clusterSection = section"
			>
				{{ t(`clusterPage.tabs.${section}`) }}
				<span v-if="section === 'findings' && urgent" class="font-mono text-[11px] text-rose-600 tabular-nums" :title="t('findings.urgent', { n: urgent }, urgent)">{{ urgent }}</span>
				<span v-if="section === 'forwards' && ownForwards.length" class="font-mono text-[11px] text-zinc-500 tabular-nums">{{ ownForwards.length }}</span>
			</button>
		</nav>

		<div class="min-h-0 flex-1">
			<OverviewPanel v-if="clusterSection === 'overview'" :cluster="cluster" :overview="overview" :error="loadError" :loaded-at="loadedAt" />
			<ObservabilityPanel v-else-if="clusterSection === 'observability'" ref="observability" :cluster="cluster" />
			<FindingsPanel v-else-if="clusterSection === 'findings'" :cluster="cluster" />
			<CapacityPanel v-else-if="clusterSection === 'capacity'" ref="own" :cluster="cluster" />
			<MapPanel v-else-if="clusterSection === 'map'" ref="own" :cluster="cluster" />
			<AccessPanel v-else-if="clusterSection === 'access'" ref="own" :cluster="cluster" />
			<UpgradePanel v-else-if="clusterSection === 'upgrade'" ref="own" :cluster="cluster" />
			<CleanupPanel v-else-if="clusterSection === 'cleanup'" ref="own" :cluster="cluster" />
			<ForwardsPanel v-else-if="clusterSection === 'forwards'" :cluster="cluster" :forwards="ownForwards" />
			<div v-else class="h-full overflow-y-auto px-5 py-4"><ClusterLogs :cluster-id="cluster.id" /></div>
		</div>
	</div>
</template>

<style scoped>
	@reference '../../style.css';

	.tool {
		@apply grid size-7 place-items-center rounded-md text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-40;
	}
	.labeled {
		@apply inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium whitespace-nowrap text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-40;
	}
	.primary {
		@apply inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-zinc-900 px-2.5 text-xs font-medium whitespace-nowrap text-white transition-colors hover:bg-zinc-800 disabled:opacity-50;
	}
</style>
