import { ref, type Component } from 'vue';
import { AlignLeft, Bug, CalendarCheck, Copy, FileDown, FolderOpen, LogOut, FileCode, PanelRight, Play, Plug, RefreshCw, RotateCw, Scaling, ShieldBan, ShieldCheck, SquareTerminal, Pause, Trash2 } from 'lucide-vue-next';
import type { Cluster } from '../../shared/ipc';
import type { Facets } from '../../shared/care';
import { SYNCED } from '../../shared/gitops';
import { HELM_RELEASES } from '../../shared/insights';
import { includes, POD_OWNERS, RESTARTABLE, SCALABLE, type ObjectRef, type ResourceAction } from '../../shared/k8s';
import { SCALED_JOB, SCALED_OBJECT } from '../../shared/keda';
import i18n from '../i18n';
import { cleanError } from '../errors';
import { guardOf, may } from './useAccess';
import { copyToClipboard } from './useClipboard';
import { useConfirm } from './useConfirm';
import type { ContextMenuItem } from './useContextMenu';
import { isProtected } from './useEnvironments';
import { useTabs } from './useTabs';
import { showToast } from './useToast';

/** Open dialogs about one object, rendered in App.vue. */
export const scaleDialog = ref<{ cluster: Cluster; targets: ObjectRef[] } | null>(null);
export const drainDialog = ref<{ cluster: Cluster; targets: ObjectRef[] } | null>(null);
export const debugDialog = ref<{ cluster: Cluster; target: ObjectRef; container?: string } | null>(null);
export const forwardDialog = ref<{ cluster: Cluster; target: ObjectRef; port?: number } | null>(null);

const t = (key: string, params: Record<string, unknown> = {}): string => i18n.global.t(key, params);
const { activate, openToSide, activeKey } = useTabs();
const { confirm } = useConfirm();

/** Counts up with every change made from here, so open lists and panels read again at once. */
export const changes = ref<number>(0);

const hasPods = (type: string): boolean => type === 'pods' || includes(POD_OWNERS, type);

/** A row that a list should show in its panel as soon as it has it. */
export const wantedRow = ref<{ clusterId: string; target: ObjectRef } | null>(null);

export function openObject(cluster: Cluster, target: ObjectRef, side: boolean = false): void {
	// A release is no object; it lives in its list.
	if (target.type === HELM_RELEASES) {
		wantedRow.value = { clusterId: cluster.id, target };
		return openResource(cluster, HELM_RELEASES);
	}
	activate({ kind: 'object', clusterId: cluster.id, type: target.type, namespace: target.namespace, name: target.name });
	if (side && activeKey.value) openToSide(activeKey.value);
}
/** A part of an object its panel should turn to. */
export const wantedSection = ref<{ clusterId: string; target: ObjectRef; section: 'files'; container?: string } | null>(null);
/** `here`: a panel of the pod is open already and only has to turn. */
export function openFiles(cluster: Cluster, target: ObjectRef, container?: string, here: boolean = false): void {
	const wanted = { clusterId: cluster.id, target, section: 'files' as const, container };
	wantedSection.value = wanted;
	if (!here) openObject(cluster, target);
	setTimeout(() => wantedSection.value?.target === target && (wantedSection.value = null), 1000);
}
/** What a list should be narrowed down to as soon as it shows. */
export const wantedFilter = ref<{ clusterId: string; type: string; facets: Facets } | null>(null);
export function openResource(cluster: Cluster, type: string, facets?: Facets): void {
	if (facets) wantedFilter.value = { clusterId: cluster.id, type, facets };
	activate({ kind: 'resource', clusterId: cluster.id, type });
}
export function openLogs(cluster: Cluster, target: ObjectRef, container?: string): void {
	activate({ kind: 'logs', clusterId: cluster.id, type: target.type, namespace: target.namespace, name: target.name, container });
}
/** Logs of several objects of one type in one tab. */
function openSharedLogs(cluster: Cluster, targets: ObjectRef[]): void {
	// The same choice shows the same tab, however it was ticked.
	const [first, ...others] = [...targets].sort((a, b) => `${a.namespace}/${a.name}`.localeCompare(`${b.namespace}/${b.name}`));
	const more = others.map(({ namespace, name }) => ({ namespace, name }));
	activate({ kind: 'logs', clusterId: cluster.id, type: first.type, namespace: first.namespace, name: first.name, ...(more.length ? { more } : {}) });
}

