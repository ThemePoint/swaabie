import { BrowserWindow, dialog, ipcMain } from 'electron';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { VIEWS_MAX, type SavedView } from '../../shared/care';
import { savedViewSchema } from '../storage/schema';
import { CLOUD_PROVIDERS, IPC, type CloudProvider, type CloudProviderInfo, type Cluster, type ClusterInput, type ClusterMeta, type KubeconfigImport, type KubeconfigSource, type OpenTab, type UpdateClusterResult } from '../../shared/ipc';
import { awsProfiles, cloudProviders, discoverClusters } from './cloud';
import { defaultKubeconfigFiles, manualKubeconfig, readKubeconfig, type KubeContext } from '../k8s/kubeconfig';
import { disconnect } from '../k8s/sessions';
import { connectionLog } from '../logger';
import { getVaultData, onVaultLock, secretKeys, updateVaultData } from '../storage/vaultStore';

/** Kubeconfigs read but not imported yet. They hold credentials, so only main has them, and not for longer than needed. */
const sources = new Map<string, KubeContext[]>();
const MAX_SOURCES = 20;
const MAX_KUBECONFIG_BYTES = 8 * 1024 * 1024;
onVaultLock(() => sources.clear());

function remember(contexts: KubeContext[], file: string): KubeconfigSource {
	const id = randomUUID();
	sources.set(id, contexts);
	if (sources.size > MAX_SOURCES) sources.delete(sources.keys().next().value!);
	const existing = getVaultData().clusters;
	return {
		id,
		file,
		contexts: contexts.map(({ kubeconfig: _secret, load: _load, ...info }) => ({ ...info, known: existing.some(c => c.server === info.server && c.context === info.context) })),
	};
}

function readFile(file: string): KubeconfigSource {
	if (fs.statSync(file).size > MAX_KUBECONFIG_BYTES) throw new Error('This file is too large for a kubeconfig');
	return remember(readKubeconfig(fs.readFileSync(file, 'utf8'), path.dirname(file)), file);
}

const metaOf = (input: ClusterMeta): ClusterMeta => ({
	name: input.name,
	categoryId: input.categoryId ?? null,
	favorite: input.favorite === true,
	...(input.environment ? { environment: input.environment } : {}),
	...(input.readOnly ? { readOnly: true } : {}),
	...(input.namespace?.trim() ? { namespace: input.namespace.trim() } : {}),
});

