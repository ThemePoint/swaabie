<script setup lang="ts">
	import { computed, shallowRef, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Check, ChevronRight, ExternalLink } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import type { Capacity, KubeEvent, Overview } from '../../../shared/k8s';
	import type { CloudInfo } from '../../../shared/providers';
	import ToolsInfo from './ToolsInfo.vue';
	import NotConnected from '../workspace/NotConnected.vue';
	import { useClusters } from '../../composables/useClusters';
	import { openObject, openResource } from '../../composables/useResourceActions';
	import { environmentById, environmentName } from '../../composables/useEnvironments';
	import { useView } from '../../composables/useView';
	import { now } from '../../composables/useNow';
	import { formatAge, formatCpu, formatCount, formatMemory } from '../../format';

	const props = defineProps<{ cluster: Cluster; overview: Overview | null; error: string | null; loadedAt: Date | null }>();
	const { t, locale } = useI18n();
	const { statusOf, sessions, setNamespace } = useClusters();
	const connected = computed(() => statusOf(props.cluster.id) === 'connected');
	const session = computed(() => sessions.get(props.cluster.id));

	const { clusterSection } = useView();

	// ---- the cloud it runs on ----
	const cloud = shallowRef<CloudInfo | null>(null);
	watch(
		[() => props.cluster.id, connected],
		async ([id, on]) => {
			if (!on) return;
			const found = await window.api.k8s.cloud(id).catch(() => null);
			if (props.cluster.id === id) cloud.value = found;
		},
		{ immediate: true },
	);
	const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
	/** "Sa, So 03:00–07:00" in local time, from a rule in UTC. */
	function maintenanceText({ start, end, rrule = '' }: { start: string; end?: string; rrule?: string }): string {
		// As of today: the dates in the rule are old, and summer time may have begun or ended since.
		const today = (iso: string): Date => {
			const [d, from] = [new Date(), new Date(iso)];
			d.setUTCHours(from.getUTCHours(), from.getUTCMinutes(), 0, 0);
			return d;
		};
		const at = today(start);
		const time = (d: Date): string => d.toLocaleTimeString(locale.value, { hour: '2-digit', minute: '2-digit' });
		const days = /BYDAY=([A-Z,]+)/.exec(rrule)?.[1].split(',') ?? [];
		// The day may be another one here than in UTC.
		const names = days.filter(d => DAYS.includes(d)).map(d => new Date(at.getTime() + (DAYS.indexOf(d) - at.getUTCDay()) * 86_400_000).toLocaleDateString(locale.value, { weekday: 'short' }));
		const when = names.length && names.length < 7 ? names.join(', ') : t('cloud.daily');
		return `${when} ${time(at)}${end ? `–${time(today(end))}` : ''}`;
	}
	interface Detail {
		label: string;
		value: string;
		mono?: boolean;
	}
	const cloudDetails = computed<Detail[]>(() => {
		const c = cloud.value;
		if (!c) return [];
		const rows: [string, string | undefined, boolean?][] = [
			[t(`cloud.account.${c.provider}`), c.account, true],
			[t('cloud.resourceGroup'), c.resourceGroup, true],
			[t('cloud.region'), c.region, true],
			[t('cloud.zones'), c.zones.join(', '), true],
			[t('cloud.machines'), c.machines.map(m => `${m.count}× ${m.type}${m.spot ? ` (${m.spot === m.count ? 'Spot' : `${m.spot} Spot`})` : ''}`).join(', ')],
			[t('cloud.mode'), c.gke && (c.gke.autopilot ? 'Autopilot' : 'Standard')],
			[t('cloud.channel'), c.gke?.channel && c.gke.channel.charAt(0) + c.gke.channel.slice(1).toLowerCase()],
			[t('cloud.nodeVersions'), c.gke?.nodeVersions.join(', '), true],
			[t('cloud.upgradeTo'), c.gke?.upgradeTo, true],
			[t('cloud.maintenance'), c.gke?.maintenance && maintenanceText(c.gke.maintenance)],
			[t('cloud.endOfSupport'), c.gke?.endOfSupport && new Date(c.gke.endOfSupport).toLocaleDateString(locale.value, { dateStyle: 'medium' })],
		];
		return rows.flatMap(([label, value, mono]) => (value ? [{ label, value, mono }] : []));
	});

	const ATTENTION_SHOWN = 12;
	const attention = computed(() => props.overview?.attention.slice(0, ATTENTION_SHOWN) ?? []);

	interface Meter {
		label: string;
		capacity: Capacity;
		format: (n: number) => string;
	}
	const meters = computed<Meter[]>(() =>
		[
			{ label: 'CPU', capacity: props.overview?.cpu, format: formatCpu },
			{ label: t('clusterPage.memory'), capacity: props.overview?.memory, format: formatMemory },
		].filter((m): m is Meter => !!m.capacity?.allocatable),
	);
	const share = (value: number | null, of: number): number => Math.min(100, ((value ?? 0) / of) * 100);

	const counts = computed(() => {
		const o = props.overview;
		return [
			...(o?.nodes ? [{ type: 'nodes', label: 'Nodes', value: `${o.nodes.ready}/${o.nodes.total}`, detail: t('clusterPage.ready'), bad: o.nodes.ready < o.nodes.total }] : []),
			...(o?.pods
				? [
						{
							type: 'pods',
							label: 'Pods',
							value: formatCount(o.pods.running),
							detail: [t('clusterPage.running'), ...(['pending', 'failed', 'succeeded'] as const).filter(k => o.pods![k]).map(k => t(`clusterPage.${k}`, { n: o.pods![k] }))].join(' · '),
							bad: o.pods.failed > 0,
						},
					]
				: []),
		];
	});

	const maxMemory = computed(() => Math.max(1, ...(props.overview?.namespaces ?? []).map(n => n.memory ?? n.pods)));
	function openNamespace(name: string): void {
		setNamespace(props.cluster.id, name);
		openResource(props.cluster, 'pods');
	}
	/** An event's object, when its kind is one the cluster lists. */
	function openEvent(event: KubeEvent): void {
		const type = session.value?.types.find(x => x.kind === event.object?.kind && !x.custom) ?? session.value?.types.find(x => x.kind === event.object?.kind);
		if (type && event.object) openObject(props.cluster, { type: type.key, namespace: type.namespaced ? event.object.namespace : undefined, name: event.object.name });
	}

	const details = computed(() => {
		const c = props.cluster;
		const environment = environmentById(c.environment);
		return [
			{ label: t('clusterPage.details.server'), value: c.server, mono: true },
			{ label: t('clusterPage.details.auth'), value: c.authCommand ? `${t(`auth.kinds.${c.auth}`)} · ${c.authCommand}` : t(`auth.kinds.${c.auth}`) },
			...(c.context ? [{ label: t('clusterPage.details.context'), value: c.context, mono: true }] : []),
			...(session.value?.version ? [{ label: t('clusterPage.details.version'), value: session.value.version, mono: true }] : []),
			...(environment ? [{ label: t('explorer.environment'), value: environmentName(environment) }] : []),
			{ label: t('clusterPage.details.access'), value: t(c.readOnly ? 'clusterPage.details.readOnly' : 'clusterPage.details.readWrite') },
			...(c.namespace ? [{ label: 'Namespace', value: c.namespace, mono: true }] : []),
		];
	});
