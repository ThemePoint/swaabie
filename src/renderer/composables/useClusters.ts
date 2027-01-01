import { computed, reactive, ref, watch } from 'vue';
import type { Category, CategoryInput, Cluster, ClusterInput, ClusterMeta, ConnectionStatus } from '../../shared/ipc';
import type { ConnectResult, PortForwardInfo, ResourceType } from '../../shared/k8s';
import { cleanError } from '../errors';
import { loadEnvironments, resetEnvironments, environments } from './useEnvironments';
import { resetExplorer } from './useExplorer';
import { forgetAccess } from './useAccess';
import { resetFindings } from './useFindings';
import { resetSearch } from './useSearch';
import { resetViews } from './useViews';
import { showToast } from './useToast';
import { useTabs } from './useTabs';
import { useView } from './useView';

export type CategoryFilter = 'all' | 'favorites' | string;

/** What the window knows about a cluster's connection. Types and namespaces stay after disconnecting, so the tree keeps its shape. */
export interface ClusterSession {
	status: ConnectionStatus;
	error: string | null;
	version: string | null;
	distribution: string | null;
	latencyMs: number | null;
	types: ResourceType[];
	namespaces: string[];
}

const categories = ref<Category[]>([]);
const clusters = ref<Cluster[]>([]);
const sessions = reactive(new Map<string, ClusterSession>());
const forwards = ref<PortForwardInfo[]>([]);
/** The namespace each cluster's lists show; empty: all. */
const namespace = reactive(new Map<string, string>());
const expanded = ref<Set<string>>(new Set());

const search = ref<string>('');
const activeCategory = ref<CategoryFilter>('all');
const activeEnvironment = ref<string | null>(null);
const onlyConnected = ref<boolean>(false);

const { selectedClusterId, showCluster, close, tabs } = useTabs();
const selectedCluster = computed<Cluster | null>(() => clusters.value.find(c => c.id === selectedClusterId.value) ?? null);

const statusOf = (id: string): ConnectionStatus => sessions.get(id)?.status ?? 'disconnected';
const connectedCount = computed(() => clusters.value.filter(c => statusOf(c.id) === 'connected').length);
const categoryById = (id: string | null): Category | undefined => categories.value.find(c => c.id === id);
const clusterById = (id: string): Cluster | undefined => clusters.value.find(c => c.id === id);

const matches = (c: Cluster): boolean => {
	const query = search.value.trim().toLowerCase();
	if (query && ![c.name, c.server, c.context, categoryById(c.categoryId)?.name].some(x => x?.toLowerCase().includes(query))) return false;
	if (onlyConnected.value && statusOf(c.id) !== 'connected') return false;
	if (activeEnvironment.value && c.environment !== activeEnvironment.value) return false;
	if (activeCategory.value === 'favorites') return c.favorite;
	return activeCategory.value === 'all' || c.categoryId === activeCategory.value;
};
const visibleClusters = computed(() => clusters.value.filter(matches));
/** By category in the categories' order, those without one last. */
const groupedClusters = computed(() => [...categories.value, null].map(category => ({ category, clusters: visibleClusters.value.filter(c => (categoryById(c.categoryId)?.id ?? null) === (category?.id ?? null)) })).filter(g => g.clusters.length));

const emptySession = (): ClusterSession => ({ status: 'disconnected', error: null, version: null, distribution: null, latencyMs: null, types: [], namespaces: [] });
function sessionOf(id: string): ClusterSession {
	if (!sessions.has(id)) sessions.set(id, emptySession());
	return sessions.get(id)!;
}

const markConnected = (id: string, { version, distribution, latencyMs, types, namespaces }: ConnectResult): void => void Object.assign(sessionOf(id), { status: 'connected', error: null, version, distribution, latencyMs, types, namespaces });

/** Tells a newer attempt from an older one that comes back late. */
const attempts = new Map<string, number>();

async function connect(id: string): Promise<boolean> {
	const session = sessionOf(id);
	const attempt = (attempts.get(id) ?? 0) + 1;
	attempts.set(id, attempt);
	session.status = 'connecting';
	session.error = null;
	try {
		const result = await window.api.k8s.connect(id);
		if (attempts.get(id) !== attempt) return false;
		markConnected(id, result);
		return true;
	} catch (err) {
		if (attempts.get(id) === attempt) Object.assign(session, { status: 'error', error: cleanError(err) });
		return false;
	}
}

async function disconnect(id: string): Promise<void> {
	attempts.set(id, (attempts.get(id) ?? 0) + 1);
	const session = sessionOf(id);
	session.status = 'disconnected';
	session.error = null;
	forgetAccess(id);
	await window.api.k8s.disconnect(id).catch(() => undefined);
}

const connectIfNeeded = (id: string): void => {
	if (statusOf(id) === 'disconnected') void connect(id);
};

async function refreshNamespaces(id: string): Promise<void> {
	if (statusOf(id) !== 'connected') return;
	try {
		sessionOf(id).namespaces = await window.api.k8s.namespaces(id);
	} catch {
		// The old list stays; the page itself shows what is wrong.
	}
}

// ---- namespace, remembered per cluster ----
const namespaceKey = (id: string): string => `swaabie.namespace.${id}`;
const namespaceOf = (id: string): string => namespace.get(id) ?? localStorage.getItem(namespaceKey(id)) ?? clusterById(id)?.namespace ?? '';
function setNamespace(id: string, value: string): void {
	namespace.set(id, value);
	localStorage.setItem(namespaceKey(id), value);
}

