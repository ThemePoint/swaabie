import { shallowRef, triggerRef } from 'vue';
import type { LogEntry } from '../../shared/ipc';
import { useClusters } from './useClusters';
import { useView } from './useView';

const MAX_ENTRIES = 2000;

// Module-level: entries are collected from startup on, whichever page is open.
const entries = shallowRef<LogEntry[]>([]);
let started = false;

function add(entry: LogEntry): void {
	entries.value.push(entry);
	if (entries.value.length > MAX_ENTRIES) entries.value.splice(0, entries.value.length - MAX_ENTRIES);
	triggerRef(entries);
}

/** Loads what main has collected so far and follows new entries. Call once at startup. */
async function startLogs(): Promise<void> {
	if (started) return;
	started = true;
	window.api.logs.onEntry(add);
	const known = new Set(entries.value.map(e => e.id));
	entries.value = [...(await window.api.logs.list()).filter(e => !known.has(e.id)), ...entries.value].sort((a, b) => a.id - b.id);
}

export function useLogs() {
	const { selectedCluster, selectCluster } = useClusters();
	const { clusterSection, openSettings } = useView();
	return {
		entries,
		startLogs,
		/** The logs of one cluster (its page, section Logs). */
		showClusterLogs: (id: string): void => {
			selectCluster(id);
			clusterSection.value = 'logs';
		},
		/** Title bar / ⇧⌘L: the selected cluster's logs, otherwise the app log in the settings. */
		openLogs: (): void => {
			if (selectedCluster.value) {
				selectCluster(selectedCluster.value.id);
				clusterSection.value = 'logs';
			} else openSettings('logs');
		},
		openFile: (): Promise<void> => window.api.logs.openFile(),
	};
}
