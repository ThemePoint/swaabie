<script setup lang="ts">
	import '@xterm/xterm/css/xterm.css';
	import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Bug, RotateCw, SquareTerminal } from 'lucide-vue-next';
	import { FitAddon } from '@xterm/addon-fit';
	import { Terminal, type ITheme } from '@xterm/xterm';
	import type { Cluster } from '../../../shared/ipc';
	import type { ObjectRef } from '../../../shared/k8s';
	import UiSelect from '../ui/UiSelect.vue';
	import NotConnected from '../workspace/NotConnected.vue';
	import { containersOf } from '../resources/objectFacts';
	import { useClusters } from '../../composables/useClusters';
	import { may } from '../../composables/useAccess';
	import { debugDialog } from '../../composables/useResourceActions';
	import { cleanError } from '../../errors';

	/** A shell in a container. It lives as long as its tab. */
	const props = defineProps<{ cluster: Cluster; target: ObjectRef; container?: string; /** Runs in a container made from it, next to the named one. */ debugImage?: string; visible: boolean }>();
	const { t } = useI18n();
	const { statusOf } = useClusters();
	const connected = computed(() => statusOf(props.cluster.id) === 'connected');

	const host = ref<HTMLElement | null>(null);
	const container = ref<string>(props.container ?? '');
	const containers = ref<string[]>([]);
	const state = ref<'starting' | 'open' | 'closed'>('starting');
	const message = ref<string>('');
	/** The image has no shell to start: a container of its own would have one. */
	const noShell = computed(() => !props.debugImage && /executable file not found|no such file or directory|exit code 12[67]/i.test(message.value));

	/** Terminal colours from the app's own, read again when light and dark switch. */
	function colors(): ITheme {
		const style = getComputedStyle(document.documentElement);
		// xterm parses hex and rgb only; a canvas turns whatever the theme uses into that.
		const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
		const read = (name: string): string => {
			canvas.fillStyle = style.getPropertyValue(name).trim() || '#888';
			canvas.fillRect(0, 0, 1, 1);
			const [r, g, b] = canvas.getImageData(0, 0, 1, 1).data;
			return `rgb(${r}, ${g}, ${b})`;
		};
		const pair = (name: string): [string, string] => [read(`--color-${name}-600`), read(`--color-${name}-500`)];
		const [red, brightRed] = pair('rose');
		const [green, brightGreen] = pair('emerald');
		const [yellow, brightYellow] = pair('amber');
		const [blue, brightBlue] = pair('sky');
		const [magenta, brightMagenta] = pair('violet');
		return {
			background: read('--color-white'),
			foreground: read('--color-zinc-900'),
			cursor: read('--color-zinc-900'),
			cursorAccent: read('--color-white'),
			selectionBackground: read('--cm-selection'),
			black: read('--color-zinc-900'),
			brightBlack: read('--color-zinc-500'),
			white: read('--color-zinc-400'),
			brightWhite: read('--color-zinc-700'),
			red,
			brightRed,
			green,
			brightGreen,
			yellow,
			brightYellow,
			blue,
			brightBlue,
			magenta,
			brightMagenta,
			cyan: blue,
			brightCyan: brightBlue,
		};
	}

	let terminal: Terminal | null = null;
	let fit: FitAddon | null = null;
	let shellId: string | null = null;
	let attempt = 0;
	let early: { id: string; data?: Uint8Array; exit?: string }[] = [];
	const off = window.api.k8s.onShell(event => {
		if (!shellId) early.push(event);
		else if (event.id === shellId) take(event);
	});
	function take(event: (typeof early)[number]): void {
		if (event.data) terminal?.write(event.data);
		if (event.exit !== undefined) {
			shellId = null;
			state.value = 'closed';
			message.value = event.exit;
		}
	}
	function stop(): void {
		if (shellId) void window.api.k8s.closeShell(shellId);
		shellId = null;
	}

	async function start(): Promise<void> {
		if (!terminal || !connected.value) return;
		stop();
		const own = ++attempt;
		early = [];
		state.value = 'starting';
		message.value = '';
		terminal.reset();
		try {
			const { object } = await window.api.k8s.get(props.cluster.id, { ...props.target });
			containers.value = containersOf(object)
				.filter(c => !c.init || c.state === 'Running')
				.map(c => c.name);
			if (!container.value) container.value = object.metadata.annotations?.['kubectl.kubernetes.io/default-container'] ?? containers.value[0] ?? '';
			if (own !== attempt) return;
			resize();
			// Its files are only reachable this way; with a shared process namespace the first process is another one.
			if (props.debugImage && !object.spec?.shareProcessNamespace) terminal.write(`\x1b[2m${t('debug.files', { name: container.value })}\x1b[0m\r\n`);
			const id = await window.api.k8s.openShell(props.cluster.id, { namespace: props.target.namespace ?? '', pod: props.target.name, container: container.value, debugImage: props.debugImage, cols: terminal.cols, rows: terminal.rows });
			if (own !== attempt) return void window.api.k8s.closeShell(id);
			shellId = id;
			state.value = 'open';
			for (const event of early) if (event.id === id) take(event);
			early = [];
			resize();
			terminal.focus();
		} catch (err) {
			if (own !== attempt) return;
			state.value = 'closed';
			message.value = cleanError(err);
		}
	}
	function choose(name: string): void {
		container.value = name;
		void start();
	}
	function resize(): void {
		// A hidden tab has no size to fit to.
		if (host.value?.clientWidth && host.value.clientHeight) fit?.fit();
	}

	const observer = new ResizeObserver(resize);
	const dark = new MutationObserver(() => terminal && (terminal.options.theme = colors()));
	onMounted(() => {
		const font = getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim();
		terminal = new Terminal({ fontFamily: font || 'ui-monospace, Menlo, monospace', fontSize: 12, lineHeight: 1.25, cursorBlink: true, scrollback: 10_000, theme: colors() });
		fit = new FitAddon();
		terminal.loadAddon(fit);
		terminal.open(host.value!);
		terminal.onData(data => shellId && window.api.k8s.shellInput(shellId, data));
		terminal.onResize(({ cols, rows }) => shellId && window.api.k8s.resizeShell(shellId, cols, rows));
		observer.observe(host.value!);
		dark.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
		void start();
	});
	onBeforeUnmount(() => {
		attempt++;
		off();
		stop();
		observer.disconnect();
		dark.disconnect();
		terminal?.dispose();
	});
	watch(connected, on => {
		// Another debug container only when asked for.
		if (on && !props.debugImage) void start();
		else if (!on) {
			attempt++;
			stop();
			state.value = 'closed';
			message.value = '';
		}
	});
	watch(
		() => props.visible,
		on => on && void nextTick(() => (resize(), terminal?.focus())),
	);
