<script setup lang="ts">
	import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Maximize, Minus, Plus, Shield, ShieldBan } from 'lucide-vue-next';
	import type { GraphEdge, GraphNode, GraphRow } from '../../../shared/insights';
	import type { ObjectRef } from '../../../shared/k8s';
	import type { NetworkMarks } from '../../../shared/netpol';
	import { iconOf, TONE_DOT, TONE_TEXT } from '../../resourceInfo';
	import { CARD_WIDTH, cardsOf, layout, pathOf, ROWS_SHOWN, shownRows, type Box, type Direction } from './layout';

	/** Cards and lines on a surface that can be moved and zoomed. */
	const props = defineProps<{
		nodes: GraphNode[];
		edges: GraphEdge[];
		direction: Direction;
		/** What NetworkPolicies restrict, when it should show. */
		marks?: NetworkMarks | null;
		/** The object whose panel is open, or that the picture is about. */
		selected?: ObjectRef | null;
	}>();
	const emit = defineEmits<{ select: [ref: ObjectRef]; open: [ref: ObjectRef]; menu: [event: MouseEvent, ref: ObjectRef] }>();
	const { t } = useI18n();

	const unfolded = ref<Set<string>>(new Set());
	function toggle(id: string): void {
		if (!unfolded.value.delete(id)) unfolded.value.add(id);
	}
	const picture = computed(() => cardsOf(props.nodes, props.edges, unfolded.value));
	const plan = computed(() => layout(picture.value.cards, picture.value.edges, props.direction, unfolded.value));
	const boxOf = (id: string): Box => plan.value.boxes.get(id) ?? { x: 0, y: 0, width: 0, height: 0 };

	const same = (a: ObjectRef | null | undefined, b: ObjectRef | null | undefined): boolean => !!a && !!b && a.type === b.type && a.name === b.name && a.namespace === b.namespace;
	const isSelected = (n: GraphNode): boolean => same(n.ref, props.selected);

	// ---- the way through the hovered card stands out ----
	const hovered = ref<string | null>(null);
	const path = computed(() => (hovered.value && plan.value.boxes.has(hovered.value) ? pathOf(hovered.value, picture.value.edges) : null));
	const dimmed = (id: string): boolean => !!path.value && !path.value.has(id);

	// ---- network rules ----
	/** Why a card is restricted; null when it is not. */
	function restriction(n: GraphNode): string | null {
		const mark = n.ref && props.marks?.restricted[`${n.ref.type}/${n.ref.namespace ?? ''}/${n.ref.name}`];
		return mark ? t(`netpol.map.${mark.ingress && mark.egress ? 'both' : mark.ingress ? 'ingress' : 'egress'}`, { list: mark.policies.join(', ') }) : null;
	}
	const closed = computed(() => {
		const found = new Map<string, string>();
		for (const b of props.marks?.blocked ?? []) {
			const key = `${b.from}>${b.to}`;
			found.set(key, [found.get(key), t('netpol.map.blocked', { port: b.port, list: b.policies.join(', ') })].filter(Boolean).join('\n'));
		}
		return found;
	});

	const lines = computed(() =>
		picture.value.edges
			.filter(e => plan.value.boxes.has(e.from) && plan.value.boxes.has(e.to))
			.map(e => {
				const blocked = closed.value.get(`${e.from}>${e.to}`);
				const [a, b] = [boxOf(e.from), boxOf(e.to)];
				if (props.direction === 'down') {
					const [x1, y1, x2, y2] = [a.x + a.width / 2, a.y + a.height, b.x + b.width / 2, b.y];
					const bend = Math.max(16, (y2 - y1) / 2);
					return { ...e, id: `${e.from}>${e.to}`, blocked, x: (x1 + x2) / 2, y: (y1 + y2) / 2, d: `M${x1},${y1} C${x1},${y1 + bend} ${x2},${y2 - bend} ${x2},${y2}` };
				}
				const [x1, y1, x2, y2] = [a.x + a.width, a.y + a.height / 2, b.x, b.y + b.height / 2];
				const bend = Math.max(20, (x2 - x1) / 2);
				return { ...e, id: `${e.from}>${e.to}`, blocked, x: (x1 + x2) / 2, y: (y1 + y2) / 2, d: `M${x1},${y1} C${x1 + bend},${y1} ${x2 - bend},${y2} ${x2},${y2}` };
			}),
	);

	const rootRef = (name: string): ObjectRef => ({ type: 'namespaces', name });
	/** From the namespace down a common trunk, then across to each card. */
	const branches = computed(() =>
		plan.value.roots.flatMap(r => {
			const [x, y] = [r.box.x + r.box.width, r.box.y + r.box.height / 2];
			const trunk = x + 24;
			return r.targets.map(id => {
				const b = boxOf(id);
				const end = b.y + b.height / 2;
				const bend = Math.min(8, Math.abs(end - y) / 2);
				const way = Math.sign(end - y);
				return { id: `${r.namespace}>${id}`, to: id, d: `M${x},${y} H${trunk - bend} Q${trunk},${y} ${trunk},${y + bend * way} V${end - bend * way} Q${trunk},${end} ${trunk + bend},${end} H${b.x}` };
			});
		}),
	);

	// ---- moving and zooming ----
	const surface = ref<HTMLElement | null>(null);
	const view = ref<{ x: number; y: number; scale: number }>({ x: 0, y: 0, scale: 1 });
	const MARGIN = 20;
	const [MIN, MAX] = [0.25, 1.5];
	/** Moved by hand: then new data does not move it again. */
	let touched = false;
	function fit(whole: boolean): void {
		const el = surface.value;
		if (!el?.clientWidth || !plan.value.width) return;
		const [w, h] = [el.clientWidth - MARGIN * 2, el.clientHeight - MARGIN * 2];
		const wide = Math.min(1, w / plan.value.width);
		// At first the width decides, as far as it stays readable; the rest is a matter of scrolling.
		const scale = Math.max(MIN, whole ? Math.min(wide, h / plan.value.height) : Math.max(0.7, wide));
		const centered = Math.max(MARGIN, (el.clientWidth - plan.value.width * scale) / 2);
		view.value = { scale, x: props.direction === 'down' ? centered : MARGIN, y: MARGIN };
	}
	function showAll(): void {
		touched = true;
		fit(true);
	}
	function zoom(factor: number, x?: number, y?: number): void {
		const el = surface.value;
		if (!el) return;
		touched = true;
		const [px, py] = [x ?? el.clientWidth / 2, y ?? el.clientHeight / 2];
		const { scale } = view.value;
		const next = Math.min(MAX, Math.max(MIN, scale * factor));
		view.value = { scale: next, x: px - ((px - view.value.x) / scale) * next, y: py - ((py - view.value.y) / scale) * next };
	}
	/** Something of the picture always stays in sight. */
	function move(dx: number, dy: number): void {
		const el = surface.value;
		if (!el) return;
		touched = true;
		const { scale } = view.value;
		const clamp = (value: number, size: number, room: number): number => Math.min(room - 80, Math.max(80 - size * scale, value));
		view.value = { scale, x: clamp(view.value.x + dx, plan.value.width, el.clientWidth), y: clamp(view.value.y + dy, plan.value.height, el.clientHeight) };
	}
	function onWheel(event: WheelEvent): void {
		// Pinching arrives as a wheel with Ctrl.
		if (event.ctrlKey || event.metaKey) {
			const rect = surface.value!.getBoundingClientRect();
			zoom(Math.exp(-event.deltaY * 0.01), event.clientX - rect.left, event.clientY - rect.top);
		} else move(event.shiftKey && !event.deltaX ? -event.deltaY : -event.deltaX, event.shiftKey && !event.deltaX ? 0 : -event.deltaY);
	}
	const dragging = ref<boolean>(false);
	function onPointerDown(event: PointerEvent): void {
		if (event.button || (event.target as HTMLElement).closest('button')) return;
		const el = event.currentTarget as HTMLElement;
		el.setPointerCapture(event.pointerId);
		dragging.value = true;
		const drag = (e: PointerEvent): void => move(e.movementX, e.movementY);
		const stop = (): void => {
			dragging.value = false;
			el.removeEventListener('pointermove', drag);
			el.removeEventListener('pointerup', stop);
			el.removeEventListener('pointercancel', stop);
		};
		el.addEventListener('pointermove', drag);
		el.addEventListener('pointerup', stop);
		el.addEventListener('pointercancel', stop);
	}
	/** A card reached with the keyboard has to be in sight. */
	function reach(b: Box): void {
		const el = surface.value;
		if (!el) return;
		const { x, y, scale } = view.value;
		const [left, top] = [x + b.x * scale, y + b.y * scale];
		if (left < 0 || top < 0 || left + b.width * scale > el.clientWidth || top + b.height * scale > el.clientHeight)
			view.value = { scale, x: el.clientWidth / 2 - (b.x + b.width / 2) * scale, y: el.clientHeight / 2 - (b.y + b.height / 2) * scale };
	}
	const onFocusBox = (event: FocusEvent, box: Box): void => void ((event.target as HTMLElement).matches(':focus-visible') && reach(box));
	const onFocus = (event: FocusEvent, id: string): void => onFocusBox(event, boxOf(id));

	const observer = new ResizeObserver(() => touched || fit(false));
	onMounted(() => surface.value && observer.observe(surface.value));
	onBeforeUnmount(() => observer.disconnect());
	// Another choice of cards starts from the top again, the same ones with news do not.
	watch(
		() => props.nodes.map(n => n.id).join(),
		() => {
			if (!touched) void nextTick(() => fit(false));
		},
		{ immediate: true },
	);
	function restart(): void {
		touched = false;
		void nextTick(() => fit(false));
	}
	defineExpose({ restart });

	const text = (p: GraphNode['problems'][number]): string => t(`graph.problem.${p.code}`, p.params, Number(p.params.n ?? 1));
	const rowsOf = (n: GraphNode): GraphRow[] => n.rows!.slice(0, shownRows(n, unfolded.value.has(n.id)));
	const layerName = (n: GraphNode): string => t(`graph.layers.${n.layer}`);
	const title = (ref: ObjectRef, status: string): string => [`${ref.type.split('.')[0]}/${ref.name}`, status].filter(Boolean).join('\n');
