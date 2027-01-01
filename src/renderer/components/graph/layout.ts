import { GRAPH_LAYERS, type GraphEdge, type GraphNode } from '../../../shared/insights';

/** Places the cards of the map: one layer after the other, what belongs together side by side, as few crossings as a few sweeps can manage. */

export const CARD_WIDTH = 208;
const ROOT_HEIGHT = 36;
const ROW = 22;
/** Rows of a stack shown before it is unfolded. */
export const ROWS_SHOWN = 4;
/** Pods of one workload with a card of their own before it is unfolded. */
const PODS_SHOWN = 3;
const GAP = 12;
const LAYER_GAP = { right: 56, down: 40 };
const GROUP_GAP = 28;

export type Direction = 'right' | 'down';
export interface Box {
	x: number;
	y: number;
	width: number;
	height: number;
}
export interface Layout {
	boxes: Map<string, Box>;
	width: number;
	height: number;
	/** The namespaces, which everything without a predecessor hangs on. */
	roots: { namespace: string; box: Box; targets: string[]; bad: boolean }[];
}

export const shownRows = (node: GraphNode, unfolded: boolean): number => (unfolded ? node.rows!.length : Math.min(ROWS_SHOWN, node.rows!.length));
/** What gets a card: an object, a list of them, or the rest of a workload's pods. */
export interface Card extends GraphNode {
	rest?: { of: string; hidden: number };
}

/** Each pod as a card of its own, and one for the rest. */
export function cardsOf(nodes: GraphNode[], edges: GraphEdge[], unfolded: Set<string>): { cards: Card[]; edges: GraphEdge[] } {
	const split = new Map<string, Card[]>();
	const cards = nodes.flatMap((node): Card[] => {
		if (node.layer !== 'pods' || !node.rows) return [node];
		// They come with those in trouble first.
		const { rows } = node;
		// A card for a single further one would take the same room.
		const folds = rows.length > PODS_SHOWN + 1;
		const shown = folds && !unfolded.has(node.id) ? rows.slice(0, PODS_SHOWN) : rows;
		const own = shown.map((r): Card => ({ ...node, id: `${node.id}/${r.ref.name}`, ref: r.ref, rows: undefined, tone: r.tone ?? 'idle', status: r.status, missing: r.missing, problems: [] }));
		if (folds) own.push({ ...node, id: `${node.id}/rest`, ref: undefined, rows: undefined, tone: 'idle', status: '', problems: [], rest: { of: node.id, hidden: rows.length - shown.length } });
		split.set(node.id, own);
		return own;
	});
	return {
		cards,
		edges: edges.flatMap(e =>
			(split.get(e.from) ?? [null]).flatMap(from => (from?.rest ? [] : (split.get(e.to) ?? [null]).map((to): GraphEdge => ({ from: from?.id ?? e.from, to: to?.id ?? e.to, broken: e.broken && (!to || to.tone === 'bad') })))),
		),
	};
}

export function heightOf(node: Card, unfolded: boolean): number {
	if (node.rest) return 28;
	const problems = Math.min(2, node.problems.length) * 18;
	if (!node.rows) return 48 + problems;
	return 30 + shownRows(node, unfolded) * ROW + (node.rows.length > ROWS_SHOWN ? ROW : 0) + 4 + problems;
}

/** The parts of the picture that are not connected to each other. */
export function componentsOf(nodes: GraphNode[], edges: GraphEdge[]): GraphNode[][] {
	const parent = new Map(nodes.map(n => [n.id, n.id]));
	const root = (id: string): string => {
		let at = id;
		while (parent.get(at) !== at) at = parent.get(at)!;
		parent.set(id, at);
		return at;
	};
	for (const e of edges) if (parent.has(e.from) && parent.has(e.to)) parent.set(root(e.from), root(e.to));
	const groups = new Map<string, GraphNode[]>();
	for (const n of nodes) groups.set(root(n.id), [...(groups.get(root(n.id)) ?? []), n]);
	return [...groups.values()];
}

