<script setup lang="ts">
	import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Copy, Eye, EyeOff, Plus, Trash2, Undo2 } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import { DATA_KEY, type DataChange, type DataUsers } from '../../../shared/care';
	import { includes, RESTARTABLE, type KubeObject, type ObjectRef } from '../../../shared/k8s';
	import { dataSourceOf, isSourced } from '../../../shared/managers';
	import { useClusters } from '../../composables/useClusters';
	import UiCheckbox from '../ui/UiCheckbox.vue';
	import { loadAccess, may } from '../../composables/useAccess';
	import { copyToClipboard } from '../../composables/useClipboard';
	import { useConfirm } from '../../composables/useConfirm';
	import { isProtected } from '../../composables/useEnvironments';
	import { changes, openObject } from '../../composables/useResourceActions';
	import { showToast } from '../../composables/useToast';
	import { cleanError } from '../../errors';
	import { formatBytes } from '../../format';
	import { iconOf } from '../../resourceInfo';
	import { shortcut } from '../../keys';

	/** The keys of a ConfigMap or Secret as a form, and who reads them. */
	const props = defineProps<{ cluster: Cluster; target: ObjectRef; object: KubeObject; editable: boolean; visible: boolean }>();
	const emit = defineEmits<{ dirty: [on: boolean]; saved: [object: KubeObject, yaml: string] }>();
	const { t } = useI18n();
	const { confirm } = useConfirm();

	const secret = computed(() => props.target.type === 'secrets');
	/** An operator that fills the object itself would put its values back. */
	const source = computed(() => dataSourceOf(props.object.metadata));
	const writable = computed(() => props.editable && !props.object.immutable && (!source.value || !!source.value.keys));
	const mayChange = (key: string): boolean => writable.value && !isSourced(source.value, key);
	const { sessions } = useClusters();
	const sourceRef = computed<ObjectRef | null>(() => {
		const s = source.value;
		const type = s?.name && sessions.get(props.cluster.id)?.types.find(x => x.kind === s.kind && x.group === s.group);
		return type ? { type: type.key, ...(type.namespaced ? { namespace: props.target.namespace } : {}), name: s!.name! } : null;
	});

	// ---- values: base64 in a secret, plain in a ConfigMap ----
	function decode(value: string): { text: string | null; bytes: number } {
		try {
			const bytes = Uint8Array.from(atob(value), c => c.charCodeAt(0));
			try {
				return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes), bytes: bytes.length };
			} catch {
				return { text: null, bytes: bytes.length };
			}
		} catch {
			return { text: null, bytes: value.length };
		}
	}
	function encode(text: string): string {
		if (!secret.value) return text;
		let binary = '';
		for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
		return btoa(binary);
	}

	interface Edit {
		/** As it was in the cluster when the edit began. */
		before: string | null;
		/** Null: to be removed. */
		text: string | null;
	}
	interface Row {
		key: string;
		/** Null: binary. */
		text: string | null;
		bytes: number;
		state: 'changed' | 'removed' | null;
		/** Changed in the cluster while it was edited here. */
		outdated: boolean;
	}
	const stored = computed(() => new Map<string, string>([...Object.entries((props.object.data ?? {}) as Record<string, string>), ...Object.entries((props.object.binaryData ?? {}) as Record<string, string>)]));
	const isBinary = (key: string): boolean => !secret.value && key in (props.object.binaryData ?? {});
	const edits = ref<Map<string, Edit>>(new Map());
	const rows = computed<Row[]>(() =>
		[...new Set([...stored.value.keys(), ...edits.value.keys()])].sort().map(key => {
			const edit = edits.value.get(key);
			const raw = stored.value.get(key) ?? null;
			const now = raw === null ? { text: '', bytes: 0 } : secret.value || isBinary(key) ? decode(raw) : { text: raw, bytes: new Blob([raw]).size };
			return { key, text: edit?.text ?? (isBinary(key) ? null : now.text), bytes: now.bytes, state: edit ? (edit.text === null ? 'removed' : 'changed') : null, outdated: !!edit && raw !== edit.before };
		}),
	);
	function change(key: string, text: string | null): void {
		const before = edits.value.get(key)?.before ?? stored.value.get(key) ?? null;
		// Typed back to what it was: no change.
		if (text !== null && before !== null && encode(text) === before && !isBinary(key)) edits.value.delete(key);
		else edits.value.set(key, { before, text });
	}

	// ---- new keys: a key of their own only once it has a name ----
	const added = ref<{ id: number; key: string; text: string }[]>([]);
	let counter = 0;
	const list = ref<HTMLElement | null>(null);
	async function add(): Promise<void> {
		added.value.push({ id: ++counter, key: '', text: '' });
		await nextTick();
		[...(list.value?.querySelectorAll<HTMLInputElement>('[data-new-key]') ?? [])].at(-1)?.focus();
	}
	const problemOf = (entry: { id: number; key: string }): string | null => {
		if (!entry.key) return null;
		if (!DATA_KEY.test(entry.key) || entry.key === '.' || entry.key.startsWith('..')) return t('data.badKey');
		return stored.value.has(entry.key) || added.value.some(x => x.id !== entry.id && x.key === entry.key) ? t('data.sameKey') : null;
	};

	const pending = computed<DataChange[]>(() => [
		...[...edits.value].map(([key, e]) => ({ key, before: e.before, after: e.text === null ? null : encode(e.text) })),
		...added.value.filter(x => x.key).map(x => ({ key: x.key, before: null, after: encode(x.text) })),
	]);
	const dirty = computed(() => pending.value.length > 0 || added.value.some(x => x.text));
	const valid = computed(() => pending.value.length > 0 && added.value.every(x => x.key && !problemOf(x)));
	watch(dirty, on => emit('dirty', on));
	onBeforeUnmount(() => emit('dirty', false));
	function discard(): void {
		edits.value = new Map();
		added.value = [];
		error.value = null;
	}

	const revealed = ref<Set<string>>(new Set());
	function toggle(key: string): void {
		if (!revealed.value.delete(key)) revealed.value.add(key);
	}
	const open = (row: Row): boolean => !secret.value || revealed.value.has(row.key);
	const lines = (text: string): number => Math.min(16, Math.max(1, text.split('\n').length));

	// ---- who reads it ----
	const found = shallowRef<DataUsers | null>(null);
	async function loadUsers(): Promise<void> {
		found.value = await window.api.k8s.dataUsers(props.cluster.id, { ...props.target }).catch((err: unknown) => ({ users: [], failures: [cleanError(err)] }));
		for (const { ref } of found.value.users) void loadAccess(props.cluster.id, ref.type, ref.namespace);
	}
	watch(
		() => [props.visible, changes.value],
		([on]) => on && void loadUsers(),
		{ immediate: true },
	);
	const restartable = computed(() => (found.value?.users ?? []).filter(u => u.use === 'start' && u.ref.type !== 'pods' && includes(RESTARTABLE, u.ref.type) && may(props.cluster.id, u.ref, 'restart')).map(u => u.ref));
	const restart = ref<boolean>(false);

	// ---- saving ----
	const saving = ref<boolean>(false);
	const error = ref<string | null>(null);
	async function save(): Promise<void> {
		if (!valid.value || saving.value || !writable.value) return;
		const { name } = props.target;
		const change = pending.value.map(c => ({ ...c }));
		const again = restart.value ? restartable.value.map(r => ({ ...r })) : [];
		if (isProtected(props.cluster)) {
			const ok = await confirm({
				title: t('data.saveTitle', { name }),
				message: t('data.saveMessage'),
				detail: [[props.cluster.name, props.target.namespace, name].join(' / '), change.map(c => c.key).join(', '), ...(again.length ? ['', t('data.saveRestart'), ...again.map(r => r.name)] : [])].join('\n'),
				confirmLabel: t('common.save'),
				cancelLabel: t('common.cancel'),
			});
			if (!ok) return;
		}
		saving.value = true;
		error.value = null;
		try {
			const result = await window.api.k8s.saveData(props.cluster.id, { ...props.target }, change);
			emit('saved', result.object, result.yaml);
			discard();
			const results = await Promise.allSettled(again.map(r => window.api.k8s.action(props.cluster.id, r, { kind: 'restart' })));
			const failed = results.flatMap((r, i) => (r.status === 'rejected' ? [`${again[i].name}: ${cleanError(r.reason)}`] : []));
			if (failed.length) showToast(`${t('data.restartFailed', { name })} ${failed[0]}`, 'error', 9000);
			else showToast(again.length ? t('data.savedRestarted', { name, n: again.length }, again.length) : t('data.saved', { name }), 'success');
			changes.value++;
		} catch (err) {
			error.value = cleanError(err);
		} finally {
			saving.value = false;
		}
	}
	function onKey(event: KeyboardEvent): void {
		if (event.key.toLowerCase() !== 's' || !(event.metaKey || event.ctrlKey)) return;
		event.preventDefault();
		void save();
	}
