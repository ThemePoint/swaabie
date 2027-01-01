import { computed, ref, watch } from 'vue';
import type { OpenTab } from '../../shared/ipc';
import { useView } from './useView';

/** A tab of the workspace. `key` identifies it: opening the same thing again shows the tab that is there. */
export interface Tab extends OpenTab {
	key: string;
}

const tabs = ref<Tab[]>([]);
/** The cluster the workspace is about; its page shows while no tab is open in the main pane. */
const selectedClusterId = ref<string | null>(null);
const mainKey = ref<string | null>(null);
/** Set: the workspace is split, with this tab on the right. */
const sideKey = ref<string | null>(null);
const sideActive = ref<boolean>(false);
/** Tabs shown at least once; only those are mounted. */
const visited = ref<Set<string>>(new Set());

const activeKey = computed<string | null>(() => (sideKey.value && sideActive.value ? sideKey.value : mainKey.value));
const activeTab = computed<Tab | null>(() => tabs.value.find(t => t.key === activeKey.value) ?? null);

export const keyOf = (t: OpenTab): string => [t.kind, t.clusterId, t.type, t.namespace, t.name, t.container, t.id, t.more?.map(x => `${x.namespace ?? ''}/${x.name}`).join()].map(x => x ?? '').join('|');

watch([mainKey, sideKey], keys => {
	for (const key of keys) if (key) visited.value.add(key);
});

let loaded = false;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
watch(
	tabs,
	value => {
		if (!loaded) return;
		clearTimeout(saveTimer);
		// Shells end with the app, so they are not brought back.
		const keep = value.filter(t => t.kind !== 'shell').map(({ key: _key, more, ...tab }): OpenTab => ({ ...tab, ...(more ? { more: more.map(x => ({ ...x })) } : {}) }));
		saveTimer = setTimeout(() => void window.api.tabs.save(keep).catch(() => undefined), 400);
	},
	{ deep: true },
);

// ---- what was on screen, for a reload of the window only: session storage does not outlive the app ----
const SHOWN_KEY = 'swaabie.shown';
interface Shown {
	main: string | null;
	side: string | null;
	sideActive: boolean;
	cluster: string | null;
}
const before = sessionStorage.getItem(SHOWN_KEY);
watch([mainKey, sideKey, sideActive, selectedClusterId], ([main, side, active, cluster]) => {
	if (loaded) sessionStorage.setItem(SHOWN_KEY, JSON.stringify({ main, side, sideActive: active, cluster } satisfies Shown));
});
function showAgain(known: (clusterId: string) => boolean): void {
	// Locking clears the key, so after unlocking the workspace starts empty as usual.
	if (!before || sessionStorage.getItem(SHOWN_KEY) !== before) return;
	const shown = JSON.parse(before) as Shown;
	const open = (key: string | null): string | null => (key && tabs.value.some(t => t.key === key) ? key : null);
	mainKey.value = open(shown.main);
	sideKey.value = mainKey.value ? open(shown.side) : null;
	sideActive.value = !!sideKey.value && shown.sideActive;
	selectedClusterId.value = shown.cluster && known(shown.cluster) ? shown.cluster : null;
}

/** Opens a tab, or shows it when it is open already, in the pane in use. */
function activate(tab: OpenTab): void {
	const key = keyOf(tab);
	if (!tabs.value.some(t => t.key === key)) {
		const at = tabs.value.findIndex(t => t.key === activeKey.value);
		tabs.value.splice(at < 0 ? tabs.value.length : at + 1, 0, { ...tab, key });
	}
	if (key === sideKey.value) sideActive.value = true;
	else if (sideKey.value && sideActive.value && key !== mainKey.value) sideKey.value = key;
	else {
		mainKey.value = key;
		sideActive.value = false;
	}
	selectedClusterId.value = tab.clusterId;
	useView().closeSettings();
}

/** Puts a tab into the right pane (splitting the workspace). */
function openToSide(key: string): void {
	const tab = tabs.value.find(t => t.key === key);
	if (!tab) return;
	if (mainKey.value === key) mainKey.value = tabs.value.find(t => t.key !== key && t.key !== sideKey.value)?.key ?? null;
	sideKey.value = key;
	sideActive.value = true;
	selectedClusterId.value = tab.clusterId;
}

function closeSide(): void {
	sideKey.value = null;
	sideActive.value = false;
}

function swapSides(): void {
	if (!sideKey.value || !mainKey.value) return;
	[mainKey.value, sideKey.value] = [sideKey.value, mainKey.value];
}

function close(keys: string[]): void {
	const gone = new Set(keys);
	const before = tabs.value;
	const next = before.filter(t => !gone.has(t.key));
	/** The tab that takes the place of a closed one: its right neighbour, else its left. */
	const neighbour = (key: string, taken: string | null): string | null => {
		const i = before.findIndex(t => t.key === key);
		const free = (t: Tab): boolean => !gone.has(t.key) && t.key !== taken;
		return (before.slice(i + 1).find(free) ?? before.slice(0, i).reverse().find(free))?.key ?? null;
	};
	if (sideKey.value && gone.has(sideKey.value)) closeSide();
	if (mainKey.value && gone.has(mainKey.value)) mainKey.value = neighbour(mainKey.value, sideKey.value);
	tabs.value = next;
	visited.value = new Set([...visited.value].filter(k => !gone.has(k)));
	if (!mainKey.value && sideKey.value) {
		mainKey.value = sideKey.value;
		closeSide();
	}
	if (activeTab.value) selectedClusterId.value = activeTab.value.clusterId;
}

/** Shows a cluster's own page. */
function showCluster(id: string | null): void {
	selectedClusterId.value = id;
	mainKey.value = null;
	closeSide();
	useView().closeSettings();
}

async function load(known: (clusterId: string) => boolean): Promise<void> {
	tabs.value = (await window.api.tabs.get()).filter(t => known(t.clusterId)).map(t => ({ ...t, key: keyOf(t) }));
	showAgain(known);
	loaded = true;
}

function reset(): void {
	// What is still waiting to be saved belongs to a locked account now.
	clearTimeout(saveTimer);
	if (loaded) sessionStorage.removeItem(SHOWN_KEY);
	loaded = false;
	tabs.value = [];
	visited.value = new Set();
	selectedClusterId.value = null;
	mainKey.value = null;
	closeSide();
}

export function useTabs() {
	return {
		tabs,
		mainKey,
		sideKey,
		sideActive,
		activeKey,
		activeTab,
		visited,
		selectedClusterId,
		activate,
		openToSide,
		closeSide,
		swapSides,
		close,
		showCluster,
		load,
		reset,
		focusPane: (pane: 'main' | 'side'): void => {
			if (!sideKey.value) return;
			sideActive.value = pane === 'side';
			if (activeTab.value) selectedClusterId.value = activeTab.value.clusterId;
		},
	};
}
