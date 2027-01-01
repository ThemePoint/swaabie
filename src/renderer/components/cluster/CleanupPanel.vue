<script setup lang="ts">
	import { computed, ref, shallowRef, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { ChevronRight, FileDown, Trash2 } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import { LEFTOVERS, type CleanupReport, type Leftover, type LeftoverType } from '../../../shared/care';
	import NotConnected from '../workspace/NotConnected.vue';
	import UiCheckbox from '../ui/UiCheckbox.vue';
	import { useClusters } from '../../composables/useClusters';
	import { now } from '../../composables/useNow';
	import { openObject, runBulk } from '../../composables/useResourceActions';
	import { cleanError } from '../../errors';
	import { formatAge, formatCount } from '../../format';

	/** What nobody uses any more, to be looked at and deleted together. */
	const props = defineProps<{ cluster: Cluster }>();
	const { t } = useI18n();
	const { statusOf } = useClusters();
	const connected = computed(() => statusOf(props.cluster.id) === 'connected');

	const report = shallowRef<CleanupReport | null>(null);
	const error = ref<string | null>(null);
	async function load(): Promise<void> {
		if (!connected.value) return;
		try {
			report.value = await window.api.k8s.cleanup(props.cluster.id);
			error.value = null;
			// Used again, or gone: not ticked any more.
			const there = new Set(report.value.items.map(keyOf));
			picked.value = new Set([...picked.value].filter(k => there.has(k)));
		} catch (err) {
			error.value = cleanError(err);
		}
	}
	defineExpose({ load });
	watch(connected, () => void load(), { immediate: true });

	/** A dot in a key would be a path to vue-i18n. */
	const textOf = (type: LeftoverType): Exclude<LeftoverType, 'jobs.batch'> | 'jobs' => (type === 'jobs.batch' ? 'jobs' : type);
	const keyOf = (i: Leftover): string => `${i.ref.type}/${i.ref.namespace ?? ''}/${i.ref.name}`;
	const groups = computed(() =>
		LEFTOVERS.map(type => ({ type, items: (report.value?.items ?? []).filter(i => i.ref.type === type).sort((a, b) => `${a.ref.namespace}/${a.ref.name}`.localeCompare(`${b.ref.namespace}/${b.ref.name}`)) })).filter(g => g.items.length),
	);

	const picked = ref<Set<string>>(new Set());
	const SHOWN = 50;
	const open = ref<Set<string>>(new Set());
	const complete = ref<Set<string>>(new Set());
	function toggle(type: string): void {
		if (!open.value.delete(type)) open.value.add(type);
	}
	const shown = (g: { type: string; items: Leftover[] }): Leftover[] => (complete.value.has(g.type) ? g.items : g.items.slice(0, SHOWN));
	const chosen = (items: Leftover[]): Leftover[] => items.filter(i => picked.value.has(keyOf(i)));
	function pick(i: Leftover): void {
		if (!picked.value.delete(keyOf(i))) picked.value.add(keyOf(i));
	}
	function pickAll(g: { type: string; items: Leftover[] }): void {
		const all = chosen(g.items).length === g.items.length;
		// Nothing gets ticked that is not on screen.
		if (!all) {
			complete.value.add(g.type);
			open.value.add(g.type);
		}
		for (const i of g.items) picked.value[all ? 'delete' : 'add'](keyOf(i));
	}
	const busy = ref<boolean>(false);
	async function run(type: LeftoverType, items: Leftover[], id: 'delete' | 'exportYaml'): Promise<void> {
		if (busy.value || !items.length) return;
		busy.value = true;
		try {
			const warning = items.some(i => i.losesData) ? t('cleanup.dataWarning') : type === 'configmaps' || type === 'secrets' ? t('cleanup.secretWarning') : undefined;
			const done = await runBulk(
				props.cluster,
				items.map(i => i.ref),
				id,
				warning,
			);
			if (done) await load();
		} finally {
			busy.value = false;
		}
	}
</script>

<template>
	<NotConnected v-if="!connected && !report" :cluster="cluster" />
	<div v-else class="h-full overflow-y-auto">
		<div class="flex max-w-5xl flex-col gap-6 px-6 py-5 text-xs">
			<p v-if="error && connected" class="rounded-md bg-danger-soft px-3 py-2 text-danger" data-selectable>{{ error }}</p>
			<p v-if="!report" class="text-zinc-400">{{ error ? '' : t('cleanup.loading') }}</p>
			<template v-else>
				<p v-if="groups.length" class="max-w-2xl leading-relaxed text-zinc-500">{{ t('cleanup.intro') }}</p>
				<p v-else class="text-zinc-500">{{ t('cleanup.none') }}</p>
				<section v-for="g in groups" :key="g.type" :data-leftover="g.type">
					<div class="flex min-h-9 items-center gap-3 border-b border-zinc-200">
						<UiCheckbox
							v-if="!cluster.readOnly"
							class="ml-1"
							:model-value="chosen(g.items).length === g.items.length"
							:indeterminate="chosen(g.items).length > 0 && chosen(g.items).length < g.items.length"
							:label="t('cleanup.selectAll')"
							@update:model-value="pickAll(g)"
						/>
						<button type="button" class="flex min-w-0 flex-1 items-center gap-2 py-2 text-left outline-none" :aria-expanded="open.has(g.type)" @click="toggle(g.type)">
							<ChevronRight class="size-3.5 shrink-0 text-zinc-400 transition-transform" :class="{ 'rotate-90': open.has(g.type) }" />
							<span class="truncate font-medium text-zinc-900">{{ t(`cleanup.groups.${textOf(g.type)}`) }}</span>
							<span class="text-zinc-400 tabular-nums">{{ formatCount(g.items.length) }}</span>
						</button>
						<template v-if="chosen(g.items).length">
							<button type="button" class="action" :disabled="busy || !connected" @click="run(g.type, chosen(g.items), 'exportYaml')"><FileDown class="size-3.5" />{{ t('cleanup.export') }}</button>
							<button type="button" class="action text-danger! hover:text-danger!" :disabled="busy || !connected" @click="run(g.type, chosen(g.items), 'delete')"
								><Trash2 class="size-3.5" />{{ t('cleanup.delete', { n: chosen(g.items).length }, chosen(g.items).length) }}</button
							>
						</template>
					</div>
					<template v-if="open.has(g.type)">
						<p v-if="t(`cleanup.hints.${textOf(g.type)}`)" class="pt-2 text-zinc-500">{{ t(`cleanup.hints.${textOf(g.type)}`) }}</p>
						<ul>
							<li v-for="i in shown(g)" :key="keyOf(i)" class="flex h-9 items-center gap-3 border-b border-zinc-900/[0.06] last:border-b-0 hover:bg-zinc-50">
								<UiCheckbox v-if="!cluster.readOnly" class="ml-1" :model-value="picked.has(keyOf(i))" :label="i.ref.name" @update:model-value="pick(i)" />
								<button type="button" class="flex h-full min-w-0 flex-1 items-center gap-3 pr-1 text-left" @click="openObject(cluster, i.ref)">
									<span class="min-w-0 flex-1 truncate text-zinc-900" :title="[i.ref.namespace, i.ref.name].filter(Boolean).join(' / ')"
										><span v-if="i.ref.namespace" class="text-zinc-400">{{ i.ref.namespace }} / </span>{{ i.ref.name }}</span
									>
									<span v-if="i.manager" class="max-w-40 shrink-0 truncate text-zinc-500">{{ i.manager.label }}</span>
									<span v-if="i.losesData !== undefined" class="shrink-0" :class="i.losesData ? 'text-rose-600' : 'text-zinc-500'">{{ t(i.losesData ? 'cleanup.losesData' : 'cleanup.keepsData') }}</span>
									<span class="w-28 shrink-0 truncate text-right text-zinc-500">{{ i.detail }}</span>
									<span class="w-14 shrink-0 text-right text-zinc-400 tabular-nums">{{ formatAge(i.createdAt, now) }}</span>
								</button>
							</li>
						</ul>
						<button v-if="g.items.length > shown(g).length" type="button" class="mt-1 rounded px-1 py-1 text-zinc-500 hover:text-zinc-900" @click="complete.add(g.type)">{{
							t('findings.showAll', { n: formatCount(g.items.length) })
						}}</button>
					</template>
				</section>
				<section v-if="report.skipped.length || report.failures.length" class="text-zinc-500" data-selectable>
					<p v-if="report.skipped.length">{{ t('cleanup.skipped', { kinds: report.skipped.map(k => t(`cleanup.groups.${textOf(k)}`)).join(', ') }) }}</p>
					<h3 v-if="report.failures.length" class="mt-3 mb-1 font-medium">{{ t('cleanup.failures') }}</h3>
					<p v-for="f in report.failures" :key="f" class="break-words">{{ f }}</p>
				</section>
			</template>
		</div>
	</div>
</template>

<style scoped>
	@reference '../../style.css';

	.action {
		@apply inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 font-medium text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-40;
	}
</style>
