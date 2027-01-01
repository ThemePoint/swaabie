<script setup lang="ts">
	import { computed, reactive, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Import } from 'lucide-vue-next';
	import type { Cluster, ClusterInput, ManualAccess } from '../../../shared/ipc';
	import UiDialog from '../ui/UiDialog.vue';
	import UiSelect from '../ui/UiSelect.vue';
	import UiSwitch from '../ui/UiSwitch.vue';
	import CategoryDot from '../ui/CategoryDot.vue';
	import EnvironmentBadge from '../ui/EnvironmentBadge.vue';
	import { useClusters } from '../../composables/useClusters';
	import { environmentName, environments } from '../../composables/useEnvironments';
	import { useView } from '../../composables/useView';
	import { cleanError } from '../../errors';

	const props = defineProps<{ editId: string | null }>();
	const emit = defineEmits<{ close: [] }>();
	const { t } = useI18n();
	const { categories, clusterById, createCluster, updateCluster, selectCluster, setExpanded, connect } = useClusters();
	const { openImportDialog } = useView();

	const dialog = ref<InstanceType<typeof UiDialog> | null>(null);
	const editing = computed<Cluster | undefined>(() => (props.editId ? clusterById(props.editId) : undefined));
	const form = reactive({
		name: editing.value?.name ?? '',
		categoryId: editing.value?.categoryId ?? '',
		environment: editing.value?.environment ?? '',
		readOnly: editing.value?.readOnly ?? false,
		namespace: editing.value?.namespace ?? '',
	});
	const access = reactive<ManualAccess>({ server: editing.value?.server ?? '', token: '', ca: '', skipTlsVerify: false });
	/** An existing cluster keeps its stored access unless it is replaced here. */
	const replacing = ref<boolean>(!editing.value);
	const tried = ref<boolean>(false);
	const busy = ref<boolean>(false);
	const error = ref<string | null>(null);

	const categoryOptions = computed(() => [{ value: '', label: t('explorer.uncategorized') }, ...categories.value.map(c => ({ value: c.id, label: c.name }))]);
	const environmentOptions = computed(() => [{ value: '', label: t('environment.none') }, ...environments.value.map(e => ({ value: e.id, label: environmentName(e) }))]);
	const nameError = computed(() => (tried.value && !form.name.trim() ? t('clusterDialog.nameRequired') : ''));
	const serverError = computed(() => (tried.value && replacing.value && !/^https?:\/\/[^\s/]+/.test(access.server.trim()) ? t('clusterDialog.serverInvalid') : ''));
	const namespaceError = computed(() => (form.namespace.trim() && !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(form.namespace.trim()) ? t('clusterDialog.namespaceInvalid') : ''));

	async function submit(): Promise<void> {
		tried.value = true;
		if (nameError.value || serverError.value || namespaceError.value || busy.value) return;
		busy.value = true;
		error.value = null;
		const input: ClusterInput = {
			name: form.name.trim(),
			categoryId: form.categoryId || null,
			favorite: editing.value?.favorite ?? false,
			environment: form.environment || undefined,
			readOnly: form.readOnly,
			namespace: form.namespace.trim() || undefined,
			...(replacing.value ? { access: { ...access } } : {}),
		};
		try {
			if (editing.value) await updateCluster(editing.value.id, input);
			else {
				const { id } = await createCluster(input);
				selectCluster(id);
				setExpanded(id, true);
				void connect(id);
			}
			dialog.value?.close();
		} catch (err) {
			error.value = cleanError(err);
		} finally {
			busy.value = false;
		}
	}
	function toImport(): void {
		emit('close');
		openImportDialog();
	}
</script>

