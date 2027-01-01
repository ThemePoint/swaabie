<script setup lang="ts">
	import { computed, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Check, FolderOpen } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import type { ApplyResult } from '../../../shared/k8s';
	import UiDialog from '../ui/UiDialog.vue';
	import UiSelect from '../ui/UiSelect.vue';
	import YamlEditor from '../ui/YamlEditor.vue';
	import { useClusters } from '../../composables/useClusters';
	import { useConfirm } from '../../composables/useConfirm';
	import { isProtected } from '../../composables/useEnvironments';
	import { changes, openObject } from '../../composables/useResourceActions';
	import { showToast } from '../../composables/useToast';
	import { cleanError } from '../../errors';

	const props = defineProps<{ cluster: Cluster }>();
	const emit = defineEmits<{ close: [] }>();
	const { t } = useI18n();
	const { sessions, namespaceOf, refreshNamespaces } = useClusters();
	const { confirm } = useConfirm();

	const dialog = ref<InstanceType<typeof UiDialog> | null>(null);
	const file = ref<HTMLInputElement | null>(null);
	const yaml = ref<string>('');
	const namespace = ref<string>(namespaceOf(props.cluster.id) || 'default');
	const options = computed(() => [...new Set([...(sessions.get(props.cluster.id)?.namespaces ?? []), namespace.value])].sort().map(n => ({ value: n, label: n })));
	const busy = ref<boolean>(false);
	const error = ref<string | null>(null);
	const result = ref<ApplyResult | null>(null);

	async function read(event: Event): Promise<void> {
		const input = event.target as HTMLInputElement;
		const texts = await Promise.all([...(input.files ?? [])].map(f => f.text()));
		if (texts.length) yaml.value = [yaml.value.trim(), ...texts].filter(Boolean).join('\n---\n');
		input.value = '';
	}
	async function submit(): Promise<void> {
		if (!yaml.value.trim() || busy.value) return;
		if (isProtected(props.cluster) && !(await confirm({ title: t('apply.confirmTitle', { name: props.cluster.name }), message: t('apply.confirmMessage'), confirmLabel: t('apply.submit'), cancelLabel: t('common.cancel') }))) return;
		busy.value = true;
		error.value = null;
		result.value = null;
		try {
			const applied = await window.api.k8s.apply(props.cluster.id, yaml.value, namespace.value);
			if (applied.applied.length) {
				changes.value++;
				void refreshNamespaces(props.cluster.id);
			}
			if (!applied.error) {
				showToast(t('apply.done', { n: applied.applied.length }, applied.applied.length));
				if (applied.applied.length === 1) openObject(props.cluster, applied.applied[0]);
				return dialog.value?.close();
			}
			result.value = applied;
			error.value = applied.error;
		} catch (err) {
			error.value = cleanError(err);
		} finally {
			busy.value = false;
		}
	}
</script>

<template>
	<UiDialog ref="dialog" :title="t('apply.title', { name: cluster.name })" :close-label="t('common.close')" width="max-w-3xl" @close="emit('close')">
		<div class="flex flex-col gap-3">
			<p class="text-xs text-zinc-500">{{ t('apply.hint') }}</p>
			<div class="h-[46vh] overflow-hidden rounded-lg border border-zinc-200 focus-within:border-zinc-400"><YamlEditor v-model="yaml" :label="t('apply.open')" @save="submit" /></div>
			<div class="flex items-center gap-2 text-xs text-zinc-500">
				<span>{{ t('apply.namespace') }}</span>
				<UiSelect v-model="namespace" variant="quiet" searchable :options="options" label="Namespace" />
				<input ref="file" type="file" accept=".yaml,.yml,.json" multiple class="hidden" @change="read" />
				<button type="button" class="ml-auto inline-flex h-7 items-center gap-1.5 rounded-md px-2 font-medium hover:bg-zinc-100 hover:text-zinc-900" @click="file?.click()"><FolderOpen class="size-3.5" />{{ t('apply.file') }}</button>
			</div>
			<ul v-if="result?.applied.length" class="text-xs text-zinc-600">
				<li v-for="r in result.applied" :key="`${r.type}${r.namespace}${r.name}`" class="flex items-center gap-1.5"><Check class="size-3.5 text-emerald-600" />{{ r.type }} / {{ r.name }}</li>
			</ul>
			<p v-if="error" class="max-h-32 overflow-y-auto rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 font-mono text-xs whitespace-pre-wrap text-rose-700" data-selectable>{{ error }}</p>
		</div>
		<template #footer>
			<button type="button" class="btn-secondary" @click="dialog?.close()">{{ t('common.cancel') }}</button>
			<button type="button" class="btn-primary" :disabled="!yaml.trim() || busy" @click="submit">{{ t(busy ? 'apply.busy' : 'apply.submit') }}</button>
		</template>
	</UiDialog>
</template>
