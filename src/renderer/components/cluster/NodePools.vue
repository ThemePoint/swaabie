<script setup lang="ts">
	import { computed, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { ChevronRight } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import type { Load, NodeLoad } from '../../../shared/k8s';
	import FillBar from '../resources/FillBar.vue';
	import { openObject } from '../../composables/useResourceActions';
	import { formatCpu, formatMemory } from '../../format';
	import { poolsOf, type Pool } from '../../nodePools';

	/** Node pools and how busy they are; each opens to its nodes. Without pools just the nodes. */
	const props = defineProps<{ cluster: Cluster; nodes: NodeLoad[] }>();
	const { t } = useI18n();

	const pools = computed(() => poolsOf(props.nodes));
	const aboutOf = (p: Pool): string => [t('observability.nodes', { n: p.nodes.length }, p.nodes.length), p.machines.join(', '), p.spot ? 'Spot' : '', p.versions.join(', '), p.zones.join(', ')].filter(Boolean).join(' · ');
	const pooled = computed(() => pools.value.some(p => p.name));
	/** Few nodes are shown right away. */
	const FEW = 12;
	const toggled = ref<Set<string>>(new Set());
	const isOpen = (name: string): boolean => !pooled.value || props.nodes.length <= FEW !== toggled.value.has(name);
	function toggle(name: string): void {
		if (!toggled.value.delete(name)) toggled.value.add(name);
	}
	const loadTitle = (load: Load, format: (n: number) => string): string =>
		[...(load.used === null ? [] : [t('clusterPage.used', { n: format(load.used) })]), t('clusterPage.requested', { n: format(load.requested) }), t('observability.allocatable', { n: format(load.allocatable) })].join(' · ');
	const diskTitle = (disk: NodeLoad['disk']): string => (disk ? t('usage.usedOf', { used: formatMemory(disk.used), capacity: formatMemory(disk.capacity) }) : '');
</script>

<template>
	<div class="text-xs">
		<div class="overflow-x-auto rounded-lg border border-zinc-200">
			<div class="min-w-[44rem]">
				<div class="node h-8 border-b border-zinc-200 text-zinc-500">
					<span>Name</span><span>CPU</span><span>{{ t('clusterPage.memory') }}</span
					><span>{{ t('usage.disk') }}</span
					><span class="text-right">Pods</span>
				</div>
				<div v-for="p in pools" :key="p.name" class="border-b border-zinc-200 last:border-b-0">
					<button v-if="pooled" type="button" class="node w-full py-2 text-left hover:bg-zinc-50" :aria-expanded="isOpen(p.name)" @click="toggle(p.name)">
						<span class="flex min-w-0 items-center gap-1.5">
							<ChevronRight class="size-3.5 shrink-0 text-zinc-400 transition-transform" :class="{ 'rotate-90': isOpen(p.name) }" />
							<span class="min-w-0"
								><span class="block truncate font-medium text-zinc-900" :title="p.name">{{ p.name || t('observability.noPool') }}</span
								><span class="block truncate text-[11px] text-zinc-500" :title="aboutOf(p)">{{ aboutOf(p) }}</span></span
							>
						</span>
						<FillBar :used="p.cpu.used" :capacity="p.cpu.allocatable" :reserved="p.cpu.requested" :title="loadTitle(p.cpu, formatCpu)" />
						<FillBar :used="p.memory.used" :capacity="p.memory.allocatable" :reserved="p.memory.requested" :title="loadTitle(p.memory, formatMemory)" />
						<FillBar :used="p.disk?.used ?? null" :capacity="p.disk?.capacity ?? 0" :title="p.disk ? `${t('observability.fullest')}: ${diskTitle(p.disk)}` : ''" />
						<span class="text-right text-zinc-700 tabular-nums">{{ p.pods }}/{{ p.podLimit }}</span>
					</button>
					<template v-if="isOpen(p.name)">
						<button v-for="n in p.nodes" :key="n.name" type="button" class="node h-8 w-full text-left hover:bg-zinc-50" @click="openObject(cluster, { type: 'nodes', name: n.name })">
							<span class="flex min-w-0 items-center gap-2" :class="{ 'pl-5': pooled }">
								<span class="size-1.5 shrink-0 rounded-full" :class="!n.ready ? 'bg-rose-500' : n.cordoned ? 'bg-amber-500' : 'bg-emerald-500'" />
								<span class="truncate text-zinc-700" :title="n.name">{{ n.name }}</span>
							</span>
							<FillBar :used="n.cpu.used" :capacity="n.cpu.allocatable" :reserved="n.cpu.requested" :title="loadTitle(n.cpu, formatCpu)" />
							<FillBar :used="n.memory.used" :capacity="n.memory.allocatable" :reserved="n.memory.requested" :title="loadTitle(n.memory, formatMemory)" />
							<FillBar :used="n.disk?.used ?? null" :capacity="n.disk?.capacity ?? 0" :title="diskTitle(n.disk)" />
							<span class="text-right text-zinc-700 tabular-nums">{{ n.pods }}/{{ n.podLimit }}</span>
						</button>
					</template>
				</div>
			</div>
		</div>
	</div>
</template>

<style scoped>
	@reference '../../style.css';

	.node {
		@apply grid grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_4rem] items-center gap-4 px-3;
	}
</style>
