import type { UsagePoint } from '../shared/k8s';

/** A line a value is held against. */
export interface Bound {
	/** `capacity`: the end of a disk. `target`, `advice`: where an autoscaler acts, and what one suggests. */
	key: 'request' | 'limit' | 'min' | 'max' | 'capacity' | 'target' | 'advice';
	name: string;
	value: number;
}
export type Level = 'ok' | 'warn' | 'bad';

export const LEVEL_BAR: Record<Level, string> = { ok: 'bg-sky-600', warn: 'bg-amber-500', bad: 'bg-rose-600' };
export const LEVEL_LINE: Record<Level, string> = { ok: 'text-sky-600', warn: 'text-amber-500', bad: 'text-rose-600' };

export const LEVEL_TEXT: Record<Level, string> = { ok: 'text-zinc-700', warn: 'text-amber-700', bad: 'text-rose-600' };

/** Disks and volumes: there is still time to react at the first step. */
export const fillLevel = (share: number): Level => (share >= 0.95 ? 'bad' : share >= 0.85 ? 'warn' : 'ok');

/** From here on a limit is as good as reached. */
export const NEAR_LIMIT = 0.9;

export function levelOf(value: number, bounds: Bound[]): Level {
	const { request, limit, min, max, capacity } = Object.fromEntries(bounds.map(b => [b.key, b.value])) as Partial<Record<Bound['key'], number>>;
	if (capacity) return fillLevel(value / capacity);
	if (limit !== undefined && value >= limit * NEAR_LIMIT) return 'bad';
	if (min !== undefined && value < min) return 'bad';
	if (request !== undefined && value > request) return 'warn';
	// As many pods as allowed: more load could no longer be spread. A fixed number has no room to speak of.
	if (max !== undefined && value >= max && max !== min) return 'warn';
	return 'ok';
}

/** Something that happened, drawn through all charts. */
export interface Mark {
	at: number;
	text: string;
}
export interface Scaling {
	at: number;
	from: number;
	to: number;
}
/** A rollout runs old and new pods side by side for a while; that is not scaling. */
const HOLD_MS = 5 * 60_000;

/** Where the number of pods changed and stayed changed. */
export function scalingsOf(points: UsagePoint[]): Scaling[] {
	const found: Scaling[] = [];
	let level = points[0]?.value;
	for (let i = 1; i < points.length; i++) {
		if (points[i].value === level) continue;
		let end = i;
		while (end + 1 < points.length && points[end + 1].at - points[i].at <= HOLD_MS) end++;
		if (points.slice(i, end + 1).some(p => p.value === level)) continue;
		found.push({ at: points[i].at, from: level, to: points[end].value });
		level = points[end].value;
		i = end;
	}
	return found;
}
