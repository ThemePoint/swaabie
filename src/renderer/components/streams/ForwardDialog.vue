<script setup lang="ts">
	import { computed, onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import type { Cluster } from '../../../shared/ipc';
	import type { ObjectRef } from '../../../shared/k8s';
	import UiDialog from '../ui/UiDialog.vue';
	import UiSelect from '../ui/UiSelect.vue';
	import UiCheckbox from '../ui/UiCheckbox.vue';
	import { portsOf } from '../resources/objectFacts';
	import { useClusters } from '../../composables/useClusters';
	import { showToast } from '../../composables/useToast';
	import { useView } from '../../composables/useView';
	import { cleanError } from '../../errors';

	const props = defineProps<{ cluster: Cluster; target: ObjectRef; port?: number }>();
	const emit = defineEmits<{ close: [] }>();
	const { t } = useI18n();
	const { selectCluster } = useClusters();
	const { clusterSection } = useView();
	const dialog = ref<InstanceType<typeof UiDialog> | null>(null);

	const ports = ref<{ port: number; name?: string }[]>([]);
	const loaded = ref<boolean>(false);
	const remote = ref<string>(props.port ? String(props.port) : '');
	const local = ref<string>('');
	const browser = ref<boolean>(true);
	const busy = ref<boolean>(false);
	const error = ref<string | null>(null);
	const options = computed(() => ports.value.map(p => ({ value: String(p.port), label: String(p.port), detail: p.name })));

	onMounted(async () => {
		try {
			const { object } = await window.api.k8s.get(props.cluster.id, { ...props.target });
			ports.value = portsOf(object).filter(p => p.protocol === 'TCP');
			if (!remote.value && ports.value.length) remote.value = String(ports.value[0].port);
		} catch (err) {
			error.value = cleanError(err);
		}
		loaded.value = true;
	});
	const isPort = (text: string, optional: boolean = false): boolean => (optional && !text.trim()) || (/^\d{1,5}$/.test(text.trim()) && Number(text) >= 1 && Number(text) <= 65535);
	const valid = computed(() => isPort(remote.value) && isPort(local.value, true));

	async function submit(): Promise<void> {
		if (!valid.value || busy.value) return;
		busy.value = true;
		error.value = null;
		try {
			const info = await window.api.k8s.startForward(props.cluster.id, { ref: { ...props.target }, port: Number(remote.value), localPort: Number(local.value || 0) });
			showToast(t('forward.started', { port: info.localPort }), 'success', 4000);
			if (browser.value) await window.api.k8s.openForward(info.id);
			else {
				selectCluster(props.cluster.id);
				clusterSection.value = 'forwards';
			}
			dialog.value?.close();
		} catch (err) {
			error.value = cleanError(err);
		} finally {
			busy.value = false;
		}
	}
</script>

<template>
	<UiDialog ref="dialog" :title="t('forward.title', { name: target.name })" :close-label="t('common.close')" width="max-w-md" @close="emit('close')">
		<form id="forward-form" class="flex flex-col gap-4" @submit.prevent="submit">
			<div class="grid grid-cols-2 gap-3">
				<div>
					<span class="field-label">{{ t('forward.remote') }}</span>
					<UiSelect v-if="options.length" v-model="remote" block :options="options" :label="t('forward.remote')" />
					<input v-else v-model="remote" inputmode="numeric" class="field-input tabular-nums" placeholder="8080" :disabled="!loaded" />
				</div>
				<label class="block">
					<span class="field-label">{{ t('forward.local') }}</span>
					<input v-model="local" inputmode="numeric" class="field-input tabular-nums" :placeholder="t('forward.anyPort')" :aria-invalid="!isPort(local, true)" />
				</label>
			</div>
			<label class="flex items-center gap-2 text-xs text-zinc-600"><UiCheckbox v-model="browser" :label="t('forward.openAfter')" />{{ t('forward.openAfter') }}</label>
			<p v-if="error" class="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700" data-selectable>{{ error }}</p>
		</form>
		<template #footer>
			<button type="button" class="btn-secondary" @click="dialog?.close()">{{ t('common.cancel') }}</button>
			<button type="submit" form="forward-form" class="btn-primary" :disabled="!valid || busy">{{ t('forward.start') }}</button>
		</template>
	</UiDialog>
</template>
