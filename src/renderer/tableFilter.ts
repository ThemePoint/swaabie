import type { Facets } from '../shared/care';
import type { Cell, TableColumn, TableRow } from '../shared/k8s';
import { toolsOf } from '../shared/tools';
import { rowTone } from './resourceInfo';

/** Filters of a list: some values of a column, a tool or labels. Values of one of them widen it, several narrow it down. */

export const MANAGER = 'manager';
export const LABEL = 'label';
/** Columns with few different values, where choosing some makes sense. */
const CHOSEN = new Set(['Status', 'Phase', 'Ready', 'Type', 'Reason', 'Node', 'Pool', 'Machine', 'Zone', 'Version', 'Class', 'StorageClass', 'Reclaim Policy', 'Suspend', 'Active', 'Mode', 'Sync Status', 'Health Status', 'Paused']);
const none = (v: Cell | undefined): boolean => v === undefined || v === null || v === '' || v === '<none>';

export function valuesOf(type: string, row: TableRow, columns: TableColumn[], facet: string): string[] {
	if (facet === MANAGER) return toolsOf(row.manager, type, row.namespace, row.name);
	if (facet === LABEL) return Object.entries(row.labels ?? {}).map(([k, v]) => `${k}=${v}`);
	if (facet === 'Status' && row.deleting) return ['Terminating'];
	const cell = row.cells[columns.findIndex(c => c.name === facet)];
	return [none(cell) ? '' : String(cell)];
}
const keyOf = (label: string): string => label.slice(0, label.indexOf('='));
function fits(type: string, row: TableRow, columns: TableColumn[], facet: string, chosen: string[]): boolean {
	if (!chosen.length) return true;
	const own = valuesOf(type, row, columns, facet);
	if (facet !== LABEL) return own.some(v => chosen.includes(v));
	// Labels with the same name are alternatives, others have to be there as well.
	return [...Map.groupBy(chosen, keyOf).values()].every(group => group.some(l => own.includes(l)));
}
/** `except`: leaves one of them out, to count what else could be chosen there. */
export const matchesFacets = (type: string, row: TableRow, columns: TableColumn[], facets: Facets, except?: string): boolean => Object.entries(facets).every(([facet, chosen]) => facet === except || fits(type, row, columns, facet, chosen));
export function isProblem(type: string, row: TableRow, columns: TableColumn[]): boolean {
	const tone = rowTone(type, row, columns);
	return tone === 'bad' || tone === 'warn';
}

export interface FacetView {
	facet: string;
	values: { value: string; count: number }[];
}
/** What can be chosen in this list, with how many rows each choice has given the others. */
export function facetsOf(type: string, rows: TableRow[], columns: TableColumn[], facets: Facets): FacetView[] {
	const names = [...columns.map(c => c.name).filter(n => CHOSEN.has(n)), MANAGER, LABEL];
	return [...new Set(names)].flatMap((facet): FacetView[] => {
		const counts = new Map<string, number>((facets[facet] ?? []).map(v => [v, 0]));
		// Sorted by all rows, so that nothing moves while choosing.
		const totals = new Map<string, number>();
		for (const row of rows) {
			const fitting = matchesFacets(type, row, columns, facets, facet);
			for (const v of valuesOf(type, row, columns, facet)) {
				totals.set(v, (totals.get(v) ?? 0) + 1);
				counts.set(v, (counts.get(v) ?? 0) + (fitting ? 1 : 0));
			}
		}
		const values = [...counts].map(([value, count]) => ({ value, count }));
		// `1/1` counts containers and is no state.
		if (facet === 'Ready' && values.some(v => /\//.test(v.value) || /^\d+$/.test(v.value))) return [];
		if (values.length < 2 && !facets[facet]?.length) return [];
		return [{ facet, values: values.sort((a, b) => (facet === LABEL ? a.value.localeCompare(b.value) : (totals.get(b.value) ?? 0) - (totals.get(a.value) ?? 0) || a.value.localeCompare(b.value))) }];
	});
}
/** Adds a value, or takes it out. */
export function toggled(facets: Facets, facet: string, value: string): Facets {
	const before = facets[facet] ?? [];
	const after = before.includes(value) ? before.filter(v => v !== value) : [...before, value];
	const rest = Object.fromEntries(Object.entries(facets).filter(([name]) => name !== facet));
	return after.length ? { ...rest, [facet]: after } : rest;
}
