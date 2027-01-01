<script setup lang="ts">
	import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Loader2 } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import { HELPER_CONTAINER, HELPER_IMAGE, HELPER_ROOT, type FileFailureReason, type VolumePlace, type VolumeReport } from '../../../shared/files';
	import type { ObjectRef } from '../../../shared/k8s';
	import FilesPanel from './FilesPanel.vue';
	import UiSelect from '../ui/UiSelect.vue';
	import { loadAccess } from '../../composables/useAccess';
	import { useClusters } from '../../composables/useClusters';
	import { useConfirm } from '../../composables/useConfirm';
	import { cleanError } from '../../errors';

	/** The files of a volume claim, through whoever has it mounted or through a helper pod. */
	const props = defineProps<{ cluster: Cluster; target: ObjectRef }>();
	const { t } = useI18n();
	const { statusOf } = useClusters();
	const { confirm } = useConfirm();
	const connected = computed(() => statusOf(props.cluster.id) === 'connected');
	const namespace = props.target.namespace ?? '';

	const report = shallowRef<VolumeReport | null>(null);
	const error = ref<string | null>(null);
	async function load(): Promise<void> {
		try {
			const found = await window.api.files.volume(props.cluster.id, namespace, props.target.name);
			if (!connected.value) return;
			report.value = found;
			error.value = null;
		} catch (err) {
			if (connected.value) error.value = cleanError(err);
		}
	}

	// ---- through a pod that is there ----
	const keyOf = (p: VolumePlace): string => `${p.pod}|${p.container}|${p.root}`;
	const chosen = ref<string>('');
	const place = computed(() => report.value?.places.find(p => keyOf(p) === chosen.value) ?? report.value?.places[0] ?? null);
	const nameOf = (p: VolumePlace): string => [`${p.pod} / ${p.container}`, p.part && t('volumeFiles.part', { part: p.part }), p.readOnly && t('volumeFiles.readOnly')].filter(Boolean).join(', ');
	const options = computed(() => (report.value?.places ?? []).map(p => ({ value: keyOf(p), label: nameOf(p) })));
	/** The pod may have been replaced by another one. */
	const onFailed = (reason: FileFailureReason): void => void (!helper.value && ['notRunning', 'missing', 'other'].includes(reason) && load());

	// ---- through a helper ----
	const IMAGE_KEY = `swaabie.helperImage.${props.cluster.id}`;
	const image = ref<string>(localStorage.getItem(IMAGE_KEY) ?? HELPER_IMAGE);
	/** The form, although a pod has the volume. */
	const asking = ref<boolean>(false);
	const helper = shallowRef<VolumePlace | null>(null);
	const problem = ref<string | null>(null);
	const starting = ref<boolean>(false);
	let helperId: string | null = null;
	const current = computed(() => helper.value ?? (asking.value ? null : place.value));

	async function start(): Promise<void> {
		const wanted = image.value.trim() || HELPER_IMAGE;
		if (starting.value || helperId) return;
		const ok = await confirm({
			title: t('volumeFiles.confirmTitle'),
			message: t('volumeFiles.confirmMessage'),
			detail: [[props.cluster.name, namespace, props.target.name].join(' / '), wanted].join('\n'),
			confirmLabel: t('volumeFiles.start'),
			cancelLabel: t('common.cancel'),
		});
		if (!ok || gone || !connected.value || helperId) return;
		image.value = wanted;
		if (wanted === HELPER_IMAGE) localStorage.removeItem(IMAGE_KEY);
		else localStorage.setItem(IMAGE_KEY, wanted);
		const own = (helperId = crypto.randomUUID());
		starting.value = true;
		problem.value = null;
		try {
			const result = await window.api.files.openHelper(props.cluster.id, own, namespace, props.target.name, wanted);
			if (own !== helperId) return;
			if (result.ok) helper.value = { pod: result.pod, container: HELPER_CONTAINER, root: HELPER_ROOT, part: null, readOnly: true };
			else if (result.reason !== 'cancelled') problem.value = t(`volumeFiles.failure.${result.reason}`, { message: result.message });
		} catch (err) {
			if (own === helperId) problem.value = cleanError(err);
		} finally {
			if (own === helperId) {
				starting.value = false;
				if (!helper.value) helperId = null;
			}
		}
	}
	function end(): void {
		if (helperId) void window.api.files.closeHelper(helperId);
		helperId = null;
		helper.value = null;
		starting.value = false;
		asking.value = false;
	}
	function endAndLook(): void {
		end();
		void load();
	}
	let gone = false;
	onBeforeUnmount(() => {
		gone = true;
		end();
	});
	watch(
		connected,
		on => {
			if (on) {
				void loadAccess(props.cluster.id, 'pods', namespace);
				return void load();
			}
			// The helper went with the connection.
			end();
			report.value = null;
		},
		{ immediate: true },
	);
