<script setup lang="ts">
	import { computed } from 'vue';
	import { useI18n } from 'vue-i18n';
	import type { Cluster } from '../../../shared/ipc';
	import UiSelect from '../ui/UiSelect.vue';
	import { useClusters } from '../../composables/useClusters';

	/** The namespace all lists of the cluster show. */
	const props = defineProps<{ cluster: Cluster }>();
	const { t } = useI18n();
	const { sessions, namespaceOf, setNamespace } = useClusters();
	const model = computed<string>({ get: () => namespaceOf(props.cluster.id), set: value => setNamespace(props.cluster.id, value) });
	const options = computed(() => {
		// One that may not be listed (or is gone) still shows while it is chosen.
		const names = new Set([...(sessions.get(props.cluster.id)?.namespaces ?? []), ...[model.value, props.cluster.namespace ?? ''].filter(Boolean)]);
		return [{ value: '', label: t('resources.allNamespaces') }, ...[...names].sort().map(n => ({ value: n, label: n }))];
	});
</script>

<template>
	<UiSelect v-model="model" variant="quiet" searchable :options="options" label="Namespace" />
</template>
