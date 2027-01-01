<script setup lang="ts">
	import { computed, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { VIEW_NAME_MAX, type Facets, type SavedView, type ViewScope } from '../../../shared/care';
	import { HELM_RELEASES } from '../../../shared/insights';
	import { NODE_POOLS } from '../../../shared/k8s';
	import FilterChips from '../resources/FilterChips.vue';
	import ClusterBadge from '../ui/ClusterBadge.vue';
	import UiCheckbox from '../ui/UiCheckbox.vue';
	import UiDialog from '../ui/UiDialog.vue';
	import UiSelect from '../ui/UiSelect.vue';
	import { useClusters } from '../../composables/useClusters';
	import { environmentName, environments } from '../../composables/useEnvironments';
	import { useView } from '../../composables/useView';
	import { currentViewId, saveView } from '../../composables/useViews';
	import { groupTypes, labelOf } from '../../resourceInfo';

	const props = defineProps<{ view: Omit<SavedView, 'id'> & { id?: string } }>();
	const emit = defineEmits<{ close: [] }>();
	const { t } = useI18n();
	const { categories, clusters, sessions } = useClusters();
	const { view: page } = useView();
	const dialog = ref<InstanceType<typeof UiDialog> | null>(null);

	const name = ref<string>(props.view.name);
	const namespace = ref<string>(props.view.namespace ?? '');
	const filter = ref<string>(props.view.filter);
	const problems = ref<boolean>(props.view.problems);
	const facets = ref<Facets>({ ...props.view.facets });

	// ---- kinds: of every cluster connected so far, and the usual ones without any ----
	const USUAL = { 'deployments.apps': 'Deployments', pods: 'Pods', 'statefulsets.apps': 'StatefulSets', 'cronjobs.batch': 'CronJobs', services: 'Services', 'ingresses.networking.k8s.io': 'Ingresses', nodes: 'Nodes' };
	const type = ref<string>(props.view.type);
	const types = computed(() => {
		const found = new Map<string, string>(Object.entries(USUAL));
		for (const c of clusters.value)
			for (const g of groupTypes(sessions.get(c.id)?.types ?? []))
				for (const x of [...g.types, ...(g.folders ?? []).flatMap(f => f.types)]) if (x.key !== NODE_POOLS && x.key !== HELM_RELEASES && x.key !== 'events') found.set(x.key, labelOf(x));
		if (!found.has(type.value)) found.set(type.value, type.value);
		return [...found].map(([value, label]) => ({ value, label, detail: value.includes('.') ? value.slice(value.indexOf('.') + 1) : undefined })).sort((a, b) => a.label.localeCompare(b.label));
	});

	// The values of one kind mean nothing to another.
	watch(type, () => (facets.value = {}));

	// ---- which clusters ----
	const { scope: given } = props.view;
	const scope = ref<ViewScope['kind']>(given.kind);
	const environment = ref<string>(given.kind === 'environment' ? given.id : '');
	const category = ref<string>(given.kind === 'category' ? given.id : '');
	const chosen = ref<Set<string>>(new Set(given.kind === 'clusters' ? given.ids : []));
	const scopes = computed(() => [
		{ value: 'all' as const, label: t('views.all') },
		...(environments.value.length ? [{ value: 'environment' as const, label: t('views.environment') }] : []),
		...(categories.value.length ? [{ value: 'category' as const, label: t('views.category') }] : []),
		{ value: 'clusters' as const, label: t('views.only') },
	]);
	const environmentOptions = computed(() => environments.value.map(e => ({ value: e.id, label: environmentName(e) })));
	const categoryOptions = computed(() => categories.value.map(c => ({ value: c.id, label: c.name })));
	function pick(id: string): void {
		if (!chosen.value.delete(id)) chosen.value.add(id);
	}
	const scopeValue = computed<ViewScope>(() => {
		if (scope.value === 'all') return { kind: 'all' };
		if (scope.value === 'clusters') return { kind: 'clusters', ids: [...chosen.value] };
		return scope.value === 'environment' ? { kind: 'environment', id: environment.value } : { kind: 'category', id: category.value };
	});

	const badNamespace = computed(() => !!namespace.value && !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(namespace.value));
	const valid = computed(() => !!name.value.trim() && !badNamespace.value && { all: true, clusters: chosen.value.size > 0, environment: !!environment.value, category: !!category.value }[scope.value]);
	const busy = ref<boolean>(false);
	async function submit(): Promise<void> {
		if (!valid.value || busy.value) return;
		busy.value = true;
		const id = props.view.id ?? crypto.randomUUID();
		const ok = await saveView({
			id,
			name: name.value.trim(),
			type: type.value,
			scope: scopeValue.value,
			...(namespace.value ? { namespace: namespace.value } : {}),
			filter: filter.value.trim(),
			...(Object.keys(facets.value).length ? { facets: facets.value } : {}),
			problems: problems.value,
		});
		busy.value = false;
		if (!ok) return;
		currentViewId.value = id;
		page.value = 'saved';
		dialog.value?.close();
	}
</script>

<template>
	<UiDialog ref="dialog" :title="t(view.id ? 'views.editTitle' : 'views.newTitle')" :close-label="t('common.close')" width="max-w-md" @close="emit('close')">
		<form id="view-form" class="flex flex-col gap-4" @submit.prevent="submit">
			<p class="text-xs text-zinc-500">{{ t('views.hint') }}</p>
			<label class="block"
				><span class="field-label">{{ t('views.name') }}</span
				><input v-model="name" type="text" class="field-input" :maxlength="VIEW_NAME_MAX" :placeholder="t('views.namePlaceholder')" autofocus
			/></label>
			<div
				><span class="field-label">{{ t('views.type') }}</span
				><UiSelect v-model="type" block searchable :options="types" :label="t('views.type')"
			/></div>
			<div>
				<span class="field-label">{{ t('views.scope') }}</span>
				<UiSelect v-model="scope" block :options="scopes" :label="t('views.scope')" />
				<UiSelect v-if="scope === 'environment'" v-model="environment" class="mt-2" block :options="environmentOptions" :label="t('views.environment')" :placeholder="t('views.nothingChosen')" />
				<UiSelect v-else-if="scope === 'category'" v-model="category" class="mt-2" block :options="categoryOptions" :label="t('views.category')" :placeholder="t('views.nothingChosen')" />
				<ul v-else-if="scope === 'clusters'" class="mt-2 max-h-40 overflow-y-auto rounded-lg border border-zinc-200 p-1 text-xs">
					<li v-for="c in clusters" :key="c.id" class="flex h-7 cursor-pointer items-center gap-2 rounded px-2 hover:bg-zinc-50" @click="pick(c.id)">
						<UiCheckbox :model-value="chosen.has(c.id)" :label="c.name" @update:model-value="pick(c.id)" /><ClusterBadge :cluster="c" /><span class="truncate">{{ c.name }}</span>
					</li>
				</ul>
			</div>
			<label class="block">
				<span class="field-label">{{ t('views.namespace') }}</span>
				<input v-model.trim="namespace" type="text" class="field-input" :placeholder="t('views.allNamespaces')" spellcheck="false" autocapitalize="off" />
				<span v-if="badNamespace" class="field-error">{{ t('views.badNamespace') }}</span>
			</label>
			<label class="block"
				><span class="field-label">{{ t('views.filter') }}</span
				><input v-model="filter" type="text" maxlength="200" class="field-input" :placeholder="t('views.filterPlaceholder')" spellcheck="false"
			/></label>
			<div v-if="Object.keys(facets).length" class="flex flex-wrap gap-1.5"><FilterChips v-model:facets="facets" /></div>
			<div class="flex cursor-pointer items-center gap-2" @click="problems = !problems"><UiCheckbox v-model="problems" :label="t('views.problems')" />{{ t('views.problems') }}</div>
		</form>
		<template #footer>
			<button type="button" class="btn-secondary" @click="dialog?.close()">{{ t('common.cancel') }}</button>
			<button type="submit" form="view-form" class="btn-primary" :disabled="!valid || busy">{{ t('common.save') }}</button>
		</template>
	</UiDialog>
</template>
