<script setup lang="ts">
	import { computed, ref, shallowRef } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { AlignLeft, ChevronRight, FolderOpen, Plug, SquareTerminal } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import { includes, POD_OWNERS, selectorOf, type KubeObject, type ObjectRef, type ResourceTable, type TableRow } from '../../../shared/k8s';
	import { SCALED, shareOf, targetsOf } from '../../../shared/autoscaling';
	import { SCALED_JOB } from '../../../shared/keda';
	import { SYNCED, type GitopsOwner } from '../../../shared/gitops';
	import { managerOf, type Manager } from '../../../shared/managers';
	import AutoscalingInfo from './AutoscalingInfo.vue';
	import PolicyInfo from '../network/PolicyInfo.vue';
	import { POLICIES } from '../../../shared/netpol';
	import GitopsInfo from './GitopsInfo.vue';
	import ConditionList from './ConditionList.vue';
	import DiagnosisBox from './DiagnosisBox.vue';
	import NamespaceContents from './NamespaceContents.vue';
	import BrandMark from '../ui/BrandMark.vue';
	import { containersOf, factsOf, portsOf } from './objectFacts';
	import { useClusters } from '../../composables/useClusters';
	import { HELM_RELEASES } from '../../../shared/insights';
	import { may, titleOf } from '../../composables/useAccess';
	import { usePolling } from '../../composables/usePolling';
	import { forwardDialog, openFiles, openLogs, openObject, openShell } from '../../composables/useResourceActions';
	import { now } from '../../composables/useNow';
	import { formatAge, formatDateTime } from '../../format';
	import { rowTone, SYNC_TONE, TONE_DOT, TONE_TEXT } from '../../resourceInfo';
	import { isOver, targetName, targetText } from '../../scaleTargets';
	import { LEVEL_BAR, LEVEL_TEXT } from '../../usageLevels';

	const props = defineProps<{ cluster: Cluster; target: ObjectRef; object: KubeObject; /** What looks after it, or after its workload. */ manager?: Manager | null; visible: boolean }>();
	const { t } = useI18n();
	const { sessions, statusOf } = useClusters();
	const types = computed(() => sessions.get(props.cluster.id)?.types ?? []);
	const writable = computed(() => !props.cluster.readOnly);

	const facts = computed(() => factsOf(props.object, types.value));
	const manager = computed(() => props.manager ?? managerOf(props.object.metadata));
	/** The application or object of a GitOps tool it comes from. */
	const owner = shallowRef<GitopsOwner | null>(null);
	usePolling(
		async () => void (owner.value = await window.api.k8s.gitopsOwner(props.cluster.id, { ...props.target }).catch(() => owner.value)),
		() => props.visible && (manager.value?.tool === 'argo' || manager.value?.tool === 'flux') && statusOf(props.cluster.id) === 'connected',
		20_000,
	);
	const helmRelease = computed<ObjectRef | null>(() => {
		const release = manager.value?.release;
		return release ? { type: HELM_RELEASES, namespace: release.namespace ?? props.target.namespace, name: release.name } : null;
	});
	const containers = computed(() => containersOf(props.object));
	const ports = computed(() => (props.object.kind === 'Service' ? portsOf(props.object) : []));
	const targets = computed(() => (props.object.kind === 'HorizontalPodAutoscaler' ? targetsOf(props.object) : []));
	const DIAGNOSED = ['pods', 'deployments.apps', 'statefulsets.apps', 'daemonsets.apps', 'replicasets.apps', 'jobs.batch', 'persistentvolumeclaims'];
	const isPod = computed(() => props.target.type === 'pods');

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
						><template v-if="helmRelease"
							><BrandMark slug="helm" class="size-3.5!" /><span class="shrink-0">Helm ·</span
							><button type="button" class="truncate underline decoration-zinc-300 underline-offset-2 hover:decoration-zinc-600" @click="openObject(cluster, helmRelease)">{{ helmRelease.name }}</button
							><template v-if="manager.tool !== 'helm'"
								><span class="shrink-0 px-0.5 text-zinc-500">{{ t('tools.via') }}</span
								><BrandMark v-if="manager.tool" :slug="manager.tool" class="size-3.5!" /><span class="truncate">{{ manager.label }}</span></template
							></template
						><template v-else-if="owner"
							><BrandMark v-if="manager.tool" :slug="manager.tool" class="size-3.5!" /><button
								type="button"
								class="truncate underline decoration-zinc-300 underline-offset-2 hover:decoration-zinc-600"
								@click="openObject(cluster, owner.ref)"
								>{{ manager.label }} · {{ owner.ref.name }}</button
							><span class="ml-1 shrink-0" :class="owner.part === 'differs' || owner.part === 'extra' ? 'text-amber-700' : owner.part === 'same' || owner.sync === 'synced' ? 'text-zinc-500' : TONE_TEXT[SYNC_TONE[owner.sync]]">{{
								owner.part ? t(`gitops.part.${owner.part}`) : t(`gitops.state.${owner.sync}`)
							}}</span></template
						><template v-else
							><BrandMark v-if="manager.tool" :slug="manager.tool" class="size-3.5!" /><span class="truncate">{{ [manager.label, manager.source].filter(Boolean).join(' · ') }}</span></template
						></span
					>
				</dd>
			</template>
			<template v-if="object.metadata.creationTimestamp">
				<dt>{{ t('object.created') }}</dt>
				<dd>{{ formatDateTime(object.metadata.creationTimestamp) }}</dd>
			</template>
		</dl>

		<PolicyInfo v-if="target.type === POLICIES" :cluster="cluster" :target="target" :object="object" :visible="visible" />

		<GitopsInfo v-if="SYNCED.includes(target.type)" :cluster="cluster" :target="target" :object="object" />

		<NamespaceContents v-if="target.type === 'namespaces'" :cluster="cluster" :namespace="target.name" :visible="visible" />

		<section v-if="targets.length">
			<h3 class="section-title">{{ t('object.targets') }}</h3>
			<ul data-selectable>
				<li v-for="(m, i) in targets" :key="i" class="list-row">
					<span class="w-40 shrink-0 truncate text-zinc-800" :title="targetName(m)">{{ targetName(m) }}</span>
					<span class="h-1.5 min-w-6 flex-1 rounded-full bg-zinc-200" aria-hidden="true">
						<span v-if="m.current" class="block h-full min-w-1 rounded-full" :class="LEVEL_BAR[isOver(m) ? 'warn' : 'ok']" :style="{ width: `${Math.min(100, (shareOf(m) ?? 0) * 100)}%` }" />
					</span>
					<span class="w-28 shrink-0 text-right whitespace-nowrap tabular-nums" :class="m.current === null ? 'text-zinc-400' : LEVEL_TEXT[isOver(m) ? 'warn' : 'ok']">{{ targetText(m) }}</span>
				</li>
			</ul>
		</section>

		<AutoscalingInfo v-if="includes(SCALED, target.type) || target.type === SCALED_JOB" :cluster="cluster" :target="target" :object="object" :visible="visible" />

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
							<button
								v-if="c.state === 'Running'"
								type="button"
								class="icon-button"
								:title="titleOf(cluster.id, target, 'shell', t('actions.files'))"
								:disabled="!may(cluster.id, target, 'shell')"
								@click="openFiles(cluster, target, c.name, true)"
								><FolderOpen class="size-3.5"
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

		<ConditionList :object="object" />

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
