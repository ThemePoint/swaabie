<script setup lang="ts">
	import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import TitleBar from './components/TitleBar.vue';
	import ExplorerSidebar from './components/explorer/ExplorerSidebar.vue';
	import TabBar from './components/workspace/TabBar.vue';
	import EmptyState from './components/workspace/EmptyState.vue';
	import ClusterPage from './components/cluster/ClusterPage.vue';
	import ResourcePage from './components/resources/ResourcePage.vue';
	import ObjectPanel from './components/resources/ObjectPanel.vue';
	import ApplyDialog from './components/resources/ApplyDialog.vue';
	import DrainDialog from './components/resources/DrainDialog.vue';
	import ScaleDialog from './components/resources/ScaleDialog.vue';
	import DebugDialog from './components/streams/DebugDialog.vue';
	import ForwardDialog from './components/streams/ForwardDialog.vue';
	import LogsPage from './components/streams/LogsPage.vue';
	import ShellPage from './components/streams/ShellPage.vue';
	import ClusterDialog from './components/clusters/ClusterDialog.vue';
	import ImportDialog from './components/clusters/ImportDialog.vue';
	import SettingsPage from './components/settings/SettingsPage.vue';
	import AuthScreen from './components/auth/AuthScreen.vue';
	import CommandPalette from './components/palette/CommandPalette.vue';
	import { usePalette } from './components/palette/usePalette';
	import UiContextMenu from './components/ui/UiContextMenu.vue';
	import UiConfirmDialog from './components/ui/UiConfirmDialog.vue';
	import UiTooltip from './components/ui/UiTooltip.vue';
	import UiToast from './components/ui/UiToast.vue';
	import SearchPage from './components/search/SearchPage.vue';
	import SavedViewPage from './components/views/SavedViewPage.vue';
	import ViewDialog from './components/views/ViewDialog.vue';
	import CertificatesPage from './components/views/CertificatesPage.vue';
	import { currentViewId, loadViews, savedViews, viewDialog } from './composables/useViews';
	import { useClusters } from './composables/useClusters';
	import { useTabs, type Tab } from './composables/useTabs';
	import { mayDiscard } from './composables/useUnsaved';
	import { useLogs } from './composables/useLogs';
	import { useCopilot } from './composables/useCopilot';
	import CopilotPanel from './components/copilot/CopilotPanel.vue';
	import { useView } from './composables/useView';
	import { useSession } from './composables/useSession';
	import { frameColor } from './composables/useEnvironments';
	import { debugDialog, drainDialog, forwardDialog, scaleDialog } from './composables/useResourceActions';
	import { ENVIRONMENT_FRAME } from './categoryColors';

	const { t } = useI18n();
	const { selectedCluster, clusterById, load } = useClusters();
	const { tabs, activeTab, activeKey, mainKey, sideKey, sideActive, visited, focusPane, load: loadTabs, close } = useTabs();
	/** Closes tabs, asking first when that would lose edited YAML. */
	const closeTabs = async (keys: string[]): Promise<void> => void ((await mayDiscard(keys)) && close(keys));
	const { view, clusterDialog, importDialog, applyDialog, openClusterDialog, openImportDialog, openSearch } = useView();
	const { phase, refresh, takeSetupNext } = useSession();

	const currentView = computed(() => savedViews.value.find(v => v.id === currentViewId.value));
	// By default staging and production get a coloured frame around everything of theirs, so a wrong window is hard to miss.
	const frameClass = computed(() => {
		if (view.value !== 'workspace') return 'border-zinc-200';
		const color = frameColor(activeTab.value ? clusterById(activeTab.value.clusterId) : selectedCluster.value);
		return color ? ENVIRONMENT_FRAME[color] : 'border-zinc-200';
	});
	const shown = (tab: Tab): boolean => view.value === 'workspace' && (tab.key === mainKey.value || tab.key === sideKey.value);
	const targetOf = (tab: Tab): { type: string; namespace?: string; name: string } => ({ type: tab.type, ...(tab.namespace ? { namespace: tab.namespace } : {}), name: tab.name ?? '' });

	// ---- split view: width of the right pane, dragged at the divider ----
	const panes = ref<HTMLElement | null>(null);
	const sideWidth = ref<number>(50);
	function startResize(event: PointerEvent): void {
		const box = panes.value?.getBoundingClientRect();
		if (!box) return;
		const handle = event.currentTarget as HTMLElement;
		handle.setPointerCapture(event.pointerId);
		const move = (e: PointerEvent): void => {
			sideWidth.value = Math.min(80, Math.max(20, ((box.right - e.clientX) / box.width) * 100));
		};
		const stop = (): void => {
			handle.removeEventListener('pointermove', move);
			handle.removeEventListener('pointerup', stop);
		};
		handle.addEventListener('pointermove', move);
		handle.addEventListener('pointerup', stop);
	}

	// Account data is only available while a vault is unlocked.
	watch(phase, next => {
		scaleDialog.value = null;
		drainDialog.value = null;
		forwardDialog.value = null;
		debugDialog.value = null;
		palette.close();
		if (next !== 'unlocked') return;
		void load()
			.then(() => Promise.all([loadTabs(id => !!clusterById(id)), loadViews()]))
			.then(() => {
				// The setup's last step can ask for the first cluster to be added or imported.
				const setupNext = takeSetupNext();
				if (setupNext === 'cluster') openClusterDialog();
				else if (setupNext === 'import') openImportDialog();
			});
	});
	onMounted(refresh);

	// Logs are reachable from everywhere: title bar button or ⇧⌘L (Ctrl+Shift+L elsewhere).
	const logs = useLogs();
	void logs.startLogs();
	const palette = usePalette();
	const copilot = useCopilot();
	/** Listened to while capturing, so an editor or a shell cannot keep these keys. */
	function onKeydown(event: KeyboardEvent): void {
		if (phase.value !== 'unlocked' || event.altKey) return;
		const key = event.key.toLowerCase();
		const inShell = (event.target as HTMLElement | null)?.closest?.('.xterm');
		// In a shell Ctrl+K and Ctrl+W belong to the shell; ⌘ never reaches it.
		if (!event.metaKey && (!event.ctrlKey || (inShell && !event.shiftKey))) return;
		if (key === 'l' && event.shiftKey) logs.openLogs();
		else if (key === 'f' && event.shiftKey) openSearch();
		else if (key === 'k' && !event.shiftKey) palette.toggle();
		else if (key === 'j' && !event.shiftKey) copilot.toggle();
		else if (key === 'w' && !event.shiftKey && activeKey.value && view.value === 'workspace') void closeTabs([activeKey.value]);
		else return;
		event.preventDefault();
		event.stopPropagation();
	}
	onMounted(() => window.addEventListener('keydown', onKeydown, true));
	onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown, true));
