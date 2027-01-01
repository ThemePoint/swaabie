<script setup lang="ts">
	import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { ArrowLeft, CornerDownRight, Download, File, FileQuestion, Folder, FolderDown, Loader2, RefreshCw, Upload } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import {
		baseOf,
		joinPath,
		parentOf,
		PREVIEW_BYTES,
		shownName,
		type FileEntry,
		type FileFailure,
		type FileFailureReason,
		type FileList,
		type FilePlace,
		type FileProgress,
		type FileText,
		type PickedFiles,
		type VolumePlace,
	} from '../../../shared/files';
	import type { KubeObject, ObjectRef } from '../../../shared/k8s';
	import UiSelect from '../ui/UiSelect.vue';
	import { may } from '../../composables/useAccess';
	import { useClusters } from '../../composables/useClusters';
	import { useConfirm } from '../../composables/useConfirm';
	import { isProtected } from '../../composables/useEnvironments';
	import { now } from '../../composables/useNow';
	import { showToast } from '../../composables/useToast';
	import { cleanError } from '../../errors';
	import { formatAge, formatBytes, formatCount, formatDateTime } from '../../format';

	/** The files of a container: look around, read, fetch and bring. */
	const props = defineProps<{ cluster: Cluster; target: ObjectRef; object?: KubeObject; container?: string; /** A volume, and nothing of the container around it. */ mount?: VolumePlace }>();
	const emit = defineEmits<{ failed: [reason: FileFailureReason] }>();
	const { t } = useI18n();
	const { statusOf } = useClusters();
	const { confirm } = useConfirm();
	const connected = computed(() => statusOf(props.cluster.id) === 'connected');
	const allowed = computed(() => may(props.cluster.id, { type: 'pods', namespace: props.target.namespace }, 'shell'));

	const containers = computed(() => {
		const spec = props.object?.spec ?? {};
		const names: string[] = [...(spec.containers ?? []), ...(spec.initContainers ?? []), ...(spec.ephemeralContainers ?? [])].map((c: { name: string }) => c.name);
		return names.map(value => ({ value, label: value }));
	});
	const container = ref<string>(props.mount?.container ?? props.container ?? containers.value[0]?.value ?? '');
	watch(
		() => props.container,
		name => name && (container.value = name),
	);
	const place = (): FilePlace => ({ namespace: props.target.namespace ?? '', pod: props.mount?.pod ?? props.target.name, container: container.value });

	// ---- where we are ----
	const root = props.mount?.root ?? '/';
	const path = ref<string>(root);
	const listing = shallowRef<Extract<FileList, { ok: true }> | null>(null);
	/** An open file, in place of the list. */
	const file = ref<string | null>(null);
	const content = shallowRef<Extract<FileText, { ok: true }> | null>(null);
	const failure = ref<string | null>(null);
	const reason = ref<FileFailureReason | null>(null);
	const loading = ref<boolean>(false);
	let request = 0;
	function fail(f: FileFailure): void {
		failure.value = words(f);
		reason.value = f.reason;
		emit('failed', f.reason);
	}
	const words = (f: FileFailure): string => t(`files.failure.${f.reason}`, { message: f.message });

	async function open(next: string): Promise<void> {
		const own = ++request;
		loading.value = true;
		failure.value = reason.value = null;
		try {
			const found = await window.api.files.list(props.cluster.id, place(), next);
			if (own !== request) return;
			// A link may lead to a file as well; only asking shows it.
			if (!found.ok && found.reason === 'notDirectory') return await show(next);
			path.value = next;
			file.value = null;
			listing.value = found.ok ? found : null;
			if (!found.ok) fail(found);
		} catch (err) {
			if (own === request) failure.value = cleanError(err);
		} finally {
			if (own === request) loading.value = false;
		}
	}
	async function show(next: string): Promise<void> {
		const own = ++request;
		loading.value = true;
		failure.value = reason.value = null;
		file.value = next;
		path.value = parentOf(next);
		content.value = null;
		try {
			const found = await window.api.files.read(props.cluster.id, place(), next);
			if (own !== request) return;
			if (found.ok) content.value = found;
			else fail(found);
		} catch (err) {
			if (own === request) failure.value = cleanError(err);
		} finally {
			if (own === request) loading.value = false;
		}
	}
	const refresh = (): Promise<void> => (file.value ? show(file.value) : open(path.value));
	function enter(entry: FileEntry): void {
		const next = joinPath(path.value, entry.name);
		if (entry.kind === 'file') void show(next);
		else if (entry.kind !== 'other') void open(next);
	}
	watch([container, () => connected.value && allowed.value], ([, on], [before]) => on && void open(before === container.value ? path.value : root));
	onMounted(() => connected.value && allowed.value && void open(root));

	const crumbs = computed(() => {
		const base = root === '/' ? '' : root;
		const parts = (file.value ?? path.value).slice(base.length).split('/').filter(Boolean);
		return parts.map((name, i) => ({ name: shownName(name), path: `${base}/${parts.slice(0, i + 1).join('/')}` }));
	});
	const rows = computed(() => {
		const rank = (e: FileEntry): number => (e.kind === 'dir' ? 0 : 1);
		return [...(listing.value?.entries ?? [])].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { numeric: true }));
	});
	/** More rows than that only slow the window down. */
	const MAX_ROWS = 2000;
	const ICONS = { dir: Folder, file: File, link: CornerDownRight, other: FileQuestion };

	// ---- transfers, one at a time ----
	const transfer = ref<{ id: string; text: string; done: number; total: number | null } | null>(null);
	const stopListening = window.api.files.onProgress((p: FileProgress) => {
		if (transfer.value?.id === p.id) Object.assign(transfer.value, { done: p.done, total: p.total });
	});
	onBeforeUnmount(() => {
		stopListening();
		if (transfer.value) void window.api.files.cancel(transfer.value.id);
	});
	const begin = (text: string): string => {
		const id = crypto.randomUUID();
		transfer.value = { id, text, done: 0, total: null };
		return id;
	};
	const cancel = (): void => void (transfer.value && window.api.files.cancel(transfer.value.id));
	const complain = (f: FileFailure): void => (f.reason === 'cancelled' ? showToast(words(f)) : showToast(words(f), 'error', 8000));

	async function download(source: string, folder: boolean, size: number | null): Promise<void> {
		if (transfer.value) return;
		const name = (source === root ? '' : shownName(baseOf(source))) || props.target.name;
		try {
			const result = await window.api.files.download(props.cluster.id, begin(t('files.downloading', { name })), place(), source, folder, size);
			if (!result.ok) return complain(result);
			if (!result.path) return;
			if (!folder) return showToast(t('files.downloaded', { name }));
			const notes = [result.skipped ? t('files.skipped', { n: formatCount(result.skipped) }, result.skipped) : '', result.note ? t('files.incomplete', { message: shownName(result.note) }) : ''].filter(Boolean);
			showToast([t('files.unpacked', { n: formatCount(result.files) }, result.files), ...notes].join('. '), 'success', notes.length ? 9000 : undefined);
		} catch (err) {
			showToast(cleanError(err), 'error', 8000);
		} finally {
			transfer.value = null;
		}
	}

	const fixed = computed(() => props.cluster.readOnly || !!props.mount?.readOnly);
	const canUpload = computed(() => !fixed.value && connected.value && allowed.value && !!listing.value && !file.value && !transfer.value);
	async function upload(picked: PickedFiles): Promise<void> {
		const n = picked.files.length;
		if (picked.folders) showToast(t('files.folders'), 'error', 6000);
		if (!n || !canUpload.value) return;
		// Where it was dropped, even if the list moves on meanwhile.
		const [dir, into] = [path.value, place()];
		const where = [props.cluster.name, props.target.namespace, props.target.name, ...(props.mount ? [into.pod] : []), into.container].join(' / ');
		if (isProtected(props.cluster)) {
			const names = picked.files.slice(0, 8).map(f => shownName(f.name));
			const ok = await confirm({
				title: t('files.uploadTitle', { n }, n),
				message: t(props.mount ? 'volumeFiles.uploadMessage' : 'files.uploadMessage'),
				detail: [where, shownName(dir), '', ...names, ...(n > names.length ? ['…'] : [])].join('\n'),
				confirmLabel: t('files.upload'),
				cancelLabel: t('common.cancel'),
			});
			if (!ok) return;
		}
		const text = t('files.uploading', { name: n === 1 ? shownName(picked.files[0].name) : t('files.several', { n }, n) });
		try {
			let result = await window.api.files.upload(props.cluster.id, begin(text), into, dir, picked.token, false);
			if (!result.ok && result.reason === 'exists') {
				transfer.value = null;
				const names = 'names' in result ? result.names : [];
				const ok = await confirm({
					title: t('files.replaceTitle'),
					message: t('files.replaceMessage', { path: shownName(dir) }),
					detail: [...names.slice(0, 8).map(shownName), ...(names.length > 8 ? ['…'] : [])].join('\n'),
					confirmLabel: t('files.replace'),
					cancelLabel: t('common.cancel'),
					destructive: true,
				});
				if (!ok) return;
				result = await window.api.files.upload(props.cluster.id, begin(text), into, dir, picked.token, true);
			}
			if (result.ok) showToast(t('files.uploaded', { n }, n), 'success');
			else if (result.reason !== 'exists') complain(result);
		} catch (err) {
			showToast(cleanError(err), 'error', 8000);
		} finally {
			transfer.value = null;
			if (!file.value && path.value === dir) void open(dir);
		}
	}
	async function pick(): Promise<void> {
		await upload(await window.api.files.pick());
	}

	// ---- dropped from outside ----
	const over = ref<boolean>(false);
	let depth = 0;
	const carriesFiles = (event: DragEvent): boolean => !!event.dataTransfer?.types.includes('Files');
	function onEnter(event: DragEvent): void {
		if (!carriesFiles(event)) return;
		depth++;
		over.value = canUpload.value;
	}
	function onLeave(event: DragEvent): void {
		if (carriesFiles(event) && --depth <= 0) onEnd();
	}
	function onEnd(): void {
		depth = 0;
		over.value = false;
	}
	async function onDrop(event: DragEvent): Promise<void> {
		onEnd();
		const dropped = [...(event.dataTransfer?.files ?? [])];
		if (!dropped.length || !canUpload.value) return;
		try {
			await upload(await window.api.files.drop(dropped));
		} catch (err) {
			showToast(cleanError(err), 'error', 8000);
		}
	}
