<script setup lang="ts">
	import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { ArrowRight, Minus, Plus } from 'lucide-vue-next';
	import type { Cluster } from '../../../shared/ipc';
	import { ROOM_MAX, type RoomReport } from '../../../shared/capacity';
	import { REPLICAS_BEFORE, type ObjectRef } from '../../../shared/k8s';
	import UiDialog from '../ui/UiDialog.vue';
	import { runAction, runScale } from '../../composables/useResourceActions';
	import { useNoRoom } from '../../composables/useNoRoom';
	import { cleanError } from '../../errors';

	/** One workload, or several to the same number or back to what each of them had. */
	const props = defineProps<{ cluster: Cluster; targets: ObjectRef[] }>();
	const emit = defineEmits<{ close: [] }>();
	const { t } = useI18n();
	const dialog = ref<InstanceType<typeof UiDialog> | null>(null);
	interface Entry {
		target: ObjectRef;
		current: number;
		/** What it had before it was scaled to 0 here. */
		before: number | null;
		autoscaled: boolean;
	}
	const entries = shallowRef<Entry[] | null>(null);
	const replicas = ref<number>(0);
	const back = ref<boolean>(false);
	const error = ref<string | null>(null);
	const busy = ref<boolean>(false);
	const single = computed(() => props.targets.length === 1);

	onMounted(async () => {
		try {
			const autoscalers = await window.api.k8s.list(props.cluster.id, { type: 'horizontalpodautoscalers.autoscaling' }).catch(() => null);
			const reference = autoscalers?.columns.findIndex(c => c.name === 'Reference') ?? -1;
			const scaled = new Set(autoscalers?.rows.map(row => `${row.namespace}/${row.cells[reference]}`));
			const found = await Promise.all(
				props.targets.map(async (target): Promise<Entry> => {
					const { object } = await window.api.k8s.get(props.cluster.id, { ...target });
					const before = Number(object.metadata.annotations?.[REPLICAS_BEFORE]);
					return { target, current: object.spec?.replicas ?? 1, before: before > 0 && !object.spec?.replicas ? before : null, autoscaled: scaled.has(`${target.namespace}/${object.kind}/${target.name}`) };
				}),
			);
			entries.value = found;
			back.value = found.every(e => e.before !== null);
			replicas.value = single.value || found.every(e => e.current === found[0].current) ? found[0].current : 0;
		} catch (err) {
			error.value = cleanError(err);
		}
	});
	const canGoBack = computed(() => entries.value?.some(e => e.before !== null) ?? false);
	const next = (e: Entry): number => (back.value ? (e.before ?? e.current) : replicas.value);
	const changing = computed(() => entries.value?.filter(e => next(e) !== e.current) ?? []);
	const valid = computed(() => changing.value.length > 0 && (back.value || (Number.isInteger(replicas.value) && replicas.value >= 0 && replicas.value <= 10_000)));
	/** An autoscaler keeps its hands off at 0 only. */
	const overruled = computed(() => changing.value.filter(e => e.autoscaled && next(e) > 0).length);

	// ---- room on the nodes ----
	const reasonOf = useNoRoom();
	const room = shallowRef<RoomReport | null>(null);
	const asks = computed(() => (valid.value ? changing.value.filter(e => next(e) > e.current).map(e => ({ ref: { ...e.target }, more: next(e) - e.current })) : []));
	let turn = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;
	watch(asks, list => {
		const mine = ++turn;
		clearTimeout(timer);
		room.value = null;
		if (!list.length) return;
		timer = setTimeout(async () => {
			// Only a hint: without the right to read nodes there is none.
			const found = await window.api.k8s.room(props.cluster.id, list).catch(() => null);
			if (mine === turn) room.value = found;
		}, 250);
	});
	onBeforeUnmount(() => {
		turn++;
		clearTimeout(timer);
	});
	/** More than is looked through at once counts as fitting when all looked at did. */
	const short = computed(() => (room.value?.answers ?? []).flatMap((a, i) => (a.fits < Math.min(asks.value[i]?.more ?? 0, ROOM_MAX) ? [{ ...a, more: asks.value[i].more }] : [])));
	const hint = computed(() => {
		if (!entries.value) return t('common.loading');
		if (!back.value && replicas.value === 0 && changing.value.length) return t('scale.zero');
		return single.value ? t('scale.current', { n: entries.value[0].current }) : '';
	});

	async function submit(): Promise<void> {
		if (!valid.value || busy.value) return;
		busy.value = true;
		const to = back.value ? 'before' : replicas.value;
		const targets = changing.value.map(e => e.target);
		const ok = single.value ? await runAction(props.cluster, targets[0], { kind: 'scale', replicas: to }) : await runScale(props.cluster, targets, to);
		if (ok) dialog.value?.close();
		busy.value = false;
	}
