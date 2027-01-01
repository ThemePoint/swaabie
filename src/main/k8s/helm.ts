import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { parseAllDocuments, stringify } from 'yaml';
import { valueChanges } from '../../shared/findings';
import { MASK, maskSecrets, type HelmRelease, type HelmRevision } from '../../shared/insights';
import type { KubeObject, ResourceTable, TableRow } from '../../shared/k8s';
import { findTool, pooled, runTool } from '../clusters/cloudTools';
import { connectionLog } from '../logger';
import { getVaultData, secretKeys } from '../storage/vaultStore';
import { readMeta, type Any } from './read';
import { sessionOf, writableSession, type KubeSession } from './sessions';

/** Helm keeps every revision of a release in a secret (older setups: a ConfigMap). They are read directly; only going back is left to Helm itself. */

const unzip = promisify(gunzip);
const OWNED = { labelSelector: 'owner=helm' };

/** Where one revision is kept. */
interface Kept {
	store: 'secrets' | 'configmaps';
	object: string;
	namespace: string;
	name: string;
	revision: number;
	status: string;
	version: string;
}
/** What Helm writes down, as far as it is used here. */
interface Raw {
	name: string;
	namespace: string;
	version: number;
	info?: { status?: string; first_deployed?: string; last_deployed?: string; description?: string; notes?: string };
	chart?: { metadata?: { name?: string; version?: string; appVersion?: string; description?: string; home?: string }; values?: Any };
	config?: Any;
	manifest?: string;
}

async function kept(session: KubeSession, namespace?: string): Promise<Kept[]> {
	const from = async (store: Kept['store']): Promise<Kept[]> =>
		(await readMeta(session, store, namespace, OWNED)).flatMap(o => {
			const { name, version, status } = (o.metadata.labels ?? {}) as Record<string, string>;
			return name && version ? [{ store, object: o.metadata.name, namespace: o.metadata.namespace as string, name, revision: Number(version), status: status ?? '', version: `${o.metadata.uid}/${o.metadata.resourceVersion}` }] : [];
		});
	const [secrets, maps] = await Promise.all([from('secrets'), from('configmaps').catch(() => [])]);
	return [...secrets, ...maps].sort((a, b) => b.revision - a.revision);
}

/** Unpacked releases are large and never change, so the last ones are kept for a while, without their chart's files. */
const cache = new WeakMap<KubeSession, Map<string, Raw>>();
const CACHED = 200;
async function open(session: KubeSession, k: Kept): Promise<Raw> {
	const known = cache.get(session) ?? new Map<string, Raw>();
	cache.set(session, known);
	const hit = known.get(k.version);
	if (hit) return hit;
	const object = await session.http.json<KubeObject>(`/api/v1/namespaces/${encodeURIComponent(k.namespace)}/${k.store}/${encodeURIComponent(k.object)}`);
	const data = String(object.data?.release ?? '');
	const packed = Buffer.from(k.store === 'secrets' ? Buffer.from(data, 'base64').toString('utf8') : data, 'base64');
	const text = packed[0] === 0x1f && packed[1] === 0x8b ? await unzip(packed) : packed;
	const full = JSON.parse(text.toString('utf8')) as Raw;
	const raw: Raw = { name: full.name, namespace: full.namespace, version: full.version, info: full.info, chart: { metadata: full.chart?.metadata, values: full.chart?.values }, config: full.config, manifest: full.manifest };
	if (known.size >= CACHED) known.delete(known.keys().next().value!);
	known.set(k.version, raw);
	return raw;
}

const latestOf = (all: Kept[]): Kept[] => [...all.reduce((map, k) => (map.has(`${k.namespace}/${k.name}`) ? map : map.set(`${k.namespace}/${k.name}`, k)), new Map<string, Kept>()).values()];
/** Helm writes `pending-upgrade`; the other lists start with a capital. */
const word = (status: string | undefined): string => (status ? status[0].toUpperCase() + status.slice(1) : '');

