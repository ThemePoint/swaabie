import { ref } from 'vue';
import type { Theme } from '../../shared/ipc';

/** The chosen appearance; the `dark` class on <html> switches the palette (style.css). */
export const theme = ref<Theme>('system');
/** What is shown right now, also when it follows the system. */
export const isDark = ref<boolean>(false);
const media = window.matchMedia('(prefers-color-scheme: dark)');

function paint(): void {
	isDark.value = theme.value === 'dark' || (theme.value === 'system' && media.matches);
	document.documentElement.classList.toggle('dark', isDark.value);
}
media.addEventListener('change', paint);

/** Applies an appearance without saving it (at start, before the first paint). */
export function applyTheme(next: Theme): void {
	theme.value = next;
	paint();
}

/** Applies and saves an appearance. */
export async function setTheme(next: Theme): Promise<void> {
	applyTheme(next);
	await window.api.preferences.update({ theme: next });
}
