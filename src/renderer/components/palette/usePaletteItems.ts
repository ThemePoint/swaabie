import { computed, markRaw, type Component, type ComputedRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { BadgeCheck, Cable, FileUp, Import, Search, Logs, Moon, Plug, Plus, Settings, Sparkle, Sun, Unplug } from 'lucide-vue-next';
import type { Cluster } from '../../../shared/ipc';
import { useClusters } from '../../composables/useClusters';
import { useForwardProfiles } from '../../composables/useForwardProfiles';
import { useCopilot } from '../../composables/useCopilot';
import { useLogs } from '../../composables/useLogs';
import { openResource } from '../../composables/useResourceActions';
import { useTabs } from '../../composables/useTabs';
import { isDark, setTheme } from '../../composables/useTheme';
import { currentViewId, savedViews } from '../../composables/useViews';
import { useView, type SettingsSection } from '../../composables/useView';
import { groupTypes, iconOf, labelOf } from '../../resourceInfo';
import { shortcut } from '../../keys';
import { haystack, type Haystack } from './fuzzy';

export type PaletteGroup = 'clusters' | 'resources' | 'settings' | 'actions';

export interface PaletteItem {
	/** Stable across restarts, for the recent list: `c:<id>`, `r:<cluster>|<type>`, `a:<action>`, … */
	id: string;
	group: PaletteGroup;
	label: string;
	/** Muted text after the label: the cluster, its server. */
	detail?: string;
	icon?: Component;
	cluster?: Cluster;
	environment?: string;
	/** Opens as a tab, so ⌘↵ can put it in the right pane. */
	side?: boolean;
	/** Search: the label counts fully, the context (detail, keywords) half. */
	hay: Haystack;
	context: Haystack | null;
	/** A small boost, e.g. for live clusters. */
	boost?: number;
	run: (side: boolean) => void | Promise<void>;
}

const SETTINGS: SettingsSection[] = ['general', 'categories', 'environments', 'accounts', 'copilot', 'logs'];

/** Everything the command palette can find. */
export function usePaletteItems(): Record<PaletteGroup, ComputedRef<PaletteItem[]>> {
	const { t } = useI18n();
	const { clusters, sessions, statusOf, connect, disconnect, connectIfNeeded, selectCluster, selectedClusterId, setExpanded, categoryById } = useClusters();
	const { openToSide, activeKey } = useTabs();
	const { openSettings, openClusterDialog, openImportDialog, openApplyDialog, openSearch, view } = useView();
	const { openLogs } = useLogs();
	const copilot = useCopilot();
	const forwardProfiles = useForwardProfiles();

	const item = (x: Omit<PaletteItem, 'hay' | 'context'> & { keywords?: string }): PaletteItem => markRaw({ ...x, hay: haystack(x.label), context: x.detail || x.keywords ? haystack([x.detail, x.keywords].filter(Boolean).join(' ')) : null });

	return {
		clusters: computed(() =>
			clusters.value.map(c =>
				item({
					id: `c:${c.id}`,
					group: 'clusters',
					label: c.name,
					detail: c.server.replace(/^https?:\/\//, ''),
					keywords: [c.context, categoryById(c.categoryId)?.name].filter(Boolean).join(' '),
					cluster: c,
					environment: c.environment,
					boost: statusOf(c.id) === 'connected' ? 40 : c.favorite ? 20 : 0,
					run: () => {
						selectCluster(c.id);
						setExpanded(c.id, true);
						connectIfNeeded(c.id);
					},
				}),
			),
		),
		resources: computed(() =>
			clusters.value.flatMap(c =>
				groupTypes(sessions.get(c.id)?.types ?? [])
					.flatMap(g => [...g.types, ...(g.folders ?? []).flatMap(f => f.types)])
					.map(type =>
						item({
							id: `r:${c.id}|${type.key}`,
							group: 'resources',
							label: labelOf(type),
							detail: type.custom ? `${c.name} · ${type.group}` : c.name,
							keywords: type.kind,
							icon: iconOf(type.key),
							side: true,
							boost: selectedClusterId.value === c.id ? 30 : 0,
							run: side => {
								openResource(c, type.key);
								connectIfNeeded(c.id);
								if (side && activeKey.value) openToSide(activeKey.value);
							},
						}),
					),
			),
		),
		settings: computed(() => SETTINGS.map(s => item({ id: `s:${s}`, group: 'settings', label: t(`settings.sections.${s}`), detail: t('settings.title'), icon: Settings, run: () => openSettings(s) }))),
		actions: computed(() => [
			...clusters.value.flatMap(c => {
				const live = statusOf(c.id) === 'connected';
				return [
					item({
						id: `a:connect:${c.id}`,
						group: 'actions',
						label: t(live ? 'palette.actions.disconnect' : 'palette.actions.connect', { name: c.name }),
						icon: live ? Unplug : Plug,
						run: async () => void (await (live ? disconnect(c.id) : connect(c.id))),
					}),
					...(live && !c.readOnly ? [item({ id: `a:apply:${c.id}`, group: 'actions', label: t('palette.actions.apply', { name: c.name }), icon: FileUp, run: () => openApplyDialog(c.id) })] : []),
				];
			}),
			...forwardProfiles.profiles.value.flatMap(p => {
				const running = forwardProfiles.runningOf(p);
				const detail = forwardProfiles.clusterNamesOf(p);
				return [
					...(running < p.forwards.length ? [item({ id: `a:forwards-start:${p.id}`, group: 'actions', label: t('forwardProfiles.paletteStart', { name: p.name }), detail, icon: Cable, run: () => forwardProfiles.start(p) })] : []),
					...(running ? [item({ id: `a:forwards-stop:${p.id}`, group: 'actions', label: t('forwardProfiles.paletteStop', { name: p.name }), detail, icon: Cable, run: () => forwardProfiles.stop(p) })] : []),
				];
			}),
			item({ id: 'a:search', group: 'actions', label: t('search.inAll'), detail: shortcut('Shift-Mod-f'), icon: Search, run: () => openSearch() }),
			item({ id: 'a:certificates', group: 'actions', label: t('certificates.title'), detail: t('views.title'), keywords: 'tls ssl', icon: BadgeCheck, run: () => void (view.value = 'certificates') }),
			...savedViews.value.map(v =>
				item({
					id: `a:view:${v.id}`,
					group: 'actions',
					label: v.name,
					detail: t('views.title'),
					icon: iconOf(v.type),
					run: () => {
						currentViewId.value = v.id;
						view.value = 'saved';
					},
				}),
			),
			item({ id: 'a:import', group: 'actions', label: t('explorer.importClusters'), icon: Import, run: () => openImportDialog() }),
			item({ id: 'a:new', group: 'actions', label: t('explorer.newCluster'), icon: Plus, run: () => openClusterDialog() }),
			item({ id: 'a:copilot', group: 'actions', label: t(copilot.open.value ? 'palette.actions.closeCopilot' : 'palette.actions.openCopilot'), keywords: 'ai ki', icon: Sparkle, run: () => copilot.toggle() }),
			item({
				id: 'a:theme',
				group: 'actions',
				label: t(isDark.value ? 'palette.actions.light' : 'palette.actions.dark'),
				icon: isDark.value ? Sun : Moon,
				run: () => void setTheme(isDark.value ? 'light' : 'dark'),
			}),
			item({ id: 'a:logs', group: 'actions', label: t('logs.show'), icon: Logs, run: () => openLogs() }),
		]),
	};
}
