<script setup lang="ts">
	import { computed, onMounted, reactive, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { ArrowLeft, ChevronRight, ClipboardPaste, Copy, FileText, FileUp, Loader2 } from 'lucide-vue-next';
	import type { CloudProvider, CloudProviderInfo, KubeContextInfo, KubeconfigSource } from '../../../shared/ipc';
	import UiDialog from '../ui/UiDialog.vue';
	import UiSelect from '../ui/UiSelect.vue';
	import UiCheckbox from '../ui/UiCheckbox.vue';
	import CategoryDot from '../ui/CategoryDot.vue';
	import EnvironmentBadge from '../ui/EnvironmentBadge.vue';
	import { useClusters } from '../../composables/useClusters';
	import { environmentName, environments } from '../../composables/useEnvironments';
	import BrandMark from '../ui/BrandMark.vue';
	import { copyToClipboard } from '../../composables/useClipboard';
	import { showToast } from '../../composables/useToast';
	import { cleanError } from '../../errors';

	/** Clusters from kubeconfigs and cloud accounts: every context, or cluster found, becomes a cluster of its own. */
	const emit = defineEmits<{ close: [] }>();
	const { t } = useI18n();
	const { categories, clusters, setClusters, selectCluster } = useClusters();
	const dialog = ref<InstanceType<typeof UiDialog> | null>(null);

	const detected = ref<KubeconfigSource[] | null>(null);
	const pasting = ref<boolean>(false);
	const pasted = ref<string>('');
	const source = ref<KubeconfigSource | null>(null);
	const error = ref<string | null>(null);
	const busy = ref<boolean>(false);
	// ---- cloud accounts ----
	const PROVIDER_BRAND: Record<CloudProvider, string> = { google: 'googlecloud', aws: 'amazonaws', azure: 'microsoftazure' };
	const providers = ref<CloudProviderInfo[]>([]);
	/** AWS has a profile per account; with several, one is chosen first. */
	const profiles = ref<string[] | null>(null);
	const searching = ref<CloudProvider | null>(null);
	/** Counts up when a search is given up, so its late answer is dropped. */
	let search = 0;
	async function discover(provider: CloudProvider, profile?: string): Promise<void> {
		const own = ++search;
		error.value = null;
		searching.value = provider;
		try {
			if (provider === 'aws' && profile === undefined) {
				const found = await window.api.cloud.awsProfiles();
				if (own !== search) return;
				if (found.length > 1) {
					profiles.value = found;
					return;
				}
				profile = found[0];
			}
			const found = await window.api.cloud.discover(provider, profile);
			if (own === search) use(found);
		} catch (err) {
			if (own === search) error.value = cleanError(err);
		} finally {
			if (own === search) searching.value = null;
		}
	}

	onMounted(async () => {
		void window.api.cloud
			.providers()
			.then(list => (providers.value = list))
			.catch(() => undefined);
		detected.value = await window.api.kubeconfig.detect().catch(() => []);
	});

	interface Row {
		chosen: boolean;
		name: string;
		environment: string;
	}
	const rows = reactive<Record<string, Row>>({});
	const categoryId = ref<string>('');
	const usable = computed(() => source.value?.contexts.filter(c => !c.problem) ?? []);
	const picked = computed(() => usable.value.filter(c => rows[c.key]?.chosen && rows[c.key].name.trim()));
	const all = computed<boolean>({
		get: () => usable.value.length > 0 && usable.value.every(c => rows[c.key].chosen),
		set: on => usable.value.forEach(c => (rows[c.key].chosen = on)),
	});

	/** `gke_project_region_name` and EKS ARNs are long; their last part is what people call the cluster. */
	function shortName(context: string): string {
		const gke = /^gke_[^_]+_[^_]+_(.+)$/.exec(context);
		if (gke) return gke[1];
		const eks = /^arn:aws:eks:.*:cluster\/(.+)$/.exec(context);
		return (eks ? eks[1] : context).slice(0, 100);
	}
	/** A first guess from the name; shown in the list and changed there. */
	function guessEnvironment(context: string): string {
		const words = context.toLowerCase().split(/[^a-z0-9]+/);
		const guess = words.some(w => /^(prod|prd|production|live)$/.test(w))
			? 'production'
			: words.some(w => /^(staging|stage|stg)$/.test(w))
				? 'staging'
				: words.some(w => /^(test|qa)$/.test(w))
					? 'test'
					: words.some(w => /^(dev|development)$/.test(w))
						? 'development'
						: '';
		return environments.value.some(e => e.id === guess) ? guess : '';
	}
	function use(next: KubeconfigSource): void {
		error.value = null;
		for (const key of Object.keys(rows)) delete rows[key];
		const names = next.contexts.map(c => c.name ?? shortName(c.context));
		next.contexts.forEach((c, i) => {
			// Two clusters that would end up with the same short name keep their full one.
			const unique = names.filter(n => n === names[i]).length === 1;
			rows[c.key] = {
				// A cloud account can hold far more clusters than one wants here, so those are picked one by one.
				chosen: !c.known && !c.problem && (!next.cloud || next.contexts.length === 1),
				name: unique ? names[i] : (c.scope ? `${c.name} (${c.scope})` : c.context).slice(0, 100),
				environment: guessEnvironment(`${c.context} ${c.scope ?? ''}`),
			};
		});
		source.value = next;
	}
	async function attempt(read: () => Promise<KubeconfigSource | null>): Promise<void> {
		error.value = null;
		try {
			const next = await read();
			if (next) use(next);
		} catch (err) {
			error.value = cleanError(err);
		}
	}
	const pickFile = (): Promise<KubeconfigSource | null> => window.api.kubeconfig.pick();
	const parsePasted = (): Promise<KubeconfigSource> => window.api.kubeconfig.parse(pasted.value);
	function back(): void {
		search++;
		if (searching.value) searching.value = null;
		else if (source.value) source.value = null;
		else {
			pasting.value = false;
			profiles.value = null;
		}
		error.value = null;
	}

	const categoryOptions = computed(() => [{ value: '', label: t('explorer.uncategorized') }, ...categories.value.map(c => ({ value: c.id, label: c.name }))]);
	const environmentOptions = computed(() => [{ value: '', label: t('environment.none') }, ...environments.value.map(e => ({ value: e.id, label: environmentName(e) }))]);
	const authText = (c: KubeContextInfo): string => c.authCommand?.split(/[\\/]/).pop() ?? t(`auth.kinds.${c.auth}`);

	async function submit(): Promise<void> {
		if (!source.value || !picked.value.length || busy.value) return;
		busy.value = true;
		const before = new Set(clusters.value.map(c => c.id));
		const n = picked.value.length;
		try {
			setClusters(
				await window.api.kubeconfig.import({
					sourceId: source.value.id,
					items: picked.value.map(c => ({ key: c.key, name: rows[c.key].name.trim(), categoryId: categoryId.value || null, environment: rows[c.key].environment || undefined })),
				}),
			);
			showToast(t('import.done', { n }, n));
			const added = clusters.value.filter(c => !before.has(c.id));
			if (added.length === 1) selectCluster(added[0].id);
			dialog.value?.close();
		} catch (err) {
			error.value = cleanError(err);
		} finally {
			busy.value = false;
		}
	}
</script>

<template>
	<UiDialog ref="dialog" :title="t('import.title')" :close-label="t('common.close')" width="max-w-3xl" @close="emit('close')">
		<div class="flex flex-col gap-4">
			<button v-if="source || pasting || profiles || searching" type="button" class="-mt-1 inline-flex items-center gap-1.5 self-start text-xs font-medium text-zinc-500 hover:text-zinc-900" @click="back"
				><ArrowLeft class="size-3.5" />{{ t('import.back') }}</button
			>

			<!-- Where from -->
			<p v-if="searching" class="flex items-center gap-2 py-6 text-xs text-zinc-500"><Loader2 class="size-3.5 animate-spin" />{{ t('import.searching', { name: t(`import.providers.${searching}`) }) }}</p>

			<section v-else-if="!source && !pasting && !profiles" class="flex flex-col gap-2">
				<p class="mb-1 text-xs leading-relaxed text-zinc-600">{{ t('import.intro') }}</p>
				<p v-if="!detected" class="flex items-center gap-1.5 text-xs text-zinc-400"><Loader2 class="size-3.5 animate-spin" />{{ t('common.loading') }}</p>
				<button v-for="s in detected ?? []" :key="s.id" type="button" class="kind" @click="use(s)">
					<span class="kind-icon"><FileText class="size-4.5" /></span>
					<span class="min-w-0 flex-1">
						<span class="block text-[13px] font-medium text-zinc-900">{{ t('import.contexts', { n: s.contexts.length }, s.contexts.length) }}</span>
						<span class="block truncate font-mono text-[11px] text-zinc-500">{{ s.file }}</span>
					</span>
					<ChevronRight class="size-4 shrink-0 text-zinc-400" />
				</button>
				<button v-for="p in providers" :key="p.id" type="button" class="kind" :disabled="!p.installed" @click="discover(p.id)">
					<span class="kind-icon"><BrandMark :slug="PROVIDER_BRAND[p.id]" class="size-4.5!" /></span>
					<span class="min-w-0 flex-1">
						<span class="block text-[13px] font-medium text-zinc-900">{{ t(`import.providers.${p.id}`) }}</span>
						<span class="block truncate text-[11px] text-zinc-500">{{ t(p.installed ? 'import.cloudHint' : 'import.toolMissing', { tool: p.tool }) }}</span>
					</span>
					<ChevronRight v-if="p.installed" class="size-4 shrink-0 text-zinc-400" />
				</button>
				<button type="button" class="kind" @click="attempt(pickFile)">
					<span class="kind-icon"><FileUp class="size-4.5" /></span>
					<span class="min-w-0 flex-1 text-[13px] font-medium text-zinc-900">{{ t('import.file') }}</span>
					<ChevronRight class="size-4 shrink-0 text-zinc-400" />
				</button>
				<button type="button" class="kind" @click="pasting = true">
					<span class="kind-icon"><ClipboardPaste class="size-4.5" /></span>
					<span class="min-w-0 flex-1 text-[13px] font-medium text-zinc-900">{{ t('import.paste') }}</span>
					<ChevronRight class="size-4 shrink-0 text-zinc-400" />
				</button>
			</section>

			<section v-else-if="!source && profiles" class="flex flex-col gap-2">
				<p class="mb-1 text-xs text-zinc-600">{{ t('import.profile') }}</p>
				<button v-for="p in profiles" :key="p" type="button" class="kind" @click="discover('aws', p)">
					<span class="min-w-0 flex-1 truncate font-mono text-xs text-zinc-900">{{ p }}</span>
					<ChevronRight class="size-4 shrink-0 text-zinc-400" />
				</button>
			</section>

			<section v-else-if="!source">
				<textarea v-model="pasted" rows="12" spellcheck="false" class="field-input h-auto py-2 font-mono text-xs" placeholder="apiVersion: v1&#10;kind: Config&#10;clusters: …" autofocus />
				<div class="mt-2 flex justify-end"
					><button type="button" class="btn-secondary" :disabled="!pasted.trim()" @click="attempt(parsePasted)">{{ t('import.read') }}</button></div
				>
			</section>

			<!-- Which contexts -->
			<section v-else class="flex flex-col gap-3">
				<label v-if="usable.length" class="flex items-center gap-2.5 px-3 text-xs text-zinc-500"><UiCheckbox v-model="all" :indeterminate="!all && picked.length > 0" :label="t('import.all')" />{{ t('import.all') }}</label>
				<p v-if="!source.contexts.length" class="rounded-xl border border-dashed border-zinc-200 px-4 py-8 text-center text-xs text-zinc-400">{{ t('import.noneFound') }}</p>
				<ul v-else class="max-h-[46vh] divide-y divide-zinc-100 overflow-y-auto rounded-lg border border-zinc-200">
					<li v-for="c in source.contexts" :key="c.key" class="flex items-center gap-2.5 px-3 py-2" :class="{ 'opacity-60': c.problem }">
						<UiCheckbox v-model="rows[c.key].chosen" :label="c.context" :disabled="!!c.problem" />
						<div class="min-w-0 flex-1">
							<input
								v-model="rows[c.key].name"
								maxlength="100"
								spellcheck="false"
								:aria-label="t('clusterDialog.name')"
								:disabled="!!c.problem"
								class="h-6 w-full rounded border border-transparent bg-transparent px-1 text-[13px] font-medium text-zinc-900 outline-none hover:border-zinc-200 focus:border-zinc-400"
							/>
							<p class="truncate px-1 font-mono text-[11px] text-zinc-500" :title="`${c.context} · ${c.server}`">{{
								c.scope || c.location ? [c.scope, c.location, authText(c)].filter(Boolean).join(' · ') : `${c.server || c.context} · ${authText(c)}`
							}}</p>
							<p v-if="c.problem" class="px-1 text-[11px] text-rose-600">{{ c.problem }}</p>
						</div>
						<span v-if="c.known" class="shrink-0 rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] text-zinc-600">{{ t('import.known') }}</span>
						<UiSelect v-if="!c.problem" v-model="rows[c.key].environment" variant="quiet" :options="environmentOptions" :label="t('explorer.environment')">
							<template #option="{ option }">
								<EnvironmentBadge v-if="option.value" :environment="option.value" />
								<span v-else class="truncate">{{ option.label }}</span>
							</template>
						</UiSelect>
					</li>
				</ul>
				<div v-if="source.cloud?.missingTool" class="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
					<p class="min-w-0 flex-1" data-selectable
						>{{ t('import.needsTool', { name: source.cloud.missingTool.name }) }} <code class="font-mono">{{ source.cloud.missingTool.install }}</code></p
					>
					<button type="button" class="grid size-6 shrink-0 place-items-center rounded-md hover:bg-amber-100" :title="t('common.copy')" @click="copyToClipboard(source.cloud.missingTool.install)"><Copy class="size-3.5" /></button>
				</div>
				<details v-if="source.cloud?.failures.length" class="text-xs text-zinc-500">
					<summary class="cursor-default hover:text-zinc-900">{{ t('import.failures', { n: source.cloud.failures.length }, source.cloud.failures.length) }}</summary>
					<ul class="mt-1.5 flex max-h-32 flex-col gap-1 overflow-y-auto" data-selectable>
						<li v-for="f in source.cloud.failures" :key="f" class="break-words">{{ f }}</li>
					</ul>
				</details>
				<div v-if="source.contexts.length" class="flex items-center gap-3 text-[13px]">
					<span class="text-zinc-500">{{ t('explorer.category') }}</span>
					<div class="w-64">
						<UiSelect v-model="categoryId" block :options="categoryOptions" :label="t('explorer.category')">
							<template #option="{ option }"
								><CategoryDot :color="categories.find(c => c.id === option.value)?.color" /><span class="truncate">{{ option.label }}</span></template
							>
						</UiSelect>
					</div>
				</div>
				<p class="text-xs text-zinc-500">{{ t('import.stored') }}</p>
			</section>
			<p v-if="error" class="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700" data-selectable>{{ error }}</p>
		</div>
		<template #footer>
			<button type="button" class="btn-secondary" @click="dialog?.close()">{{ t('common.cancel') }}</button>
			<button type="button" class="btn-primary" :disabled="!picked.length || busy" @click="submit">{{ picked.length ? t('import.submit', { n: picked.length }, picked.length) : t('import.short') }}</button>
		</template>
	</UiDialog>
</template>

<style scoped>
	@reference '../../style.css';

	.kind {
		@apply flex w-full items-center gap-3 rounded-lg border border-zinc-200 px-3 py-2.5 text-left transition-colors enabled:hover:border-zinc-300 enabled:hover:bg-zinc-50 disabled:opacity-60;
	}
	.kind-icon {
		@apply grid size-9 shrink-0 place-items-center rounded-lg bg-zinc-100 text-zinc-600;
	}
</style>