// ---- the tree's open rows, kept across restarts ----
const EXPANDED_KEY = 'swaabie.explorer.expanded';
try {
	const saved = JSON.parse(localStorage.getItem(EXPANDED_KEY) ?? '[]') as unknown;
	if (Array.isArray(saved)) expanded.value = new Set(saved.filter((x): x is string => typeof x === 'string'));
} catch {
	// Damaged: starts folded.
}
watch(expanded, value => localStorage.setItem(EXPANDED_KEY, JSON.stringify([...value])));
const isExpanded = (key: string): boolean => expanded.value.has(key);
function setExpanded(key: string, open: boolean): void {
	const next = new Set(expanded.value);
	if (open) next.add(key);
	else next.delete(key);
	expanded.value = next;
}

// ---- changes ----

const metaOf = ({ name, categoryId, favorite, environment, readOnly, namespace: ns }: Cluster): ClusterMeta => ({ name, categoryId, favorite, environment, readOnly, namespace: ns });

async function createCluster(input: ClusterInput): Promise<Cluster> {
	const cluster = await window.api.clusters.create(input);
	clusters.value = await window.api.clusters.list();
	return cluster;
}

async function updateCluster(id: string, input: ClusterInput): Promise<void> {
	const before = clusterById(id)?.namespace;
	const result = await window.api.clusters.update(id, input);
	clusters.value = result.clusters;
	if ((input.namespace ?? '') !== (before ?? '')) setNamespace(id, input.namespace ?? '');
	if (result.disconnected) {
		attempts.set(id, (attempts.get(id) ?? 0) + 1);
		sessions.set(id, emptySession());
	}
}

/** Changes only what the explorer shows (category, favourite, …). */
async function patchCluster(id: string, patch: Partial<ClusterMeta>): Promise<void> {
	const cluster = clusterById(id);
	if (!cluster) return;
	try {
		await updateCluster(id, { ...metaOf(cluster), ...patch });
	} catch (err) {
		showToast(cleanError(err), 'error', 5000);
	}
}

async function removeCluster(id: string): Promise<void> {
	clusters.value = await window.api.clusters.remove(id);
	attempts.delete(id);
	sessions.delete(id);
	namespace.delete(id);
	localStorage.removeItem(namespaceKey(id));
	expanded.value = new Set([...expanded.value].filter(k => !k.startsWith(`${id}/`) && k !== id));
	close(tabs.value.filter(t => t.clusterId === id).map(t => t.key));
	if (selectedClusterId.value === id) showCluster(null);
}

/** Takes main's list; a failed save is shown instead of silently leaving the old values. */
async function applyCategories(next: Promise<Category[]>): Promise<void> {
	try {
		categories.value = await next;
	} catch (err) {
		showToast(cleanError(err), 'error', 5000);
	}
}

/** Everything from the vault, after unlocking or reloading the window. Connections outlive a reload, and are known before the tabs that need them show. */
async function load(): Promise<void> {
	for (const [id, result] of Object.entries(await window.api.k8s.connected())) markConnected(id, result);
	[categories.value, clusters.value, forwards.value] = await Promise.all([window.api.categories.list(), window.api.clusters.list(), window.api.k8s.forwards(), loadEnvironments()]);
}
window.api.k8s.onForwards(list => (forwards.value = list));

function reset(): void {
	for (const id of sessions.keys()) attempts.set(id, (attempts.get(id) ?? 0) + 1);
	categories.value = [];
	clusters.value = [];
	sessions.clear();
	forwards.value = [];
	namespace.clear();
	search.value = '';
	activeCategory.value = 'all';
	activeEnvironment.value = null;
	onlyConnected.value = false;
	resetEnvironments();
	resetFindings();
	resetSearch();
	resetViews();
	forgetAccess();
	resetExplorer();
	useView().closeDialogs();
}

export function useClusters() {
	return {
		categories,
		clusters,
		sessions,
		forwards,
		search,
		activeCategory,
		activeEnvironment,
		onlyConnected,
		selectedClusterId,
		selectedCluster,
		connectedCount,
		visibleClusters,
		groupedClusters,
		statusOf,
		clusterById,
		categoryById,
		selectCluster: showCluster,
		connect,
		connectIfNeeded,
		disconnect,
		refreshNamespaces,
		namespaceOf,
		setNamespace,
		isExpanded,
		setExpanded,
		countIn: (filter: CategoryFilter): number => clusters.value.filter(c => (filter === 'all' ? true : filter === 'favorites' ? c.favorite : c.categoryId === filter)).length,
		countInEnvironment: (id: string): number => clusters.value.filter(c => c.environment === id).length,
		load,
		reset,
		createCluster,
		updateCluster,
		patchCluster,
		removeCluster,
		setClusters: (list: Cluster[]): void => void (clusters.value = list),
		createCategory: (input: CategoryInput): Promise<void> => applyCategories(window.api.categories.create(input)),
		updateCategory: (id: string, patch: Partial<CategoryInput>): Promise<void> => applyCategories(window.api.categories.update(id, patch)),
		reorderCategories: (ids: string[]): Promise<void> => applyCategories(window.api.categories.reorder([...ids])),
		removeCategory: async (id: string): Promise<void> => {
			await applyCategories(window.api.categories.remove(id));
			clusters.value = await window.api.clusters.list();
			if (activeCategory.value === id) activeCategory.value = 'all';
		},
		removeEnvironment: async (id: string): Promise<void> => {
			try {
				environments.value = await window.api.environments.remove(id);
				clusters.value = await window.api.clusters.list();
				if (activeEnvironment.value === id) activeEnvironment.value = null;
			} catch (err) {
				showToast(cleanError(err), 'error', 5000);
			}
		},
	};
}