async function saveYaml(cluster: Cluster, targets: ObjectRef[]): Promise<void> {
	const n = targets.length;
	const { type, namespace, name } = targets[0];
	if (type === 'secrets') {
		const ok = await confirm({ title: t('exported.secretTitle'), message: t('exported.secret'), detail: cluster.name, confirmLabel: t('exported.confirm'), cancelLabel: t('common.cancel') });
		if (!ok) return;
	}
	try {
		const { yaml, failed } = await window.api.k8s.exportYaml(
			cluster.id,
			targets.map(x => ({ ...x })),
		);
		if (failed.length === n) return showToast(failed[0].message, 'error', 7000);
		if (!(await window.api.k8s.saveFile(n === 1 ? [namespace, name].filter(Boolean).join('-') : `${cluster.name}-${type.split('.')[0]}`, 'yaml', yaml))) return;
		if (failed.length) showToast(`${t('actions.bulk.failed', { failed: failed.length, n })} ${failed[0].ref.name}: ${failed[0].message}`, 'error', 9000);
		else showToast(i18n.global.t('exported.done', { n }, n), 'success');
	} catch (err) {
		showToast(cleanError(err), 'error', 7000);
	}
}

export function openShell(cluster: Cluster, target: ObjectRef, container?: string): void {
	activate({ kind: 'shell', clusterId: cluster.id, type: 'pods', namespace: target.namespace, name: target.name, container, id: crypto.randomUUID() });
}

/** A shell in a container of its own next to the named one. */
export function openDebugShell(cluster: Cluster, target: ObjectRef, container: string, image: string): void {
	activate({ kind: 'shell', clusterId: cluster.id, type: 'pods', namespace: target.namespace, name: target.name, container, debugImage: image, id: crypto.randomUUID() });
}

const keyOf = (action: ResourceAction): string => ('on' in action ? `${action.kind}${action.on ? 'On' : 'Off'}` : action.kind);
const isKeda = (type: string): boolean => type === SCALED_OBJECT || type === SCALED_JOB;

/** Asks where the environment wants it: everything is confirmed there, and deleting means typing the name. */
async function allowed(cluster: Cluster, target: ObjectRef, action: ResourceAction, detail?: string): Promise<boolean> {
	const guarded = isProtected(cluster);
	const deleting = action.kind === 'delete';
	// Going back to an earlier version is worth a second look everywhere.
	if (!deleting && !guarded && action.kind !== 'rollback') return true;
	const typed = deleting && (guarded || target.type === 'namespaces' || target.type.startsWith('customresourcedefinitions.'));
	const key = keyOf(action);
	return confirm({
		title: t(`actions.confirm.${key}.title`, { name: target.name, n: action.kind === 'rollback' ? action.revision : 0 }),
		message: t(
			target.type === 'namespaces' && deleting
				? 'actions.confirm.delete.namespace'
				: target.type.startsWith('customresourcedefinitions.') && deleting
					? 'actions.confirm.delete.crd'
					: key === 'restart' && target.type === 'pods'
						? 'actions.confirm.restart.pod'
						: action.kind === 'pause' && target.type === SCALED_JOB
							? `actions.confirm.${key}.jobs`
							: `actions.confirm.${key}.message`,
		),
		detail: [[cluster.name, target.namespace, target.name].filter(Boolean).join(' / '), detail].filter(Boolean).join('\n'),
		confirmLabel: t(`actions.confirm.${key}.confirm`),
		cancelLabel: t('common.cancel'),
		destructive: deleting,
		...(typed ? { typeToConfirm: target.name, typeLabel: t('actions.confirm.type', { name: target.name }) } : {}),
	});
}

/** Runs an action after asking where needed; says how it went. */
export async function runAction(cluster: Cluster, target: ObjectRef, action: ResourceAction, detail?: string): Promise<boolean> {
	if (!(await allowed(cluster, target, action, detail))) return false;
	try {
		const created = await window.api.k8s.action(cluster.id, { ...target }, action);
		const key = keyOf(action);
		showToast(t(`actions.done.${key}`, { name: created?.name ?? target.name, n: action.kind === 'rollback' ? action.revision : 0 }), 'success');
		changes.value++;
		if (created) openObject(cluster, created);
		return true;
	} catch (err) {
		showToast(cleanError(err), 'error', 7000);
		return false;
	}
}

const item = (id: string, icon: Component, extra: object = {}): ContextMenuItem => ({ id, label: t(`actions.${id}`), icon, ...extra });

