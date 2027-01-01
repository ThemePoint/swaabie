<script setup lang="ts">
	import { ref, shallowRef, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { ArrowRight, Undo2 } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import type { Revision, RevisionChange } from '../../../shared/findings';
	import type { ObjectRef } from '../../../shared/k8s';
	import { useClusters } from '../../composables/useClusters';
	import { may, titleOf } from '../../composables/useAccess';
	import { usePolling } from '../../composables/usePolling';
	import { changes, runAction } from '../../composables/useResourceActions';
	import { now } from '../../composables/useNow';
	import { cleanError } from '../../errors';
	import { formatAge, formatDateTime } from '../../format';

	/** The versions of a workload, what each one changed, and the way back to it. */
	const props = defineProps<{ cluster: Cluster; target: ObjectRef; visible: boolean }>();
	const { t } = useI18n();
	const { statusOf } = useClusters();
	const active = (): boolean => props.visible && statusOf(props.cluster.id) === 'connected';

	const revisions = shallowRef<Revision[] | null>(null);
	const error = ref<string | null>(null);
	async function load(): Promise<void> {
		try {
			revisions.value = await window.api.k8s.revisions(props.cluster.id, { ...props.target });
			error.value = null;
		} catch (err) {
			if (active()) error.value = cleanError(err);
		}
	}
	usePolling(load, active);
	watch(changes, () => active() && void load());

	const SHOWN = 6;
	const open = ref<Set<number>>(new Set());
	const shown = (r: Revision): RevisionChange[] => (open.value.has(r.number) ? r.changes! : (r.changes ?? []).slice(0, SHOWN));
	/** What `kubectl rollout restart` leaves behind. */
	const isRestart = (c: RevisionChange): boolean => c.path === 'annotations.kubectl.kubernetes.io/restartedAt' && !!c.after;
	/** Only the end of an image differs as a rule: its tag. */
	function short(c: RevisionChange, value: string | undefined): string {
		if (value === undefined) return t('rollouts.none');
		const at = c.path.endsWith('.image') && c.before && c.after ? value.lastIndexOf(':') : -1;
		const same = at > 0 && c.before!.slice(0, c.before!.lastIndexOf(':')) === c.after!.slice(0, c.after!.lastIndexOf(':'));
		return same ? value.slice(at + 1) : value;
	}
</script>

<template>
	<div class="px-4 py-3 text-xs">
		<p v-if="error" class="mb-3 text-danger" data-selectable>{{ error }}</p>
		<p v-if="!revisions && !error" class="text-zinc-400">{{ t('common.loading') }}</p>
		<p v-else-if="revisions && !revisions.length" class="py-6 text-center text-zinc-400">{{ t('rollouts.empty') }}</p>
		<ol v-else-if="revisions" class="divide-y divide-zinc-100">
			<li v-for="r in revisions" :key="r.number" class="py-3 first:pt-0">
				<div class="flex min-h-7 items-center gap-2">
					<span class="font-medium text-zinc-900 tabular-nums">{{ t('rollouts.revision', { n: r.number }) }}</span>
					<span v-if="r.current" class="rounded bg-zinc-100 px-1.5 py-px text-[11px] text-zinc-700">{{ t('rollouts.current') }}</span>
					<span v-if="r.pods" class="text-zinc-500 tabular-nums">{{ t('clusterPage.podCount', { n: r.pods }, r.pods) }}</span>
					<span class="ml-auto text-zinc-400 tabular-nums" :title="r.createdAt ? formatDateTime(r.createdAt) : ''">{{ formatAge(r.createdAt, now) }}</span>
					<button
						v-if="!r.current && !cluster.readOnly"
						type="button"
						class="inline-flex h-7 items-center gap-1.5 rounded-md px-2 font-medium text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-40"
						:disabled="!active() || !may(cluster.id, target, 'rollback')"
						:title="titleOf(cluster.id, target, 'rollback', t('rollouts.rollback'))"
						@click="runAction(cluster, target, { kind: 'rollback', revision: r.number }, r.images.join('\n'))"
						><Undo2 class="size-3.5" />{{ t('rollouts.rollback') }}</button
					>
				</div>
				<p v-if="r.cause" class="mt-0.5 break-words text-zinc-600" data-selectable>{{ r.cause }}</p>
				<p v-if="!r.changes" class="mt-1 text-zinc-500">{{ t('rollouts.oldest') }}</p>
				<p v-else-if="!r.changes.length" class="mt-1 text-zinc-500">{{ t('rollouts.same') }}</p>
				<ul v-else class="mt-1 flex flex-col gap-1.5" data-selectable>
					<li v-for="c in shown(r)" :key="c.path">
						<span v-if="isRestart(c)" class="text-zinc-600">{{ t('rollouts.restarted') }}</span>
						<template v-else>
							<span class="block truncate text-[11px] text-zinc-500" :title="c.path">{{ c.path }}</span>
							<span class="flex min-w-0 items-center gap-1.5 font-mono text-[11px]">
								<span class="max-w-[45%] truncate text-zinc-400" :title="c.before">{{ short(c, c.before) }}</span>
								<ArrowRight class="size-3 shrink-0 text-zinc-400" />
								<span class="min-w-0 truncate" :class="c.after === undefined ? 'text-zinc-400' : 'text-zinc-900'" :title="c.after">{{ short(c, c.after) }}</span>
							</span>
						</template>
					</li>
				</ul>
				<button v-if="r.changes && r.changes.length > shown(r).length" type="button" class="mt-1.5 text-zinc-500 underline decoration-zinc-300 underline-offset-2 hover:text-zinc-900" @click="open.add(r.number)">{{
					t('rollouts.more', { n: r.changes.length - SHOWN }, r.changes.length - SHOWN)
				}}</button>
			</li>
		</ol>
	</div>
</template>
