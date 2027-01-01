<script setup lang="ts">
	import { computed, ref, shallowRef } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { AlignLeft, ChevronRight, Copy, Eye, EyeOff, Plug, SquareTerminal } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import { includes, POD_OWNERS, selectorOf, type KubeObject, type ObjectRef, type ResourceTable, type TableRow } from '../../../shared/k8s';
	import { managerOf } from '../../../shared/managers';
	import DiagnosisBox from './DiagnosisBox.vue';
	import NamespaceContents from './NamespaceContents.vue';
	import BrandMark from '../ui/BrandMark.vue';
	import { containersOf, factsOf, portsOf } from './objectFacts';
	import { useClusters } from '../../composables/useClusters';
	import { HELM_RELEASES } from '../../../shared/insights';
	import { may, titleOf } from '../../composables/useAccess';
	import { copyToClipboard } from '../../composables/useClipboard';
	import { usePolling } from '../../composables/usePolling';
	import { forwardDialog, openLogs, openObject, openShell } from '../../composables/useResourceActions';
	import { now } from '../../composables/useNow';
	import { formatAge, formatDateTime, formatBytes } from '../../format';
	import { rowTone, TONE_DOT, TONE_TEXT } from '../../resourceInfo';

	const props = defineProps<{ cluster: Cluster; target: ObjectRef; object: KubeObject; visible: boolean }>();
	const { t } = useI18n();
	const { sessions, statusOf } = useClusters();
	const types = computed(() => sessions.get(props.cluster.id)?.types ?? []);
	const writable = computed(() => !props.cluster.readOnly);

	const facts = computed(() => factsOf(props.object, types.value));
	const manager = computed(() => managerOf(props.object.metadata));
	const helmRelease = computed<ObjectRef | null>(() => {
		const notes = props.object.metadata.annotations ?? {};
		const name = notes['meta.helm.sh/release-name'] as string | undefined;
		return manager.value?.tool === 'helm' && name ? { type: HELM_RELEASES, namespace: notes['meta.helm.sh/release-namespace'] ?? props.target.namespace, name } : null;
	});
	const containers = computed(() => containersOf(props.object));
	const ports = computed(() => (props.object.kind === 'Service' ? portsOf(props.object) : []));
	const DIAGNOSED = ['pods', 'deployments.apps', 'statefulsets.apps', 'daemonsets.apps', 'replicasets.apps', 'jobs.batch', 'persistentvolumeclaims'];
	const isPod = computed(() => props.target.type === 'pods');

	interface Condition {
		type: string;
		status: string;
		reason?: string;
		message?: string;
		lastTransitionTime?: string;
	}
	const conditions = computed<Condition[]>(() => (Array.isArray(props.object.status?.conditions) ? props.object.status.conditions : []));
	/** Conditions that are fine when they are false. */
	const NEGATIVE = /Pressure|Unavailable|Failure|Failed|Stalled|Degraded|Disrupt/;
	const conditionOk = (c: Condition): boolean => (NEGATIVE.test(c.type) ? c.status === 'False' : c.status === 'True');

	// ---- the pods behind a workload, a service or on a node ----
	const podSelector = computed<{ labelSelector?: string; fieldSelector?: string } | null>(() => {
		if (props.target.type === 'nodes') return { fieldSelector: `spec.nodeName=${props.target.name}` };
		if (!includes(POD_OWNERS, props.target.type)) return null;
		const labelSelector = selectorOf(props.object);
		return labelSelector ? { labelSelector } : null;
	});
	const pods = shallowRef<ResourceTable | null>(null);
	usePolling(
		async () => {
			if (!podSelector.value) return;
			pods.value = await window.api.k8s.list(props.cluster.id, { type: 'pods', namespace: props.target.namespace, ...podSelector.value }).catch(() => pods.value);
		},
		() => props.visible && !!podSelector.value && statusOf(props.cluster.id) === 'connected',
	);
	const podCell = (row: TableRow, name: string): string => String(row.cells[pods.value?.columns.findIndex(c => c.name === name) ?? -1] ?? '');
	const podTone = (row: TableRow) => rowTone('pods', row, pods.value?.columns ?? []) ?? 'idle';

	// ---- ConfigMap and Secret ----
	const revealed = ref<Set<string>>(new Set());
	function toggle(key: string): void {
		const next = new Set(revealed.value);
		if (!next.delete(key)) next.add(key);
		revealed.value = next;
	}
	interface DataEntry {
		key: string;
		/** null: binary. */
		value: string | null;
		bytes: number;
		secret: boolean;
	}
	function decode(value: string): { value: string | null; bytes: number } {
		const bytes = Uint8Array.from(atob(value), c => c.charCodeAt(0));
		try {
			return { value: new TextDecoder('utf-8', { fatal: true }).decode(bytes), bytes: bytes.length };
		} catch {
			return { value: null, bytes: bytes.length };
		}
	}
	const data = computed<DataEntry[]>(() => {
		const { kind } = props.object;
		if (kind !== 'ConfigMap' && kind !== 'Secret') return [];
		const secret = kind === 'Secret';
		const plain = Object.entries((props.object.data ?? {}) as Record<string, string>).map(([key, value]): DataEntry => (secret ? { key, ...decode(value), secret } : { key, value, bytes: new Blob([value]).size, secret }));
		const binary = Object.entries((props.object.binaryData ?? {}) as Record<string, string>).map(([key, value]): DataEntry => ({ key, value: null, bytes: decode(value).bytes, secret }));
		return [...plain, ...binary];
	});

	interface Rule {
		host: string;
		path: string;
		service: string;
		port: string;
		tls: boolean;
	}
	const rules = computed<Rule[]>(() => {
		if (props.object.kind !== 'Ingress') return [];
		const secure = new Set<string>((props.object.spec?.tls ?? []).flatMap((x: { hosts?: string[] }) => x.hosts ?? []));
		return (props.object.spec?.rules ?? []).flatMap((r: { host?: string; http?: { paths?: { path?: string; backend?: { service?: { name: string; port?: { number?: number; name?: string } } } }[] } }) =>
			(r.http?.paths ?? []).map(p => ({
				host: r.host ?? '*',
				path: p.path ?? '/',
				service: p.backend?.service?.name ?? '',
				port: String(p.backend?.service?.port?.number ?? p.backend?.service?.port?.name ?? ''),
				tls: secure.has(r.host ?? ''),
			})),
		);
	});

	const labels = computed(() => Object.entries((props.object.metadata.labels ?? {}) as Record<string, string>));
	const LONG = 100;
	function pretty(value: string): string {
		try {
			return /^\s*[[{]/.test(value) ? JSON.stringify(JSON.parse(value), null, 2) : value;
		} catch {
			return value;
		}
	}
	const annotations = computed(() =>
		Object.entries((props.object.metadata.annotations ?? {}) as Record<string, string>)
			.filter(([key]) => key !== 'kubectl.kubernetes.io/last-applied-configuration')
			.map(([key, value]) => ({ key, value: value.slice(0, 300), full: pretty(value), long: value.length > LONG || value.includes('\n') })),
	);
	const opened = ref<Set<string>>(new Set());
	function toggleAnnotation(key: string): void {
		if (!opened.value.delete(key)) opened.value.add(key);
	}
</script>

<template>
	<div class="flex flex-col gap-6 px-4 py-4 text-xs">
		<DiagnosisBox v-if="DIAGNOSED.includes(target.type)" :cluster="cluster" :target="target" :kind="object.kind ?? ''" :visible="visible" />
		<dl class="facts" data-selectable>
			<template v-for="f in facts" :key="f.label + f.value">
				<dt>{{ f.label }}</dt>
				<dd :class="f.tone ? TONE_TEXT[f.tone] : ''" :title="f.value">
					<button v-if="f.link" type="button" class="max-w-full truncate underline decoration-zinc-300 underline-offset-2 hover:decoration-zinc-600" @click="openObject(cluster, f.link)">{{ f.value }}</button>
					<template v-else>{{ f.value }}</template>
				</dd>
			</template>
			<template v-if="manager">
				<dt>{{ t('object.managedBy') }}</dt>
				<dd>
					<span class="flex min-w-0 items-center gap-1.5"
						><BrandMark v-if="manager.tool" :slug="manager.tool" class="size-3.5!" /><button
							v-if="helmRelease"
							type="button"
							class="truncate underline decoration-zinc-300 underline-offset-2 hover:decoration-zinc-600"
							@click="openObject(cluster, helmRelease)"
							>{{ manager.label }} · {{ helmRelease.name }}</button
						><span v-else class="truncate">{{ [manager.label, manager.source].filter(Boolean).join(' · ') }}</span></span
					>
				</dd>
			</template>
			<template v-if="object.metadata.creationTimestamp">
				<dt>{{ t('object.created') }}</dt>
				<dd>{{ formatDateTime(object.metadata.creationTimestamp) }}</dd>
			</template>
		</dl>

		<NamespaceContents v-if="target.type === 'namespaces'" :cluster="cluster" :namespace="target.name" :visible="visible" />

		<section v-if="data.length">
			<h3 class="section-title">{{ t('object.data') }}</h3>
			<ul class="divide-y divide-zinc-100 rounded-lg border border-zinc-200">
				<li v-for="d in data" :key="d.key" class="px-3 py-2">
					<div class="flex h-6 items-center gap-2">
						<span class="min-w-0 truncate font-mono font-medium text-zinc-900" data-selectable>{{ d.key }}</span>
						<span class="text-[11px] text-zinc-400 tabular-nums">{{ formatBytes(d.bytes) }}</span>
						<span class="ml-auto" />
						<button v-if="d.secret && d.value !== null" type="button" class="icon-button" :title="t(revealed.has(d.key) ? 'object.hide' : 'object.reveal')" @click="toggle(d.key)"
							><component :is="revealed.has(d.key) ? EyeOff : Eye" class="size-3.5"
						/></button>
						<button v-if="d.value !== null" type="button" class="icon-button" :title="t('common.copy')" @click="copyToClipboard(d.value)"><Copy class="size-3.5" /></button>
					</div>
					<p v-if="d.value === null" class="text-zinc-400">{{ t('object.binary') }}</p>
					<p v-else-if="d.secret && !revealed.has(d.key)" class="font-mono text-zinc-400">••••••••</p>
					<pre v-else class="max-h-64 overflow-auto font-mono text-[11px] leading-relaxed break-all whitespace-pre-wrap text-zinc-700" data-selectable>{{ d.value }}</pre>
				</li>
			</ul>
		</section>

		<section v-if="ports.length">
			<h3 class="section-title">Ports</h3>
			<ul>
				<li v-for="p in ports" :key="`${p.port}${p.protocol}`" class="list-row">
					<span class="font-mono text-zinc-800">{{ p.port }}/{{ p.protocol }}</span>
					<span class="text-zinc-500">{{ p.name }}</span>
					<button
						v-if="writable && p.protocol === 'TCP'"
						type="button"
						class="quiet-button ml-auto"
						:title="titleOf(cluster.id, target, 'forward', t('actions.forward'))"
						:disabled="!may(cluster.id, target, 'forward')"
						@click="forwardDialog = { cluster, target, port: p.port }"
						><Plug class="size-3" />{{ t('actions.forward') }}</button
					>
				</li>
			</ul>
		</section>

		<section v-if="rules.length">
			<h3 class="section-title">{{ t('object.rules') }}</h3>
			<ul data-selectable>
				<li v-for="r in rules" :key="r.host + r.path" class="list-row">
					<span class="min-w-0 truncate font-mono text-zinc-800">{{ r.tls ? 'https' : 'http' }}://{{ r.host }}{{ r.path }}</span>
					<button
						v-if="r.service"
						type="button"
						class="ml-auto shrink-0 text-zinc-500 underline decoration-zinc-300 underline-offset-2 hover:text-zinc-900"
						@click="openObject(cluster, { type: 'services', namespace: target.namespace, name: r.service })"
						>{{ r.service }}:{{ r.port }}</button
					>
				</li>
			</ul>
		</section>

		<section v-if="containers.length">
			<h3 class="section-title">Container</h3>
			<ul class="divide-y divide-zinc-100 rounded-lg border border-zinc-200">
				<li v-for="c in containers" :key="c.name" class="px-3 py-2">
					<div class="flex min-h-7 items-center gap-2">
						<span v-if="isPod" class="size-1.5 shrink-0 rounded-full" :class="TONE_DOT[c.tone]" />
						<span class="truncate font-medium text-zinc-900">{{ c.name }}</span>
						<span v-if="c.init" class="badge">init</span>
						<span v-if="c.state" :class="TONE_TEXT[c.tone]">{{ c.state }}</span>
						<span v-if="c.restarts" class="text-zinc-500 tabular-nums">{{ t('object.restarts', { n: c.restarts }, c.restarts) }}</span>
						<span class="ml-auto" />
						<template v-if="isPod">
							<button type="button" class="icon-button" :title="titleOf(cluster.id, target, 'logs', t('actions.logs'))" :disabled="!may(cluster.id, target, 'logs')" @click="openLogs(cluster, target, c.name)"
								><AlignLeft class="size-3.5"
							/></button>
							<button
								v-if="writable && c.state === 'Running'"
								type="button"
								class="icon-button"
								:title="titleOf(cluster.id, target, 'shell', t('actions.shell'))"
								:disabled="!may(cluster.id, target, 'shell')"
								@click="openShell(cluster, target, c.name)"
								><SquareTerminal class="size-3.5"
							/></button>
						</template>
					</div>
					<p class="font-mono text-[11px] break-all text-zinc-500" data-selectable>{{ c.image }}</p>
					<p v-if="c.detail" class="mt-1 break-words text-rose-600" data-selectable>{{ c.detail }}</p>
					<p v-if="c.requests || c.limits || c.ports.length" class="mt-1 flex flex-wrap gap-x-4 text-[11px] text-zinc-500">
						<span v-if="c.requests">{{ t('object.requests') }} {{ c.requests }}</span>
						<span v-if="c.limits">{{ t('object.limits') }} {{ c.limits }}</span>
						<span v-if="c.ports.length">Ports {{ c.ports.map(p => `${p.port}${p.name ? ` (${p.name})` : ''}`).join(', ') }}</span>
					</p>
				</li>
			</ul>
		</section>

		<section v-if="podSelector && pods">
			<h3 class="section-title"
				>Pods <span class="font-normal text-zinc-400 tabular-nums">{{ pods.rows.length }}</span></h3
			>
			<p v-if="!pods.rows.length" class="text-zinc-500">{{ t('object.noPods') }}</p>
			<ul v-else>
				<li v-for="row in pods.rows.slice(0, 50)" :key="row.uid">
					<button type="button" class="list-row w-full text-left hover:bg-zinc-50" @click="openObject(cluster, { type: 'pods', namespace: row.namespace, name: row.name })">
						<span class="size-1.5 shrink-0 rounded-full" :class="TONE_DOT[podTone(row)]" />
						<span class="min-w-0 flex-1 truncate font-medium text-zinc-800">{{ row.name }}</span>
						<span class="shrink-0" :class="TONE_TEXT[podTone(row)]">{{ podCell(row, 'Status') }}</span>
						<span class="w-10 shrink-0 text-right text-zinc-500 tabular-nums">{{ podCell(row, 'Ready') }}</span>
						<span class="w-12 shrink-0 text-right text-zinc-400 tabular-nums">{{ formatAge(row.createdAt, now) }}</span>
					</button>
				</li>
			</ul>
		</section>

		<section v-if="conditions.length">
			<h3 class="section-title">{{ t('object.conditions') }}</h3>
			<ul data-selectable>
				<li v-for="c in conditions" :key="c.type" class="flex gap-3 rounded px-1 py-1.5">
					<span class="mt-1.5 size-1.5 shrink-0 rounded-full" :class="conditionOk(c) ? 'bg-emerald-500' : 'bg-amber-500'" />
					<div class="min-w-0 flex-1">
						<div class="flex gap-2">
							<span class="text-zinc-800">{{ c.type }}</span>
							<span class="text-zinc-500">{{ c.status }}</span>
							<span v-if="c.reason" class="min-w-0 truncate text-zinc-500">{{ c.reason }}</span>
							<span class="ml-auto shrink-0 text-zinc-400 tabular-nums">{{ c.lastTransitionTime ? formatAge(c.lastTransitionTime, now) : '' }}</span>
						</div>
						<p v-if="c.message && !conditionOk(c)" class="mt-0.5 break-words text-zinc-500">{{ c.message }}</p>
					</div>
				</li>
			</ul>
		</section>

		<section v-if="labels.length">
			<h3 class="section-title">Labels</h3>
			<div class="flex flex-wrap gap-1.5" data-selectable>
				<span v-for="[k, v] in labels" :key="k" class="chip truncate" :title="`${k}=${v}`"
					><span class="text-zinc-400">{{ k }}=</span>{{ v }}</span
				>
			</div>
		</section>

		<section v-if="annotations.length">
			<h3 class="section-title">{{ t('object.annotations') }}</h3>
			<div class="flex flex-wrap gap-1.5" data-selectable>
				<template v-for="a in annotations" :key="a.key">
					<!-- Whole JSON documents are kept here too: those open on a click. -->
					<button v-if="a.long" type="button" class="chip flex items-center gap-1 text-left hover:border-zinc-300" :aria-expanded="opened.has(a.key)" @click="toggleAnnotation(a.key)">
						<ChevronRight class="size-3 shrink-0 text-zinc-400 transition-transform" :class="{ 'rotate-90': opened.has(a.key) }" />
						<span class="truncate"
							><span class="text-zinc-400">{{ a.key }}{{ opened.has(a.key) ? '' : '=' }}</span
							>{{ opened.has(a.key) ? '' : a.value }}</span
						>
					</button>
					<span v-else class="chip truncate" :title="`${a.key}=${a.value}`"
						><span class="text-zinc-400">{{ a.key }}=</span>{{ a.value }}</span
					>
					<pre v-if="opened.has(a.key)" class="max-h-64 w-full overflow-auto rounded border border-zinc-200 px-2 py-1.5 font-mono text-[11px] leading-relaxed break-all whitespace-pre-wrap text-zinc-700">{{ a.full }}</pre>
				</template>
			</div>
		</section>
	</div>
</template>

<style scoped>
	@reference '../../style.css';

	.icon-button {
		@apply grid size-6 shrink-0 place-items-center rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 disabled:pointer-events-none disabled:opacity-40;
	}
	.quiet-button {
		@apply inline-flex h-6 items-center gap-1 rounded px-1.5 text-xs text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 disabled:pointer-events-none disabled:opacity-40;
	}
	.section-title {
		@apply mb-2 text-xs font-medium text-zinc-900;
	}
	.list-row {
		@apply flex h-8 items-center gap-3 rounded px-1;
	}
	.chip {
		@apply max-w-full rounded border border-zinc-200 bg-white px-1.5 py-0.5 font-mono text-[11px] text-zinc-700;
	}
	.badge {
		@apply shrink-0 rounded bg-zinc-100 px-1.5 py-px text-[10px] text-zinc-600;
	}
	.facts {
		@apply grid grid-cols-[7rem_minmax(0,1fr)] gap-x-4 gap-y-1.5;
	}
	.facts dt {
		@apply truncate text-zinc-500;
	}
	.facts dd {
		@apply min-w-0 truncate font-mono text-zinc-800;
	}
</style>