/** What can be done with an object, as menu items. Read-only clusters only get what does not change anything. */
export function actionItems(cluster: Cluster, target: ObjectRef, state: { cordoned?: boolean; suspended?: boolean; paused?: boolean } = {}): ContextMenuItem[] {
	const { type } = target;
	const writable = !cluster.readOnly;
	const streams: ContextMenuItem[] = [
		...(hasPods(type) ? [item('logs', AlignLeft)] : []),
		...(type === 'pods' && writable ? [item('shell', SquareTerminal), item('debug', Bug)] : []),
		...(type === 'pods' || type === 'persistentvolumeclaims' ? [item('files', FolderOpen)] : []),
		...(hasPods(type) && type !== 'jobs.batch' && writable ? [item('forward', Plug)] : []),
	];
	const edits: ContextMenuItem[] = writable
		? [
				...(includes(SCALABLE, type) ? [item('scale', Scaling)] : []),
				...(includes(RESTARTABLE, type) ? [item('restart', RotateCw)] : []),
				...(SYNCED.includes(type) ? [item('sync', RefreshCw)] : []),
				...(type === 'cronjobs.batch' ? [item('trigger', Play), state.suspended ? item('suspendOff', Play) : item('suspendOn', Pause)] : []),
				...(isKeda(type) ? [state.paused ? item('pauseOff', Play) : item('pauseOn', Pause)] : []),
				...(type === 'nodes' ? [state.cordoned ? item('cordonOff', ShieldCheck) : item('cordonOn', ShieldBan), item('drain', LogOut)] : []),
			]
		: [];
	const separated = (items: ContextMenuItem[]): ContextMenuItem[] => (items.length ? [{ type: 'separator' }, ...items] : []);
	/** What the cluster does not allow is shown, but greyed out. */
	const guarded = (items: ContextMenuItem[]): ContextMenuItem[] =>
		items.map(x => {
			const guard = 'id' in x ? guardOf(x.id) : null;
			return guard && !may(cluster.id, target, guard) ? { ...x, enabled: false, detail: t('access.denied') } : x;
		});
	return guarded([
		item('open', FileCode),
		item('openSide', PanelRight),
		...separated(streams),
		...separated(edits),
		{ type: 'separator' },
		item('copyName', Copy),
		item('exportYaml', FileDown),
		...(writable ? separated([item('delete', Trash2, { danger: true })]) : []),
	]);
}

export async function runItem(cluster: Cluster, target: ObjectRef, id: string | null): Promise<void> {
	switch (id) {
		case 'open':
			return openObject(cluster, target);
		case 'openSide':
			return openObject(cluster, target, true);
		case 'logs':
			return openLogs(cluster, target);
		case 'shell':
			return openShell(cluster, target);
		case 'debug':
			return void (debugDialog.value = { cluster, target });
		case 'files':
			return openFiles(cluster, target);
		case 'forward':
			return void (forwardDialog.value = { cluster, target });
		case 'scale':
			return void (scaleDialog.value = { cluster, targets: [target] });
		case 'drain':
			return void (drainDialog.value = { cluster, targets: [target] });
		case 'exportYaml':
			return saveYaml(cluster, [target]);
		case 'copyName':
			return void copyToClipboard(target.name);
		case 'restart':
		case 'trigger':
		case 'sync':
		case 'delete':
			return void (await runAction(cluster, target, { kind: id }));
		case 'cordonOn':
		case 'cordonOff':
			return void (await runAction(cluster, target, { kind: 'cordon', on: id === 'cordonOn' }));
		case 'suspendOn':
		case 'suspendOff':
			return void (await runAction(cluster, target, { kind: 'suspend', on: id === 'suspendOn' }));
		case 'pauseOn':
		case 'pauseOff':
			return void (await runAction(cluster, target, { kind: 'pause', on: id === 'pauseOn' }));
	}
}

// ---- several at once ----

export type BulkAction = 'logs' | 'exportYaml' | 'restart' | 'sync' | 'scale' | 'drain' | 'trigger' | 'copyNames' | 'suspendOn' | 'suspendOff' | 'pauseOn' | 'pauseOff' | 'cordonOn' | 'cordonOff' | 'delete';
/** Those that change nothing, so read-only clusters have them too. */
export const HARMLESS: readonly BulkAction[] = ['logs', 'copyNames', 'exportYaml'];
/** What can be done with many objects of a type in one go. */
export function bulkActions(type: string, deletable: boolean): { id: BulkAction; icon: Component }[] {
	return [
		...(hasPods(type) ? [{ id: 'logs' as const, icon: AlignLeft }] : []),
		...(includes(SCALABLE, type) ? [{ id: 'scale' as const, icon: Scaling }] : []),
		...(includes(RESTARTABLE, type) ? [{ id: 'restart' as const, icon: RotateCw }] : []),
		...(SYNCED.includes(type) ? [{ id: 'sync' as const, icon: RefreshCw }] : []),
		...(type === 'cronjobs.batch'
			? [
					{ id: 'trigger' as const, icon: Play },
					{ id: 'suspendOn' as const, icon: Pause },
					{ id: 'suspendOff' as const, icon: CalendarCheck },
				]
			: []),
		...(isKeda(type)
			? [
					{ id: 'pauseOn' as const, icon: Pause },
					{ id: 'pauseOff' as const, icon: Play },
				]
			: []),
		...(type === 'nodes'
			? [
					{ id: 'cordonOn' as const, icon: ShieldBan },
					{ id: 'cordonOff' as const, icon: ShieldCheck },
					{ id: 'drain' as const, icon: LogOut },
				]
			: []),
		{ id: 'copyNames' as const, icon: Copy },
		{ id: 'exportYaml' as const, icon: FileDown },
		...(deletable ? [{ id: 'delete' as const, icon: Trash2 }] : []),
	];
}

