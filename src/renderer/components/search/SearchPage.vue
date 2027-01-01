<script setup lang="ts">
	import { computed, onMounted, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { LoaderCircle, Search, X } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import type { SearchHit } from '../../../shared/insights';
	import ClusterBadge from '../ui/ClusterBadge.vue';
	import EnvironmentBadge from '../ui/EnvironmentBadge.vue';
	import { useClusters } from '../../composables/useClusters';
	import { openObject } from '../../composables/useResourceActions';
	import { useSearch } from '../../composables/useSearch';
	import { useView } from '../../composables/useView';
	import { formatCount } from '../../format';
	import { iconOf, TONE_DOT } from '../../resourceInfo';

	/** One field over the objects of all connected clusters, by name, kind or image. */
	const { t } = useI18n();
	const { clusters, statusOf, connect } = useClusters();
	const { query, answers, start, tooShort } = useSearch();
	const { closeSettings } = useView();

	const input = ref<HTMLInputElement | null>(null);
	onMounted(() => {
		input.value?.focus();
		input.value?.select();
		// Coming back: what is shown may be old.
		start();
	});

	const connected = computed(() => clusters.value.filter(c => statusOf(c.id) === 'connected'));
	const others = computed(() => clusters.value.filter(c => statusOf(c.id) !== 'connected'));
	watch(
		() => connected.value.map(c => c.id).join(),
		() => start(),
	);
	const searching = computed(() => connected.value.some(c => answers.get(c.id) && !answers.get(c.id)!.result && !answers.get(c.id)!.error));
	const total = computed(() => [...answers.values()].reduce((n, a) => n + (a.result?.total ?? 0), 0));

	const SHOWN = 30;
	const complete = ref<Set<string>>(new Set());
	watch(query, () => (complete.value = new Set()));
	const shown = (c: Cluster): SearchHit[] => {
		const hits = answers.get(c.id)?.result?.hits ?? [];
		return complete.value.has(c.id) ? hits : hits.slice(0, SHOWN);
	};
	/** The name and tag; the registry in front says little. */
	const short = (image: string): string => image.slice(image.lastIndexOf('/') + 1);
</script>

<template>
	<div class="flex h-full flex-col">
		<div class="flex h-11 shrink-0 items-center gap-2.5 border-b border-zinc-200 pr-2 pl-4">
			<Search class="size-4 shrink-0 text-zinc-400" />
			<input
				ref="input"
				v-model="query"
				type="text"
				spellcheck="false"
				autocomplete="off"
				class="min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-zinc-400"
				:placeholder="t('search.placeholder')"
				:aria-label="t('search.title')"
				@keydown.esc="query ? (query = '') : closeSettings()"
			/>
			<LoaderCircle v-if="searching" class="size-3.5 animate-spin text-zinc-400" />
			<span v-else-if="!tooShort() && connected.length" class="text-xs text-zinc-500 tabular-nums" role="status">{{ t('search.count', { n: formatCount(total) }, total) }}</span>
			<button type="button" class="grid size-7 place-items-center rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900" :title="t('search.close')" @click="closeSettings"><X class="size-4" /></button>
		</div>

		<div class="min-h-0 flex-1 overflow-y-auto">
			<div class="flex max-w-5xl flex-col gap-6 px-6 py-5 text-xs">
				<p v-if="!connected.length" class="text-zinc-500">{{ t('search.noClusters') }}</p>
				<p v-else-if="tooShort()" class="text-zinc-500">{{ t('search.hint') }}</p>
				<template v-else>
					<section v-for="c in connected" :key="c.id" :data-search-cluster="c.name">
						<h2 class="mb-2 flex items-center gap-2">
							<ClusterBadge :cluster="c" />
							<span class="font-medium text-zinc-900">{{ c.name }}</span>
							<EnvironmentBadge v-if="c.environment" :environment="c.environment" short />
							<span v-if="answers.get(c.id)?.result" class="text-zinc-400 tabular-nums">{{ formatCount(answers.get(c.id)!.result!.total) }}</span>
							<span v-if="answers.get(c.id)?.result?.failed" class="ml-auto text-zinc-400">{{ t('search.failed', { n: answers.get(c.id)!.result!.failed }, answers.get(c.id)!.result!.failed) }}</span>
						</h2>
						<p v-if="answers.get(c.id)?.error" class="text-danger" data-selectable>{{ answers.get(c.id)!.error }}</p>
						<p v-else-if="!answers.get(c.id)?.result" class="text-zinc-400">{{ t('search.searching') }}</p>
						<p v-else-if="!answers.get(c.id)!.result!.hits.length" class="text-zinc-500">{{ t('search.none') }}</p>
						<template v-else>
							<ul class="border-y border-zinc-200">
								<li v-for="h in shown(c)" :key="`${h.ref.type}/${h.ref.namespace}/${h.ref.name}`" class="border-b border-zinc-900/[0.06] last:border-b-0">
									<button
										type="button"
										class="flex h-9 w-full items-center gap-3 px-1 text-left outline-none hover:bg-zinc-50 focus-visible:ring-2 focus-visible:ring-zinc-400"
										@click="openObject(c, h.ref, $event.metaKey || $event.ctrlKey)"
									>
										<component :is="iconOf(h.ref.type)" class="size-3.5 shrink-0 text-zinc-400" />
										<span class="min-w-0 flex-1 truncate text-zinc-900" :title="[h.ref.namespace, h.ref.name].filter(Boolean).join(' / ')"
											><span v-if="h.ref.namespace" class="text-zinc-400">{{ h.ref.namespace }} / </span>{{ h.ref.name }}</span
										>
										<span v-if="h.images.length" class="max-w-[45%] shrink-0 truncate font-mono text-[11px] text-zinc-600" :title="h.images.join('\n')">{{ h.images.map(short).join(', ') }}</span>
										<span v-if="h.tone" class="size-1.5 shrink-0 rounded-full" :class="TONE_DOT[h.tone]" />
										<span class="w-32 shrink-0 truncate text-right text-zinc-500">{{ h.kind }}</span>
									</button>
								</li>
							</ul>
							<button v-if="answers.get(c.id)!.result!.hits.length > shown(c).length" type="button" class="mt-1 rounded px-1 py-1 text-zinc-500 hover:text-zinc-900" @click="complete.add(c.id)">{{
								t('findings.showAll', { n: formatCount(answers.get(c.id)!.result!.hits.length) })
							}}</button>
							<p v-else-if="answers.get(c.id)!.result!.total > shown(c).length" class="mt-1 px-1 text-zinc-400">{{ t('search.first', { n: shown(c).length }) }}</p>
						</template>
					</section>
				</template>
				<section v-if="others.length">
					<h2 class="mb-2 text-zinc-500">{{ t('search.notConnected') }}</h2>
					<ul>
						<li v-for="c in others" :key="c.id" class="flex h-8 items-center gap-2">
							<ClusterBadge :cluster="c" />
							<span class="truncate text-zinc-700">{{ c.name }}</span>
							<button
								type="button"
								class="ml-2 font-medium text-zinc-700 underline decoration-zinc-300 underline-offset-2 hover:text-zinc-900 disabled:no-underline disabled:opacity-50"
								:disabled="statusOf(c.id) === 'connecting'"
								@click="connect(c.id)"
								>{{ t(statusOf(c.id) === 'connecting' ? 'status.connecting' : 'overview.connect') }}</button
							>
						</li>
					</ul>
				</section>
			</div>
		</div>
	</div>
</template>
