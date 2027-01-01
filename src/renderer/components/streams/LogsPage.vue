<script setup lang="ts">
	import { computed, nextTick, onBeforeUnmount, ref, shallowRef, triggerRef, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { AlignLeft, ArrowDownToLine, Clock, Columns3, Download, Eraser, History, RefreshCw, Search, WrapText } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import type { LogLine, LogOpened, ObjectRef } from '../../../shared/k8s';
	import { asText, columnsOf, parseLog, patternOf, type LogLevel } from '../../../shared/logs';
	import LogGroups from './LogGroups.vue';
	import NotConnected from '../workspace/NotConnected.vue';
	import UiSelect from '../ui/UiSelect.vue';
	import { useClusters } from '../../composables/useClusters';
	import { useContextMenu } from '../../composables/useContextMenu';
	import { cleanError } from '../../errors';
	import { showToast } from '../../composables/useToast';
	import { formatCount } from '../../format';

	/** Live logs of a pod, of all pods of a workload, or of several of them (`more`) together. */
	const props = defineProps<{ cluster: Cluster; target: ObjectRef; more?: Omit<ObjectRef, 'type'>[]; container?: string; visible: boolean; /** Inside the panel of the object, which already names it and is narrow. */ embedded?: boolean }>();
	const { t } = useI18n();
	const { statusOf } = useClusters();
	const { showContextMenu } = useContextMenu();
	const connected = computed(() => statusOf(props.cluster.id) === 'connected');

	interface Line extends LogLine {
		seq: number;
		/** When it was written, in ms; what has no time stays with the line before it. */
		at: number;
		level: LogLevel | null;
		/** The level is that of the line it belongs to. */
		follows?: boolean;
		fields: Record<string, unknown> | null;
		message: string;
		pattern: string;
		notice?: boolean;
	}
	/** Kept in memory, and of those drawn at once. */
	const KEEP = 20_000;
	const DRAWN = 2_000;

	const lines = shallowRef<Line[]>([]);
	const opened = ref<LogOpened | null>(null);
	const error = ref<string | null>(null);
	const ended = ref<boolean>(false);
	const starting = ref<boolean>(false);
	const container = ref<string>(props.container ?? '');
	const previous = ref<boolean>(false);
	const tail = ref<string>('500');
	const filter = ref<string>('');
	const wrap = ref<boolean>(true);
	const times = ref<boolean>(false);
	const atEnd = ref<boolean>(true);
	let seq = 0;

	// eslint-disable-next-line no-control-regex
	const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g;
	/** The rest of a stack trace belongs to the line that began it, so filters keep them together. */
	const CONTINUED = /^(\s+\S|Caused by|\.\.\. \d+ more|Traceback )/;
	const before = new Map<string, LogLevel | null>();
	function push(added: LogLine[], notice: boolean = false): void {
		const list = lines.value;
		let last = list.at(-1)?.at ?? 0;
		let mixedUp = false;
		for (const line of added) {
			const text = line.text.replace(ANSI, '');
			const at = Date.parse(line.time) || last;
			if (at < last) mixedUp = true;
			last = at;
			const parsed = notice ? { level: null, fields: null, message: text } : parseLog(text);
			const source = `${line.namespace}/${line.pod}/${line.container}`;
			const follows = !parsed.fields && CONTINUED.test(text) && !!before.get(source);
			if (follows) parsed.level = before.get(source)!;
			else before.set(source, parsed.level);
			list.push({ ...line, ...parsed, follows, pattern: notice || follows ? '' : patternOf(parsed.message), text, at, seq: ++seq, notice });
		}
		// Each container sends its own past first, so lines of several arrive out of order.
		if (mixedUp) list.sort((a, b) => a.at - b.at);
		if (list.length > KEEP) list.splice(0, list.length - KEEP);
		triggerRef(lines);
	}

	let attempt = 0;
	/** Lines of a stream can arrive before the call that opened it returns. */
	let early: Parameters<Parameters<typeof window.api.k8s.onLogs>[0]>[0][] = [];
	const off = window.api.k8s.onLogs(chunk => {
		if (!opened.value) {
			if (starting.value) early.push(chunk);
			return;
		}
		if (chunk.id === opened.value.id) take(chunk);
	});
	function take(chunk: (typeof early)[number]): void {
		if (chunk.lines.length) push(chunk.lines);
		if (chunk.notice) push([{ time: '', namespace: '', pod: '', container: '', text: chunk.notice }], true);
		if (chunk.ended) ended.value = true;
	}
	function stop(): void {
		if (opened.value) void window.api.k8s.closeLogs(opened.value.id);
		opened.value = null;
	}
	async function start(): Promise<void> {
		stop();
		const own = ++attempt;
		lines.value = [];
		before.clear();
		early = [];
		error.value = null;
		ended.value = false;
		starting.value = true;
		atEnd.value = true;
		try {
			const result = await window.api.k8s.openLogs(props.cluster.id, {
				type: props.target.type,
				namespace: props.target.namespace ?? '',
				name: props.target.name,
				more: props.more?.map(x => ({ type: props.target.type, namespace: x.namespace, name: x.name })),
				container: container.value || undefined,
				previous: previous.value,
				follow: true,
				tailLines: Number(tail.value),
			});
			if (own !== attempt) return void window.api.k8s.closeLogs(result.id);
			opened.value = result;
			for (const chunk of early) if (chunk.id === result.id) take(chunk);
		} catch (err) {
			if (own === attempt) error.value = cleanError(err);
		} finally {
			if (own === attempt) {
				starting.value = false;
				early = [];
			}
		}
	}
	watch([connected, container, previous, tail], ([on]) => (on ? void start() : stop()), { immediate: true });
	onBeforeUnmount(() => {
		attempt++;
		off();
		stop();
	});

	const sources = ref<LogOpened['sources']>([]);
	watch(opened, value => value && (sources.value = value.sources));
	const containers = computed(() => [...new Set(sources.value.flatMap(s => s.containers))]);
	const containerOptions = computed(() => [{ value: '', label: t('logView.allContainers') }, ...[...new Set([...containers.value, container.value].filter(Boolean))].map(c => ({ value: c, label: c }))]);
	const tailOptions = computed(() => ['100', '500', '2000', '10000'].map(n => ({ value: n, label: t('logView.tail', { n: formatCount(Number(n)) }) })));

	// ---- which pod a line is from: a colour each, when there are several ----
	const several = computed(() => sources.value.length > 1 || (!container.value && containers.value.length > 1));
	const POD_COLORS = ['text-sky-700', 'text-violet-700', 'text-emerald-700', 'text-amber-700', 'text-rose-700', 'text-zinc-500'];
	const podIndex = computed(() => new Map(sources.value.map((s, i) => [`${s.namespace}/${s.pod}`, i])));
	const colorOf = (l: Line): string => POD_COLORS[(podIndex.value.get(`${l.namespace}/${l.pod}`) ?? 0) % POD_COLORS.length];
	const dotOf = (l: Line): string => (l.follows ? 'bg-transparent' : l.level === 'error' ? 'bg-rose-500' : l.level === 'warn' ? 'bg-amber-500' : 'bg-transparent');
	const name = computed(() => (props.more?.length ? t('logView.several', { name: props.target.name, n: props.more.length }) : props.target.name));
	const allNames = computed(() => [props.target, ...(props.more ?? [])].map(x => x.name).join('\n'));
	/** The end of a pod's name tells it from its siblings; with several workloads the workload comes first. */
	function podLabel(l: Line): string {
		const end = l.pod.split('-').slice(-1)[0];
		if (!props.more?.length) return end;
		const target = sources.value[podIndex.value.get(`${l.namespace}/${l.pod}`) ?? 0]?.target;
		return !target || target === l.pod ? l.pod : `${target}-${end}`;
	}
	const sourceLabel = (l: Line): string => (sources.value.length > 1 ? podLabel(l) + (containers.value.length > 1 ? `/${l.container}` : '') : l.container);

	const RANK: Record<LogLevel, number> = { debug: 1, info: 2, warn: 3, error: 4 };
	/** What says nothing about its level counts as information. */
	const rankOf = (l: Line): number => RANK[l.level ?? 'info'];
	const level = ref<'all' | 'info' | 'warn' | 'error'>('all');
	const levelOptions = computed(() => (['all', 'info', 'warn', 'error'] as const).map(v => ({ value: v, label: t(`logView.levels.${v}`) })));
	const narrowed = computed(() => !!filter.value.trim() || level.value !== 'all');
	const matching = computed(() => {
		const words = filter.value.toLowerCase().split(/\s+/).filter(Boolean);
		const least = level.value === 'all' ? 0 : RANK[level.value];
		return words.length || least ? lines.value.filter(l => (l.notice || rankOf(l) >= least) && words.every(w => l.text.toLowerCase().includes(w))) : lines.value.slice();
	});

	// ---- as lines, as columns of their fields, or the same ones together ----
	const chosenView = ref<'lines' | 'columns' | 'groups'>('lines');
	const hasFields = computed(() => lines.value.slice(-200).some(l => l.fields));
	const view = computed(() => (chosenView.value === 'columns' && !hasFields.value ? 'lines' : chosenView.value));
	const viewOptions = computed(() => (['lines', ...(hasFields.value ? ['columns'] : []), 'groups'] as const).map(v => ({ value: v, label: t(`logView.views.${v}`) })));
	/** What the latest lines have; that is enough to choose from. */
	const fields = computed(() => (view.value === 'columns' ? columnsOf(lines.value.slice(-500)) : []));
	const FIRST = 3;
	const picked = ref<string[] | null>(null);
	/** Those most lines have and that are not the same in every line. */
	const columns = computed(
		() =>
			picked.value ??
			fields.value
				.filter(f => f.varies && f.share >= 0.3)
				.slice(0, FIRST)
				.map(f => f.key),
	);
	async function chooseColumns(event: MouseEvent): Promise<void> {
		const keys = [...new Set([...columns.value, ...fields.value.map(f => f.key)])].slice(0, 40);
		const key = await showContextMenu(
			event,
			keys.map(k => ({ id: k, label: k, checked: columns.value.includes(k) })),
		);
		if (key) picked.value = columns.value.includes(key) ? columns.value.filter(k => k !== key) : [...columns.value, key];
	}
	const expanded = ref<Set<number>>(new Set());
	const toggle = (l: Line): void => void (expanded.value.delete(l.seq) || expanded.value.add(l.seq));
	const shown = computed(() => matching.value.slice(-DRAWN));
	const clock = (iso: string): string => (iso ? new Date(iso).toLocaleTimeString(undefined, { hour12: false }) + iso.slice(19, 23).replace('Z', '') : '');

	// ---- stays at the end until scrolled up ----
	const scroller = ref<HTMLElement | null>(null);
	function onScroll(): void {
		const el = scroller.value;
		if (el && el.clientHeight && view.value !== 'groups') atEnd.value = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
	}
	const toEnd = (): void => void nextTick(() => scroller.value?.scrollTo({ top: scroller.value.scrollHeight }));
	watch([shown, wrap, times, view, () => props.visible], () => view.value !== 'groups' && atEnd.value && toEnd());
	function jump(): void {
		atEnd.value = true;
		toEnd();
	}

	async function save(): Promise<void> {
		const text = matching.value.map(l => [l.time, several.value ? `${l.pod}/${l.container}` : '', l.text].filter(Boolean).join(' ')).join('\n');
		try {
			if (await window.api.k8s.saveFile(props.target.name, 'log', `${text}\n`)) showToast(t('logView.saved'));
		} catch (err) {
			showToast(cleanError(err), 'error', 5000);
		}
	}
</script>

<template>
	<div class="flex h-full min-h-0 flex-col bg-white">
		<div class="flex shrink-0 items-center gap-1.5 border-b border-zinc-200 pr-2 pl-3" :class="embedded ? 'flex-wrap py-1.5' : 'h-10'">
			<AlignLeft v-if="!embedded" class="size-4 shrink-0 text-zinc-400" />
			<span v-if="!embedded" class="mr-1 min-w-0 truncate font-medium text-zinc-900" :title="allNames">{{ name }}</span>
			<UiSelect v-model="container" variant="quiet" :options="containerOptions" label="Container" />
			<UiSelect v-model="tail" variant="quiet" :options="tailOptions" :label="t('logView.tailLabel')" />
			<UiSelect v-model="level" variant="quiet" :options="levelOptions" :label="t('logView.level')" />
			<UiSelect :model-value="view" variant="quiet" :options="viewOptions" :label="t('logView.view')" @update:model-value="chosenView = $event as typeof chosenView" />
			<button v-if="view === 'columns'" type="button" class="tool" :title="t('logView.columns')" @click="chooseColumns"><Columns3 class="size-3.5" /></button>
			<div class="flex items-center gap-1.5" :class="embedded ? 'w-full' : 'ml-auto min-w-0'">
				<label class="relative flex items-center" :class="embedded ? 'min-w-0 flex-1' : 'w-52 min-w-24 shrink'">
					<Search class="pointer-events-none absolute left-2 size-3.5 text-zinc-400" />
					<input
						v-model="filter"
						type="search"
						class="h-7 w-full rounded-md border border-zinc-200 bg-white pr-2 pl-7 text-xs outline-none placeholder:text-zinc-400 focus:border-zinc-400"
						:placeholder="t('logView.filter')"
						spellcheck="false"
						@keydown.esc.stop="filter = ''"
					/>
				</label>
				<button type="button" class="tool" :aria-pressed="previous" :title="t('logView.previous')" @click="previous = !previous"><History class="size-3.5" /></button>
				<button type="button" class="tool" :aria-pressed="times" :title="t('logView.times')" @click="times = !times"><Clock class="size-3.5" /></button>
				<button type="button" class="tool" :aria-pressed="wrap" :title="t('logView.wrap')" @click="wrap = !wrap"><WrapText class="size-3.5" /></button>
				<button type="button" class="tool" :title="t('logView.clear')" @click="lines = []"><Eraser class="size-3.5" /></button>
				<button type="button" class="tool" :title="t('logView.save')" :disabled="!lines.length" @click="save"><Download class="size-3.5" /></button>
				<button type="button" class="tool" :title="t('logView.restart')" :disabled="!connected" @click="start"><RefreshCw class="size-3.5" :class="{ 'animate-spin': starting }" /></button>
			</div>
		</div>
		<p v-if="error" class="shrink-0 border-b border-zinc-200 bg-danger-soft px-4 py-2 font-mono text-xs text-danger" data-selectable>{{ error }}</p>
		<p v-if="opened?.skipped" class="shrink-0 border-b border-zinc-200 bg-amber-50 px-4 py-2 text-xs text-amber-800">{{ t('logView.skipped', { n: opened.sources.length, more: opened.skipped }) }}</p>
		<NotConnected v-if="!connected && !lines.length" :cluster="cluster" />
		<div v-else class="relative min-h-0 flex-1">
			<div ref="scroller" class="h-full overflow-auto py-1 font-mono text-xs" data-selectable tabindex="0" @scroll.passive="onScroll">
				<p v-if="!shown.length && !starting" class="py-10 text-center font-sans text-zinc-400">{{ narrowed ? t('logView.noMatch') : t('logView.none') }}</p>
				<LogGroups v-if="view === 'groups'" :lines="matching" />
				<div v-else-if="view === 'columns' && shown.length" class="w-max min-w-full" data-log-columns>
					<div class="row sticky -top-1 z-10 h-7 border-b border-zinc-200 bg-white font-sans text-[11px] text-zinc-500">
						<span class="size-1.5 shrink-0" />
						<span class="w-20 shrink-0">{{ t('logView.time') }}</span>
						<span v-if="several" class="w-32 shrink-0">{{ t('logView.source') }}</span>
						<span class="flex-1" :class="embedded ? 'min-w-56' : 'min-w-80'">{{ t('logView.message') }}</span>
						<span v-for="c in columns" :key="c" class="w-40 shrink-0 truncate" :title="c">{{ c }}</span>
					</div>
					<div v-for="l in shown" :key="l.seq" v-memo="[l.seq, wrap, several, columns, expanded.has(l.seq)]">
						<div class="row hover:bg-zinc-50" :class="{ 'cursor-pointer': l.fields }" @click="l.fields && toggle(l)">
							<span class="mt-[7px] size-1.5 shrink-0 rounded-full" :class="dotOf(l)" />
							<span class="w-20 shrink-0 text-zinc-400 tabular-nums">{{ clock(l.time).slice(0, 8) }}</span>
							<span v-if="several" class="w-32 shrink-0 truncate" :class="colorOf(l)" :title="l.pod && `${l.namespace} / ${l.pod}/${l.container}`">{{ l.pod && sourceLabel(l) }}</span>
							<span class="w-0 flex-1" :class="[embedded ? 'min-w-56' : 'min-w-80', wrap ? 'break-words whitespace-pre-wrap' : 'truncate', l.notice ? 'text-amber-700 italic' : 'text-zinc-800']">{{ l.message }}</span>
							<span v-for="c in columns" :key="c" class="w-40 shrink-0 truncate text-zinc-600" :title="asText(l.fields?.[c]).length > 20 ? asText(l.fields?.[c]) : undefined">{{ asText(l.fields?.[c]) }}</span>
						</div>
						<dl v-if="expanded.has(l.seq) && l.fields" class="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 bg-zinc-50 py-2 pr-3 pl-7 leading-5">
							<template v-for="(value, key) in l.fields" :key="key">
								<dt class="text-zinc-500">{{ key }}</dt>
								<dd class="break-all whitespace-pre-wrap text-zinc-800">{{ asText(value) }}</dd>
							</template>
						</dl>
					</div>
				</div>
				<div v-for="l in view === 'lines' ? shown : []" :key="l.seq" v-memo="[l.seq, wrap, times, several]" class="line" :class="{ 'w-max min-w-full': !wrap }">
					<span class="mt-[7px] size-1.5 shrink-0 rounded-full" :class="dotOf(l)" />
					<span v-if="times && l.time" class="shrink-0 text-zinc-400 tabular-nums">{{ clock(l.time) }}</span>
					<span v-if="several && l.pod" class="shrink-0 truncate" :class="[more?.length ? 'max-w-64' : 'max-w-40', colorOf(l)]" :title="`${l.namespace} / ${l.pod}/${l.container}`">{{ sourceLabel(l) }}</span>
					<span class="min-w-0 flex-1" :class="[wrap ? 'break-all whitespace-pre-wrap' : 'whitespace-pre', l.notice ? 'text-amber-700 italic' : 'text-zinc-800']">{{ l.text }}</span>
				</div>
			</div>
			<button
				v-if="!atEnd && view !== 'groups'"
				type="button"
				class="absolute right-4 bottom-3 inline-flex h-7 items-center gap-1.5 rounded-full border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 shadow-sm hover:bg-zinc-50"
				@click="jump"
			>
				<ArrowDownToLine class="size-3.5" />{{ t('logView.toEnd') }}
			</button>
		</div>
		<div class="flex h-7 shrink-0 items-center gap-4 border-t border-zinc-200 px-3 text-[11px] text-zinc-500 tabular-nums">
			<span class="flex items-center gap-1.5"><span class="size-1.5 rounded-full" :class="opened && !ended ? 'bg-emerald-500' : 'bg-zinc-300'" />{{ t(opened && !ended ? 'logView.live' : ended ? 'logView.ended' : 'logView.stopped') }}</span>
			<span>{{ narrowed ? t('resources.shown', { shown: formatCount(matching.length), n: formatCount(lines.length) }) : t('logView.lines', { n: formatCount(lines.length) }, lines.length) }}</span>
			<span v-if="view !== 'groups' && matching.length > shown.length">{{ t('logView.drawn', { n: formatCount(DRAWN) }) }}</span>
		</div>
	</div>
</template>

<style scoped>
	@reference '../../style.css';

	.tool {
		@apply grid size-7 shrink-0 place-items-center rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-40;
	}
	.tool[aria-pressed='true'] {
		@apply bg-zinc-100 text-zinc-900;
	}
	.row {
		@apply flex gap-3 px-3 leading-5;
	}
	.line {
		@apply flex gap-2 px-3 leading-5 hover:bg-zinc-50;
	}
</style>
