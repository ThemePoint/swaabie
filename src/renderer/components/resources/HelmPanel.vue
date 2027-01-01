<script setup lang="ts">
	import { computed, ref, shallowRef, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { ArrowRight, Eye, EyeOff, Loader2, Undo2, X } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import type { HelmRelease, HelmRevision } from '../../../shared/insights';
	import type { ObjectRef } from '../../../shared/k8s';
	import YamlEditor from '../ui/YamlEditor.vue';
	import { useClusters } from '../../composables/useClusters';
	import { useConfirm } from '../../composables/useConfirm';
	import { usePolling } from '../../composables/usePolling';
	import { changes, openObject } from '../../composables/useResourceActions';
	import { showToast } from '../../composables/useToast';
	import { now } from '../../composables/useNow';
	import { cleanError } from '../../errors';
	import { formatAge, formatDateTime } from '../../format';
	import { iconOf, statusTone, TONE_TEXT } from '../../resourceInfo';

	/** One Helm release: what is installed, with which values, and the way back to an earlier revision. */
	const props = defineProps<{ cluster: Cluster; target: ObjectRef; visible: boolean }>();
	const emit = defineEmits<{ close: [] }>();
	const { t } = useI18n();
	const { statusOf } = useClusters();
	const { confirm } = useConfirm();
	const active = (): boolean => props.visible && statusOf(props.cluster.id) === 'connected';

	const SECTIONS = ['overview', 'values', 'history', 'manifest'] as const;
	const section = ref<(typeof SECTIONS)[number]>('overview');
	const release = shallowRef<HelmRelease | null>(null);
	const history = shallowRef<HelmRevision[] | null>(null);
	const error = ref<string | null>(null);
	const revealed = ref<boolean>(false);
	const every = ref<boolean>(false);
	async function load(): Promise<void> {
		const { namespace = '', name } = props.target;
		const open = revealed.value;
		try {
			const [found, revisions] = await Promise.all([
				window.api.k8s.helmRelease(props.cluster.id, namespace, name, open),
				section.value === 'history' ? window.api.k8s.helmHistory(props.cluster.id, namespace, name) : Promise.resolve(history.value),
			]);
			// Hidden again meanwhile: what was read with passwords is dropped.
			if (open !== revealed.value) return;
			release.value = found;
			history.value = revisions;
			error.value = null;
		} catch (err) {
			if (active()) error.value = cleanError(err);
		}
	}
	usePolling(load, active, 15_000);
	watch([section, changes, revealed], () => active() && void load());

	const facts = computed(() => {
		const r = release.value;
		if (!r) return [];
		return [
			{ label: 'Status', value: r.status, tone: statusTone(r.status) },
			{ label: t('helm.chart'), value: `${r.chart} ${r.version}` },
			{ label: t('helm.appVersion'), value: r.appVersion },
			{ label: t('helm.revision'), value: String(r.revision) },
			{ label: t('helm.updated'), value: r.updatedAt ? formatDateTime(r.updatedAt) : '' },
			{ label: t('helm.first'), value: r.firstDeployed ? formatDateTime(r.firstDeployed) : '' },
		].filter(f => f.value);
	});
	const yaml = computed(() => (section.value === 'manifest' ? release.value?.manifest : every.value ? release.value?.allValues : release.value?.values) ?? '');
	const hidable = ref<boolean>(false);
	watch(release, r => r?.masked && (hidable.value = true));

	const SHOWN = 6;
	const opened = ref<Set<number>>(new Set());
	const shown = (r: HelmRevision): NonNullable<HelmRevision['changes']> => (opened.value.has(r.number) ? r.changes! : (r.changes ?? []).slice(0, SHOWN));
	const chartBefore = (i: number): string | null => {
		const [r, older] = [history.value![i], history.value![i + 1]];
		const text = (x: HelmRevision): string => [x.version, x.appVersion && x.appVersion !== x.version && `(${x.appVersion})`].filter(Boolean).join(' ');
		return older && text(older) !== text(r) ? text(older) : null;
	};

	const working = ref<number | null>(null);
	async function rollback(r: HelmRevision): Promise<void> {
		const { namespace = '', name } = props.target;
		const ok = await confirm({
			title: t('helm.rollbackTitle', { name, n: r.number }),
			message: t('helm.rollbackMessage'),
			detail: [[props.cluster.name, namespace, name].join(' / '), `${r.chart} ${r.version}`].join('\n'),
			confirmLabel: t('rollouts.rollback'),
			cancelLabel: t('common.cancel'),
		});
		if (!ok) return;
		working.value = r.number;
		try {
			await window.api.k8s.helmRollback(props.cluster.id, namespace, name, r.number);
			showToast(t('helm.rolledBack', { name, n: r.number }), 'success');
		} catch (err) {
			showToast(cleanError(err), 'error', 9000);
		} finally {
			working.value = null;
			changes.value++;
		}
	}
</script>

<template>
	<div class="flex h-full min-h-0 flex-col">
		<header class="flex shrink-0 items-start gap-1 border-b border-zinc-200 px-4 py-3">
			<div class="min-w-0 flex-1">
				<h2 class="truncate text-[13px] font-semibold text-zinc-900" :title="target.name" data-selectable>{{ target.name }}</h2>
				<p class="mt-1 flex flex-wrap items-center gap-x-3 font-mono text-[11px] text-zinc-500 tabular-nums">
					<span>{{ t('helm.release') }}</span>
					<span>{{ target.namespace }}</span>
					<span v-if="release?.updatedAt">{{ formatAge(release.updatedAt, now) }}</span>
				</p>
			</div>
			<button type="button" class="icon-button" :title="t('common.close')" @click="emit('close')"><X class="size-3.5" /></button>
		</header>

		<nav class="flex h-9 shrink-0 items-stretch gap-4 overflow-x-auto overflow-y-hidden border-b border-zinc-200 px-4 text-xs [scrollbar-width:none]">
			<button
				v-for="s in SECTIONS"
				:key="s"
				type="button"
				class="inline-flex shrink-0 items-center gap-1.5 border-b-2 outline-none transition-colors focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-zinc-400"
				:class="section === s ? 'border-zinc-900 text-zinc-900' : 'border-transparent text-zinc-500 hover:text-zinc-800'"
				:aria-current="section === s ? 'page' : undefined"
				@click="section = s"
			>
				{{ t(`object.tabs.${s}`) }}
			</button>
		</nav>

		<p v-if="error" class="shrink-0 border-b border-zinc-200 bg-danger-soft px-4 py-2 font-mono text-xs text-danger" data-selectable>{{ error }}</p>
		<div v-if="!release" class="grid flex-1 place-items-center text-zinc-400"><Loader2 v-if="!error" class="size-4 animate-spin" /></div>

		<div v-else-if="section === 'overview'" class="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-4 py-4 text-xs">
			<div>
				<p v-if="release.about" class="mb-3 leading-relaxed text-zinc-600" data-selectable>{{ release.about }}</p>
				<dl class="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-4 gap-y-1.5" data-selectable>
					<template v-for="f in facts" :key="f.label">
						<dt class="truncate text-zinc-500">{{ f.label }}</dt>
						<dd class="min-w-0 truncate font-mono" :class="f.tone ? TONE_TEXT[f.tone] : 'text-zinc-800'" :title="f.value">{{ f.value }}</dd>
					</template>
				</dl>
				<p v-if="release.status !== 'Deployed' && release.description" class="mt-3 break-words text-zinc-600" data-selectable>{{ release.description }}</p>
			</div>
			<section v-if="release.objects.length">
				<h3 class="section-title"
					>{{ t('helm.objects') }} <span class="font-normal text-zinc-400 tabular-nums">{{ release.objects.length }}</span></h3
				>
				<ul>
					<li v-for="(o, i) in release.objects" :key="i">
						<button type="button" class="flex h-8 w-full items-center gap-3 rounded px-1 text-left enabled:hover:bg-zinc-50" :disabled="!o.ref" @click="o.ref && openObject(cluster, o.ref)">
							<component :is="iconOf(o.ref?.type ?? '')" class="size-3.5 shrink-0 text-zinc-400" />
							<span class="min-w-0 flex-1 truncate font-medium text-zinc-800" :title="o.name">{{ o.name }}</span>
							<span class="shrink-0 text-zinc-500">{{ o.kind }}</span>
						</button>
					</li>
				</ul>
			</section>
			<section v-if="release.notes">
				<h3 class="section-title">{{ t('helm.notes') }}</h3>
				<pre class="max-h-80 overflow-auto rounded-lg border border-zinc-200 px-3 py-2 font-mono text-[11px] leading-relaxed break-words whitespace-pre-wrap text-zinc-700" data-selectable>{{ release.notes.trim() }}</pre>
			</section>
		</div>

		<div v-else-if="section === 'history'" class="min-h-0 flex-1 overflow-y-auto px-4 py-3 text-xs">
			<p v-if="!history" class="text-zinc-400">{{ t('common.loading') }}</p>
			<template v-else>
				<p v-if="!release.helmInstalled && !cluster.readOnly && history.length > 1" class="mb-3 text-zinc-500">{{ t('helm.install') }}</p>
				<ol class="divide-y divide-zinc-100">
					<li v-for="(r, i) in history" :key="r.number" class="py-3 first:pt-0">
						<div class="flex min-h-7 items-center gap-2">
							<span class="font-medium text-zinc-900 tabular-nums">{{ t('rollouts.revision', { n: r.number }) }}</span>
							<span v-if="r.current" class="rounded bg-zinc-100 px-1.5 py-px text-[11px] text-zinc-700">{{ t('rollouts.current') }}</span>
							<span v-if="r.status && !['Superseded', 'Deployed'].includes(r.status)" :class="TONE_TEXT[statusTone(r.status) ?? 'idle']">{{ r.status }}</span>
							<span class="ml-auto text-zinc-400 tabular-nums" :title="r.updatedAt ? formatDateTime(r.updatedAt) : ''">{{ formatAge(r.updatedAt, now) }}</span>
							<button
								v-if="!r.current && !cluster.readOnly"
								type="button"
								class="inline-flex h-7 items-center gap-1.5 rounded-md px-2 font-medium text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-40"
								:disabled="!active() || working !== null || !release.helmInstalled"
								:title="release.helmInstalled ? undefined : t('helm.install')"
								@click="rollback(r)"
								><Undo2 class="size-3.5" />{{ working === r.number ? t('helm.rollingBack') : t('rollouts.rollback') }}</button
							>
						</div>
						<p class="mt-0.5 break-words text-zinc-600" data-selectable>{{ r.chart }} {{ r.version }}{{ r.appVersion && r.appVersion !== r.version ? ` (${r.appVersion})` : '' }} · {{ r.description }}</p>
						<p v-if="!r.changes" class="mt-1 text-zinc-400">{{ t('rollouts.oldest') }}</p>
						<p v-else-if="!r.changes.length && !chartBefore(i)" class="mt-1 text-zinc-400">{{ t('helm.same') }}</p>
						<ul v-else class="mt-1.5 space-y-1.5" data-selectable>
							<li v-if="chartBefore(i)" class="min-w-0">
								<span class="block text-[11px] text-zinc-500">{{ t('helm.chartChange') }}</span>
								<span class="flex min-w-0 items-center gap-1.5 font-mono text-[11px]"
									><span class="truncate text-zinc-400">{{ chartBefore(i) }}</span
									><ArrowRight class="size-3 shrink-0 text-zinc-400" /><span class="truncate text-zinc-900">{{ r.version }}{{ r.appVersion && r.appVersion !== r.version ? ` (${r.appVersion})` : '' }}</span></span
								>
							</li>
							<li v-for="c in shown(r)" :key="c.path" class="min-w-0">
								<span class="block truncate text-[11px] text-zinc-500" :title="c.path">{{ c.path }}</span>
								<span class="flex min-w-0 items-center gap-1.5 font-mono text-[11px]">
									<span class="max-w-[45%] truncate text-zinc-400" :title="c.before">{{ c.before ?? t('rollouts.none') }}</span>
									<ArrowRight class="size-3 shrink-0 text-zinc-400" />
									<span class="min-w-0 truncate" :class="c.after === undefined ? 'text-zinc-400' : 'text-zinc-900'" :title="c.after">{{ c.after ?? t('rollouts.none') }}</span>
								</span>
							</li>
						</ul>
						<button v-if="r.changes && r.changes.length > shown(r).length" type="button" class="mt-1.5 text-zinc-500 underline decoration-zinc-300 underline-offset-2 hover:text-zinc-900" @click="opened.add(r.number)">{{
							t('rollouts.more', { n: r.changes.length - SHOWN }, r.changes.length - SHOWN)
						}}</button>
					</li>
				</ol>
			</template>
		</div>

		<div v-else class="flex min-h-0 flex-1 flex-col">
			<div v-if="section === 'values' || hidable" class="flex h-10 shrink-0 items-center gap-1 border-b border-zinc-200 px-3 text-xs">
				<template v-if="section === 'values'">
					<button
						v-for="all in [false, true]"
						:key="String(all)"
						type="button"
						class="h-7 rounded-md px-2 transition-colors"
						:class="every === all ? 'bg-zinc-100 text-zinc-900' : 'text-zinc-500 hover:text-zinc-900'"
						:aria-pressed="every === all"
						@click="every = all"
						>{{ t(all ? 'helm.all' : 'helm.own') }}</button
					>
				</template>
				<button v-if="hidable" type="button" class="ml-auto inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900" @click="revealed = !revealed"
					><component :is="revealed ? EyeOff : Eye" class="size-3.5" />{{ t(revealed ? 'helm.conceal' : 'helm.reveal') }}</button
				>
			</div>
			<p v-if="section === 'values' && !yaml" class="px-4 py-6 text-center text-xs text-zinc-500">{{ t('helm.noValues') }}</p>
			<div v-else class="min-h-0 flex-1"><YamlEditor :key="`${section}${every}`" :model-value="yaml" read-only :label="`${target.name} ${t(`object.tabs.${section}`)}`" /></div>
		</div>
	</div>
</template>

<style scoped>
	@reference '../../style.css';

	.icon-button {
		@apply grid size-7 shrink-0 place-items-center rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900;
	}
	.section-title {
		@apply mb-2 text-xs font-medium text-zinc-900;
	}
</style>
