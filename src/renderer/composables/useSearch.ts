import { reactive, ref, watch } from 'vue';
import type { SearchResult } from '../../shared/insights';
import { cleanError } from '../errors';
import { useClusters } from './useClusters';

/** The search over all connected clusters. Kept outside of the page, so coming back from a result finds it as it was. */

interface Answer {
	/** Null while the cluster is still being read. */
	result: SearchResult | null;
	error: string | null;
}
const query = ref<string>('');
const answers = reactive(new Map<string, Answer>());
const MIN = 2;
const WAIT_MS = 250;
let run = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

function start(): void {
	const { clusters, statusOf, namespaceOf } = useClusters();
	const own = ++run;
	const text = query.value.trim();
	const open = text.length < MIN ? [] : clusters.value.filter(c => statusOf(c.id) === 'connected');
	for (const id of [...answers.keys()]) if (!open.some(c => c.id === id)) answers.delete(id);
	for (const c of open) {
		// The former hits stay until the new ones are there.
		if (!answers.has(c.id)) answers.set(c.id, { result: null, error: null });
		window.api.k8s.search(c.id, text, namespaceOf(c.id)).then(
			result => own === run && answers.set(c.id, { result, error: null }),
			err => own === run && answers.set(c.id, { result: null, error: cleanError(err) }),
		);
	}
}
watch(query, () => {
	clearTimeout(timer);
	timer = setTimeout(start, WAIT_MS);
});

export const resetSearch = (): void => {
	run++;
	query.value = '';
	answers.clear();
};

export const useSearch = () => ({ query, answers, start, tooShort: (): boolean => query.value.trim().length < MIN });
