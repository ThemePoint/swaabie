import { ref } from 'vue';

/** The time, moving on every second while the window is visible: ages count up by themselves. */
export const now = ref<number>(Date.now());
setInterval(() => {
	if (!document.hidden) now.value = Date.now();
}, 1000);
