import { reactive } from 'vue';
import type { GuardedAction, Permissions } from '../../shared/insights';
import type { ObjectRef } from '../../shared/k8s';
import i18n from '../i18n';

/** What the signed-in user may do, asked once per kind and namespace. Until the answer is there everything counts as allowed. */

const KEEP_MS = 5 * 60_000;
/** A menu does not wait longer than this for the answer. */
const PATIENCE_MS = 700;
const known = reactive(new Map<string, Permissions>());
const asked = new Map<string, { at: number; run: Promise<void> }>();

const keyOf = (clusterId: string, type: string, namespace: string | undefined): string => `${clusterId}|${type}|${namespace ?? ''}`;

export function loadAccess(clusterId: string, type: string, namespace: string | undefined): Promise<void> {
	const key = keyOf(clusterId, type, namespace);
	const before = asked.get(key);
	if (before && Date.now() - before.at < KEEP_MS) return before.run;
	const run = window.api.k8s.permissions(clusterId, type, namespace ?? '').then(
		found => void known.set(key, found),
		() => void asked.delete(key),
	);
	asked.set(key, { at: Date.now(), run });
	return run;
}
/** For a menu: the answer, or as much of it as comes quickly. */
export const accessSoon = (clusterId: string, targets: Pick<ObjectRef, 'type' | 'namespace'>[]): Promise<unknown> =>
	Promise.race([Promise.all([...new Map(targets.map(x => [`${x.type}|${x.namespace}`, x])).values()].slice(0, 20).map(x => loadAccess(clusterId, x.type, x.namespace))), new Promise(resolve => setTimeout(resolve, PATIENCE_MS))]);

/** False only when the cluster said no. */
export const may = (clusterId: string, target: Pick<ObjectRef, 'type' | 'namespace'>, action: GuardedAction): boolean => known.get(keyOf(clusterId, target.type, target.namespace))?.[action] !== false;

/** The title of a button: what it does, or that it may not be used. */
export const titleOf = (clusterId: string, target: Pick<ObjectRef, 'type' | 'namespace'>, action: GuardedAction, label: string): string =>
	may(clusterId, target, action) ? label : i18n.global.t('access.deniedHint', { action: label.replace(/ …$/, '') });

const GUARDS: Record<string, GuardedAction> = { cordonOn: 'cordon', cordonOff: 'cordon', suspendOn: 'suspend', suspendOff: 'suspend', pauseOn: 'pause', pauseOff: 'pause', files: 'shell' };
const PLAIN: string[] = ['logs', 'shell', 'forward', 'scale', 'restart', 'trigger', 'drain', 'delete', 'debug', 'sync'];
/** The permission behind a menu item; null for what needs none. */
export const guardOf = (id: string): GuardedAction | null => GUARDS[id] ?? (PLAIN.includes(id) ? (id as GuardedAction) : null);

/** Signed in again, possibly as someone else. */
export function forgetAccess(clusterId?: string): void {
	for (const key of [...asked.keys()]) if (!clusterId || key.startsWith(`${clusterId}|`)) asked.delete(key);
	for (const key of [...known.keys()]) if (!clusterId || key.startsWith(`${clusterId}|`)) known.delete(key);
}
