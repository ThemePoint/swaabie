import { h } from 'vue';
import { useI18n } from 'vue-i18n';
import { FileUp, FolderInput, Layers, Logs, Pencil, Plug, Star, Trash2, Unplug } from 'lucide-vue-next';
import type { CategoryColor, Cluster } from '../../../shared/ipc';
import CategoryDot from '../ui/CategoryDot.vue';
import { useClusters } from '../../composables/useClusters';
import { useConfirm } from '../../composables/useConfirm';
import { useContextMenu } from '../../composables/useContextMenu';
import { environmentName, environments } from '../../composables/useEnvironments';
import { useLogs } from '../../composables/useLogs';
import { useView } from '../../composables/useView';
import { cleanError } from '../../errors';
import { showToast } from '../../composables/useToast';

/** The context menu of a cluster. */
export function useClusterMenu(): { openMenu: (event: MouseEvent, cluster: Cluster) => Promise<void>; deleteCluster: (cluster: Cluster) => Promise<void> } {
	const { t } = useI18n();
	const { categories, statusOf, connect, disconnect, patchCluster, removeCluster } = useClusters();
	const { showContextMenu } = useContextMenu();
	const { confirm } = useConfirm();
	const { openClusterDialog, openApplyDialog } = useView();
	const { showClusterLogs } = useLogs();
	const dot = (color?: CategoryColor) => () => h(CategoryDot, { color });

	async function deleteCluster(cluster: Cluster): Promise<void> {
		const ok = await confirm({
			title: t('clusterMenu.deleteTitle', { name: cluster.name }),
			message: t('clusterMenu.deleteMessage'),
			detail: cluster.server,
			confirmLabel: t('clusterMenu.deleteConfirm'),
			cancelLabel: t('common.cancel'),
			destructive: true,
		});
		if (!ok) return;
		try {
			await removeCluster(cluster.id);
		} catch (err) {
			showToast(cleanError(err), 'error', 5000);
		}
	}

	async function openMenu(event: MouseEvent, cluster: Cluster): Promise<void> {
		const { id } = cluster;
		const live = statusOf(id) === 'connected' || statusOf(id) === 'connecting';
		const choice = await showContextMenu(event, [
			live ? { id: 'disconnect', label: t('overview.disconnect'), icon: Unplug } : { id: 'connect', label: t('overview.connect'), icon: Plug },
			...(statusOf(id) === 'connected' && !cluster.readOnly ? [{ id: 'apply', label: t('apply.open'), icon: FileUp }] : []),
			{ type: 'separator' },
			{ id: 'edit', label: t('clusterMenu.edit'), icon: Pencil },
			{ id: 'favorite', label: t(cluster.favorite ? 'clusterMenu.unfavorite' : 'clusterMenu.favorite'), icon: Star },
			{
				id: 'category',
				label: t('explorer.category'),
				icon: FolderInput,
				children: [
					...categories.value.map(c => ({ id: `category:${c.id}`, label: c.name, icon: dot(c.color), checked: cluster.categoryId === c.id })),
					{ id: 'category:', label: t('explorer.uncategorized'), icon: dot(), checked: !cluster.categoryId },
				],
			},
			{
				id: 'environment',
				label: t('explorer.environment'),
				icon: Layers,
				children: [
					...environments.value.map(e => ({ id: `environment:${e.id}`, label: environmentName(e), icon: dot(e.color), checked: cluster.environment === e.id })),
					{ id: 'environment:', label: t('environment.none'), checked: !cluster.environment },
				],
			},
			{ id: 'logs', label: t('logs.show'), icon: Logs },
			{ type: 'separator' },
			{ id: 'delete', label: t('clusterMenu.delete'), icon: Trash2, danger: true },
		]);
		if (!choice) return;
		if (choice === 'connect') void connect(id);
		else if (choice === 'disconnect') void disconnect(id);
		else if (choice === 'apply') openApplyDialog(id);
		else if (choice === 'edit') openClusterDialog(id);
		else if (choice === 'favorite') void patchCluster(id, { favorite: !cluster.favorite });
		else if (choice === 'logs') showClusterLogs(id);
		else if (choice === 'delete') void deleteCluster(cluster);
		else if (choice.startsWith('category:')) void patchCluster(id, { categoryId: choice.slice(9) || null });
		else if (choice.startsWith('environment:')) void patchCluster(id, { environment: choice.slice(12) || undefined });
	}
	return { openMenu, deleteCluster };
}