</script>

<template>
	<div class="flex h-full min-h-0 flex-col text-xs" @keydown="onKey">
		<div class="min-h-0 flex-1 overflow-y-auto px-4 py-4">
			<p v-if="object.immutable" class="mb-3 text-zinc-500">{{ t('data.immutable') }}</p>
			<p v-if="source" class="mb-3 text-zinc-500" data-source>
				{{ source.keys ? t('data.sourcedKeys', { keys: source.keys.join(', '), by: source.label }) : t('data.sourced', { by: source.label }) }}
				<button v-if="sourceRef" type="button" class="font-medium text-zinc-700 underline decoration-zinc-300 underline-offset-2 hover:text-zinc-900" @click="openObject(cluster, sourceRef)">{{ source.name }}</button>
			</p>
			<p v-if="!rows.length && !added.length" class="mb-3 text-zinc-500">{{ t('data.empty') }}</p>
			<ul v-if="rows.length || added.length" ref="list" class="divide-y divide-zinc-100 rounded-lg border border-zinc-200">
				<li v-for="row in rows" :key="row.key" class="px-3 py-2" :data-key="row.key">
					<div class="flex h-7 items-center gap-2">
						<span class="min-w-0 truncate font-mono font-medium text-zinc-900" :class="{ 'text-zinc-400! line-through': row.state === 'removed' }" :title="row.key" data-selectable>{{ row.key }}</span>
						<span v-if="!row.state && row.text !== null" class="shrink-0 text-[11px] text-zinc-400 tabular-nums">{{ formatBytes(row.bytes) }}</span>
						<span v-if="row.outdated" class="shrink-0 text-amber-700">{{ t('data.outdated') }}</span>
						<span v-else-if="row.state" class="shrink-0 text-zinc-500">{{ t(`data.${row.state}`) }}</span>
						<span class="ml-auto" />
						<button v-if="secret && row.text !== null && row.state !== 'removed'" type="button" class="icon-button" :title="t(revealed.has(row.key) ? 'object.hide' : 'object.reveal')" @click="toggle(row.key)"
							><component :is="revealed.has(row.key) ? EyeOff : Eye" class="size-3.5"
						/></button>
						<button v-if="row.text !== null && row.state !== 'removed'" type="button" class="icon-button" :title="t('common.copy')" @click="copyToClipboard(row.text)"><Copy class="size-3.5" /></button>
						<button v-if="row.state" type="button" class="icon-button" :title="t('data.restore')" @click="edits.delete(row.key)"><Undo2 class="size-3.5" /></button>
						<button v-if="mayChange(row.key) && row.state !== 'removed'" type="button" class="icon-button" :title="t('data.remove')" @click="change(row.key, null)"><Trash2 class="size-3.5" /></button>
					</div>
					<template v-if="row.state !== 'removed'">
						<p v-if="row.text === null" class="pb-1 text-zinc-400">{{ t('data.binary', { size: formatBytes(row.bytes) }) }}</p>
						<button v-else-if="!open(row)" type="button" class="block w-full pb-1 text-left font-mono text-zinc-400" :aria-label="t('object.reveal')" @click="toggle(row.key)">••••••••</button>
						<textarea
							v-else
							:value="row.text"
							:rows="lines(row.text)"
							:readonly="!mayChange(row.key)"
							:aria-label="row.key"
							class="value"
							spellcheck="false"
							autocapitalize="off"
							autocomplete="off"
							@input="change(row.key, ($event.target as HTMLTextAreaElement).value)"
						/>
					</template>
				</li>
				<li v-for="entry in added" :key="entry.id" class="px-3 py-2">
					<div class="flex h-7 items-center gap-2">
						<input
							v-model.trim="entry.key"
							data-new-key
							type="text"
							class="h-7 min-w-0 flex-1 rounded-md border border-zinc-200 bg-white px-2 font-mono text-zinc-900 outline-none placeholder:font-sans placeholder:text-zinc-400 focus:border-zinc-400"
							:placeholder="t('data.key')"
							:aria-label="t('data.key')"
							spellcheck="false"
							autocapitalize="off"
						/>
						<button type="button" class="icon-button" :title="t('data.remove')" @click="added = added.filter(x => x.id !== entry.id)"><Trash2 class="size-3.5" /></button>
					</div>
					<p v-if="problemOf(entry)" class="mt-1 text-danger">{{ problemOf(entry) }}</p>
					<textarea v-model="entry.text" :rows="lines(entry.text)" class="value mt-1.5" :placeholder="t('data.value')" :aria-label="t('data.value')" spellcheck="false" autocapitalize="off" autocomplete="off" />
				</li>
			</ul>
			<button v-if="writable" type="button" class="mt-2 inline-flex h-7 items-center gap-1.5 rounded-md px-2 font-medium text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-900" @click="add"
				><Plus class="size-3.5" />{{ t('data.add') }}</button
			>

			<section v-if="found" class="mt-6">
				<h3 class="mb-2 font-medium text-zinc-900">{{ t('data.users') }}</h3>
				<p v-if="!found.users.length && !found.failures.length" class="text-zinc-500">{{ t('data.noUsers') }}</p>
				<ul>
					<li v-for="u in found.users" :key="`${u.ref.type}/${u.ref.name}`">
						<button type="button" class="flex h-8 w-full items-center gap-3 rounded px-1 text-left hover:bg-zinc-50" @click="openObject(cluster, u.ref)">
							<component :is="iconOf(u.ref.type)" class="size-3.5 shrink-0 text-zinc-400" />
							<span class="min-w-0 flex-1 truncate font-medium text-zinc-800" :title="`${u.kind} ${u.ref.name}`">{{ u.ref.name }}</span>
							<span class="min-w-0 truncate text-zinc-500">{{ t(`data.use.${u.use}`) }}</span>
						</button>
					</li>
				</ul>
				<p v-if="found.failures.length" class="mt-1 break-words text-zinc-500" data-selectable>{{ t('data.usersFailed') }} {{ found.failures.join(', ') }}</p>
			</section>
		</div>
		<p v-if="error" class="max-h-32 shrink-0 overflow-y-auto border-t border-zinc-200 bg-danger-soft px-4 py-2 font-mono whitespace-pre-wrap text-danger" data-selectable>{{ error }}</p>
		<div v-if="dirty && writable" class="flex min-h-11 shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-zinc-200 px-3 py-1.5">
			<span class="text-zinc-500">{{ t('data.unsaved', { n: pending.length }, pending.length) }}</span>
			<label v-if="restartable.length" class="flex cursor-pointer items-center gap-2 text-zinc-700" :title="restartable.map(r => r.name).join('\n')" @click.self="restart = !restart">
				<UiCheckbox v-model="restart" :label="t('data.restart', { n: restartable.length }, restartable.length)" /><span @click="restart = !restart">{{ t('data.restart', { n: restartable.length }, restartable.length) }}</span>
			</label>
			<span class="ml-auto flex gap-2">
				<button type="button" class="btn-secondary h-7! rounded-md! px-2.5! text-xs" @click="discard">{{ t('object.discard') }}</button>
				<button type="button" class="btn-primary h-7! rounded-md! px-2.5! text-xs" :disabled="saving || !valid" :title="shortcut('Mod-s')" @click="save">{{ t('common.save') }}</button>
			</span>
		</div>
	</div>
</template>

<style scoped>
	@reference '../../style.css';

	.icon-button {
		@apply grid size-6 shrink-0 place-items-center rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900;
	}
	.value {
		@apply mb-1 block w-full resize-y rounded-md border border-zinc-200 bg-white px-2 py-1.5 font-mono text-[11px] leading-relaxed break-all text-zinc-800 outline-none placeholder:font-sans placeholder:text-zinc-400 read-only:bg-zinc-50 focus:border-zinc-400;
	}
</style>