</script>

<template>
	<UiDialog ref="dialog" :title="single ? t('scale.title', { name: targets[0].name }) : t('scale.titleMany', { n: targets.length })" :close-label="t('common.close')" :width="single ? 'max-w-sm' : 'max-w-lg'" @close="emit('close')">
		<form id="scale-form" @submit.prevent="submit">
			<div v-if="canGoBack" class="mb-4 flex flex-col gap-2" role="radiogroup" :aria-label="t('scale.replicas')">
				<label class="flex items-center gap-2"
					><input v-model="back" type="radio" :value="true" class="accent-zinc-900" />{{ t('scale.before') }}<span v-if="single" class="text-zinc-500 tabular-nums">{{ entries?.[0].before }}</span></label
				>
				<label class="flex items-center gap-2"><input v-model="back" type="radio" :value="false" class="accent-zinc-900" />{{ t('scale.fixed') }}</label>
			</div>
			<template v-if="!back">
				<span class="field-label">{{ t('scale.replicas') }}</span>
				<div class="flex items-center gap-2">
					<button type="button" class="btn-secondary px-2.5!" :aria-label="t('scale.less')" :disabled="replicas <= 0 || !entries" @click="replicas--"><Minus class="size-3.5" /></button>
					<input v-model.number="replicas" type="number" min="0" max="10000" class="field-input text-center tabular-nums" :aria-label="t('scale.replicas')" :disabled="!entries" autofocus />
					<button type="button" class="btn-secondary px-2.5!" :aria-label="t('scale.more')" :disabled="!entries" @click="replicas++"><Plus class="size-3.5" /></button>
				</div>
			</template>
			<p v-if="error" class="field-error">{{ error }}</p>
			<p v-else-if="hint" class="mt-2 text-xs text-zinc-500">{{ hint }}</p>
			<p v-if="overruled" class="mt-2 text-xs text-amber-700">{{ t('scale.autoscaled', { n: overruled }, overruled) }}</p>
			<div v-if="short.length" class="mt-2 text-xs text-amber-700" data-short>
				<p v-for="a in short" :key="`${a.ref.namespace}/${a.ref.name}`" class="break-words"
					>{{ single ? '' : `${a.ref.name}: ` }}{{ a.fits ? t('capacity.fitsPart', { n: a.fits, of: a.more }) : t('capacity.fitsNone') }} {{ a.reason ? reasonOf(a.reason) : '' }}</p
				>
				<p v-if="room?.grows" class="mt-0.5 text-zinc-500">{{ t('capacity.grows') }}</p>
			</div>
			<p v-else-if="room" class="mt-2 text-xs text-zinc-500" data-room-hint>{{ single && room.answers[0].room! < ROOM_MAX ? t('capacity.roomFor', { n: room.answers[0].room }, room.answers[0].room!) : t('capacity.enough') }}</p>
			<ul v-if="!single && entries" class="mt-4 max-h-64 divide-y divide-zinc-100 overflow-y-auto border-y border-zinc-200 text-xs">
				<li v-for="e in entries" :key="`${e.target.namespace}/${e.target.name}`" class="flex h-8 items-center gap-2 px-1" :class="{ 'opacity-50': next(e) === e.current }">
					<span class="min-w-0 truncate text-zinc-900" :title="`${e.target.namespace} / ${e.target.name}`"
						><span class="text-zinc-400">{{ e.target.namespace }} / </span>{{ e.target.name }}</span
					>
					<span class="ml-auto flex shrink-0 items-center gap-1.5 text-zinc-500 tabular-nums"
						>{{ e.current
						}}<template v-if="next(e) !== e.current"
							><ArrowRight class="size-3" /><span class="text-zinc-900">{{ next(e) }}</span></template
						></span
					>
				</li>
			</ul>
		</form>
		<template #footer>
			<button type="button" class="btn-secondary" @click="dialog?.close()">{{ t('common.cancel') }}</button>
			<button type="submit" form="scale-form" class="btn-primary" :disabled="!valid || busy">{{ t('actions.scaleNow') }}</button>
		</template>
	</UiDialog>
</template>
