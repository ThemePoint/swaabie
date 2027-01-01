<script setup lang="ts">
	import { computed, reactive, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { BadgeCheck, RefreshCw, Search, X } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import type { Certificate, CertificateList } from '../../../shared/care';
	import ClusterBadge from '../ui/ClusterBadge.vue';
	import OtherClusters from '../ui/OtherClusters.vue';
	import UiCheckbox from '../ui/UiCheckbox.vue';
	import { useClusters } from '../../composables/useClusters';
	import { now } from '../../composables/useNow';
	import { openObject } from '../../composables/useResourceActions';
	import { useView } from '../../composables/useView';
	import { cleanError } from '../../errors';
	import { formatCount, formatDateTime } from '../../format';

	/** Every TLS certificate of the connected clusters, by when it ends. */
	const { t } = useI18n();
	const { clusters, statusOf, namespaceOf } = useClusters();
	const { closeSettings } = useView();
	const connected = computed(() => clusters.value.filter(c => statusOf(c.id) === 'connected'));
	const others = computed(() => clusters.value.filter(c => statusOf(c.id) !== 'connected'));

	const answers = reactive(new Map<string, CertificateList>());
	const loading = ref<boolean>(false);
	async function load(): Promise<void> {
		loading.value = true;
		await Promise.all(connected.value.map(async c => void answers.set(c.id, await window.api.k8s.certificates(c.id, namespaceOf(c.id)).catch((err: unknown) => ({ certificates: [], failures: [cleanError(err)] })))));
		loading.value = false;
	}
	watch(
		() => connected.value.map(c => c.id).join(),
		() => void load(),
		{ immediate: true },
	);

	const DAY = 86_400_000;
	const SOON = 30;
	interface Line {
		cluster: Cluster;
		cert: Certificate;
		/** Null: no end is known. */
		days: number | null;
		uncovered: string[];
		tone: 'bad' | 'warn' | 'good' | 'idle';
	}
	const all = computed<Line[]>(() =>
		connected.value
			.flatMap(cluster =>
				(answers.get(cluster.id)?.certificates ?? []).map((cert): Line => {
					const left = cert.until ? Date.parse(cert.until) - now.value : null;
					// Towards zero would call one that ended an hour ago "today".
					const days = left === null ? null : Math.floor(left / DAY);
					const life = cert.until && cert.from ? Date.parse(cert.until) - Date.parse(cert.from) : Infinity;
					const uncovered = [...new Set(cert.usedBy.flatMap(u => u.uncovered))];
					// Those renewed by themselves are due only in the last part of their life.
					const near = left !== null && left < Math.min(SOON * DAY, cert.renewal ? life / 4 : Infinity);
					return { cluster, cert, days, uncovered, tone: (left !== null && left < 0) || (cert.problem && !cert.until) ? 'bad' : near || cert.problem || uncovered.length ? 'warn' : days === null ? 'idle' : 'good' };
				}),
			)
			.sort((a, b) => (a.days ?? (a.cert.problem ? -Infinity : Infinity)) - (b.days ?? (b.cert.problem ? -Infinity : Infinity)) || a.cert.ref.name.localeCompare(b.cert.ref.name)),
	);
	const onlySoon = ref<boolean>(false);
	const query = ref<string>('');
	const lines = computed(() => {
		const words = query.value.toLowerCase().split(/\s+/).filter(Boolean);
		return all.value.filter(l => {
			if (onlySoon.value && !(l.days !== null && l.days < SOON) && !(l.cert.problem && !l.cert.until)) return false;
			const text = [l.cluster.name, l.cert.ref.namespace, l.cert.ref.name, l.cert.issuer, ...l.cert.names, ...l.cert.usedBy.map(u => u.ref.name)].join(' ').toLowerCase();
			return words.every(w => text.includes(w));
		});
	});
	const failures = computed(() => connected.value.flatMap(c => (answers.get(c.id)?.failures ?? []).map(f => `${c.name}: ${f}`)));
	const DOT = { bad: 'bg-rose-500', warn: 'bg-amber-500', good: 'bg-emerald-500', idle: 'bg-zinc-300' } as const;
	const end = (l: Line): string =>
		l.cert.until === null ? t(l.cert.problem ? 'certificates.never' : 'certificates.unknown') : l.days! < 0 ? t('certificates.expired', { date: new Date(l.cert.until).toLocaleDateString() }) : t('certificates.days', { n: l.days! }, l.days!);
	const RENEWAL = { 'cert-manager': 'cert-manager', google: 'Google' } as const;
</script>

<template>
	<div class="flex h-full flex-col" @keydown.esc="closeSettings()">
		<div class="flex h-11 shrink-0 items-center gap-2 border-b border-zinc-200 pr-2 pl-4">
			<BadgeCheck class="size-4 shrink-0 text-zinc-400" />
			<h1 class="truncate font-medium text-zinc-900" :title="t('certificates.hint')">{{ t('certificates.title') }}</h1>
			<span v-if="all.length" class="shrink-0 rounded bg-zinc-100 px-1 text-[11px] text-zinc-600 tabular-nums">{{ formatCount(lines.length) }}</span>
			<div class="ml-3 flex cursor-pointer items-center gap-2 text-xs text-zinc-600" :title="t('certificates.soonHint')" @click="onlySoon = !onlySoon"
				><UiCheckbox v-model="onlySoon" :label="t('certificates.soon')" />{{ t('certificates.soon') }}</div
			>
			<span class="ml-auto" />
			<OtherClusters v-if="connected.length" :clusters="others" />
			<label class="relative flex w-44 items-center">
				<Search class="pointer-events-none absolute left-2 size-3.5 text-zinc-400" />
				<input
					v-model="query"
					type="search"
					class="h-7 w-full rounded-md border border-zinc-200 bg-white pr-2 pl-7 text-xs outline-none placeholder:text-zinc-400 focus:border-zinc-400"
					:placeholder="t('certificates.search')"
					spellcheck="false"
					@keydown.esc.stop="query = ''"
				/>
			</label>
			<button type="button" class="tool" :title="t('common.refresh')" :disabled="!connected.length || loading" @click="load"><RefreshCw class="size-3.5" :class="{ 'animate-spin': loading }" /></button>
			<button type="button" class="tool" :title="t('views.close')" @click="closeSettings"><X class="size-4" /></button>
		</div>
		<div class="min-h-0 flex-1 overflow-auto text-xs">
			<table v-if="lines.length" class="w-full min-w-[52rem] table-fixed">
				<thead class="sticky top-0 z-10 bg-white text-left text-[11px] text-zinc-500">
					<tr>
						<th class="w-44">{{ t('views.cluster') }}</th>
						<th>{{ t('certificates.name') }}</th>
						<th class="w-40">{{ t('certificates.issuer') }}</th>
						<th class="w-48">{{ t('certificates.usedBy') }}</th>
						<th class="w-44 text-right">{{ t('certificates.until') }}</th>
					</tr>
				</thead>
				<tbody>
					<tr v-for="l in lines" :key="`${l.cluster.id}/${l.cert.ref.type}/${l.cert.ref.namespace}/${l.cert.ref.name}`" class="h-12 cursor-default border-b border-zinc-100 hover:bg-zinc-50" @click="openObject(l.cluster, l.cert.ref)">
						<td
							><span class="flex min-w-0 items-center gap-2"
								><ClusterBadge :cluster="l.cluster" /><span class="truncate text-zinc-600">{{ l.cluster.name }}</span></span
							></td
						>
						<td>
							<span class="flex min-w-0 items-center gap-2">
								<span class="size-1.5 shrink-0 rounded-full" :class="DOT[l.tone]" />
								<span class="min-w-0">
									<span class="block truncate font-medium text-zinc-900" :title="l.cert.names.join('\n')">{{ l.cert.names[0] ?? l.cert.ref.name }}{{ l.cert.names.length > 1 ? ` +${l.cert.names.length - 1}` : '' }}</span>
									<span v-if="l.cert.problem" class="block truncate" :class="l.tone === 'bad' ? 'text-rose-600' : 'text-amber-700'" :title="l.cert.problem">{{ l.cert.problem }}</span>
									<span v-else-if="l.uncovered.length" class="block truncate text-amber-700" :title="l.uncovered.join('\n')">{{ t('certificates.uncovered', { hosts: l.uncovered.join(', ') }) }}</span>
									<span v-else class="block truncate text-zinc-400">{{ l.cert.ref.namespace }} / {{ l.cert.ref.name }}</span>
								</span>
							</span>
						</td>
						<td class="truncate text-zinc-600" :title="l.cert.issuer">{{ l.cert.issuer || t('certificates.selfSigned') }}</td>
						<td class="truncate" :class="l.cert.usedBy.length ? 'text-zinc-600' : 'text-zinc-400'" :title="l.cert.usedBy.map(u => u.ref.name).join('\n')">{{ l.cert.usedBy.map(u => u.ref.name).join(', ') || t('certificates.unused') }}</td>
						<td class="text-right" :title="l.cert.until ? formatDateTime(l.cert.until) : undefined">
							<span class="block tabular-nums" :class="l.days !== null && l.days < 0 ? 'text-rose-600' : l.tone === 'warn' && l.days !== null && l.days < SOON ? 'text-amber-700' : 'text-zinc-900'">{{ end(l) }}</span>
							<span v-if="l.cert.renewal" class="block truncate text-zinc-400">{{ t('certificates.renewal', { name: RENEWAL[l.cert.renewal] }) }}</span>
						</td>
					</tr>
				</tbody>
			</table>
			<template v-else-if="!connected.length"
				><p v-if="!others.length" class="px-6 py-5 text-zinc-500">{{ t('search.noClusters') }}</p></template
			>
			<p v-else-if="loading && !all.length" class="px-6 py-5 text-zinc-400">{{ t('common.loading') }}</p>
			<p v-else class="py-10 text-center text-zinc-500">{{ t(onlySoon && !query ? 'certificates.noneSoon' : 'certificates.none') }}</p>
			<section v-if="failures.length" class="px-4 pt-5 text-zinc-500" data-selectable>
				<h2 class="mb-1 font-medium">{{ t('certificates.failures') }}</h2>
				<p v-for="f in failures" :key="f" class="break-words">{{ f }}</p>
			</section>
			<div v-if="!connected.length" class="px-4 py-4"><OtherClusters :clusters="others" plain /></div>
		</div>
	</div>
</template>

<style scoped>
	@reference '../../style.css';

	.tool {
		@apply grid size-7 shrink-0 place-items-center rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-40;
	}
	th {
		@apply h-8 border-b border-zinc-200 px-3 font-medium;
	}
	td {
		@apply px-3;
	}
</style>