/** The releases as a list like any other. */
export async function helmReleases(id: string, namespace?: string): Promise<ResourceTable> {
	const session = sessionOf(id);
	const latest = latestOf(await kept(session, namespace));
	const opened = await pooled(latest, 5, k => open(session, k));
	const rows = latest.map((k, i): TableRow => {
		const result = opened[i];
		const raw = result.status === 'fulfilled' ? result.value : null;
		const meta = raw?.chart?.metadata;
		return {
			uid: `${k.namespace}/${k.name}`,
			name: k.name,
			namespace: k.namespace,
			createdAt: raw?.info?.last_deployed ?? null,
			deleting: k.status === 'uninstalling',
			cells: [word(k.status), meta?.name ?? '', meta?.version ?? '', meta?.appVersion ?? '', k.revision],
		};
	});
	return {
		columns: [
			{ name: 'Status', type: 'string', priority: 0 },
			{ name: 'Chart', type: 'string', priority: 0 },
			{ name: 'Version', type: 'string', priority: 0 },
			{ name: 'App Version', type: 'string', priority: 0 },
			{ name: 'Revision', type: 'integer', priority: 0 },
		],
		rows: rows.sort((a, b) => a.name.localeCompare(b.name)),
		truncated: false,
		hasUsage: false,
		hasFill: false,
	};
}
export const helmCount = async (session: KubeSession): Promise<number> => latestOf(await kept(session)).length;

/** The newest revision of every release with its manifest, for the upgrade check. */
export async function helmManifests(session: KubeSession): Promise<{ name: string; namespace: string; manifest: string }[]> {
	const opened = await pooled(latestOf(await kept(session)), 5, k => open(session, k));
	return opened.flatMap(r => (r.status === 'fulfilled' ? [{ name: r.value.name, namespace: r.value.namespace, manifest: r.value.manifest ?? '' }] : []));
}

async function revisionsOf(session: KubeSession, namespace: string, name: string): Promise<Kept[]> {
	const found = (await kept(session, namespace)).filter(k => k.name === name);
	if (!found.length) throw new Error(`There is no Helm release ${name} in ${namespace}`);
	return found;
}

/** Chart defaults with the release's own values on top; null takes a default away. */
function merge(base: Any, over: Any): Any {
	if (!base || !over || typeof base !== 'object' || typeof over !== 'object' || Array.isArray(base) || Array.isArray(over)) return over === undefined ? base : over;
	const result = { ...base };
	for (const [key, value] of Object.entries(over)) {
		if (value === null) delete result[key];
		else result[key] = merge(base[key], value);
	}
	return result;
}

export const readManifest = (manifest: string): KubeObject[] =>
	parseAllDocuments(manifest).flatMap(doc => {
		const value = doc.errors?.length ? null : (doc.toJS() as KubeObject | null);
		if (!value || typeof value !== 'object' || !value.kind) return [];
		return value.kind === 'List' && Array.isArray(value.items) ? (value.items as KubeObject[]) : [value];
	});

const yamlOf = (value: unknown): string => (value && Object.keys(value).length ? stringify(value, { lineWidth: 0 }) : '');

/** Secrets of the chart without their content. */
function hideSecrets(object: KubeObject): KubeObject {
	if (object.kind !== 'Secret') return maskSecrets(object).value as KubeObject;
	const hide = (data: Record<string, string> | undefined): Record<string, string> | undefined => data && Object.fromEntries(Object.keys(data).map(k => [k, MASK]));
	return { ...object, ...(object.data ? { data: hide(object.data) } : {}), ...(object.stringData ? { stringData: hide(object.stringData) } : {}) };
}

