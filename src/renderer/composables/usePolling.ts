import { onBeforeUnmount, onMounted, watch } from 'vue';

/**
 * Calls `load` now and then every `ms` while `active()` holds and the window is visible. The next call
 * waits for the last one, so a slow cluster is not asked faster than it answers.
 */
export function usePolling(load: () => Promise<void>, active: () => boolean, ms: number = 5000): void {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let running = false;
	let mounted = false;

	async function tick(): Promise<void> {
		clearTimeout(timer);
		if (!mounted || running || document.hidden || !active()) return;
		running = true;
		try {
			await load();
		} finally {
			running = false;
			if (mounted) timer = setTimeout(() => void tick(), ms);
		}
	}
	const onVisible = (): void => void tick();

	onMounted(() => {
		mounted = true;
		document.addEventListener('visibilitychange', onVisible);
		void tick();
	});
	onBeforeUnmount(() => {
		mounted = false;
		clearTimeout(timer);
		document.removeEventListener('visibilitychange', onVisible);
	});
	watch(active, on => on && void tick());
}