const AT_ONCE = 5;
const LISTED = 8;
/** Asks once, then works through them. Returns those it worked for, or null when it was not confirmed. */
export async function runBulk(cluster: Cluster, targets: ObjectRef[], id: BulkAction, warning?: string): Promise<ObjectRef[] | null> {
	const n = targets.length;
	if (id === 'copyNames') {
		await copyToClipboard(targets.map(x => x.name).join('\n'));
		return null;
	}
	if (id === 'logs') {
		openSharedLogs(cluster, targets);
		return null;
	}
	if (id === 'exportYaml') {
		await saveYaml(cluster, targets);
		return null;
	}
	// These have a dialog of their own.
	if (id === 'scale' || id === 'drain') {
		(id === 'scale' ? scaleDialog : drainDialog).value = { cluster, targets };
		return null;
	}
	const deleting = id === 'delete';
	const { type } = targets[0];
	const names = targets.slice(0, LISTED).map(x => [x.namespace, x.name].filter(Boolean).join(' / '));
	const typed = deleting && (isProtected(cluster) || type === 'namespaces' || type.startsWith('customresourcedefinitions.'));
	const message =
		type === 'namespaces' && deleting
			? 'actions.confirm.delete.namespace'
			: type.startsWith('customresourcedefinitions.') && deleting
				? 'actions.confirm.delete.crd'
				: id === 'restart' && type === 'pods'
					? 'actions.bulk.restartPods'
					: (id === 'pauseOn' || id === 'pauseOff') && type === SCALED_JOB
						? `actions.bulk.${id}.jobs`
						: `actions.bulk.${id}.message`;
	const ok = await confirm({
		title: i18n.global.t(`actions.bulk.${id}.title`, { n }, n),
		message: warning ?? t(message),
		detail: [cluster.name, '', ...names, ...(n > LISTED ? [t('actions.bulk.more', { n: n - LISTED })] : [])].join('\n'),
		confirmLabel: t(`actions.confirm.${id}.confirm`),
		cancelLabel: t('common.cancel'),
		destructive: deleting,
		...(typed ? { typeToConfirm: cluster.name, typeLabel: t('actions.confirm.type', { name: cluster.name }) } : {}),
	});
	if (!ok) return null;
	const action: ResourceAction =
		id === 'cordonOn' || id === 'cordonOff'
			? { kind: 'cordon', on: id === 'cordonOn' }
			: id === 'suspendOn' || id === 'suspendOff'
				? { kind: 'suspend', on: id === 'suspendOn' }
				: id === 'pauseOn' || id === 'pauseOff'
					? { kind: 'pause', on: id === 'pauseOn' }
					: { kind: id };
	return runMany(cluster, targets, action, id);
}

async function runMany(cluster: Cluster, targets: ObjectRef[], action: ResourceAction, id: BulkAction): Promise<ObjectRef[]> {
	const n = targets.length;
	const queue = [...targets];
	const done: ObjectRef[] = [];
	const failed: string[] = [];
	await Promise.all(
		Array.from({ length: Math.min(AT_ONCE, n) }, async () => {
			for (let target = queue.shift(); target; target = queue.shift()) {
				try {
					await window.api.k8s.action(cluster.id, { ...target }, action);
					done.push(target);
				} catch (err) {
					failed.push(`${target.name}: ${cleanError(err)}`);
				}
			}
		}),
	);
	changes.value++;
	if (failed.length) showToast(`${t('actions.bulk.failed', { failed: failed.length, n })} ${failed[0]}`, 'error', 9000);
	else showToast(i18n.global.t(`actions.bulk.${id}.done`, { n }, n), 'success');
	return done;
}

/** Scales several workloads; in a protected environment only after another question. */
export async function runScale(cluster: Cluster, targets: ObjectRef[], replicas: number | 'before'): Promise<boolean> {
	const n = targets.length;
	if (isProtected(cluster)) {
		const ok = await confirm({
			title: i18n.global.t('actions.bulk.scale.title', { n }, n),
			message: t(replicas === 0 ? 'scale.zero' : 'actions.confirm.scale.message'),
			detail: cluster.name,
			confirmLabel: t('actions.confirm.scale.confirm'),
			cancelLabel: t('common.cancel'),
			...(replicas === 0 ? { typeToConfirm: cluster.name, typeLabel: t('actions.confirm.type', { name: cluster.name }) } : {}),
		});
		if (!ok) return false;
	}
	return (await runMany(cluster, targets, { kind: 'scale', replicas }, 'scale')).length === n;
}