</script>

<template>
	<div class="relative flex h-full min-h-0 flex-col text-xs" data-files @dragenter.prevent="onEnter" @dragover.prevent @dragleave="onLeave" @drop.prevent="onDrop">
		<p v-if="!allowed" class="px-4 py-6 text-center text-zinc-500">{{ t('files.failure.forbidden') }}</p>
		<template v-else>
			<div class="flex min-h-10 shrink-0 items-center gap-1 border-b border-zinc-200 py-1 pr-2 pl-3">
				<UiSelect v-if="containers.length > 1" v-model="container" variant="quiet" :options="containers" :label="t('files.container')" />
				<button v-if="file" type="button" class="icon-button" :title="t('files.back')" @click="open(path)"><ArrowLeft class="size-3.5" /></button>
				<nav class="flex min-w-0 flex-1 flex-wrap items-center font-mono text-[11px] text-zinc-500">
					<button type="button" class="crumb" :title="t('files.root')" @click="open(root)">/</button>
					<template v-for="(c, i) in crumbs" :key="c.path">
						<span v-if="i" class="text-zinc-300">/</span>
						<button
							type="button"
							class="crumb max-w-48 truncate"
							:class="{ 'text-zinc-900': i === crumbs.length - 1 }"
							:title="c.name"
							:aria-current="i === crumbs.length - 1 ? 'page' : undefined"
							@click="file === c.path ? show(c.path) : open(c.path)"
							>{{ c.name }}</button
						>
					</template>
				</nav>
				<button
					v-if="file"
					type="button"
					class="icon-button"
					:title="t('files.downloadFile')"
					:disabled="!connected || !!transfer"
					@click="download(file, false, listing?.entries.find(e => joinPath(path, e.name) === file && e.kind === 'file')?.size ?? null)"
					><Download class="size-3.5"
				/></button>
				<button v-else type="button" class="icon-button" :title="t('files.downloadFolder')" :disabled="!connected || !listing || !!transfer" @click="download(path, true, null)"><FolderDown class="size-3.5" /></button>
				<button v-if="!fixed && !file" type="button" class="icon-button" :title="t('files.upload')" :disabled="!canUpload" @click="pick"><Upload class="size-3.5" /></button>
				<button type="button" class="icon-button" :title="t('common.refresh')" :disabled="!connected || loading" @click="refresh"><RefreshCw class="size-3.5" :class="{ 'animate-spin': loading }" /></button>
			</div>

			<div class="min-h-0 flex-1 overflow-auto">
				<div v-if="failure" class="px-4 py-6 text-center text-zinc-600">
					<p data-selectable>{{ failure }}</p>
					<slot name="failure" :reason="reason" />
				</div>
				<template v-else-if="file">
					<p v-if="!content" class="px-4 py-4 text-zinc-400">{{ t('common.loading') }}</p>
					<p v-else-if="content.text === null" class="px-4 py-6 text-center text-zinc-500">{{ t('files.binary') }}</p>
					<p v-else-if="!content.text" class="px-4 py-6 text-center text-zinc-500">{{ t('files.emptyFile') }}</p>
					<template v-else>
						<p v-if="content.truncated" class="border-b border-zinc-200 px-4 py-2 text-zinc-500">{{ t('files.cut', { size: formatBytes(PREVIEW_BYTES) }) }}</p>
						<pre class="px-4 py-3 font-mono text-[11px] leading-relaxed break-all whitespace-pre-wrap text-zinc-800" data-selectable>{{ content.text }}</pre>
					</template>
				</template>
				<p v-else-if="!listing" class="px-4 py-4 text-zinc-400">{{ loading ? t('files.loading') : '' }}</p>
				<p v-else-if="!rows.length" class="px-4 py-6 text-center text-zinc-500">{{ t('files.empty') }}</p>
				<template v-else>
					<p v-if="listing.truncated || rows.length > MAX_ROWS" class="border-b border-zinc-200 px-4 py-2 text-zinc-500">{{ t('files.truncated', { n: formatCount(Math.min(rows.length, MAX_ROWS)) }) }}</p>
					<table class="w-full table-fixed">
						<thead>
							<tr class="h-8 text-left text-zinc-500">
								<th class="pl-4 font-normal">{{ t('files.name') }}</th>
								<th class="w-20 pr-3 text-right font-normal">{{ t('files.size') }}</th>
								<th class="w-24 font-normal">{{ t('files.mode') }}</th>
								<th class="w-16 font-normal">{{ t('files.changed') }}</th>
								<th class="w-9" />
							</tr>
						</thead>
						<tbody>
							<tr v-for="e in rows.slice(0, MAX_ROWS)" :key="e.name" class="group h-8 border-t border-zinc-900/[0.06] hover:bg-zinc-50">
								<td class="pl-4">
									<button
										type="button"
										class="flex h-8 w-full min-w-0 items-center gap-2 text-left text-zinc-900 outline-none focus-visible:underline disabled:text-zinc-500"
										:disabled="e.kind === 'other' || !connected"
										:title="shownName(e.name)"
										@click="enter(e)"
									>
										<component :is="ICONS[e.kind]" class="size-3.5 shrink-0 text-zinc-400" />
										<span class="truncate">{{ shownName(e.name) }}</span>
									</button>
								</td>
								<td class="pr-3 text-right text-zinc-500 tabular-nums">{{ e.kind === 'file' ? formatBytes(e.size) : e.kind === 'link' ? t('files.link') : '' }}</td>
								<td class="font-mono text-[11px] text-zinc-500">{{ e.mode }}</td>
								<td class="text-zinc-500 tabular-nums" :title="e.changedAt ? formatDateTime(e.changedAt) : ''">{{ formatAge(e.changedAt, now) }}</td>
								<td>
									<button
										v-if="e.kind !== 'other'"
										type="button"
										class="icon-button opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
										:title="t('files.download', { name: shownName(e.name) })"
										:disabled="!connected || !!transfer"
										@click="download(joinPath(path, e.name), e.kind === 'dir', e.kind === 'file' ? e.size : null)"
										><Download class="size-3.5"
									/></button>
								</td>
							</tr>
						</tbody>
					</table>
				</template>
			</div>

			<div v-if="transfer" class="flex h-11 shrink-0 items-center gap-3 border-t border-zinc-200 px-4" role="status">
				<Loader2 class="size-3.5 shrink-0 animate-spin text-zinc-400" />
				<span class="min-w-0 flex-1 truncate text-zinc-700">{{ transfer.text }}</span>
				<span class="shrink-0 text-zinc-500 tabular-nums">{{ formatBytes(transfer.done) }}{{ transfer.total ? ` / ${formatBytes(transfer.total)}` : '' }}</span>
				<button type="button" class="btn-secondary h-7! rounded-md! px-2.5! text-xs" @click="cancel">{{ t('common.cancel') }}</button>
			</div>
			<div v-if="over" class="pointer-events-none absolute inset-2 grid place-items-center rounded-lg border border-dashed border-zinc-400 bg-white/90 text-zinc-900">{{ t('files.dropHere', { path: shownName(path) }) }}</div>
		</template>
	</div>
</template>

<style scoped>
	@reference '../../style.css';

	.icon-button {
		@apply grid size-7 shrink-0 place-items-center rounded-md text-zinc-500 outline-none hover:bg-zinc-100 hover:text-zinc-900 focus-visible:ring-2 focus-visible:ring-zinc-400 disabled:opacity-40 disabled:hover:bg-transparent;
	}
	.crumb {
		@apply rounded px-1 py-0.5 outline-none hover:bg-zinc-100 hover:text-zinc-900 focus-visible:ring-2 focus-visible:ring-zinc-400;
	}
</style>