export function layout(nodes: GraphNode[], edges: GraphEdge[], direction: Direction, unfolded: Set<string>): Layout {
	const down = direction === 'down';
	const near = new Map<string, string[]>(nodes.map(n => [n.id, []]));
	for (const e of edges) {
		near.get(e.from)?.push(e.to);
		near.get(e.to)?.push(e.from);
	}
	const size = new Map(nodes.map(n => [n.id, heightOf(n, unfolded.has(n.id))]));
	/** How much room a card takes within its layer. */
	const across = (id: string): number => (down ? CARD_WIDTH : size.get(id)!);
	const boxes: Layout['boxes'] = new Map();
	const roots: Layout['roots'] = [];
	const led = new Set(edges.map(e => e.to));
	const namespaces = [...new Set(nodes.map(n => n.namespace))];
	let offset = 0;
	let depth = 0;

	const place = (group: GraphNode[], layers: readonly GraphNode['layer'][]): void => {
		const columns = layers.map(l => group.filter(n => n.layer === l).map(n => n.id));
		// Each layer in the order of what it is connected to, back and forth until it settles.
		const rank = new Map<string, number>();
		const number = (column: string[]): void => column.forEach((id, i) => rank.set(id, (i + 0.5) / column.length));
		columns.forEach(number);
		const weight = (id: string): number => {
			const others = near.get(id)!;
			return others.length ? others.reduce((sum, x) => sum + rank.get(x)!, 0) / others.length : rank.get(id)!;
		};
		for (let sweep = 0; sweep < 6; sweep++) {
			for (const column of sweep % 2 ? [...columns].reverse() : columns) {
				const weights = new Map(column.map(id => [id, weight(id)]));
				column.sort((a, b) => weights.get(a)! - weights.get(b)!);
				number(column);
			}
		}
		// The fullest layer is set first; its neighbours line up with it.
		const at = new Map<string, number>();
		const total = (column: string[]): number => column.reduce((sum, id) => sum + across(id) + GAP, -GAP);
		const widest = columns.reduce((best, column, i) => (total(column) > total(columns[best]) ? i : best), 0);
		let y = 0;
		for (const id of columns[widest]) {
			at.set(id, y);
			y += across(id) + GAP;
		}
		const middle = (id: string): number => at.get(id)! + across(id) / 2;
		const settle = (column: string[]): void => {
			const wish = column.map(id => {
				const set = near.get(id)!.filter(x => at.has(x));
				return set.length ? set.reduce((sum, x) => sum + middle(x), 0) / set.length - across(id) / 2 : 0;
			});
			let free = -Infinity;
			const got = column.map((id, i) => {
				const pos = Math.max(wish[i], free);
				free = pos + across(id) + GAP;
				return pos;
			});
			// Pushing only goes one way; half of it back keeps the middle.
			const shift = column.length ? got.reduce((sum, pos, i) => sum + pos - wish[i], 0) / column.length : 0;
			column.forEach((id, i) => at.set(id, got[i] - shift));
		};
		for (let i = widest - 1; i >= 0; i--) settle(columns[i]);
		for (let i = widest + 1; i < columns.length; i++) settle(columns[i]);
		const start = Math.min(...at.values());
		const end = Math.max(...[...at].map(([id, pos]) => pos + across(id)));
		// Downwards each row is as high as its highest card.
		let main = down ? 0 : CARD_WIDTH + LAYER_GAP.right;
		columns.forEach(column => {
			for (const id of column) {
				const pos = Math.round(at.get(id)! - start) + offset;
				boxes.set(id, down ? { x: pos, y: main, width: CARD_WIDTH, height: size.get(id)! } : { x: main, y: pos, width: CARD_WIDTH, height: size.get(id)! });
			}
			if (down && !column.length) return;
			main += (down ? Math.max(...column.map(id => size.get(id)!)) : CARD_WIDTH) + LAYER_GAP[direction];
		});
		depth = Math.max(depth, main - LAYER_GAP[direction]);
		offset += end - start + GROUP_GAP;
	};

	for (const namespace of namespaces) {
		const own = nodes.filter(n => n.namespace === namespace);
		// Each namespace starts at the left, also one without a way in.
		const layers = GRAPH_LAYERS.filter(l => own.some(n => n.layer === l));
		const groups = componentsOf(own, edges);
		// The larger parts first, single cards last.
		for (const group of groups.sort((a, b) => b.length - a.length || a[0].id.localeCompare(b[0].id))) place(group, layers);
		if (!down) {
			const middle = (id: string): number => boxes.get(id)!.y + boxes.get(id)!.height / 2;
			const targets = own
				.map(n => n.id)
				.filter(id => !led.has(id))
				.sort((a, b) => middle(a) - middle(b));
			// Level with the first of them, so it is in sight where the namespace begins.
			const first = targets[0] ?? own[0].id;
			roots.push({ namespace, box: { x: 0, y: Math.round(middle(first) - ROOT_HEIGHT / 2), width: CARD_WIDTH, height: ROOT_HEIGHT }, targets, bad: own.some(n => n.problems.length > 0) });
		}
		if (namespaces.length > 1) offset += GAP;
	}
	const across_ = Math.max(0, offset - GROUP_GAP);
	return { boxes, width: down ? across_ : depth, height: down ? depth : across_, roots };
}

/** Everything that leads to a card and that it leads to. */
export function pathOf(id: string, edges: GraphEdge[]): Set<string> {
	const keep = new Set([id]);
	const walk = (from: 'from' | 'to', to: 'from' | 'to'): void => {
		const queue = [id];
		for (let at = queue.shift(); at; at = queue.shift())
			for (const e of edges) {
				if (e[from] !== at || keep.has(e[to])) continue;
				keep.add(e[to]);
				queue.push(e[to]);
			}
	};
	walk('from', 'to');
	walk('to', 'from');
	return keep;
}