export async function helmRelease(id: string, namespace: string, name: string, reveal: boolean): Promise<HelmRelease> {
	const session = sessionOf(id);
	const [latest] = await revisionsOf(session, namespace, name);
	const raw = await open(session, latest);
	const own = maskSecrets(raw.config ?? {});
	const all = maskSecrets(merge(raw.chart?.values ?? {}, raw.config ?? {}));
	const objects = readManifest(raw.manifest ?? '');
	const types = [...session.types.values()];
	const meta = raw.chart?.metadata ?? {};
	return {
		name,
		namespace,
		revision: latest.revision,
		status: word(latest.status),
		chart: meta.name ?? '',
		version: meta.version ?? '',
		appVersion: meta.appVersion ?? '',
		about: meta.description ?? '',
		home: meta.home ?? '',
		firstDeployed: raw.info?.first_deployed ?? null,
		updatedAt: raw.info?.last_deployed ?? null,
		description: raw.info?.description ?? '',
		notes: raw.info?.notes ?? '',
		values: yamlOf(reveal ? raw.config : own.value),
		allValues: yamlOf(reveal ? merge(raw.chart?.values ?? {}, raw.config ?? {}) : all.value),
		masked: !reveal && (own.found || all.found || objects.some(o => o.kind === 'Secret')),
		manifest: reveal ? (raw.manifest ?? '').trimStart() : objects.map(o => stringify(hideSecrets(o), { lineWidth: 0 })).join('---\n'),
		objects: objects.map(o => {
			const group = o.apiVersion?.includes('/') ? o.apiVersion.split('/')[0] : '';
			const type = types.find(t => t.group === group && t.kind === o.kind);
			const at = type && !type.namespaced ? undefined : (o.metadata?.namespace ?? namespace);
			return { kind: o.kind ?? '', name: o.metadata?.name ?? '', ...(at ? { namespace: at } : {}), ref: type && o.metadata?.name ? { type: type.key, ...(at ? { namespace: at } : {}), name: o.metadata.name } : null };
		}),
		helmInstalled: !!findTool('helm'),
	};
}

export async function helmHistory(id: string, namespace: string, name: string): Promise<HelmRevision[]> {
	const session = sessionOf(id);
	const all = await revisionsOf(session, namespace, name);
	const opened = await pooled(all, 4, k => open(session, k));
	const raws = opened.map(r => (r.status === 'fulfilled' ? r.value : null));
	/** Hidden values still show that they changed, just not to what. */
	const changes = (before: Raw, after: Raw): HelmRevision['changes'] =>
		valueChanges(before.config ?? {}, after.config ?? {}).map(c => {
			const names = c.path.split(/[.[\]]+/).filter(Boolean);
			const hide = (v: string | undefined): string | undefined => (v === undefined ? undefined : maskLeaf(names, v));
			return { path: c.path, before: hide(c.before), after: hide(c.after) };
		});
	return all.map((k, i): HelmRevision => {
		const raw = raws[i];
		const older = raws[i + 1];
		const meta = raw?.chart?.metadata;
		return {
			number: k.revision,
			status: word(k.status),
			chart: meta?.name ?? '',
			version: meta?.version ?? '',
			appVersion: meta?.appVersion ?? '',
			updatedAt: raw?.info?.last_deployed ?? null,
			description: raw?.info?.description ?? '',
			current: i === 0,
			changes: raw && older ? changes(older, raw) : null,
		};
	});
}
/** A single value by the names above it: `env[DB_PASSWORD].value` is a password because of its entry. */
function maskLeaf(names: string[], value: string): string {
	const last = names[names.length - 1] === 'value' ? names[names.length - 2] : names[names.length - 1];
	return String(maskSecrets(value, last ?? '').value);
}

/** `helm rollback`, with the kubeconfig of this cluster in a file of its own that is gone afterwards. */
export async function helmRollback(id: string, namespace: string, name: string, revision: number): Promise<void> {
	const session = writableSession(id);
	if (!Number.isInteger(revision) || revision < 1) throw new Error('This revision does not exist');
	if (!findTool('helm')) throw new Error('Helm is not installed on this computer: https://helm.sh/docs/intro/install/');
	// Names from the cluster go to a program: nothing that it could take for an option.
	await revisionsOf(session, namespace, name);
	const kubeconfig = getVaultData().secrets[secretKeys.kubeconfig(id)];
	if (!kubeconfig) throw new Error('The kubeconfig of this cluster is missing. Please enter its access again.');
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'swaabie-'));
	const file = path.join(dir, randomUUID());
	try {
		await fs.writeFile(file, kubeconfig, { mode: 0o600 });
		await runTool('helm', ['rollback', `--namespace=${namespace}`, `--kubeconfig=${file}`, '--', name, String(revision)]);
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
	connectionLog(id).info(`helm rollback to revision ${revision}: ${name} in ${namespace}`);
}
