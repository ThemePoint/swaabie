<script setup lang="ts">
	import { computed, ref, shallowRef, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import type { Cluster } from '../../../shared/ipc';
	import type { KubeObject, ObjectRef } from '../../../shared/k8s';
	import type { PolicyReport } from '../../../shared/netpol';
	import RuleLines from './RuleLines.vue';
	import { useClusters } from '../../composables/useClusters';
	import { usePolling } from '../../composables/usePolling';
	import { openObject } from '../../composables/useResourceActions';
	import { cleanError } from '../../errors';
	import { iconOf } from '../../resourceInfo';

	/** What one NetworkPolicy does, in plain words: whom it is for, who may come in and where they may go. */
	const props = defineProps<{ cluster: Cluster; target: ObjectRef; object: KubeObject; visible: boolean }>();
	const { t } = useI18n();
	const { statusOf } = useClusters();
	const active = (): boolean => props.visible && statusOf(props.cluster.id) === 'connected';
	const report = shallowRef<PolicyReport | null>(null);
	const error = ref<string | null>(null);
	async function load(): Promise<void> {
		try {
			report.value = await window.api.netpol.policy(props.cluster.id, { ...props.target });
			error.value = null;
		} catch (err) {
			if (active()) error.value = cleanError(err);
		}
	}
	usePolling(load, active, 30_000);
	watch(
		() => props.object.metadata.resourceVersion,
		() => active() && void load(),
	);

	const names = (refs: ObjectRef[]): string => refs.map(r => r.name).join(', ');
	const notes = computed(() => {
		const r = report.value;
		if (!r) return [];
		return [
			...(!r.total ? [{ tone: 'bg-amber-500', text: t(r.selector ? 'policy.noPods' : 'policy.emptyNamespace', { selector: r.selector }) }] : []),
			...(r.dnsBlocked.length ? [{ tone: 'bg-rose-500', text: t('policy.dns', { list: names(r.dnsBlocked) }) }] : []),
			...(r.missingPorts.length ? [{ tone: 'bg-amber-500', text: t('policy.missingPorts', { list: r.missingPorts.join(', ') }, r.missingPorts.length) }] : []),
			...(r.hostNetwork ? [{ tone: 'bg-amber-500', text: t('netpol.hostNetwork') }] : []),
			...(r.unsure ? [{ tone: 'bg-amber-500', text: t('netpol.unsure') }] : []),
			...(r.partial ? [{ tone: 'bg-zinc-400', text: t('netpol.partial') }] : []),
		];
	});
	const directions = computed(() => (report.value ? (['ingress', 'egress'] as const).map(id => ({ id, rules: report.value![id] })) : []));
</script>

<template>
	<p v-if="error" class="text-danger" data-selectable>{{ error }}</p>
	<p v-else-if="!report" class="text-zinc-400">{{ t('netpol.loading') }}</p>
	<template v-else>
		<ul v-if="notes.length" class="flex flex-col gap-1.5" data-policy-notes>
			<li v-for="n in notes" :key="n.text" class="flex items-start gap-2 leading-relaxed text-zinc-700" data-selectable><span class="mt-[6px] size-1.5 shrink-0 rounded-full" :class="n.tone" />{{ n.text }}</li>
		</ul>
		<section data-policy-targets>
			<h3 class="section-title"
				>{{ t('policy.appliesTo') }}<span class="ml-2 font-normal text-zinc-500">{{ report.selector || t('policy.everyPod') }}</span></h3
			>
			<ul v-if="report.targets.length" class="border-t border-zinc-200">
				<li v-for="r in report.targets" :key="`${r.type}/${r.name}`" class="border-b border-zinc-100">
					<button type="button" class="flex h-8 w-full items-center gap-2 rounded px-1 text-left hover:bg-zinc-50" @click="openObject(cluster, r)">
						<component :is="iconOf(r.type)" class="size-3.5 shrink-0 text-zinc-400" /><span class="truncate font-medium text-zinc-900" :title="r.name">{{ r.name }}</span>
					</button>
				</li>
			</ul>
			<p v-if="report.total > report.targets.length" class="mt-1 px-1 text-zinc-500">{{ t('netpol.more', { n: report.total - report.targets.length }) }}</p>
			<p v-if="report.also.length" class="mt-2 flex flex-wrap gap-x-2 px-1 text-zinc-500">
				<span>{{ t('policy.also') }}</span>
				<button v-for="p in report.also" :key="p.name" type="button" class="link" @click="openObject(cluster, p)">{{ p.name }}</button>
			</p>
		</section>
		<section v-for="d in directions" :key="d.id" :data-direction="d.id">
			<h3 class="section-title"
				>{{ t(`netpol.${d.id}`) }}<span class="ml-2 font-normal text-zinc-500">{{ d.rules ? t(`netpol.${d.rules.length ? 'only' : 'closed'}.${d.id}`) : t('policy.silent') }}</span></h3
			>
			<RuleLines v-if="d.rules?.length" :cluster="cluster" :namespace="target.namespace" :direction="d.id" :rules="d.rules" single />
		</section>
	</template>
</template>

<style scoped>
	@reference '../../style.css';

	.section-title {
		@apply mb-1.5 text-xs font-medium text-zinc-900;
	}
	.link {
		@apply max-w-full truncate text-zinc-600 underline decoration-zinc-300 underline-offset-2 hover:text-zinc-900;
	}
</style>
