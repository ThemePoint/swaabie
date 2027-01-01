<script setup lang="ts">
	import { computed, onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { PROFILE_NAME_MAX, type ForwardProfile } from '../../../shared/forwards';
	import UiDialog from '../ui/UiDialog.vue';
	import UiCheckbox from '../ui/UiCheckbox.vue';
	import { useClusters } from '../../composables/useClusters';
	import { useForwardProfiles } from '../../composables/useForwardProfiles';
	import { cleanError } from '../../errors';

	/** Names a profile: an existing one, or a new one of the forwards that are running. */
	const props = defineProps<{ profile?: ForwardProfile }>();
	const emit = defineEmits<{ close: [] }>();
	const { t } = useI18n();
	const { forwards, clusterById } = useClusters();
	const { save } = useForwardProfiles();
	const dialog = ref<InstanceType<typeof UiDialog> | null>(null);
	const input = ref<HTMLInputElement | null>(null);

	// What ran when the dialog opened: nothing vanishes from the list while a name is typed.
	const running = forwards.value.map(f => ({ id: f.id, clusterId: f.clusterId, ref: { ...f.ref }, port: f.port, localPort: f.localPort }));
	const chosen = ref<Set<string>>(new Set(running.map(f => f.id)));
	const name = ref<string>(props.profile?.name ?? '');
	const busy = ref<boolean>(false);
	const error = ref<string | null>(null);
	const valid = computed(() => !!name.value.trim() && (!!props.profile || chosen.value.size > 0));

	function toggle(id: string): void {
		const next = new Set(chosen.value);
		if (!next.delete(id)) next.add(id);
		chosen.value = next;
	}
	async function submit(): Promise<void> {
		if (!valid.value || busy.value) return;
		busy.value = true;
		error.value = null;
		try {
			await save(
				props.profile
					? { ...props.profile, name: name.value.trim() }
					: { name: name.value.trim(), forwards: running.filter(f => chosen.value.has(f.id)).map(f => ({ clusterId: f.clusterId, ref: f.ref, port: f.port, localPort: f.localPort })) },
			);
			dialog.value?.close();
		} catch (err) {
			error.value = cleanError(err);
		} finally {
			busy.value = false;
		}
	}
	onMounted(() => input.value?.select());
</script>

<template>
	<UiDialog ref="dialog" :title="t(profile ? 'forwardProfiles.renameTitle' : 'forwardProfiles.saveTitle')" :close-label="t('common.close')" width="max-w-md" @close="emit('close')">
		<form id="forward-profile-form" class="flex flex-col gap-4" @submit.prevent="submit">
			<label class="block">
				<span class="field-label">{{ t('forwardProfiles.name') }}</span>
				<input ref="input" v-model="name" class="field-input" :maxlength="PROFILE_NAME_MAX" :placeholder="t('forwardProfiles.namePlaceholder')" autofocus />
			</label>
			<div v-if="!profile">
				<span class="field-label">{{ t('forwardProfiles.contents') }}</span>
				<ul class="max-h-64 overflow-y-auto border-y border-zinc-200">
					<li v-for="f in running" :key="f.id" class="flex min-h-8 cursor-pointer items-center gap-2 border-b border-zinc-900/[0.06] px-1 py-1 last:border-b-0" @click="toggle(f.id)">
						<UiCheckbox :model-value="chosen.has(f.id)" :label="f.ref.name" @update:model-value="toggle(f.id)" />
						<span class="shrink-0 font-mono text-xs tabular-nums">{{ f.localPort }}</span>
						<span class="text-zinc-300">→</span>
						<span class="min-w-0 truncate"
							>{{ f.ref.name }}<span class="text-zinc-500">:{{ f.port }}</span></span
						>
						<span class="ml-auto max-w-[45%] shrink-0 truncate pl-2 text-xs text-zinc-400">{{ clusterById(f.clusterId)?.name }}</span>
					</li>
				</ul>
			</div>
			<p v-if="error" class="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700" data-selectable>{{ error }}</p>
		</form>
		<template #footer>
			<button type="button" class="btn-secondary" @click="dialog?.close()">{{ t('common.cancel') }}</button>
			<button type="submit" form="forward-profile-form" class="btn-primary" :disabled="!valid || busy">{{ t('common.save') }}</button>
		</template>
	</UiDialog>
</template>
