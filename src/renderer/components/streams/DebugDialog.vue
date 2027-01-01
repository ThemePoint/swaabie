<script setup lang="ts">
	import { computed, onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import type { Cluster } from '../../../shared/ipc';
	import { DEBUG_IMAGES, IMAGE_NAME } from '../../../shared/debug';
	import type { ObjectRef } from '../../../shared/k8s';
	import UiDialog from '../ui/UiDialog.vue';
	import UiSelect from '../ui/UiSelect.vue';
	import { containersOf } from '../resources/objectFacts';
	import { openDebugShell } from '../../composables/useResourceActions';
	import { cleanError } from '../../errors';

	/** Asks with which image to look into a pod; the shell then opens as a tab. */
	const props = defineProps<{ cluster: Cluster; target: ObjectRef; container?: string }>();
	const emit = defineEmits<{ close: [] }>();
	const { t } = useI18n();
	const dialog = ref<InstanceType<typeof UiDialog> | null>(null);

	const IMAGE_KEY = `swaabie.debugImage.${props.cluster.id}`;
	const image = ref<string>(localStorage.getItem(IMAGE_KEY) ?? DEBUG_IMAGES[0]);
	const containers = ref<string[]>([]);
	const container = ref<string>(props.container ?? '');
	const error = ref<string | null>(null);
	onMounted(async () => {
		try {
			const { object } = await window.api.k8s.get(props.cluster.id, { ...props.target });
			containers.value = containersOf(object)
				.filter(c => !c.init)
				.map(c => c.name);
			if (!containers.value.includes(container.value)) container.value = object.metadata.annotations?.['kubectl.kubernetes.io/default-container'] ?? containers.value[0] ?? '';
		} catch (err) {
			error.value = cleanError(err);
		}
	});
	const valid = computed(() => !!container.value && IMAGE_NAME.test(image.value.trim()));
	function submit(): void {
		if (!valid.value) return;
		const wanted = image.value.trim();
		localStorage.setItem(IMAGE_KEY, wanted);
		openDebugShell(props.cluster, props.target, container.value, wanted);
		dialog.value?.close();
	}
</script>

<template>
	<UiDialog ref="dialog" :title="t('debug.title', { name: target.name })" :close-label="t('common.close')" width="max-w-md" @close="emit('close')">
		<form id="debug-form" class="flex flex-col gap-4" @submit.prevent="submit">
			<p class="text-xs leading-relaxed text-zinc-600">{{ t('debug.explain') }}</p>
			<div v-if="containers.length > 1">
				<span class="field-label">{{ t('debug.container') }}</span>
				<UiSelect v-model="container" block :options="containers.map(c => ({ value: c, label: c }))" :label="t('debug.container')" />
			</div>
			<div>
				<label class="block">
					<span class="field-label">{{ t('debug.image') }}</span>
					<input v-model="image" class="field-input font-mono text-xs" spellcheck="false" :placeholder="DEBUG_IMAGES[0]" autofocus />
				</label>
				<div class="mt-2 flex flex-wrap gap-1.5">
					<button
						v-for="x in DEBUG_IMAGES"
						:key="x"
						type="button"
						class="rounded border px-1.5 py-0.5 font-mono text-[11px]"
						:class="image === x ? 'border-zinc-400 text-zinc-900' : 'border-zinc-200 text-zinc-500 hover:border-zinc-300 hover:text-zinc-900'"
						@click="image = x"
						>{{ x }}</button
					>
				</div>
				<p class="mt-2 text-xs leading-relaxed text-zinc-500">{{ t('debug.imageHint') }}</p>
			</div>
			<p class="text-xs leading-relaxed text-zinc-500">{{ t('debug.stays') }}</p>
			<p v-if="error" class="field-error">{{ error }}</p>
		</form>
		<template #footer>
			<button type="button" class="btn-secondary" @click="dialog?.close()">{{ t('common.cancel') }}</button>
			<button type="submit" form="debug-form" class="btn-primary" :disabled="!valid">{{ t('debug.start') }}</button>
		</template>
	</UiDialog>
</template>
