<script setup lang="ts">
	import { computed, ref, shallowRef, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import type { Cluster } from '../../../shared/ipc';
	import type { ObjectRef } from '../../../shared/k8s';
	import type { CheckEnd, CheckResult, DirectionView, FlowDirection, NetworkReport, NetworkTarget, Protocol } from '../../../shared/netpol';
	import RuleLines from './RuleLines.vue';
	import UiSelect from '../ui/UiSelect.vue';
	import { useClusters } from '../../composables/useClusters';
	import { usePolling } from '../../composables/usePolling';
	import { changes, openObject } from '../../composables/useResourceActions';
	import { cleanError } from '../../errors';

	/** Who may talk to an object and whom it may talk to, as its NetworkPolicies say. */
	const props = defineProps<{ cluster: Cluster; target: ObjectRef; visible: boolean }>();
	const { t } = useI18n();
	const { statusOf } = useClusters();
	const active = (): boolean => props.visible && statusOf(props.cluster.id) === 'connected';

	const report = shallowRef<NetworkReport | null>(null);
	const error = ref<string | null>(null);
	async function load(): Promise<void> {
		try {
			report.value = await window.api.netpol.report(props.cluster.id, { ...props.target });
			error.value = null;
		} catch (err) {
			if (active()) error.value = cleanError(err);
		}
	}
	usePolling(load, active, 30_000);
	watch(changes, () => active() && void load());

	const directions = computed(() => (report.value ? (['ingress', 'egress'] as const).map(id => ({ id, view: report.value![id] })) : []));
	const headline = (id: FlowDirection, view: DirectionView): string => t(`netpol.${view.restricted === 'none' ? 'open' : view.rules.length ? 'only' : 'closed'}.${id}`);

	const notes = computed(() => {
		const r = report.value;
		if (!r) return [];
		const others = r.others.map(o => (o.count === null ? t('netpol.othersUnreadable', { kind: o.kind }) : `${o.kind} (${o.count})`));
		return [
			...(r.dnsBlocked ? [{ tone: 'bg-rose-500', text: t('netpol.dns') }] : []),
			...(r.hostNetwork ? [{ tone: 'bg-amber-500', text: t('netpol.hostNetwork') }] : []),
			...(others.length ? [{ tone: 'bg-amber-500', text: t('netpol.others', { list: others.join(', ') }) }] : []),
			...(r.unsure ? [{ tone: 'bg-amber-500', text: t('netpol.unsure') }] : []),
			...(r.partial ? [{ tone: 'bg-zinc-400', text: t('netpol.partial') }] : []),
		];
	});

	// ---- one connection ----
	const ADDRESS = 'address';
	const keyOf = (r: ObjectRef): string => `${r.type}/${r.namespace ?? ''}/${r.name}`;
	const targets = shallowRef<NetworkTarget[]>([]);
	const way = ref<'from' | 'to'>('from');
	const ways = computed(() => (['from', 'to'] as const).map(value => ({ value, label: t(`netpol.check.${value}`) })));
	const other = ref<string>('');
	const ip = ref<string>('');
	const port = ref<string>('');
	const protocol = ref<Protocol>('TCP');
	const PROTOCOLS = (['TCP', 'UDP', 'SCTP'] as const).map(value => ({ value, label: value }));
	watch(
		active,
		async on => {
			if (on && !targets.value.length) targets.value = await window.api.netpol.targets(props.cluster.id, props.target.namespace ?? '').catch(() => []);
		},
		{ immediate: true },
	);
	const options = computed(() => [
		{ value: ADDRESS, label: t('netpol.check.address') },
		...targets.value.filter(x => keyOf(x.ref) !== keyOf(props.target)).map(x => ({ value: keyOf(x.ref), label: [x.ref.namespace, x.ref.name].filter(Boolean).join(' / '), detail: x.kind })),
	]);
	/** The end that is connected to has the ports. */
	const ports = computed(() => {
		const goal = way.value === 'from' ? other.value : keyOf(props.target);
		return targets.value.find(x => keyOf(x.ref) === goal)?.ports.slice(0, 8) ?? [];
	});
	function takePort(p: { port: number; protocol: Protocol }): void {
		port.value = String(p.port);
		protocol.value = p.protocol;
	}
	watch([other, way, ports], () => {
		const number = Number(port.value);
		if (ports.value.length && !ports.value.some(p => p.port === number)) takePort(ports.value[0]);
	});
	const ready = computed(() => active() && /^\d+$/.test(port.value.trim()) && (other.value === ADDRESS ? !!ip.value.trim() : !!other.value));
	const result = shallowRef<(CheckResult & { from: string; to: string; asked: number }) | null>(null);
	const checkError = ref<string | null>(null);
	const checking = ref<boolean>(false);
	watch([way, other, ip, port, protocol], () => {
		result.value = null;
		checkError.value = null;
	});
	async function check(): Promise<void> {
		if (!ready.value || checking.value) return;
		const chosen = targets.value.find(x => keyOf(x.ref) === other.value);
		const end: CheckEnd = other.value === ADDRESS ? { ip: ip.value.trim() } : { ref: { ...chosen!.ref } };
		const self: CheckEnd = { ref: { ...props.target } };
		const names = [props.target.name, 'ip' in end ? end.ip : end.ref.name];
		const from = way.value === 'from';
		const asked = Number(port.value);
		checking.value = true;
		checkError.value = null;
		try {
			const found = await window.api.netpol.check(props.cluster.id, from ? self : end, from ? end : self, { port: asked, protocol: protocol.value });
			result.value = { ...found, from: names[from ? 0 : 1], to: names[from ? 1 : 0], asked };
		} catch (err) {
			checkError.value = cleanError(err);
		} finally {
			checking.value = false;
		}
	}
	/** Why, side by side, each with the policies to look at. */
	const reasons = computed(() => {
		const r = result.value;
		if (!r?.verdict) return [];
		const { egress, ingress } = r.verdict;
		const found: { text: string; policies: ObjectRef[] }[] = [];
		if (egress && !egress.allowed) found.push({ text: t('netpol.check.blockedOut', { name: r.from }), policies: egress.policies });
		if (ingress && !ingress.allowed) found.push({ text: t('netpol.check.blockedIn', { name: r.to }), policies: ingress.policies });
		if (found.length) return found;
		const by = [...new Map([egress?.by, ingress?.by].filter(p => !!p).map(p => [p.namespace + '/' + p.name, p])).values()];
		return [by.length ? { text: t('netpol.check.allowedBy'), policies: by } : { text: t('netpol.check.free'), policies: [] }];
	});
	const DOT = { yes: 'bg-emerald-500', no: 'bg-rose-500', mixed: 'bg-amber-500', noPods: 'bg-zinc-400' } as const;
	const byAddress = computed(() => !!(result.value?.verdict?.allowed && (result.value.verdict.egress?.byAddress || result.value.verdict.ingress?.byAddress)));
</script>

<template>
	<div class="h-full overflow-y-auto" data-network>
		<p v-if="error" class="border-b border-zinc-200 bg-danger-soft px-4 py-2 font-mono text-xs text-danger" data-selectable>{{ error }}</p>
		<p v-if="!report" class="px-4 py-4 text-xs text-zinc-400">{{ error ? '' : t('netpol.loading') }}</p>
		<div v-else class="flex flex-col gap-6 px-4 py-4 text-xs">
			<ul v-if="notes.length" class="flex flex-col gap-1.5">
				<li v-for="n in notes" :key="n.text" class="flex items-start gap-2 leading-relaxed text-zinc-700" data-selectable><span class="mt-[6px] size-1.5 shrink-0 rounded-full" :class="n.tone" />{{ n.text }}</li>
			</ul>
			<p v-if="!report.pods" class="text-zinc-500">{{ t('netpol.noPods') }}</p>
			<template v-else>
				<section data-check>
					<h3 class="section-title">{{ t('netpol.check.title') }}</h3>
					<form class="flex flex-wrap items-center gap-2" @submit.prevent="check">
						<UiSelect v-model="way" :options="ways" :label="t('netpol.check.direction')" />
						<UiSelect v-model="other" searchable :options="options" :label="t('netpol.check.other')" :placeholder="t('netpol.check.choose')" />
						<input v-if="other === ADDRESS" v-model="ip" type="text" class="field w-36" placeholder="203.0.113.7" spellcheck="false" :aria-label="t('netpol.check.ip')" />
						<label class="flex items-center gap-1.5 text-zinc-500">{{ t('netpol.check.port') }}<input v-model="port" type="text" inputmode="numeric" maxlength="5" class="field w-16" /></label>
						<UiSelect v-model="protocol" :options="PROTOCOLS" :label="t('netpol.check.protocol')" />
						<button type="submit" class="btn-primary h-8! rounded-md! px-3! text-xs" :disabled="!ready || checking">{{ t('netpol.check.run') }}</button>
					</form>
					<p v-if="ports.length > 1" class="mt-2 flex flex-wrap gap-1">
						<button
							v-for="p in ports"
							:key="`${p.port}${p.protocol}`"
							type="button"
							class="rounded px-1.5 py-0.5 font-mono text-[11px] hover:bg-zinc-100 hover:text-zinc-900"
							:class="port === String(p.port) && protocol === p.protocol ? 'bg-zinc-100 text-zinc-900' : 'text-zinc-500'"
							@click="takePort(p)"
							>{{ p.port }}/{{ p.protocol }}{{ p.name ? ` ${p.name}` : '' }}</button
						>
					</p>
					<p v-if="checkError" class="mt-3 text-danger" data-selectable>{{ checkError }}</p>
					<div v-if="result" class="mt-3 flex items-start gap-2.5 rounded-lg border border-zinc-200 px-3 py-2.5" role="status" data-result>
						<span class="mt-[5px] size-1.5 shrink-0 rounded-full" :class="DOT[result.answer]" />
						<div class="min-w-0 flex-1" data-selectable>
							<p class="font-medium break-words text-zinc-900">{{ t(`netpol.check.${result.answer}`, { from: result.from, to: result.to, port: result.asked }) }}</p>
							<p v-for="r in reasons" :key="r.text" class="mt-0.5 flex flex-wrap gap-x-2 text-zinc-600">
								<span>{{ r.text }}</span>
								<button v-for="p in r.policies" :key="`${p.namespace}/${p.name}`" type="button" class="link" @click="openObject(cluster, p)">{{ p.name }}</button>
							</p>
							<p v-if="result.verdict && result.port !== result.asked" class="mt-0.5 text-zinc-500">{{ t('netpol.check.targetPort', { port: result.port }) }}</p>
							<p v-if="byAddress" class="mt-0.5 text-amber-700">{{ t('netpol.check.byAddress') }}</p>
							<p v-if="result.unsure" class="mt-0.5 text-amber-700">{{ t('netpol.unsure') }}</p>
							<p v-if="result.hostNetwork" class="mt-0.5 text-amber-700">{{ t('netpol.hostNetwork') }}</p>
						</div>
					</div>
				</section>

				<section v-for="d in directions" :key="d.id" :data-direction="d.id">
					<h3 class="section-title"
						>{{ t(`netpol.${d.id}`) }}<span class="ml-2 font-normal text-zinc-500">{{ headline(d.id, d.view) }}{{ d.view.restricted === 'some' ? ` ${t('netpol.some')}` : '' }}</span></h3
					>
					<p v-if="d.view.restricted !== 'none' && !d.view.rules.length" class="flex flex-wrap gap-x-3">
						<button v-for="p in d.view.policies" :key="p.name" type="button" class="link" @click="openObject(cluster, p)">{{ p.name }}</button>
					</p>
					<RuleLines :cluster="cluster" :namespace="target.namespace" :direction="d.id" :rules="d.view.rules" />
				</section>
			</template>
			<p class="leading-relaxed text-zinc-500">{{ t('netpol.honest') }}</p>
		</div>
	</div>
</template>

<style scoped>
	@reference '../../style.css';

	.section-title {
		@apply mb-1.5 text-xs font-medium text-zinc-900;
	}
	.link {
		@apply max-w-full truncate text-zinc-600 underline decoration-zinc-300 underline-offset-2 hover:text-zinc-900;
	}
	.field {
		@apply h-8 rounded-md border border-zinc-200 bg-white px-2 font-mono text-xs text-zinc-900 outline-none placeholder:text-zinc-400 focus:border-zinc-400;
	}
</style>
