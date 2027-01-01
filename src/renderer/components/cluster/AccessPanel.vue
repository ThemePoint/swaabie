<script setup lang="ts">
	import { computed, ref, shallowRef, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Check, Minus } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import { ACCESS_VERBS, type AccessReport } from '../../../shared/insights';
	import NamespaceSelect from '../resources/NamespaceSelect.vue';
	import NotConnected from '../workspace/NotConnected.vue';
	import { useClusters } from '../../composables/useClusters';
	import { openResource } from '../../composables/useResourceActions';
	import { cleanError } from '../../errors';
	import { iconOf, labelOf } from '../../resourceInfo';

	/** What the signed-in user may do in this cluster. */
	const props = defineProps<{ cluster: Cluster }>();
	const { t } = useI18n();
	const { sessions, statusOf, namespaceOf } = useClusters();
	const connected = computed(() => statusOf(props.cluster.id) === 'connected');
	const namespace = computed(() => namespaceOf(props.cluster.id));

	const report = shallowRef<AccessReport | null>(null);
	const error = ref<string | null>(null);
	let request = 0;
	async function load(): Promise<void> {
		if (!connected.value) return;
		const own = ++request;
		try {
			const found = await window.api.k8s.access(props.cluster.id, namespace.value);
			if (own !== request) return;
			report.value = found;
			error.value = null;
		} catch (err) {
			if (own === request) error.value = cleanError(err);
		}
	}
	defineExpose({ load });
	watch([connected, namespace], () => void load(), { immediate: true });

	const typeOf = (key: string) => sessions.get(props.cluster.id)?.types.find(x => x.key === key);
	const groups = computed(() => {
		const rows = report.value?.rows ?? [];
		return [
			{ title: t('access.resources'), rows: rows.filter(r => typeOf(r.type)?.namespaced) },
			{ title: t('access.clusterWide'), rows: rows.filter(r => !typeOf(r.type)?.namespaced) },
		].filter(g => g.rows.length);
	});
	const word = (allowed: boolean | null): string => t(allowed === null ? 'access.unknown' : allowed ? 'access.yes' : 'access.no');
</script>

<template>
	<NotConnected v-if="!connected && !report" :cluster="cluster" />
	<div v-else class="flex h-full min-h-0 flex-col">
		<div class="flex min-h-10 shrink-0 items-center gap-3 border-b border-zinc-200 px-4 text-xs"><NamespaceSelect :cluster="cluster" /></div>
		<div class="min-h-0 flex-1 overflow-y-auto">
			<div class="flex max-w-3xl flex-col gap-6 px-6 py-5 text-xs">
				<p v-if="error" class="rounded-md bg-danger-soft px-3 py-2 text-danger" data-selectable>{{ error }}</p>
				<p v-if="!report" class="text-zinc-400">{{ error ? '' : t('access.loading') }}</p>
				<template v-else>
					<div>
						<dl v-if="report.user" class="grid grid-cols-[9rem_minmax(0,1fr)] gap-x-4 gap-y-1.5" data-selectable>
							<dt class="text-zinc-500">{{ t('access.user') }}</dt>
							<dd class="font-mono break-all text-zinc-800">{{ report.user.name }}</dd>
							<template v-if="report.user.groups.length">
								<dt class="text-zinc-500">{{ t('access.groups') }}</dt>
								<dd class="font-mono break-words text-zinc-800">{{ report.user.groups.join(', ') }}</dd>
							</template>
						</dl>
						<p v-if="report.admin" class="mt-3 text-zinc-900">{{ t('access.admin') }}</p>
						<p v-else-if="!namespace" class="mt-3 text-zinc-500">{{ t('access.scopeAll') }}</p>
						<p v-if="cluster.readOnly" class="mt-1 text-zinc-500">{{ t('access.readOnly') }}</p>
					</div>

					<section v-for="g in groups" :key="g.title">
						<table class="w-full table-fixed">
							<thead>
								<tr class="text-left text-zinc-500">
									<th class="pb-2 font-medium text-zinc-900">{{ g.title }}</th>
									<th v-for="v in ACCESS_VERBS" :key="v" class="w-20 pb-2 text-center font-normal">{{ t(`access.verbs.${v}`) }}</th>
								</tr>
							</thead>
							<tbody class="border-y border-zinc-200">
								<tr v-for="r in g.rows" :key="r.type" class="h-8 border-b border-zinc-900/[0.06] last:border-b-0">
									<td>
										<button type="button" class="flex max-w-full items-center gap-2 px-1 text-left text-zinc-900 hover:underline" @click="openResource(cluster, r.type)">
											<component :is="iconOf(r.type)" class="size-3.5 shrink-0 text-zinc-400" /><span class="truncate">{{ typeOf(r.type) ? labelOf(typeOf(r.type)!) : r.type }}</span>
										</button>
									</td>
									<td v-for="v in ACCESS_VERBS" :key="v" :title="word(r.verbs[v])">
										<Check v-if="r.verbs[v]" class="mx-auto size-3.5 text-emerald-600" :aria-label="word(true)" />
										<Minus v-else-if="r.verbs[v] === false" class="mx-auto size-3.5 text-zinc-300" :aria-label="word(false)" />
										<span v-else class="block text-center text-zinc-400" :aria-label="word(null)">?</span>
									</td>
								</tr>
							</tbody>
						</table>
					</section>

					<section>
						<h3 class="mb-2 font-medium text-zinc-900">{{ t('access.pods') }}</h3>
						<ul class="border-y border-zinc-200">
							<li v-for="x in report.extras" :key="x.id" class="flex h-8 items-center gap-2 border-b border-zinc-900/[0.06] px-1 last:border-b-0" :class="x.allowed === false ? 'text-zinc-400' : 'text-zinc-900'">
								<span class="flex-1">{{ t(`access.extras.${x.id}`) }}</span>
								<span class="text-zinc-500">{{ word(x.allowed) }}</span>
							</li>
						</ul>
					</section>
				</template>
			</div>
		</div>
	</div>
</template>
