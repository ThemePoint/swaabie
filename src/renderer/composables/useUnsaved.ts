import { reactive } from 'vue';
import i18n from '../i18n';
import { useConfirm } from './useConfirm';

/** YAML edited but not saved yet: the tab it is in, and the object's name. */
const unsaved = reactive(new Map<string, string>());

export function setUnsaved(tabKey: string, name: string | null): void {
	if (name === null) unsaved.delete(tabKey);
	else unsaved.set(tabKey, name);
}

/** Asks before edits in these tabs are lost; true when there are none or they may go. */
export async function mayDiscard(tabKeys: string[]): Promise<boolean> {
	const names = tabKeys.flatMap(k => unsaved.get(k) ?? []);
	if (!names.length) return true;
	const { t } = i18n.global;
	return useConfirm().confirm({ title: t('object.discardTitle'), message: t('object.discardMessage'), detail: names.join('\n'), confirmLabel: t('object.discard'), cancelLabel: t('common.cancel'), destructive: true });
}

// ---- reloading the window (⌘R or the menu) would lose the edits: it is held back, then asked about ----
window.addEventListener('beforeunload', event => {
	if (unsaved.size) event.preventDefault();
});
let asking = false;
window.api.app.onReloadBlocked(async () => {
	if (asking) return;
	asking = true;
	try {
		if (!(await mayDiscard([...unsaved.keys()]))) return;
		unsaved.clear();
		await window.api.app.reload();
	} finally {
		asking = false;
	}
});
