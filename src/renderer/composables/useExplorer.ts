import { reactive, ref, watch, type Ref } from 'vue';

/** What the tree shows below a cluster: pinned types, and whether those without objects are listed. */

function remembered<T>(key: string, fallback: T, valid: (value: unknown) => value is T): Ref<T> {
	let start = fallback;
	try {
		const saved: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
		if (valid(saved)) start = saved;
	} catch {
		// Damaged: starts over.
	}
	const value = ref(start) as Ref<T>;
	watch(value, now => localStorage.setItem(key, JSON.stringify(now)));
	return value;
}

/** Type keys in the order they were pinned, the same for every cluster. */
export const pinned = remembered<string[]>('swaabie.explorer.pinned', [], (x): x is string[] => Array.isArray(x) && x.every(k => typeof k === 'string'));
export const togglePin = (type: string): void => void (pinned.value = pinned.value.includes(type) ? pinned.value.filter(k => k !== type) : [...pinned.value, type]);

export const showEmpty = remembered<boolean>('swaabie.explorer.showEmpty', false, x => typeof x === 'boolean');

/** By cluster: types known to have no objects. */
const empty = reactive(new Map<string, Set<string>>());
/** These come and go, or are looked for even when there are none. */
const ALWAYS = new Set(['pods', 'events']);
export const isEmptyType = (clusterId: string, type: string): boolean => !ALWAYS.has(type) && (empty.get(clusterId)?.has(type) ?? false);
export async function loadEmptyTypes(clusterId: string): Promise<void> {
	try {
		empty.set(clusterId, new Set(await window.api.k8s.emptyTypes(clusterId)));
	} catch {
		// Not known: everything stays listed.
	}
}
export const resetExplorer = (): void => empty.clear();
