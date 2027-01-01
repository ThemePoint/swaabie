import { ref } from 'vue';

export type View = 'workspace' | 'settings' | 'search' | 'saved' | 'certificates';
export type SettingsSection = 'general' | 'categories' | 'environments' | 'accounts' | 'copilot' | 'logs';
/** Sections of a cluster's page. */
export const CLUSTER_SECTIONS = ['overview', 'findings', 'observability', 'capacity', 'map', 'forwards', 'access', 'upgrade', 'cleanup', 'logs'] as const;
export type ClusterSection = (typeof CLUSTER_SECTIONS)[number];

// Which page the main panel shows. Small enough that a router would be overkill.
const view = ref<View>('workspace');
const settingsSection = ref<SettingsSection>('general');
/** Kept when switching clusters, so comparing two clusters is one click each. */
const clusterSection = ref<ClusterSection>('overview');
/** Open cluster dialog: `editId` null = new cluster. */
const clusterDialog = ref<{ editId: string | null } | null>(null);
const importDialog = ref<boolean>(false);
/** The cluster YAML is applied to. */
const applyDialog = ref<{ clusterId: string } | null>(null);

export function useView() {
	return {
		view,
		settingsSection,
		clusterSection,
		clusterDialog,
		importDialog,
		applyDialog,
		openImportDialog: (): void => void (importDialog.value = true),
		openApplyDialog: (clusterId: string): void => void (applyDialog.value = { clusterId }),
		/** Without an id: new cluster; with one: edit that cluster. */
		openClusterDialog: (editId: string | null = null): void => void (clusterDialog.value = { editId }),
		openSettings: (section: SettingsSection = settingsSection.value): void => {
			settingsSection.value = section;
			view.value = 'settings';
		},
		openSearch: (): void => void (view.value = 'search'),
		closeSettings: (): void => void (view.value = 'workspace'),
		closeDialogs: (): void => {
			clusterDialog.value = null;
			importDialog.value = false;
			applyDialog.value = null;
		},
	};
}
