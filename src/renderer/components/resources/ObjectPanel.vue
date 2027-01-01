<script setup lang="ts">
	import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { AlignLeft, Ellipsis, Loader2, Maximize2, Plug, RefreshCw, RotateCw, Scaling, SquareTerminal, X } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import { includes, POD_OWNERS, RESTARTABLE, SCALABLE, VERSIONED, type KubeEvent, type KubeObject, type ObjectRef } from '../../../shared/k8s';
	import { HPA, scaledBy, VPA } from '../../../shared/autoscaling';
	import { isPaused, SCALED_OBJECT } from '../../../shared/keda';
	import { GRAPHED, type GuardedAction } from '../../../shared/insights';
	import { NETWORKED } from '../../../shared/netpol';
	import FilesPanel from '../files/FilesPanel.vue';
	import VolumeFiles from '../files/VolumeFiles.vue';
	import NetworkPanel from '../network/NetworkPanel.vue';
	import RelationsPanel from '../graph/RelationsPanel.vue';
	import type { Manager } from '../../../shared/managers';
	import DataPanel from './DataPanel.vue';
	import ObjectOverview from './ObjectOverview.vue';
	import ObjectUsage from './ObjectUsage.vue';
	import ScalerUsage from './ScalerUsage.vue';
	import { typeFor } from './objectFacts';
	import RolloutHistory from './RolloutHistory.vue';
	import LogsPage from '../streams/LogsPage.vue';
	import NotConnected from '../workspace/NotConnected.vue';
	import YamlEditor from '../ui/YamlEditor.vue';
	import { accessSoon, loadAccess, may as mayDo, titleOf as named } from '../../composables/useAccess';
	import { useClusters } from '../../composables/useClusters';
	import { useConfirm } from '../../composables/useConfirm';
	import { useContextMenu } from '../../composables/useContextMenu';
	import { isProtected } from '../../composables/useEnvironments';
	import { usePolling } from '../../composables/usePolling';
	import { actionItems, changes, forwardDialog, openLogs, openObject, openShell, runAction, runItem, scaleDialog, wantedSection } from '../../composables/useResourceActions';
	import { showToast } from '../../composables/useToast';
	import { setUnsaved } from '../../composables/useUnsaved';
	import { useUsage } from '../../composables/useUsage';
	import { now } from '../../composables/useNow';
	import { cleanError } from '../../errors';
	import { formatAge, formatCount } from '../../format';
	import { shortcut } from '../../keys';

	/** One object: overview, logs, usage, YAML and events. Next to a list, or as a tab of its own. */
	const props = defineProps<{
		cluster: Cluster;
		target: ObjectRef;
		visible: boolean;
		/** The tab it is shown in. */ tabKey: string;
		tab?: boolean;
		/** Nothing would ask before edited YAML is lost here, so it is only shown. */ preview?: boolean;
	}>();
	const emit = defineEmits<{ close: [] }>();
	const { t } = useI18n();
	const { statusOf, sessions } = useClusters();
	const { showContextMenu } = useContextMenu();
	const { confirm } = useConfirm();

	const connected = computed(() => statusOf(props.cluster.id) === 'connected');
	const kind = computed(() => object.value?.kind ?? sessions.get(props.cluster.id)?.types.find(x => x.key === props.target.type)?.kind ?? props.target.type);
	const isData = computed(() => props.target.type === 'configmaps' || props.target.type === 'secrets');
	// Their values are what one opens them for.
	const section = ref<'overview' | 'data' | 'graph' | 'network' | 'files' | 'logs' | 'usage' | 'rollouts' | 'yaml' | 'events'>(isData.value ? 'data' : 'overview');

	const object = shallowRef<KubeObject | null>(null);
	const manager = shallowRef<Manager | null>(null);
	const events = shallowRef<KubeEvent[] | null>(null);
	const error = ref<string | null>(null);

	// ---- YAML: follows the cluster until it is edited ----
	const text = ref<string>('');
	const original = ref<string>('');
	const dirty = computed(() => text.value !== original.value);
	/** Keys changed in the form, which the YAML does not know of until they are saved. */
	const dataDirty = ref<boolean>(false);
	watch([dirty, dataDirty], on => setUnsaved(props.tabKey, on.some(Boolean) ? props.target.name : null));
	onBeforeUnmount(() => setUnsaved(props.tabKey, null));
	/** The object changed in the cluster while it was being edited here. */
	const outdated = ref<boolean>(false);
	const saving = ref<boolean>(false);
	const saveError = ref<string | null>(null);
	let latest = '';
	function take(yaml: string): void {
		latest = yaml;
		if (dirty.value) {
			outdated.value = yaml !== original.value;
			return;
		}
		original.value = yaml;
		text.value = yaml;
		outdated.value = false;
	}
	function discard(): void {
		original.value = latest;
		text.value = latest;
		outdated.value = false;
		saveError.value = null;
	}
	async function save(): Promise<void> {
		if (!dirty.value || saving.value || !editable.value) return;
		if (isProtected(props.cluster)) {
			const ok = await confirm({
				title: t('object.saveTitle', { name: props.target.name }),
				message: t('object.saveMessage'),
				detail: [props.cluster.name, props.target.namespace, props.target.name].filter(Boolean).join(' / '),
				confirmLabel: t('common.save'),
				cancelLabel: t('common.cancel'),
			});
			if (!ok) return;
		}
		saving.value = true;
		saveError.value = null;
		try {
			const result = await window.api.k8s.replace(props.cluster.id, { ...props.target }, text.value);
			object.value = result.object;
			original.value = text.value;
			take(result.yaml);
			showToast(t('object.saved', { name: props.target.name }));
			changes.value++;
		} catch (err) {
			saveError.value = cleanError(err);
		} finally {
			saving.value = false;
		}
	}

	async function load(): Promise<void> {
		try {
			const [result, found] = await Promise.all([window.api.k8s.get(props.cluster.id, { ...props.target }), section.value === 'events' ? window.api.k8s.events(props.cluster.id, { ...props.target }) : Promise.resolve(events.value)]);
			object.value = result.object;
			manager.value = result.manager ?? null;
			events.value = found;
			take(result.yaml);
			error.value = null;
		} catch (err) {
			if (connected.value) error.value = cleanError(err);
		}
	}
	const refreshing = ref<boolean>(false);
	async function refresh(): Promise<void> {
		refreshing.value = true;
		await load();
		refreshing.value = false;
	}
	usePolling(load, () => connected.value && props.visible);
	watch([section, changes], () => connected.value && props.visible && void load());

	function onDataSaved(saved: KubeObject, yaml: string): void {
		object.value = saved;
		take(yaml);
	}

	// ---- actions ----
	const writable = computed(() => !props.cluster.readOnly);
	watch(connected, on => on && void loadAccess(props.cluster.id, props.target.type, props.target.namespace), { immediate: true });
	const may = (action: GuardedAction): boolean => mayDo(props.cluster.id, props.target, action);
	const titleOf = (action: GuardedAction): string => named(props.cluster.id, props.target, action, t(`actions.${action}`));
	const editable = computed(() => writable.value && !props.preview && may('save'));
	const hasPods = computed(() => props.target.type === 'pods' || includes(POD_OWNERS, props.target.type));

	// ---- logs and usage: only for what has them ----
	const hasMetrics = computed(() => !!sessions.get(props.cluster.id)?.types.some(x => x.key === 'pods.metrics.k8s.io'));
	/** What an autoscaler looks after: its course is the one of that. */
	const scaled = computed(() => {
		const named = object.value && [HPA, VPA, SCALED_OBJECT].includes(props.target.type) ? scaledBy(object.value) : undefined;
		const type = named && typeFor(sessions.get(props.cluster.id)?.types ?? [], named.apiVersion, named.kind);
		return type ? { kind: named.kind, ref: { type: type.key, namespace: props.target.namespace, name: named.name } } : null;
	});
	const measured = computed(() => {
		const source = props.target.type === 'nodes' ? 'nodes' : hasPods.value ? 'pods' : null;
		return !!source && !!sessions.get(props.cluster.id)?.types.some(x => x.key === `${source}.metrics.k8s.io`);
	});
	const isClaim = computed(() => props.target.type === 'persistentvolumeclaims');
	/** Stays once it was opened: a helper pod may belong to it. */
	const filesOpened = ref<boolean>(false);
	watch(section, s => s === 'files' && (filesOpened.value = true), { immediate: true });
	const isVolume = computed(() => props.target.type === 'persistentvolumeclaims' || props.target.type === 'persistentvolumes');
	// In every panel: what it is, how it runs, what it was, what is around it, and the source last.
	const SECTIONS = ['overview', 'data', 'logs', 'events', 'usage', 'rollouts', 'files', 'graph', 'network', 'yaml'] as const;
	const sections = computed(() => {
		const { type } = props.target;
		const fits: Partial<Record<(typeof SECTIONS)[number], boolean>> = {
			data: isData.value,
			logs: hasPods.value,
			usage: measured.value || isVolume.value || !!scaled.value || section.value === 'usage',
			rollouts: includes(VERSIONED, type),
			files: type === 'pods' || isClaim.value,
			graph: includes(GRAPHED, type),
			network: includes(NETWORKED, type),
		};
		return SECTIONS.filter(s => fits[s] ?? true);
	});
	const tabs = ref<HTMLElement | null>(null);
	// A narrow panel does not show them all.
	watch([section, tabs], () => tabs.value?.querySelector('[aria-current=page]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }), { flush: 'post' });
	const filesIn = ref<string | undefined>(undefined);
	watch(
		[wantedSection, () => props.visible],
		([wanted, visible]) => {
			if (!wanted || !visible || wanted.clusterId !== props.cluster.id || wanted.target.type !== props.target.type || wanted.target.namespace !== props.target.namespace || wanted.target.name !== props.target.name) return;
			section.value = wanted.section;
			filesIn.value = wanted.container;
		},
		{ immediate: true },
	);
	// Collected from the start, so there is a course to see once the tab is opened.
	const {
		usage,
		stats,
		history,
		loaded: usageLoaded,
		error: usageError,
	} = useUsage(
		props.cluster.id,
		props.target,
		() => connected.value && props.visible && (measured.value || isVolume.value),
		() => measured.value,
	);
	async function more(event: MouseEvent): Promise<void> {
		await accessSoon(props.cluster.id, [props.target]);
		const items = actionItems(props.cluster, props.target, { cordoned: !!object.value?.spec?.unschedulable, suspended: !!object.value?.spec?.suspend, paused: !!object.value && isPaused(object.value) });
		await runItem(props.cluster, props.target, await showContextMenu(event, props.tab ? items.filter(i => !('id' in i) || i.id !== 'open') : items));
	}
</script>

<template>
	<div class="flex h-full min-h-0 flex-col">
		<header class="flex shrink-0 items-start gap-1 border-b border-zinc-200 px-4 py-3">
			<div class="min-w-0 flex-1">
				<h2 class="truncate text-[13px] font-semibold text-zinc-900" :title="target.name" data-selectable>{{ target.name }}</h2>
				<p class="mt-1 flex flex-wrap items-center gap-x-3 font-mono text-[11px] text-zinc-500 tabular-nums">
					<span>{{ kind }}</span>
					<span v-if="target.namespace">{{ target.namespace }}</span>
					<span v-if="object?.metadata.creationTimestamp">{{ formatAge(object.metadata.creationTimestamp, now) }}</span>
					<span v-if="object?.metadata.deletionTimestamp" class="text-amber-700">Terminating</span>
				</p>
			</div>
			<button v-if="hasPods" type="button" class="icon-button" :title="titleOf('logs')" :disabled="!connected || !may('logs')" @click="openLogs(cluster, target)"><AlignLeft class="size-3.5" /></button>
			<template v-if="writable">
				<button v-if="target.type === 'pods'" type="button" class="icon-button" :title="titleOf('shell')" :disabled="!connected || !may('shell')" @click="openShell(cluster, target)"><SquareTerminal class="size-3.5" /></button>
				<button v-if="hasPods && target.type !== 'jobs.batch'" type="button" class="icon-button" :title="titleOf('forward')" :disabled="!connected || !may('forward')" @click="forwardDialog = { cluster, target }"
					><Plug class="size-3.5"
				/></button>
				<button v-if="includes(SCALABLE, target.type)" type="button" class="icon-button" :title="titleOf('scale')" :disabled="!connected || !may('scale')" @click="scaleDialog = { cluster, targets: [target] }"
					><Scaling class="size-3.5"
				/></button>
				<button v-if="includes(RESTARTABLE, target.type)" type="button" class="icon-button" :title="titleOf('restart')" :disabled="!connected || !may('restart')" @click="runAction(cluster, target, { kind: 'restart' })"
					><RotateCw class="size-3.5"
				/></button>
			</template>
			<button type="button" class="icon-button" :title="t('object.more')" aria-haspopup="menu" :disabled="!connected" @click="more"><Ellipsis class="size-3.5" /></button>
			<button v-if="tab" type="button" class="icon-button" :title="t('common.refresh')" :disabled="!connected" @click="refresh"><RefreshCw class="size-3.5" :class="{ 'animate-spin': refreshing }" /></button>
			<template v-else>
				<button type="button" class="icon-button" :title="t('actions.open')" @click="openObject(cluster, target)"><Maximize2 class="size-3.5" /></button>
				<button type="button" class="icon-button" :title="t('common.close')" @click="emit('close')"><X class="size-3.5" /></button>
			</template>
		</header>

		<nav ref="tabs" class="flex h-9 shrink-0 items-stretch gap-4 overflow-x-auto overflow-y-hidden border-b border-zinc-200 px-4 text-xs [scrollbar-width:none]">
			<button
				v-for="s in sections"
				:key="s"
				type="button"
				class="inline-flex shrink-0 items-center gap-1.5 border-b-2 outline-none transition-colors focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-zinc-400"
				:class="section === s ? 'border-zinc-900 text-zinc-900' : 'border-transparent text-zinc-500 hover:text-zinc-800'"
				:aria-current="section === s ? 'page' : undefined"
				@click="section = s"
			>
				{{ t(`object.tabs.${s}`) }}
				<span v-if="(s === 'yaml' && dirty) || (s === 'data' && dataDirty)" class="size-1.5 rounded-full bg-zinc-400" />
			</button>
		</nav>

		<p v-if="error && connected" class="shrink-0 border-b border-zinc-200 bg-danger-soft px-4 py-2 font-mono text-xs text-danger" data-selectable>{{ error }}</p>
		<NotConnected v-if="!connected && !object" :cluster="cluster" />
		<div v-else-if="!object" class="grid flex-1 place-items-center text-zinc-400"><Loader2 v-if="!error" class="size-4 animate-spin" /></div>

		<div v-else-if="section === 'overview'" class="min-h-0 flex-1 overflow-y-auto">
			<ObjectOverview :cluster="cluster" :target="target" :object="object" :manager="manager" :visible="visible" />
		</div>

		<template v-else-if="section === 'data'" />

		<RelationsPanel v-else-if="section === 'graph'" class="min-h-0 flex-1" :cluster="cluster" :target="target" :visible="visible" />

		<NetworkPanel v-else-if="section === 'network'" class="min-h-0 flex-1" :cluster="cluster" :target="target" :visible="visible" />

		<template v-else-if="section === 'files' && isClaim" />
		<FilesPanel v-else-if="section === 'files'" class="min-h-0 flex-1" :cluster="cluster" :target="target" :object="object" :container="filesIn" />

		<LogsPage v-else-if="section === 'logs'" class="min-h-0 flex-1" embedded :cluster="cluster" :target="target" :visible="visible" />

		<template v-else-if="section === 'usage' && scaled" />
		<div v-else-if="section === 'usage'" class="min-h-0 flex-1 overflow-y-auto">
			<ObjectUsage :cluster="cluster" :target="target" :usage="usage" :stats="stats" :history="history" :visible="visible && connected" :loaded="usageLoaded" :error="usageError" />
		</div>

		<div v-else-if="section === 'rollouts'" class="min-h-0 flex-1 overflow-y-auto"><RolloutHistory :cluster="cluster" :target="target" :visible="visible" /></div>

		<div v-else-if="section === 'yaml'" class="flex min-h-0 flex-1 flex-col">
			<div class="min-h-0 flex-1"><YamlEditor v-model="text" :read-only="!editable" :label="`${kind} ${target.name}`" @save="save" /></div>
			<p v-if="saveError" class="max-h-32 shrink-0 overflow-y-auto border-t border-zinc-200 bg-danger-soft px-4 py-2 font-mono text-xs whitespace-pre-wrap text-danger" data-selectable>{{ saveError }}</p>
			<div v-if="writable && !editable" class="flex h-9 shrink-0 items-center gap-3 border-t border-zinc-200 px-4 text-xs text-zinc-500">
				<template v-if="may('save')"
					>{{ t('object.editInTab')
					}}<button type="button" class="font-medium text-zinc-700 underline decoration-zinc-300 underline-offset-2 hover:text-zinc-900" @click="openObject(cluster, target)">{{ t('actions.open') }}</button></template
				>
				<template v-else>{{ t('access.deniedHint', { action: t('common.save') }) }}</template>
			</div>
			<div v-if="dirty" class="flex h-11 shrink-0 items-center gap-2 border-t border-zinc-200 px-3">
				<span class="mr-auto truncate text-xs" :class="outdated ? 'text-amber-700' : 'text-zinc-500'" :title="t(outdated ? 'object.outdatedHint' : 'object.unsaved')">{{ t(outdated ? 'object.outdated' : 'object.unsaved') }}</span>
				<button type="button" class="btn-secondary h-7! rounded-md! px-2.5! text-xs" @click="discard">{{ t('object.discard') }}</button>
				<button type="button" class="btn-primary h-7! rounded-md! px-2.5! text-xs" :disabled="saving || !connected" :title="shortcut('Mod-s')" @click="save">{{ t('common.save') }}</button>
			</div>
		</div>

		<div v-else class="min-h-0 flex-1 overflow-y-auto px-4 py-3 text-xs">
			<p v-if="!events" class="text-zinc-400">{{ t('common.loading') }}</p>
			<p v-else-if="!events.length" class="py-6 text-center text-zinc-400">{{ t('object.noEvents') }}</p>
			<ul v-else class="divide-y divide-zinc-100" data-selectable>
				<li v-for="e in events" :key="e.uid" class="flex gap-3 py-2">
					<span class="mt-1.5 size-1.5 shrink-0 rounded-full" :class="e.type === 'Normal' ? 'bg-zinc-300' : 'bg-amber-500'" />
					<div class="min-w-0 flex-1">
						<div class="flex gap-3">
							<span class="font-medium text-zinc-900">{{ e.reason }}</span>
							<span class="ml-auto shrink-0 text-zinc-400 tabular-nums">{{ e.count > 1 ? `${formatCount(e.count)}× · ` : '' }}{{ formatAge(e.lastSeen, now) }}</span>
						</div>
						<p class="mt-0.5 break-words text-zinc-600">{{ e.message }}</p>
					</div>
				</li>
			</ul>
		</div>
		<ScalerUsage
			v-if="scaled"
			v-show="section === 'usage'"
			:key="`${scaled.ref.type}/${scaled.ref.name}`"
			class="min-h-0 flex-1"
			:cluster="cluster"
			:workload="scaled.ref"
			:kind="scaled.kind"
			:active="visible && connected"
			:visible="visible && connected && section === 'usage'"
			:measured="hasMetrics"
		/>
		<VolumeFiles v-if="object && isClaim && filesOpened" v-show="section === 'files'" class="min-h-0 flex-1" :cluster="cluster" :target="target" />
		<!-- Stays while it holds edits, whatever else is looked at. -->
		<DataPanel
			v-if="object && isData && (section === 'data' || dataDirty)"
			v-show="section === 'data'"
			class="min-h-0 flex-1"
			:cluster="cluster"
			:target="target"
			:object="object"
			:editable="editable && connected"
			:visible="visible && connected"
			@dirty="dataDirty = $event"
			@saved="onDataSaved"
		/>
	</div>
</template>

<style scoped>
	@reference '../../style.css';

	.icon-button {
		@apply grid size-7 shrink-0 place-items-center rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-40 disabled:hover:bg-transparent;
	}
</style>
