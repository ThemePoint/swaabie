import { reactive } from 'vue';
import { FINDING_CHECKS, type Finding, type FindingCategory } from '../../shared/findings';
import { cleanError } from '../errors';

interface State {
	findings: Finding[] | null;
	failures: string[];
	error: string | null;
	loadedAt: Date | null;
	/** From the usage of the last days; null while it is still being read. */
	usage: Finding[] | null;
	/** False: the past usage of this cluster is not known. */
	usageKnown: boolean;
	usageError: string | null;
	/** How the page was left. */
	category: FindingCategory | 'all';
	open: Set<string>;
	system: boolean;
}

/** By cluster, so coming back from an object finds the page as it was. */
const states = reactive(new Map<string, State>());

export function findingsOf(clusterId: string): State {
	if (!states.has(clusterId)) states.set(clusterId, { findings: null, failures: [], error: null, loadedAt: null, usage: null, usageKnown: true, usageError: null, category: 'all', open: new Set(), system: false });
	return states.get(clusterId)!;
}
export const resetFindings = (): void => states.clear();

export async function loadFindings(clusterId: string): Promise<void> {
	const state = findingsOf(clusterId);
	try {
		const report = await window.api.k8s.findings(clusterId);
		Object.assign(state, { findings: report.findings, failures: report.failures, error: null, loadedAt: new Date() });
	} catch (err) {
		state.error = cleanError(err);
		return;
	}
	// Takes longer, so the rest does not wait for it.
	try {
		const usage = await window.api.k8s.usageFindings(clusterId);
		Object.assign(state, { usage: usage.findings, usageKnown: usage.available, usageError: null });
	} catch (err) {
		Object.assign(state, { usage: state.usage ?? [], usageError: cleanError(err) });
	}
}

export const categoryOf = (f: Finding): FindingCategory => FINDING_CHECKS[f.check];
/** Problems count wherever they are; how a provider builds its own parts is nobody's business here. */
export const isHidden = (f: Finding, system: boolean): boolean => f.system && !system && categoryOf(f) !== 'problem';
