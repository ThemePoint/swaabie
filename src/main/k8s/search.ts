import type { SearchHit, SearchResult } from '../../shared/insights';
import type { KubeObject } from '../../shared/k8s';
import { pooled } from '../clusters/cloudTools';
import { podState } from './graph';
import { allContainers, podSpecOf, readKind, readMeta, refOf } from './read';
import { sessionOf, type KubeSession } from './sessions';

/** Finds objects by name, namespace, kind or image in one cluster. */

const KEEP_MS = 60_000;
const MAX_HITS = 200;
/** Read whole, because their images count. */
const WITH_IMAGES = ['deployments.apps', 'statefulsets.apps', 'daemonsets.apps', 'cronjobs.batch', 'jobs.batch', 'pods'];
/** Made by others, all the time: they would only bury what people look for. */
const SKIPPED =
	/^(events|endpoints|endpointslices\.discovery\.k8s\.io|replicasets\.apps|controllerrevisions\.apps|leases\.coordination\.k8s\.io|componentstatuses|csistoragecapacities\..*|.*\.metrics\.k8s\.io|podtemplates|ciliumendpoints\..*|ciliumidentities\..*)$/;

interface Entry extends Omit<SearchHit, 'images'> {
	images: string[];
	text: string;
	/** Made by a workload, which is found by the same image. */
	owned: boolean;
}
interface Index {
	at: number;
	entries: Entry[];
	failed: number;
}
const indexes = new WeakMap<KubeSession, Map<string, Promise<Index>>>();

/** Who may not read the whole cluster searches the chosen namespace. */
async function build(session: KubeSession, namespace: string): Promise<Index> {
	const types = [...session.types.values()].filter(t => !SKIPPED.test(t.key));
	let failed = 0;
	const lists = await pooled(types, 8, async type => {
		const full = WITH_IMAGES.includes(type.key);
		const read = async (within?: string): Promise<KubeObject[]> => {
			const found = full ? await readKind(session, type.key, within) : await readMeta(session, type.key, within);
			if (!found) throw new Error('not readable');
			return found;
		};
		let objects: KubeObject[];
		try {
			objects = await read();
		} catch (err) {
			if (!namespace || !type.namespaced) throw err;
			objects = await read(namespace);
		}
		return objects
			.filter(o => !(type.key === 'secrets' && o.metadata.labels?.owner === 'helm') && !(type.key === 'pods' && o.status?.phase === 'Succeeded') && !(type.key === 'configmaps' && o.metadata.name === 'kube-root-ca.crt'))
			.map((o): Entry => {
				const images = full ? [...new Set<string>(allContainers(podSpecOf(o)).map(c => String(c.image ?? '')))] : [];
				return {
					ref: refOf(type.key, o),
					kind: type.kind,
					images,
					owned: full && !!o.metadata.ownerReferences?.some((r: { controller?: boolean }) => r.controller),
					text: [o.metadata.name, o.metadata.namespace, type.kind].join(' ').toLowerCase(),
					...(type.key === 'pods' ? { tone: podState(o).tone } : {}),
				};
			});
	});
	const entries: Entry[] = [];
	for (const list of lists) {
		if (list.status === 'fulfilled') entries.push(...list.value);
		else failed++;
	}
	return { at: Date.now(), entries, failed };
}

async function indexOf(session: KubeSession, namespace: string): Promise<Index> {
	const own = indexes.get(session) ?? new Map<string, Promise<Index>>();
	indexes.set(session, own);
	const known = own.get(namespace);
	// A failed read must not stay.
	const index = known && (await known.catch(() => null));
	if (index && Date.now() - index.at < KEEP_MS) return index;
	if (known && own.get(namespace) !== known) return own.get(namespace)!;
	const next = build(session, namespace);
	own.set(namespace, next);
	return next;
}

/** `1.4` finds `1.4.2` and `v1.4`, but not `11.4` or `1.45`. */
function inImage(image: string, word: string): boolean {
	if (!/^v?\d/.test(word)) return image.toLowerCase().includes(word);
	const bare = word.replace(/^v/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	return new RegExp(`(^|[^0-9.])v?${bare}(?!\\d)`, 'i').test(image.slice(image.lastIndexOf('/') + 1));
}

const ORDER = ['deployments.apps', 'statefulsets.apps', 'daemonsets.apps', 'cronjobs.batch', 'jobs.batch', 'services', 'ingresses.networking.k8s.io', 'pods', 'configmaps', 'secrets'];
const rank = (key: string): number => (ORDER.includes(key) ? ORDER.indexOf(key) : ORDER.length);

export async function search(id: string, query: string, namespace: string = ''): Promise<SearchResult> {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
	if (!words.length) return { hits: [], total: 0, failed: 0 };
	const { entries, failed } = await indexOf(sessionOf(id), namespace);
	const hits: { hit: SearchHit; score: number }[] = [];
	for (const { text, images, owned, ...rest } of entries) {
		const found = images.filter(image => words.some(w => inImage(image, w)));
		if (!words.every(w => text.includes(w) || found.some(image => inImage(image, w)))) continue;
		// Fifty pods of one deployment are one answer.
		if (owned && !words.some(w => text.includes(w))) continue;
		const name = rest.ref.name.toLowerCase();
		const score = name === words[0] ? 0 : name.startsWith(words[0]) ? 1 : name.includes(words[0]) ? 2 : 3;
		hits.push({ hit: { ...rest, images: found }, score });
	}
	hits.sort((a, b) => a.score - b.score || rank(a.hit.ref.type) - rank(b.hit.ref.type) || (a.hit.ref.namespace ?? '').localeCompare(b.hit.ref.namespace ?? '') || a.hit.ref.name.localeCompare(b.hit.ref.name));
	return { hits: hits.slice(0, MAX_HITS).map(h => h.hit), total: hits.length, failed };
}