export function registerClustersIpc(): void {
	ipcMain.handle(IPC.CLUSTERS_LIST, (): Cluster[] => getVaultData().clusters);

	ipcMain.handle(IPC.CLUSTER_CREATE, (_e, input: ClusterInput): Cluster => {
		if (!input?.access) throw new Error('The cluster needs a server');
		const { kubeconfig, server, auth } = manualKubeconfig(input.access);
		const cluster: Cluster = { ...metaOf(input), id: randomUUID(), server, auth };
		updateVaultData(d => {
			d.clusters.push(cluster);
			d.secrets[secretKeys.kubeconfig(cluster.id)] = kubeconfig;
		});
		connectionLog(cluster.id).info('Cluster added');
		return cluster;
	});

	ipcMain.handle(IPC.CLUSTER_UPDATE, async (_e, id: string, input: ClusterInput): Promise<UpdateClusterResult> => {
		const access = input.access ? manualKubeconfig(input.access) : null;
		const data = updateVaultData(d => {
			const i = d.clusters.findIndex(c => c.id === id);
			if (i < 0) throw new Error(`Unknown cluster: ${id}`);
			const { server, auth, authCommand, context } = d.clusters[i];
			d.clusters[i] = access ? { ...metaOf(input), id, server: access.server, auth: access.auth } : { ...metaOf(input), id, server, auth, ...(authCommand ? { authCommand } : {}), ...(context ? { context } : {}) };
			if (access) d.secrets[secretKeys.kubeconfig(id)] = access.kubeconfig;
		});
		if (access) {
			await disconnect(id);
			connectionLog(id).info('Access changed');
		}
		return { clusters: data.clusters, disconnected: !!access };
	});

	ipcMain.handle(IPC.CLUSTER_DELETE, async (_e, id: string): Promise<Cluster[]> => {
		await disconnect(id);
		// Its kubeconfig and tabs go with it (normalize in the vault store).
		return updateVaultData(d => void (d.clusters = d.clusters.filter(c => c.id !== id))).clusters;
	});

	// ---- kubeconfigs ----
	ipcMain.handle(IPC.KUBECONFIG_DETECT, (): KubeconfigSource[] =>
		defaultKubeconfigFiles().flatMap(file => {
			try {
				return [readFile(file)];
			} catch {
				// Unreadable or not a kubeconfig: nothing to offer.
				return [];
			}
		}),
	);

	ipcMain.handle(IPC.KUBECONFIG_PICK, async (e): Promise<KubeconfigSource | null> => {
		const start = path.join(os.homedir(), '.kube');
		const options: Electron.OpenDialogOptions = { properties: ['openFile', 'showHiddenFiles'], defaultPath: fs.existsSync(start) ? start : os.homedir() };
		const win = BrowserWindow.fromWebContents(e.sender);
		const { filePaths } = await (win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options));
		return filePaths[0] ? readFile(filePaths[0]) : null;
	});

	ipcMain.handle(IPC.KUBECONFIG_PARSE, (_e, content: unknown): KubeconfigSource => {
		if (typeof content !== 'string' || content.length > MAX_KUBECONFIG_BYTES) throw new Error('This is not a kubeconfig');
		return remember(readKubeconfig(content, null), '');
	});

	ipcMain.handle(IPC.KUBECONFIG_IMPORT, async (_e, request: KubeconfigImport): Promise<Cluster[]> => {
		const contexts = sources.get(request.sourceId);
		if (!contexts) throw new Error('The kubeconfig is no longer loaded. Please open it again.');
		const loaded = await Promise.all(
			request.items.map(async item => {
				const found = contexts.find(c => c.key === item.key);
				if (!found || found.problem) throw new Error(`The context ${found?.context ?? item.key} cannot be imported`);
				return { item, found: found.load ? await found.load() : found };
			}),
		);
		const added = loaded.map(({ item, found }): { cluster: Cluster; kubeconfig: string } => {
			const { server, auth, authCommand, context, namespace, kubeconfig } = found;
			// `default` is what kubectl falls back to; here it would only hide the other namespaces.
			const meta = metaOf({ name: item.name, categoryId: item.categoryId, favorite: false, environment: item.environment, namespace: namespace === 'default' ? undefined : namespace });
			return { cluster: { ...meta, id: randomUUID(), server, auth, context, ...(authCommand ? { authCommand } : {}) }, kubeconfig };
		});
		const data = updateVaultData(d => {
			for (const { cluster, kubeconfig } of added) {
				d.clusters.push(cluster);
				d.secrets[secretKeys.kubeconfig(cluster.id)] = kubeconfig;
			}
		});
		for (const { cluster } of added) connectionLog(cluster.id).info(`Imported from context ${cluster.context}`);
		return data.clusters;
	});

	// ---- clusters of a cloud account ----
	ipcMain.handle(IPC.CLOUD_PROVIDERS, (): CloudProviderInfo[] => cloudProviders());
	ipcMain.handle(IPC.CLOUD_AWS_PROFILES, (): Promise<string[]> => awsProfiles());
	ipcMain.handle(IPC.CLOUD_DISCOVER, async (_e, provider: CloudProvider, profile?: string): Promise<KubeconfigSource> => {
		if (!CLOUD_PROVIDERS.includes(provider)) throw new Error('Unknown cloud provider');
		const { contexts, ...rest } = await discoverClusters(provider, profile);
		return { ...remember(contexts, ''), cloud: { provider, ...rest } };
	});

	// ---- open tabs ----
	ipcMain.handle(IPC.VIEWS_GET, (): SavedView[] => getVaultData().views);
	ipcMain.handle(IPC.VIEWS_SAVE, (_e, views: SavedView[]): SavedView[] => updateVaultData(d => void (d.views = z.array(savedViewSchema).max(VIEWS_MAX).parse(views))).views);
	ipcMain.handle(IPC.TABS_GET, (): OpenTab[] => getVaultData().openTabs);
	ipcMain.handle(IPC.TABS_SAVE, (_e, tabs: OpenTab[]): void => void updateVaultData(d => void (d.openTabs = tabs.slice(0, 100))));
}