</script>

<template>
	<div ref="surface" class="relative h-full touch-none overflow-hidden bg-zinc-50/60 select-none" :class="dragging ? 'cursor-grabbing' : 'cursor-grab'" @wheel.prevent="onWheel" @pointerdown="onPointerDown">
		<div class="absolute top-0 left-0 origin-top-left text-xs" :style="{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`, width: `${plan.width}px`, height: `${plan.height}px` }">
			<svg class="pointer-events-none absolute inset-0 overflow-visible" :width="plan.width" :height="plan.height" aria-hidden="true">
				<path v-for="b in branches" :key="b.id" :d="b.d" fill="none" stroke-width="1.5" class="transition-opacity" :class="[path?.has(b.to) ? 'stroke-zinc-500' : 'stroke-zinc-300', { 'opacity-25': dimmed(b.to) }]" />
				<path
					v-for="l in lines"
					:key="l.id"
					:d="l.d"
					fill="none"
					stroke-width="1.5"
					:stroke-dasharray="l.broken || l.blocked ? '4 3' : undefined"
					class="transition-opacity"
					:class="[l.broken || l.blocked ? 'stroke-rose-500' : path?.has(l.from) && path.has(l.to) ? 'stroke-zinc-500' : 'stroke-zinc-300', { 'opacity-25': dimmed(l.from) || dimmed(l.to) }]"
				/>
			</svg>
			<span
				v-for="l in lines.filter(x => x.blocked)"
				:key="l.id"
				class="absolute z-10 grid size-5 -translate-1/2 place-items-center rounded-full border border-rose-300 bg-white text-rose-600 transition-opacity"
				:class="{ 'opacity-25': dimmed(l.from) || dimmed(l.to) }"
				:style="{ left: `${l.x}px`, top: `${l.y}px` }"
				:title="l.blocked"
				data-blocked
				><ShieldBan class="size-3"
			/></span>
			<button
				v-for="r in plan.roots"
				:key="r.namespace"
				type="button"
				class="absolute flex items-center gap-1.5 rounded-lg border border-zinc-300 bg-zinc-100 px-2.5 text-left outline-none transition-opacity hover:border-zinc-400 focus-visible:ring-2 focus-visible:ring-zinc-400"
				:class="{ 'border-zinc-900!': same(rootRef(r.namespace), selected), 'opacity-35': path && !r.targets.some(id => path!.has(id)) }"
				:style="{ left: 0, top: `${r.box.y}px`, width: `${r.box.width}px`, height: `${r.box.height}px` }"
				:data-root="r.namespace"
				:title="r.namespace"
				@click="emit('select', rootRef(r.namespace))"
				@dblclick="emit('open', rootRef(r.namespace))"
				@contextmenu.prevent="emit('menu', $event, rootRef(r.namespace))"
				@focus="onFocusBox($event, r.box)"
			>
				<component :is="iconOf('namespaces')" class="size-3.5 shrink-0 text-zinc-500" />
				<span class="min-w-0 flex-1 truncate font-medium text-zinc-900">{{ r.namespace }}</span>
				<span v-if="r.bad" class="size-1.5 shrink-0 rounded-full bg-rose-500" />
			</button>

			<div
				v-for="n in picture.cards"
				:key="n.id"
				class="absolute overflow-hidden rounded-lg border bg-white transition-opacity"
				:class="[
					n.missing ? 'border-dashed border-rose-400' : n.problems.length || (n.layer === 'pods' && n.tone === 'bad') ? (n.tone === 'bad' ? 'border-rose-300' : 'border-amber-300') : 'border-zinc-200',
					{ 'border-zinc-900!': isSelected(n), 'opacity-35': dimmed(n.id) },
				]"
				:style="{ left: `${boxOf(n.id).x}px`, top: `${boxOf(n.id).y}px`, width: `${CARD_WIDTH}px`, height: `${boxOf(n.id).height}px` }"
				:data-node="n.id"
				@pointerenter="hovered = n.id"
				@pointerleave="hovered = null"
			>
				<button
					v-if="n.ref"
					type="button"
					class="flex h-[46px] w-full flex-col justify-center gap-0.5 px-2.5 text-left outline-none hover:bg-zinc-50 focus-visible:bg-zinc-100"
					:title="[title(n.ref, n.status), restriction(n)].filter(Boolean).join('\n')"
					@click="emit('select', n.ref)"
					@dblclick="emit('open', n.ref)"
					@contextmenu.prevent="emit('menu', $event, n.ref)"
					@focus="onFocus($event, n.id)"
				>
					<span class="flex w-full min-w-0 items-center gap-1.5">
						<component :is="iconOf(n.ref.type)" class="size-3.5 shrink-0 text-zinc-400" />
						<!-- Pods of one workload differ only at the end. -->
						<span v-if="n.layer === 'pods'" class="flex min-w-0 flex-1 font-medium text-zinc-900"
							><span class="truncate">{{ n.ref.name.slice(0, -6) }}</span
							><span class="shrink-0">{{ n.ref.name.slice(-6) }}</span></span
						>
						<span v-else class="min-w-0 flex-1 truncate font-medium text-zinc-900">{{ n.ref.name }}</span>
						<Shield v-if="restriction(n)" class="size-3 shrink-0 text-zinc-500" data-restricted />
						<span class="size-1.5 shrink-0 rounded-full" :class="TONE_DOT[n.tone]" />
					</span>
					<span class="w-full truncate pl-5 text-[11px]" :class="n.missing || (n.layer === 'pods' && n.tone === 'bad') ? 'text-rose-600' : 'text-zinc-500'">{{ n.missing ? t('graph.missing') : n.status || layerName(n) }}</span>
				</button>
				<button
					v-else-if="n.rest"
					type="button"
					class="h-full w-full px-2.5 text-left text-[11px] text-zinc-500 outline-none hover:bg-zinc-50 hover:text-zinc-900 focus-visible:bg-zinc-100"
					:aria-expanded="!n.rest.hidden"
					@click="toggle(n.rest.of)"
					>{{ n.rest.hidden ? `+${n.rest.hidden}` : t('graph.less') }}</button
				>
				<template v-else-if="n.rows">
					<p class="flex h-[30px] items-center gap-1.5 px-2.5 text-[11px] text-zinc-500">
						<span class="truncate">{{ layerName(n) }}</span>
						<span class="tabular-nums text-zinc-400">{{ n.rows.length }}</span>
					</p>
					<button
						v-for="r in rowsOf(n)"
						:key="`${r.ref.type}/${r.ref.name}`"
						type="button"
						class="flex h-[22px] w-full items-center gap-1.5 px-2.5 text-left outline-none hover:bg-zinc-50 focus-visible:bg-zinc-100"
						:class="{ 'bg-zinc-100': same(r.ref, selected) }"
						:title="title(r.ref, r.missing ? t('graph.missing') : r.status)"
						@click="emit('select', r.ref)"
						@dblclick="emit('open', r.ref)"
						@contextmenu.prevent="emit('menu', $event, r.ref)"
						@focus="onFocus($event, n.id)"
					>
						<component :is="iconOf(r.ref.type)" v-if="n.layer === 'config'" class="size-3.5 shrink-0" :class="r.missing ? 'text-rose-500' : 'text-zinc-400'" />
						<span v-else class="mx-1 size-1.5 shrink-0 rounded-full" :class="TONE_DOT[r.tone ?? 'idle']" />
						<span class="min-w-0 flex-1 truncate" :class="r.missing ? 'text-rose-600' : 'text-zinc-800'">{{ r.ref.name }}</span>
						<span v-if="r.missing || (r.status && r.tone !== 'good')" class="max-w-[45%] shrink-0 truncate text-[11px]" :class="TONE_TEXT[r.tone ?? 'idle']">{{ r.missing ? t('graph.missing') : r.status }}</span>
					</button>
					<button v-if="n.rows.length > ROWS_SHOWN" type="button" class="h-[22px] w-full px-2.5 text-left text-[11px] text-zinc-500 outline-none hover:text-zinc-900 focus-visible:bg-zinc-100" @click="toggle(n.id)">{{
						unfolded.has(n.id) ? t('graph.less') : t('graph.more', { n: n.rows.length - ROWS_SHOWN })
					}}</button>
				</template>
				<p v-for="(p, i) in n.problems.slice(0, 2)" :key="i" class="h-[18px] truncate px-2.5 text-[11px]" :class="n.tone === 'bad' ? 'text-rose-600' : 'text-amber-700'" :title="n.problems.map(text).join('\n')">{{ text(p) }}</p>
			</div>
		</div>

		<div class="absolute right-3 bottom-3 flex items-center rounded-lg border border-zinc-200 bg-white p-0.5">
			<button type="button" class="tool" :title="t('graph.zoomOut')" @click="zoom(1 / 1.25)"><Minus class="size-3.5" /></button>
			<button type="button" class="tool" :title="t('graph.zoomIn')" @click="zoom(1.25)"><Plus class="size-3.5" /></button>
			<button type="button" class="tool" :title="t('graph.fit')" @click="showAll"><Maximize class="size-3.5" /></button>
		</div>
	</div>
</template>

<style scoped>
	@reference '../../style.css';

	.tool {
		@apply grid size-7 place-items-center rounded-md text-zinc-500 outline-none transition-colors hover:bg-zinc-100 hover:text-zinc-900 focus-visible:ring-2 focus-visible:ring-zinc-400;
	}
</style>