</script>

<template>
	<div class="h-full overflow-y-auto">
		<div class="@container flex max-w-6xl flex-col gap-8 px-6 py-5">
			<section>
				<h2 class="heading">
					{{ t('clusterPage.attention.title') }}
					<span v-if="loadedAt && connected" class="font-normal text-zinc-400 tabular-nums">{{ t('clusterPage.updated', { time: loadedAt.toLocaleTimeString() }) }}</span>
				</h2>
				<NotConnected v-if="!connected" class="border-y border-zinc-200" :cluster="cluster" />
				<p v-else-if="error" class="flex min-h-9 items-center border-y border-zinc-200 px-1 py-2 text-xs text-danger" data-selectable>{{ error }}</p>
				<p v-else-if="!overview" class="flex h-9 items-center border-y border-zinc-200 px-1 text-xs text-zinc-400">{{ t('clusterPage.attention.checking') }}</p>
				<ul v-else-if="attention.length || overview.failures.length" class="border-y border-zinc-200">
					<li v-for="item in attention" :key="`${item.kind}${item.ref.type}${item.ref.namespace}${item.ref.name}`" class="line">
						<button type="button" class="group flex h-9 w-full items-center gap-3 px-1 text-left hover:bg-zinc-50" @click="openObject(cluster, item.ref)">
							<span class="size-1.5 shrink-0 rounded-full" :class="item.tone === 'bad' ? 'bg-rose-500' : 'bg-amber-500'" />
							<span class="min-w-0 truncate text-zinc-900"
								><span v-if="item.ref.namespace" class="text-zinc-400">{{ item.ref.namespace }} / </span>{{ item.ref.name }}</span
							>
							<span class="ml-auto shrink-0 text-xs text-zinc-500 tabular-nums">{{ [t(`clusterPage.attention.${item.kind}`), item.detail].filter(Boolean).join(' · ') }}</span>
							<ChevronRight class="size-3.5 shrink-0 text-zinc-300 group-hover:text-zinc-500" />
						</button>
					</li>
					<li v-if="overview.attention.length > ATTENTION_SHOWN" class="line"
						><button type="button" class="w-full px-1 py-2 text-left text-xs text-zinc-500 hover:bg-zinc-50 hover:text-zinc-900" @click="clusterSection = 'findings'">{{
							t('clusterPage.attention.more', { n: overview.attention.length - ATTENTION_SHOWN }, overview.attention.length - ATTENTION_SHOWN)
						}}</button></li
					>
					<li v-for="failure in overview.failures" :key="failure" class="line flex min-h-9 items-center gap-3 px-1 py-2 text-xs text-zinc-500" data-selectable>
						<span class="size-1.5 shrink-0 rounded-full border border-zinc-300" />
						{{ t('clusterPage.attention.failed', { detail: failure }) }}
					</li>
				</ul>
				<p v-else class="flex h-9 items-center gap-2 border-y border-zinc-200 px-1 text-zinc-500"><Check class="size-3.5 text-zinc-400" />{{ t('clusterPage.attention.nothing') }}</p>
			</section>

			<div class="grid grid-cols-1 gap-8" :class="{ '@3xl:grid-cols-[minmax(0,1fr)_minmax(16rem,22rem)]': connected }">
				<div v-if="connected && overview" class="flex min-w-0 flex-col gap-8">
					<section>
						<h2 class="heading"
							>{{ t('clusterPage.capacity') }}<button type="button" class="ml-auto font-normal hover:text-zinc-900" @click="clusterSection = 'observability'">{{ t('clusterPage.allDetails') }}</button></h2
						>
						<div class="border-y border-zinc-200 text-xs">
							<button v-for="c in counts" :key="c.type" type="button" class="line grid h-9 w-full grid-cols-[6.5rem_4rem_minmax(0,1fr)_auto] items-center gap-3 px-1 text-left hover:bg-zinc-50" @click="openResource(cluster, c.type)">
								<span class="text-zinc-500">{{ c.label }}</span>
								<span class="font-medium tabular-nums" :class="c.bad ? 'text-rose-600' : 'text-zinc-900'">{{ c.value }}</span>
								<span class="truncate text-zinc-500 tabular-nums">{{ c.detail }}</span>
								<ChevronRight class="size-3.5 text-zinc-300" />
							</button>
							<div v-for="m in meters" :key="m.label" class="line grid min-h-9 grid-cols-[6.5rem_minmax(4rem,1fr)_auto] items-center gap-3 px-1 py-2">
								<span class="text-zinc-500">{{ m.label }}</span>
								<!-- Used (dark) in front of requested (light), both as a share of what the nodes can give. -->
								<span class="relative h-1.5 overflow-hidden rounded-full bg-zinc-100">
									<span class="absolute inset-y-0 left-0 rounded-full bg-zinc-300" :style="{ width: `${share(m.capacity.requested, m.capacity.allocatable)}%` }" />
									<span
										class="absolute inset-y-0 left-0 rounded-full"
										:class="share(m.capacity.used, m.capacity.allocatable) > 90 ? 'bg-rose-500' : 'bg-zinc-600'"
										:style="{ width: `${share(m.capacity.used, m.capacity.allocatable)}%` }"
									/>
								</span>
								<span class="text-right text-zinc-600 tabular-nums">
									<template v-if="m.capacity.used !== null">{{ t('clusterPage.used', { n: m.format(m.capacity.used) }) }} · </template>
									<template v-if="m.capacity.requested !== null">{{ t('clusterPage.requested', { n: m.format(m.capacity.requested) }) }} · </template>{{ m.format(m.capacity.allocatable) }}
								</span>
							</div>
						</div>
					</section>

					<section v-if="overview.namespaces.length">
						<h2 class="heading">Namespaces</h2>
						<ol class="border-y border-zinc-200">
							<li v-for="(n, i) in overview.namespaces" :key="n.name" class="line">
								<button type="button" class="grid h-8 w-full grid-cols-[minmax(0,14rem)_minmax(3rem,1fr)_4rem_5rem] items-center gap-3 px-1 text-left text-xs hover:bg-zinc-50" @click="openNamespace(n.name)">
									<span class="truncate font-mono text-zinc-800">{{ n.name }}</span>
									<span class="h-1 rounded-full bg-zinc-100"
										><span class="block h-full rounded-full" :class="i === 0 ? 'bg-zinc-500' : 'bg-zinc-300'" :style="{ width: `${Math.max(1.5, ((n.memory ?? n.pods) / maxMemory) * 100)}%` }"
									/></span>
									<span class="text-right text-zinc-500 tabular-nums">{{ t('clusterPage.podCount', { n: n.pods }, n.pods) }}</span>
									<span class="text-right text-zinc-600 tabular-nums">{{ n.memory === null ? '–' : formatMemory(n.memory) }}</span>
								</button>
							</li>
						</ol>
					</section>

					<section v-if="overview.warnings.length">
						<h2 class="heading">{{ t('clusterPage.warnings') }}</h2>
						<ul class="border-y border-zinc-200 text-xs">
							<li v-for="e in overview.warnings" :key="e.uid" class="line">
								<button type="button" class="grid w-full grid-cols-[minmax(0,1fr)_auto] gap-x-3 px-1 py-2 text-left hover:bg-zinc-50" @click="openEvent(e)">
									<span class="truncate text-zinc-900"
										><span class="font-medium">{{ e.reason }}</span> <span class="text-zinc-500">{{ e.object?.kind }} {{ e.object?.name }}</span></span
									>
									<span class="text-zinc-400 tabular-nums">{{ e.count > 1 ? `${formatCount(e.count)}× · ` : '' }}{{ formatAge(e.lastSeen, now) }}</span>
									<span class="col-span-2 truncate text-zinc-500" :title="e.message">{{ e.message }}</span>
								</button>
							</li>
						</ul>
					</section>
				</div>

				<div class="flex min-w-0 flex-col gap-8" :class="{ 'max-w-xl': !connected }">
					<section>
						<h2 class="heading">{{ t('clusterPage.details.title') }}</h2>
						<dl class="border-y border-zinc-200 text-xs">
							<div v-for="row in details" :key="row.label" class="line grid min-h-8 grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-3 px-1 py-1.5">
								<dt class="text-zinc-500">{{ row.label }}</dt>
								<dd class="break-words text-zinc-800" :class="{ 'font-mono': row.mono }" data-selectable>{{ row.value }}</dd>
							</div>
						</dl>
					</section>
					<ToolsInfo v-if="connected" :key="cluster.id" :cluster="cluster" />
					<section v-if="cloud && connected">
						<h2 class="heading">
							{{ t(`cloud.name.${cloud.provider}`) }}
							<a v-if="cloud.consoleUrl" :href="cloud.consoleUrl" target="_blank" class="ml-auto inline-flex items-center gap-1 font-normal text-zinc-500 hover:text-zinc-900">{{ t('cloud.console') }}<ExternalLink class="size-3" /></a>
						</h2>
						<dl class="border-y border-zinc-200 text-xs">
							<div v-for="row in cloudDetails" :key="row.label" class="line grid min-h-8 grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-3 px-1 py-1.5">
								<dt class="text-zinc-500">{{ row.label }}</dt>
								<dd class="break-words text-zinc-800" :class="{ 'font-mono': row.mono }" data-selectable>{{ row.value }}</dd>
							</div>
							<p v-if="cloud.error" class="px-1 py-1.5 break-words text-zinc-500" data-selectable>{{ t('cloud.failed', { error: cloud.error }) }}</p>
						</dl>
					</section>
				</div>
			</div>
		</div>
	</div>
</template>

<style scoped>
	@reference '../../style.css';

	.heading {
		@apply mb-1.5 flex h-6 items-center gap-2 text-xs font-medium text-zinc-500;
	}
	.line {
		@apply border-b border-zinc-900/[0.06] last:border-b-0;
	}
</style>
