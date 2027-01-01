import { computed, ref, shallowRef, watch, type ComputedRef, type Ref, type ShallowRef } from 'vue';
import { USAGE_RANGES, type ObjectRef, type UsageHistory, type UsagePoint, type UsageRange } from '../../shared/k8s';
import { cleanError } from '../errors';
import { usePolling } from './usePolling';
import type { Series, UsageSample } from './useUsage';

/** Measures over time: from Google Cloud for GKE, otherwise only what was seen since the page was opened. */
export interface Course {
	range: Ref<UsageRange>;
	past: ShallowRef<UsageHistory | null>;
	pastLoaded: Ref<boolean>;
	pastError: Ref<string | null>;
	/** Longer pauses are left open. */
	gap: ComputedRef<number>;
	points: ComputedRef<UsageHistory>;
	/** All charts show the same time. */
	start: ComputedRef<number>;
	end: ComputedRef<number>;
}
const SERIES: Series[] = ['cpu', 'memory', 'pods', 'received', 'sent', 'disk'];
/** At least this much, so the first samples do not stretch over the whole width. */
const MIN_SPAN = 5 * 60_000;

export function useCourse(clusterId: () => string, target: () => ObjectRef, history: () => UsageSample[], visible: () => boolean): Course {
	const range = ref<UsageRange>('1h');
	const past = shallowRef<UsageHistory | null>(null);
	const pastError = ref<string | null>(null);
	const pastLoaded = ref<boolean>(false);
	async function load(): Promise<void> {
		const asked = `${clusterId()} ${range.value}`;
		const still = (): boolean => asked === `${clusterId()} ${range.value}`;
		try {
			const found = await window.api.k8s.usageHistory(clusterId(), { ...target() }, range.value);
			if (!still()) return;
			past.value = found && SERIES.some(s => found[s].length) ? found : null;
			pastError.value = null;
		} catch (err) {
			if (still()) pastError.value = cleanError(err);
		} finally {
			if (still()) pastLoaded.value = true;
		}
	}
	usePolling(load, visible, 60_000);
	watch(range, () => void load());
	watch(clusterId, () => {
		past.value = null;
		pastLoaded.value = false;
		void load();
	});

	/** Cloud Monitoring lags a few minutes behind; the values measured since close the rest. */
	function pointsOf(series: Series): UsagePoint[] {
		const before = past.value?.[series] ?? [];
		const last = before.at(-1)?.at ?? 0;
		return [
			...before,
			...history().flatMap(s => {
				const value = s[series];
				return s.at > last && typeof value === 'number' ? [{ at: s.at, value }] : [];
			}),
		];
	}
	const points = computed(() => Object.fromEntries(SERIES.map(s => [s, pointsOf(s)])) as Record<Series, UsagePoint[]>);
	const end = computed(() => Math.max(0, ...SERIES.map(s => points.value[s].at(-1)?.at ?? 0)));
	const start = computed(() => Math.min(...SERIES.map(s => points.value[s][0]?.at ?? end.value), end.value - (past.value ? USAGE_RANGES[range.value].spanMs : MIN_SPAN)));
	const gap = computed(() => (past.value ? Math.max(6 * 60_000, USAGE_RANGES[range.value].stepMs * 2.5) : 60_000));
	return { range, past, pastLoaded, pastError, gap, points, start, end };
}