</script>

<template>
	<div class="flex h-full min-h-0 flex-col text-xs" data-volume-files>
		<template v-if="current">
			<div class="flex min-h-9 shrink-0 items-center gap-3 border-b border-zinc-200 py-1 pr-3 pl-4 text-zinc-500">
				<template v-if="helper">
					<span class="min-w-0 flex-1 truncate" :title="helper.pod">{{ t('volumeFiles.viaHelper', { pod: helper.pod }) }}</span>
					<button type="button" class="link" @click="endAndLook">{{ t('volumeFiles.end') }}</button>
				</template>
				<template v-else>
					<div v-if="options.length > 1" class="-ml-2 min-w-0 flex-1"><UiSelect :model-value="keyOf(current)" variant="quiet" :options="options" :label="t('volumeFiles.place')" @update:model-value="chosen = $event" /></div>
					<span v-else class="min-w-0 flex-1 truncate" :title="nameOf(current)">{{ nameOf(current) }}</span>
					<button v-if="current.part && report?.helper === 'ok'" type="button" class="link" @click="asking = true">{{ t('volumeFiles.whole') }}</button>
				</template>
			</div>
			<FilesPanel :key="keyOf(current)" class="min-h-0 flex-1" :cluster="cluster" :target="target" :mount="current" @failed="onFailed">
				<template #failure="{ reason }">
					<button v-if="!helper && report?.helper === 'ok' && (reason === 'noTools' || reason === 'denied')" type="button" class="btn-secondary mt-4 h-7! rounded-md! px-2.5! text-xs" @click="asking = true">{{
						t('volumeFiles.useHelper')
					}}</button>
				</template>
			</FilesPanel>
		</template>

		<p v-else-if="!report" class="px-4 py-4" :class="error ? 'text-danger' : 'text-zinc-400'" data-selectable>{{ error ?? (connected ? t('common.loading') : '') }}</p>

		<div v-else class="min-h-0 flex-1 overflow-y-auto px-4 py-4 leading-relaxed text-zinc-600">
			<p v-if="report.helper !== 'ok'">{{ t(`volumeFiles.no.${report.helper}`) }}</p>
			<form v-else class="max-w-lg" @submit.prevent="start">
				<p v-if="!place" class="mb-2 text-zinc-900">{{ t('volumeFiles.unused') }}</p>
				<p>{{ t('volumeFiles.explain', { namespace }) }}</p>
				<label class="mt-4 block">
					<span class="field-label">{{ t('volumeFiles.image') }}</span>
					<input v-model="image" class="field-input font-mono text-xs" spellcheck="false" :placeholder="HELPER_IMAGE" :disabled="starting" />
				</label>
				<p class="mt-1 text-zinc-500">{{ t('volumeFiles.imageHint') }}</p>
				<p v-if="problem" class="mt-3 rounded-md bg-danger-soft px-3 py-2 break-words text-danger" data-selectable>{{ problem }}</p>
				<div class="mt-4 flex items-center gap-2">
					<template v-if="starting">
						<Loader2 class="size-3.5 animate-spin text-zinc-400" />
						<span class="mr-auto" role="status">{{ t('volumeFiles.starting') }}</span>
					</template>
					<button v-else type="submit" class="btn-primary h-7! rounded-md! px-2.5! text-xs" :disabled="!connected">{{ t('volumeFiles.start') }}</button>
					<button v-if="starting || place" type="button" class="btn-secondary h-7! rounded-md! px-2.5! text-xs" @click="end">{{ t('common.cancel') }}</button>
				</div>
			</form>
		</div>
	</div>
</template>

<style scoped>
	@reference '../../style.css';

	.link {
		@apply shrink-0 rounded font-medium text-zinc-700 underline decoration-zinc-300 underline-offset-2 outline-none hover:text-zinc-900 focus-visible:ring-2 focus-visible:ring-zinc-400;
	}
</style>