</script>

<template>
	<div class="flex h-full min-h-0 flex-col bg-white">
		<div class="flex h-10 shrink-0 items-center gap-1.5 border-b border-zinc-200 pr-2 pl-3">
			<component :is="debugImage ? Bug : SquareTerminal" class="size-4 shrink-0 text-zinc-400" />
			<span class="mr-1 min-w-0 truncate font-medium text-zinc-900" :title="target.name">{{ target.name }}</span>
			<span v-if="debugImage" class="truncate text-xs text-zinc-500">{{ t('debug.label', { name: container }) }} · {{ debugImage }}</span>
			<UiSelect v-else-if="containers.length > 1" :model-value="container" variant="quiet" :options="containers.map(c => ({ value: c, label: c }))" label="Container" @update:model-value="choose" />
			<span v-else class="truncate text-xs text-zinc-500">{{ container }}</span>
			<span class="ml-auto flex items-center gap-1.5 text-xs text-zinc-500"
				><span class="size-1.5 rounded-full" :class="state === 'open' ? 'bg-emerald-500' : state === 'starting' ? 'bg-amber-400' : 'bg-zinc-300'" />{{ t(debugImage && state === 'starting' ? 'debug.starting' : `shell.${state}`) }}</span
			>
			<button type="button" class="tool" :title="t('shell.restart')" :disabled="!connected" @click="start"><RotateCw class="size-3.5" /></button>
		</div>
		<div v-if="state === 'closed' && connected" class="flex shrink-0 items-center gap-3 border-b border-zinc-200 bg-zinc-50 px-4 py-2 text-xs text-zinc-600">
			<span class="min-w-0 flex-1 break-words" data-selectable>{{ message || t('shell.ended') }}</span>
			<button
				v-if="noShell && !cluster.readOnly"
				type="button"
				class="shrink-0 font-medium text-zinc-700 underline underline-offset-2 disabled:opacity-40"
				:disabled="!may(cluster.id, target, 'debug')"
				@click="debugDialog = { cluster, target, container }"
				>{{ t('debug.offer') }}</button
			>
			<button type="button" class="shrink-0 font-medium text-zinc-700 underline underline-offset-2" @click="start">{{ t('shell.restart') }}</button>
		</div>
		<div class="relative min-h-0 flex-1 py-2 pl-3">
			<div ref="host" class="h-full overflow-hidden" />
			<NotConnected v-if="!connected" class="absolute inset-0 bg-white/90" :cluster="cluster" />
		</div>
	</div>
</template>

<style scoped>
	@reference '../../style.css';

	.tool {
		@apply grid size-7 shrink-0 place-items-center rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-40;
	}
</style>
