<script setup lang="ts">
	import { computed, ref, type Component } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Box, ChevronRight, Globe, SquareDashed } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import type { ObjectRef } from '../../../shared/k8s';
	import type { FlowDirection, PeerView, RuleView } from '../../../shared/netpol';
	import { openObject } from '../../composables/useResourceActions';

	/** Rules of NetworkPolicies, seen from `namespace`. */
	const props = defineProps<{ cluster: Cluster; namespace?: string; direction: FlowDirection; rules: RuleView[]; /** All of one policy, which then need not be named. */ single?: boolean }>();
	const { t } = useI18n();
	const keyOf = (r: ObjectRef): string => `${r.type}/${r.namespace ?? ''}/${r.name}`;
	const lines = computed(() => linesOf(props.direction, props.rules));

	// ---- rules as lines: one for each other end, however many policies name it ----
	interface Line {
		key: string;
		icon: Component;
		title: string;
		/** What of it, muted next to the title. */
		part: string;
		ports: string;
		peer: PeerView | null;
		policies: ObjectRef[];
		order: number;
	}
	/** `kubernetes.io/metadata.name=shop` is the namespace `shop`; the usual name labels stand for the name too. */
	const namespaceName = (labels: string): string => /^kubernetes\.io\/metadata\.name=([^,\s]+)$/.exec(labels)?.[1] ?? labels;
	const podName = (labels: string): string => /^(?:app|k8s-app|app\.kubernetes\.io\/(?:name|instance))=([^,\s]+)$/.exec(labels)?.[1] ?? labels;
	function describePeer(p: PeerView | null, id: FlowDirection): Pick<Line, 'icon' | 'title' | 'part' | 'order'> {
		if (!p) return { icon: Globe, title: t(`netpol.anyone.${id}`), part: '', order: 0 };
		if (p.kind === 'address') {
			const all = p.cidr === '0.0.0.0/0' || p.cidr === '::/0';
			return { icon: Globe, title: all ? t('netpol.anyAddress') : p.cidr, part: p.except.length ? t('netpol.except', { list: p.except.join(', ') }) : all ? p.cidr : '', order: 4 };
		}
		const space = p.namespaces ? namespaceName(p.namespaces) : p.namespaces;
		const own = space === null || space === props.namespace;
		const where = own ? t('netpol.thisNamespace') : space || t('netpol.everyNamespace');
		if (p.pods) return { icon: Box, title: podName(p.pods), part: own ? '' : space ? t('netpol.in', { name: space }) : t('netpol.inEvery'), order: own ? 2 : 3 };
		return { icon: SquareDashed, title: where, part: t('netpol.allPods'), order: own ? 1 : 3 };
	}
	/** TCP goes without saying: `443`, `53 TCP/UDP`, `123/UDP`. */
	function portsText(ports: Set<string> | null): string {
		if (!ports) return t('netpol.allPorts');
		const by = new Map<string, string[]>();
		for (const p of ports) {
			const at = p.lastIndexOf('/');
			by.set(p.slice(0, at), [...(by.get(p.slice(0, at)) ?? []), p.slice(at + 1)]);
		}
		return [...by]
			.sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
			.map(([port, protocols]) => (protocols.length > 1 ? `${port} ${protocols.sort().join('/')}` : protocols[0] === 'TCP' ? port : `${port}/${protocols[0]}`))
			.join(', ');
	}
	function linesOf(id: FlowDirection, rules: RuleView[]): Line[] {
		const found = new Map<string, { peer: PeerView | null; ports: Set<string> | null; policies: Map<string, ObjectRef> }>();
		for (const r of rules)
			for (const peer of r.peers ?? [null]) {
				const key = peer ? [peer.kind, peer.namespaces, peer.pods, peer.cidr, peer.except].join('|') : '';
				const line = found.get(key) ?? { peer, ports: new Set<string>(), policies: new Map<string, ObjectRef>() };
				line.ports = r.ports && line.ports ? new Set([...line.ports, ...r.ports]) : null;
				line.policies.set(r.policy.name, r.policy);
				found.set(key, line);
			}
		return [...found]
			.map(([key, l]): Line => ({ key: `${id}|${key}`, ...describePeer(l.peer, id), ports: portsText(l.ports), peer: l.peer, policies: [...l.policies.values()] }))
			.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
	}
	const opened = ref<Set<string>>(new Set());
	function toggle(key: string): void {
		if (!opened.value.delete(key)) opened.value.add(key);
	}
	/** How the policy chooses, as it is written there; only where the line says it in other words. */
	const selector = (p: PeerView): string => [p.namespaces && `namespaceSelector: ${p.namespaces}`, p.pods && `podSelector: ${p.pods}`].filter(Boolean).join('\n');
</script>

<template>
	<ul v-if="lines.length" class="border-t border-zinc-200">
		<li v-for="l in lines" :key="l.key" class="border-b border-zinc-100">
			<button type="button" class="flex h-8 w-full items-center gap-2 rounded text-left outline-none hover:bg-zinc-50 focus-visible:bg-zinc-50" :aria-expanded="opened.has(l.key)" @click="toggle(l.key)">
				<ChevronRight class="size-3 shrink-0 text-zinc-400 transition-transform" :class="{ 'rotate-90': opened.has(l.key) }" />
				<component :is="l.icon" class="size-3.5 shrink-0 text-zinc-400" />
				<span class="min-w-0 truncate font-medium text-zinc-900" :title="l.title">{{ l.title }}</span>
				<span v-if="l.part" class="min-w-0 shrink-[2] truncate text-zinc-500">{{ l.part }}</span>
				<span v-if="l.peer?.kind === 'pods' && !l.peer.total" class="shrink-0 text-amber-700">{{ t('netpol.matchesNone') }}</span>
				<span class="ml-auto max-w-[45%] shrink-0 truncate pl-2 font-mono text-[11px] text-zinc-600" :title="l.ports">{{ l.ports }}</span>
			</button>
			<dl v-if="opened.has(l.key)" class="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 pt-1 pb-3 pl-5">
				<template v-if="l.peer?.found.length">
					<dt class="text-zinc-500">{{ t('netpol.matches') }}</dt>
					<dd class="flex flex-wrap gap-x-3 gap-y-0.5">
						<button v-for="f in l.peer.found" :key="keyOf(f)" type="button" class="link" @click="openObject(cluster, f)">{{ f.name }}</button>
						<span v-if="l.peer.total > l.peer.found.length" class="text-zinc-500">{{ t('netpol.more', { n: l.peer.total - l.peer.found.length }) }}</span>
					</dd>
				</template>
				<template v-if="!single"
					><dt class="text-zinc-500">{{ t('netpol.policy') }}</dt>
					<dd class="flex flex-wrap gap-x-3 gap-y-0.5">
						<button v-for="p in l.policies" :key="p.name" type="button" class="link" @click="openObject(cluster, p)">{{ p.name }}</button>
					</dd></template
				>
				<template v-if="l.peer && selector(l.peer)">
					<dt class="text-zinc-500">{{ t('netpol.selector') }}</dt>
					<dd class="font-mono text-[11px] leading-relaxed break-words whitespace-pre-line text-zinc-600" data-selectable>{{ selector(l.peer) }}</dd>
				</template>
			</dl>
		</li>
	</ul>
</template>

<style scoped>
	@reference '../../style.css';

	.link {
		@apply max-w-full truncate text-zinc-600 underline decoration-zinc-300 underline-offset-2 hover:text-zinc-900;
	}
</style>
