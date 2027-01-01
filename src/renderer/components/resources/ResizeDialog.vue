<script setup lang="ts">
	import { computed, ref, shallowRef, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { ArrowRight } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import type { Advice } from '../../../shared/autoscaling';
	import type { RevisionChange } from '../../../shared/findings';
	import type { ObjectRef } from '../../../shared/k8s';
	import { newResources } from '../../../shared/resize';
	import UiDialog from '../ui/UiDialog.vue';
	import UiSwitch from '../ui/UiSwitch.vue';
	import { useConfirm } from '../../composables/useConfirm';
	import { isProtected } from '../../composables/useEnvironments';
	import { changes } from '../../composables/useResourceActions';
	import { showToast } from '../../composables/useToast';
	import { cleanError } from '../../errors';

	/** Takes over what the vertical autoscaler advises. The preview is what the cluster itself makes of it. */
	const props = defineProps<{ cluster: Cluster; target: ObjectRef; advice: Advice[] }>();
	const emit = defineEmits<{ close: [] }>();
	const { t } = useI18n();
	const { confirm } = useConfirm();
	const dialog = ref<InstanceType<typeof UiDialog> | null>(null);
	/** As it was when the dialog opened: what is previewed is what gets applied. */
	const advice = props.advice;
	const hasLimits = advice.some(a => a.set && a.set.limit !== null);
	const limits = ref<boolean>(hasLimits);
	const wanted = computed(() => newResources(advice, limits.value));
	const preview = shallowRef<RevisionChange[] | null>(null);
	const error = ref<string | null>(null);
	const busy = ref<boolean>(false);
	let request = 0;
	watch(
		wanted,
		async list => {
			const own = ++request;
			preview.value = null;
			error.value = null;
			try {
				const found = await window.api.k8s.setResources(props.cluster.id, { ...props.target }, list, true);
				if (own === request) preview.value = found;
			} catch (err) {
				if (own === request) error.value = cleanError(err);
			}
		},
		{ immediate: true },
	);

	const PATH = /^containers\[(.+)\]\.resources\.(requests|limits)\.(cpu|memory)$/;
	const several = computed(() => new Set(preview.value?.map(c => PATH.exec(c.path)?.[1])).size > 1);
	function nameOf(path: string): string {
		const [, container, kind, resource] = PATH.exec(path) ?? [];
		if (!container) return path;
		return [several.value && container, `${kind === 'requests' ? t('resize.requests') : 'Limit'} ${resource === 'cpu' ? 'CPU' : 'RAM'}`].filter(Boolean).join(' · ');
	}

	async function submit(): Promise<void> {
		if (!preview.value?.length || busy.value) return;
		const { name, namespace } = props.target;
		if (
			isProtected(props.cluster) &&
			!(await confirm({ title: t('resize.confirm', { name }), message: t('resize.restart'), detail: [props.cluster.name, namespace, name].join(' / '), confirmLabel: t('resize.apply'), cancelLabel: t('common.cancel') }))
		)
			return;
		busy.value = true;
		try {
			await window.api.k8s.setResources(props.cluster.id, { ...props.target }, wanted.value, false);
			showToast(t('resize.done', { name }), 'success');
			changes.value++;
			dialog.value?.close();
		} catch (err) {
			error.value = cleanError(err);
		} finally {
			busy.value = false;
		}
	}
</script>

<template>
	<UiDialog ref="dialog" :title="t('resize.title', { name: target.name })" :close-label="t('common.close')" width="max-w-md" @close="emit('close')">
		<form id="resize-form" class="text-xs" @submit.prevent="submit">
			<p v-if="!preview && !error" class="text-zinc-400">{{ t('common.loading') }}</p>
			<p v-else-if="preview && !preview.length" class="text-zinc-500">{{ t('resize.nothing') }}</p>
			<ul v-else-if="preview" class="divide-y divide-zinc-100 border-y border-zinc-200" data-selectable>
				<li v-for="c in preview" :key="c.path" class="flex h-8 items-center gap-2 px-1">
					<span class="min-w-0 flex-1 truncate text-zinc-700" :title="c.path">{{ nameOf(c.path) }}</span>
					<span class="flex shrink-0 items-center gap-1.5 text-zinc-500 tabular-nums"
						>{{ c.before ?? '–' }}<ArrowRight class="size-3" /><span class="text-zinc-900">{{ c.after ?? '–' }}</span></span
					>
				</li>
			</ul>
			<div v-if="hasLimits" class="mt-4 flex items-start gap-3">
				<div class="min-w-0 flex-1">
					<p class="text-zinc-800">{{ t('resize.limits') }}</p>
					<p class="mt-0.5 text-zinc-500">{{ t('resize.limitsHint') }}</p>
				</div>
				<UiSwitch v-model="limits" :label="t('resize.limits')" />
			</div>
			<p v-if="preview?.length" class="mt-4 text-zinc-500">{{ t('resize.restart') }}</p>
			<p v-if="error" class="mt-4 break-words text-danger" data-selectable>{{ error }}</p>
		</form>
		<template #footer>
			<button type="button" class="btn-secondary" @click="dialog?.close()">{{ t('common.cancel') }}</button>
			<button type="submit" form="resize-form" class="btn-primary" :disabled="!preview?.length || busy">{{ t('resize.apply') }}</button>
		</template>
	</UiDialog>
</template>
