import { ref } from 'vue';
import type { Cluster } from '../../shared/ipc';
import type { SavedView } from '../../shared/care';
import { cleanError } from '../errors';
import { showToast } from './useToast';

/** Saved lists over several clusters, kept in the vault. */

export const savedViews = ref<SavedView[]>([]);
/** The one on screen while the page for it is open. */
export const currentViewId = ref<string | null>(null);
/** Open dialog; without an id the view is new. */
export const viewDialog = ref<{ view: Omit<SavedView, 'id'> & { id?: string } } | null>(null);

export async function loadViews(): Promise<void> {
	savedViews.value = await window.api.views.get();
}
export function resetViews(): void {
	savedViews.value = [];
	currentViewId.value = null;
	viewDialog.value = null;
}
async function store(next: SavedView[]): Promise<boolean> {
	try {
		savedViews.value = await window.api.views.save(JSON.parse(JSON.stringify(next)) as SavedView[]);
		return true;
	} catch (err) {
		showToast(cleanError(err), 'error', 7000);
		return false;
	}
}
export const saveView = (view: SavedView): Promise<boolean> => store(savedViews.value.some(v => v.id === view.id) ? savedViews.value.map(v => (v.id === view.id ? view : v)) : [...savedViews.value, view]);
export const removeView = (id: string): Promise<boolean> => store(savedViews.value.filter(v => v.id !== id));

export const inScope = (view: SavedView, c: Cluster): boolean => {
	const { scope } = view;
	if (scope.kind === 'all') return true;
	if (scope.kind === 'clusters') return scope.ids.includes(c.id);
	return (scope.kind === 'category' ? c.categoryId : c.environment) === scope.id;
};