<template>
	<UiDialog ref="dialog" :title="t(editing ? 'clusterDialog.editTitle' : 'clusterDialog.title')" :close-label="t('common.close')" @close="emit('close')">
		<form id="cluster-form" class="flex flex-col gap-5" novalidate @submit.prevent="submit">
			<button v-if="!editing" type="button" class="flex items-center gap-3 rounded-lg border border-zinc-200 px-3 py-2.5 text-left transition-colors hover:border-zinc-300 hover:bg-zinc-50" @click="toImport">
				<Import class="size-4 shrink-0 text-zinc-500" />
				<span class="text-xs text-zinc-600">{{ t('clusterDialog.importInstead') }}</span>
			</button>

			<div class="grid grid-cols-[1fr_13rem] gap-3">
				<label class="block">
					<span class="field-label">{{ t('clusterDialog.name') }}</span>
					<input v-model="form.name" class="field-input" maxlength="100" :placeholder="t('clusterDialog.namePlaceholder')" :aria-invalid="!!nameError" autofocus />
					<p v-if="nameError" class="field-error">{{ nameError }}</p>
				</label>
				<div>
					<span class="field-label">{{ t('explorer.category') }}</span>
					<UiSelect v-model="form.categoryId" :options="categoryOptions" :label="t('explorer.category')" block>
						<template #option="{ option }">
							<CategoryDot :color="categories.find(c => c.id === option.value)?.color" />
							<span class="truncate">{{ option.label }}</span>
						</template>
					</UiSelect>
				</div>
			</div>

			<div class="grid grid-cols-[13rem_1fr] items-end gap-3">
				<div>
					<span class="field-label">{{ t('explorer.environment') }}</span>
					<UiSelect v-model="form.environment" :options="environmentOptions" :label="t('explorer.environment')" block>
						<template #option="{ option }">
							<EnvironmentBadge v-if="option.value" :environment="option.value" />
							<span v-else class="truncate">{{ option.label }}</span>
						</template>
					</UiSelect>
				</div>
				<div class="min-w-0">
					<span class="field-label">{{ t('clusterDialog.readOnly') }}</span>
					<label class="flex h-9 cursor-pointer items-center gap-3 rounded-lg border border-zinc-200 px-3 transition-colors hover:bg-zinc-50" :class="form.readOnly ? 'border-zinc-300 bg-zinc-50' : ''">
						<span class="min-w-0 flex-1 truncate text-xs" :class="form.readOnly ? 'text-zinc-700' : 'text-zinc-500'" :title="t('clusterDialog.readOnlyHint')">{{ t('clusterDialog.readOnlyHint') }}</span>
						<UiSwitch v-model="form.readOnly" :label="t('clusterDialog.readOnly')" />
					</label>
				</div>
			</div>

			<label class="block">
				<span class="field-label">{{ t('clusterDialog.namespace') }}</span>
				<input v-model="form.namespace" class="field-input font-mono" spellcheck="false" :placeholder="t('resources.allNamespaces')" :aria-invalid="!!namespaceError" />
				<p v-if="namespaceError" class="field-error">{{ namespaceError }}</p>
			</label>

			<div v-if="editing && !replacing" class="flex items-center gap-3 rounded-lg border border-zinc-200 px-3 py-2.5">
				<div class="min-w-0 flex-1">
					<div class="truncate font-mono text-xs text-zinc-800">{{ editing.server }}</div>
					<div class="mt-0.5 text-xs text-zinc-500"
						>{{ t(`auth.kinds.${editing.auth}`) }}<template v-if="editing.authCommand"> · {{ editing.authCommand }}</template></div
					>
				</div>
				<button type="button" class="btn-secondary h-8 px-3 text-xs" @click="replacing = true">{{ t('clusterDialog.replaceAccess') }}</button>
			</div>
			<template v-else>
				<label class="block">
					<span class="field-label">{{ t('clusterDialog.server') }}</span>
					<input v-model="access.server" class="field-input font-mono" spellcheck="false" placeholder="https://10.0.0.1:6443" :aria-invalid="!!serverError" />
					<p v-if="serverError" class="field-error">{{ serverError }}</p>
				</label>
				<label class="block">
					<span class="field-label">{{ t('clusterDialog.token') }}</span>
					<input v-model="access.token" type="password" class="field-input font-mono" autocomplete="off" spellcheck="false" :placeholder="t('clusterDialog.tokenPlaceholder')" />
				</label>
				<div>
					<label class="block">
						<span class="field-label">{{ t('clusterDialog.ca') }}</span>
						<textarea v-model="access.ca" rows="3" spellcheck="false" class="field-input h-auto py-2 font-mono text-xs" :disabled="access.skipTlsVerify" placeholder="-----BEGIN CERTIFICATE-----" />
					</label>
					<label class="mt-2 flex items-center gap-3 text-xs text-zinc-600"><UiSwitch v-model="access.skipTlsVerify" :label="t('clusterDialog.skipTls')" />{{ t('clusterDialog.skipTls') }}</label>
					<p v-if="access.skipTlsVerify" class="mt-1.5 text-xs text-amber-700">{{ t('clusterDialog.skipTlsWarning') }}</p>
				</div>
			</template>

			<p v-if="error" class="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{{ error }}</p>
		</form>
		<template #footer>
			<button type="button" class="btn-secondary" @click="dialog?.close()">{{ t('common.cancel') }}</button>
			<button type="submit" form="cluster-form" class="btn-primary" :disabled="busy">{{ t(editing ? 'common.save' : 'clusterDialog.create') }}</button>
		</template>
	</UiDialog>
</template>