</script>

<template>
	<div class="flex h-full flex-col bg-zinc-100 font-sans text-[13px] text-zinc-900">
		<template v-if="phase === 'unlocked'">
			<TitleBar />
			<div class="flex min-h-0 flex-1">
				<ExplorerSidebar class="w-72 shrink-0" />
				<main class="mr-2 mb-2 flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border bg-white shadow-xs" :class="frameClass">
					<SettingsPage v-if="view === 'settings'" class="min-h-0 flex-1 overflow-auto" />
					<SearchPage v-else-if="view === 'search'" class="min-h-0 flex-1" />
					<CertificatesPage v-else-if="view === 'certificates'" class="min-h-0 flex-1" />
					<SavedViewPage v-else-if="view === 'saved' && currentView" :key="JSON.stringify(currentView)" :view="currentView" class="min-h-0 flex-1" />
					<!-- Hidden, not removed, behind the settings: shells and logs keep running. -->
					<div v-show="view === 'workspace'" class="flex min-h-0 flex-1 flex-col">
						<TabBar v-if="tabs.length" />
						<div ref="panes" class="flex min-h-0 flex-1">
							<div id="pane-main" class="relative flex min-w-0 flex-1 flex-col" :class="sideKey ? ['border-t-2', sideActive ? 'border-transparent' : 'border-zinc-800'] : ''" @pointerdown.capture="focusPane('main')">
								<div v-if="!mainKey" class="min-h-0 flex-1 overflow-auto">
									<ClusterPage v-if="selectedCluster" :key="selectedCluster.id" :cluster="selectedCluster" />
									<EmptyState v-else />
								</div>
							</div>
							<template v-if="sideKey">
								<div class="group relative w-px shrink-0 cursor-col-resize bg-zinc-200" role="separator" aria-orientation="vertical" :title="t('tabs.resize')" @pointerdown.prevent="startResize" @dblclick="sideWidth = 50">
									<span class="absolute inset-y-0 -left-1 w-2 group-hover:bg-zinc-300/60" />
								</div>
								<div
									id="pane-side"
									class="relative flex min-w-0 shrink-0 flex-col border-t-2"
									:class="sideActive ? 'border-zinc-800' : 'border-transparent'"
									:style="{ width: `${sideWidth}%` }"
									@pointerdown.capture="focusPane('side')"
								/>
							</template>
						</div>
						<!--
							Every opened tab stays mounted (hidden when not shown), so shells, logs and scroll position
							survive switching. Teleport only moves a tab's page between the panes, it is never rebuilt.
						-->
						<Teleport v-for="tab in tabs" :key="tab.key" defer :to="tab.key === sideKey ? '#pane-side' : '#pane-main'">
							<div v-if="visited.has(tab.key) && clusterById(tab.clusterId)" v-show="tab.key === mainKey || tab.key === sideKey" class="min-h-0 flex-1 overflow-hidden">
								<ResourcePage v-if="tab.kind === 'resource'" :tab-key="tab.key" :cluster="clusterById(tab.clusterId)!" :type="tab.type" :visible="shown(tab)" />
								<ObjectPanel v-else-if="tab.kind === 'object'" :cluster="clusterById(tab.clusterId)!" :target="targetOf(tab)" :visible="shown(tab)" :tab-key="tab.key" tab @close="closeTabs([tab.key])" />
								<LogsPage v-else-if="tab.kind === 'logs'" :cluster="clusterById(tab.clusterId)!" :target="targetOf(tab)" :more="tab.more" :container="tab.container" :visible="shown(tab)" />
								<ShellPage v-else :cluster="clusterById(tab.clusterId)!" :target="targetOf(tab)" :container="tab.container" :debug-image="tab.debugImage" :visible="shown(tab)" />
							</div>
						</Teleport>
					</div>
				</main>
				<CopilotPanel v-if="copilot.open.value" />
			</div>
			<ClusterDialog v-if="clusterDialog" :edit-id="clusterDialog.editId" @close="clusterDialog = null" />
			<ImportDialog v-if="importDialog" @close="importDialog = false" />
			<ApplyDialog v-if="applyDialog && clusterById(applyDialog.clusterId)" :cluster="clusterById(applyDialog.clusterId)!" @close="applyDialog = null" />
			<DrainDialog v-if="drainDialog" v-bind="drainDialog" @close="drainDialog = null" />
			<ViewDialog v-if="viewDialog" v-bind="viewDialog" @close="viewDialog = null" />
			<ScaleDialog v-if="scaleDialog" v-bind="scaleDialog" @close="scaleDialog = null" />
			<DebugDialog v-if="debugDialog" v-bind="debugDialog" @close="debugDialog = null" />
			<ForwardDialog v-if="forwardDialog" v-bind="forwardDialog" @close="forwardDialog = null" />
			<Transition name="palette">
				<CommandPalette v-if="palette.open.value" />
			</Transition>
			<UiContextMenu />
			<UiConfirmDialog />
		</template>
		<AuthScreen v-else-if="phase !== 'loading'" />
		<div v-else class="app-drag h-full" />
		<UiTooltip />
		<UiToast />
	</div>
</template>
