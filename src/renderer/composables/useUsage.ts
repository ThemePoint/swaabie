import { shallowReactive, shallowRef, computed, type ComputedRef, type ShallowRef } from 'vue';
import type { ObjectRef, ObjectStats, ObjectUsage, UsageHistory, UsageRow } from '../../shared/k8s';
import { cleanError } from '../errors';
import { usePolling } from './usePolling';

/** The average of a pod for a workload, the thing itself otherwise. */
export function averageOf({ total, parts, replicas }: ObjectUsage): UsageRow {
	if (!replicas) return total;
	const each = (value: number | null): number | null => (value === null ? null : value / parts.length);
	return { name: total.name, cpu: total.cpu / parts.length, memory: total.memory / parts.length, cpuRequest: each(total.cpuRequest), cpuLimit: each(total.cpuLimit), memoryRequest: each(total.memoryRequest), memoryLimit: each(total.memoryLimit) };
}

export type Series = keyof UsageHistory;
export type UsageSample = { at: number } & Partial<Record<Series, number | null>>;
/** The metrics server and the kubelets measure about this often. */
export const MEASURE_MS = 15_000;
const KEEP_MS = 60 * 60_000;
const KEEP_OBJECTS = 50;
/** The cluster only knows the present, so the course is collected here while an object is open. */
const histories = shallowReactive(new Map<string, UsageSample[]>());

export const samplesOf = (key: string): UsageSample[] => histories.get(key) ?? [];
export function addSample(key: string, sample: UsageSample): void {
	const samples = [...samplesOf(key).filter(s => sample.at - s.at < KEEP_MS), sample];
	// Put at the end again, so the object not looked at for longest goes first.
	histories.delete(key);
	histories.set(key, samples);
	if (histories.size > KEEP_OBJECTS) histories.delete(histories.keys().next().value!);
}

interface Observed {
	usage: ShallowRef<ObjectUsage | null>;
	stats: ShallowRef<ObjectStats | null>;
	history: ComputedRef<UsageSample[]>;
	loaded: ShallowRef<boolean>;
	error: ShallowRef<string | null>;
}
/** `measured`: whether there is CPU and memory to ask the metrics server for. */
export function useUsage(clusterId: string, target: ObjectRef, active: () => boolean, measured: () => boolean): Observed {
	const key = [clusterId, target.type, target.namespace ?? '', target.name].join('/');
	const usage = shallowRef<ObjectUsage | null>(null);
	const stats = shallowRef<ObjectStats | null>(null);
	const loaded = shallowRef<boolean>(false);
	const error = shallowRef<string | null>(null);

	usePolling(
		async () => {
			const [used, more] = await Promise.allSettled([measured() ? window.api.k8s.usage(clusterId, { ...target }) : null, window.api.k8s.stats(clusterId, { ...target })]);
			if (used.status === 'fulfilled') usage.value = used.value;
			if (more.status === 'fulfilled') stats.value = more.value;
			const failed = used.status === 'rejected' ? used : more.status === 'rejected' ? more : null;
			error.value = failed && cleanError(failed.reason);
			loaded.value = true;
			const now = used.status === 'fulfilled' && used.value ? averageOf(used.value) : null;
			const rest = more.status === 'fulfilled' ? more.value : null;
			if (now || rest) addSample(key, { at: Date.now(), cpu: now?.cpu, memory: now?.memory, pods: now ? usage.value?.replicas?.running : null, received: rest?.received, sent: rest?.sent, disk: rest?.disk?.used });
		},
		active,
		MEASURE_MS,
	);
	return { usage, stats, loaded, error, history: computed(() => samplesOf(key)) };
}
