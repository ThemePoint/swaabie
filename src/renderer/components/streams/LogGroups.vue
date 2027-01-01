<script setup lang="ts" generic="T extends GroupedLine">
	import { computed, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { ChevronRight } from 'lucide-vue-next';
	import type { LogLevel } from '../../../shared/logs';
	import { now } from '../../composables/useNow';
	import { formatAge, formatCount, formatDateTime } from '../../format';

	/** Lines that say the same, apart from numbers and ids, as one row with how often they came. Worst first. */
	export interface GroupedLine {
		seq: number;
		time: string;
		text: string;
		level: LogLevel | null;
		message: string;
		pattern: string;
	}
	const props = defineProps<{ lines: T[] }>();
	const { t } = useI18n();
	const RANK: Record<LogLevel, number> = { error: 0, warn: 1, info: 2, debug: 3 };
	const SHOWN = 300;
	const LATEST = 10;
	interface Group {
		key: string;
		level: LogLevel | null;
		count: number;
		first: string;
		last: T;
		latest: T[];
	}
	const groups = computed<Group[]>(() => {
		const found = new Map<string, Group>();
		for (const line of props.lines) {
			if (!line.pattern) continue;
			const key = `${line.level}|${line.pattern}`;
			const group = found.get(key);
			if (!group) found.set(key, { key, level: line.level, count: 1, first: line.time, last: line, latest: [line] });
			else {
				group.count++;
				group.last = line;
				group.latest.push(line);
				if (group.latest.length > LATEST) group.latest.shift();
			}
		}
		const rank = (g: Group): number => (g.level ? RANK[g.level] : 2);
		return [...found.values()].sort((a, b) => rank(a) - rank(b) || b.count - a.count);
	});
	const open = ref<Set<string>>(new Set());
	const toggle = (key: string): void => void (open.value.delete(key) || open.value.add(key));
	const span = (g: Group): string => [g.first, g.last.time].map(x => formatDateTime(x)).join(' – ');
	const DOT: Record<LogLevel, string> = { error: 'bg-rose-500', warn: 'bg-amber-500', info: 'bg-zinc-300', debug: 'bg-zinc-200' };
</script>

<template>
	<ul class="font-sans text-xs" data-log-groups>
		<li v-for="g in groups.slice(0, SHOWN)" :key="g.key" class="border-b border-zinc-100">
			<button type="button" class="flex min-h-8 w-full items-center gap-2 px-3 py-1 text-left hover:bg-zinc-50" :aria-expanded="open.has(g.key)" @click="toggle(g.key)">
				<ChevronRight class="size-3 shrink-0 text-zinc-400 transition-transform" :class="{ 'rotate-90': open.has(g.key) }" />
				<span class="size-1.5 shrink-0 rounded-full" :class="g.level ? DOT[g.level] : 'bg-zinc-200'" />
				<span class="w-12 shrink-0 text-right font-medium text-zinc-900 tabular-nums">{{ formatCount(g.count) }}</span>
				<span class="min-w-0 flex-1 truncate pl-1 font-mono text-zinc-800">{{ g.last.message }}</span>
				<span v-if="g.last.time" class="w-10 shrink-0 text-right text-zinc-400 tabular-nums" :title="span(g)">{{ formatAge(g.last.time, now) }}</span>
			</button>
			<div v-if="open.has(g.key)" class="pb-2 pl-8 font-mono">
				<p v-for="l in g.latest" :key="l.seq" class="flex gap-2 pr-3 leading-5">
					<span v-if="l.time" class="shrink-0 text-zinc-400 tabular-nums">{{ new Date(l.time).toLocaleTimeString(undefined, { hour12: false }) }}</span>
					<span class="min-w-0 break-all whitespace-pre-wrap text-zinc-700">{{ l.text }}</span>
				</p>
			</div>
		</li>
		<li v-if="groups.length > SHOWN" class="px-3 py-2 text-zinc-500">{{ t('logView.moreGroups', { n: formatCount(groups.length - SHOWN) }) }}</li>
	</ul>
</template>
