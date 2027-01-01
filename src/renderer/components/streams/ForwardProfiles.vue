<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import { Pencil, Play, Square, Trash2 } from 'lucide-vue-next';
	import type { ForwardProfile } from '../../../shared/forwards';
	import { useConfirm } from '../../composables/useConfirm';
	import { useForwardProfiles } from '../../composables/useForwardProfiles';
	import { showToast } from '../../composables/useToast';
	import { cleanError } from '../../errors';

	/** The saved profiles. They may span clusters, so each cluster's page shows all of them. */
	const emit = defineEmits<{ rename: [profile: ForwardProfile] }>();
	const { t } = useI18n();
	const { confirm } = useConfirm();
	const { profiles, busy, runningOf, clusterNamesOf, remove, start, stop } = useForwardProfiles();

	const targets = (profile: ForwardProfile): string => profile.forwards.map(f => `${f.localPort || '*'} → ${f.ref.name}:${f.port}`).join('\n');
	async function askRemove(profile: ForwardProfile): Promise<void> {
		const ok = await confirm({
			title: t('forwardProfiles.removeTitle', { name: profile.name }),
			...(runningOf(profile) ? { message: t('forwardProfiles.removeMessage') } : {}),
			confirmLabel: t('forwardProfiles.remove'),
			cancelLabel: t('common.cancel'),
			destructive: true,
		});
		if (ok) await remove(profile.id).catch((err: unknown) => showToast(cleanError(err), 'error', 5000));
	}
</script>

<template>
	<section v-if="profiles.length" class="mt-6">
		<h3 class="mb-2 text-xs font-medium text-zinc-500">{{ t('forwardProfiles.title') }}</h3>
		<ul class="border-y border-zinc-200">
			<li v-for="p in profiles" :key="p.id" class="flex h-10 items-center gap-3 border-b border-zinc-900/[0.06] px-1 last:border-b-0" data-forward-profile>
				<span class="size-1.5 shrink-0 rounded-full" :class="runningOf(p) ? 'bg-emerald-500' : 'bg-zinc-300'" />
				<span class="min-w-0 truncate text-zinc-900" :title="targets(p)">{{ p.name }}</span>
				<span class="shrink-0 text-xs text-zinc-500 tabular-nums">{{ t('forwardProfiles.active', { running: runningOf(p), count: p.forwards.length }) }}</span>
				<span class="min-w-0 truncate text-xs text-zinc-400">{{ clusterNamesOf(p) }}</span>
				<span class="ml-auto" />
				<button v-if="runningOf(p) < p.forwards.length" type="button" class="tool" :disabled="busy.has(p.id)" :title="t(runningOf(p) ? 'forwardProfiles.startRest' : 'forwardProfiles.start')" @click="start(p)"
					><Play class="size-3.5"
				/></button>
				<button v-if="runningOf(p)" type="button" class="tool" :title="t('forwardProfiles.stop')" @click="stop(p)"><Square class="size-3.5" /></button>
				<button type="button" class="tool" :title="t('forwardProfiles.rename')" @click="emit('rename', p)"><Pencil class="size-3.5" /></button>
				<button type="button" class="tool" :title="t('forwardProfiles.remove')" @click="askRemove(p)"><Trash2 class="size-3.5" /></button>
			</li>
		</ul>
	</section>
</template>

<style scoped>
	@reference '../../style.css';

	.tool {
		@apply grid size-7 shrink-0 place-items-center rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-40;
	}
</style>
