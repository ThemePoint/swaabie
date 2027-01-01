import type { KubeObject, ObjectRef } from '../../shared/k8s';
import { readAll } from './overview';
import { pathOf } from './resources';
import type { KubeSession } from './sessions';

/** Small helpers for what looks at many kinds at once. */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Any = any;

const META = 'application/json;as=PartialObjectMetadataList;v=v1;g=meta.k8s.io,application/json';
const PAGE = 500;
const MAX = 10_000;

/** All objects of a kind; none when the cluster does not have it, null when it may not be read. */
export async function readKind(session: KubeSession, key: string, namespace?: string, failures?: string[]): Promise<KubeObject[] | null> {
	const type = session.types.get(key);
	if (!type) return [];
	try {
		return await readAll(session, pathOf(type, namespace));
	} catch (err) {
		failures?.push(`${key}: ${(err as Error).message}`);
		return null;
	}
}

/** Only names, labels and annotations: values of secrets never leave the cluster this way. */
export async function readMeta(session: KubeSession, key: string, namespace?: string, query: Record<string, string> = {}): Promise<KubeObject[]> {
	const type = session.types.get(key);
	if (!type) return [];
	const items: KubeObject[] = [];
	let next: string | undefined;
	do {
		const page = await session.http.json<{ items: KubeObject[]; metadata?: { continue?: string } }>(pathOf(type, namespace), { accept: META, query: { ...query, limit: PAGE, continue: next } });
		items.push(...page.items);
		next = page.metadata?.continue || undefined;
	} while (next && items.length < MAX);
	return items;
}

export const refOf = (type: string, o: KubeObject): ObjectRef => ({ type, ...(o.metadata.namespace ? { namespace: o.metadata.namespace as string } : {}), name: o.metadata.name });

export const podSpecOf = (o: KubeObject): Any => o.spec?.jobTemplate?.spec?.template?.spec ?? o.spec?.template?.spec ?? (o.spec?.containers ? o.spec : undefined);
export const podLabelsOf = (o: KubeObject): Record<string, string> => (o.spec?.jobTemplate?.spec?.template ?? o.spec?.template)?.metadata?.labels ?? (o.spec?.containers ? (o.metadata.labels ?? {}) : {});
export const allContainers = (spec: Any): Any[] => [...(spec?.initContainers ?? []), ...(spec?.containers ?? [])];
export const isReady = (pod: KubeObject): boolean => !pod.metadata.deletionTimestamp && !!pod.status?.conditions?.some((c: Any) => c.type === 'Ready' && c.status === 'True');

export interface ConfigUse {
	type: 'configmaps' | 'secrets' | 'persistentvolumeclaims';
	name: string;
	optional: boolean;
	/** A key that is asked for by name. */
	key?: string;
}
/** ConfigMaps, secrets and claims a pod spec names, each way it can. */
export function usesOf(spec: Any, extra: string[] = []): ConfigUse[] {
	const uses: ConfigUse[] = [];
	const add = (type: ConfigUse['type'], name: string | undefined, optional: unknown, key?: string): void => void (name && uses.push({ type, name, optional: !!optional, ...(key ? { key } : {}) }));
	for (const c of allContainers(spec)) {
		for (const e of c.envFrom ?? []) {
			add('configmaps', e.configMapRef?.name, e.configMapRef?.optional);
			add('secrets', e.secretRef?.name, e.secretRef?.optional);
		}
		for (const e of c.env ?? []) {
			const from = e.valueFrom ?? {};
			add('configmaps', from.configMapKeyRef?.name, from.configMapKeyRef?.optional, from.configMapKeyRef?.key);
			add('secrets', from.secretKeyRef?.name, from.secretKeyRef?.optional, from.secretKeyRef?.key);
		}
	}
	for (const v of spec?.volumes ?? []) {
		add('configmaps', v.configMap?.name, v.configMap?.optional);
		add('secrets', v.secret?.secretName, v.secret?.optional);
		add('persistentvolumeclaims', v.persistentVolumeClaim?.claimName, false);
		for (const s of v.projected?.sources ?? []) {
			if (s.configMap?.name !== 'kube-root-ca.crt') add('configmaps', s.configMap?.name, s.configMap?.optional);
			add('secrets', s.secret?.name, s.secret?.optional);
		}
	}
	// A missing pull secret is passed over by Kubernetes, unless the image needs it.
	for (const s of spec?.imagePullSecrets ?? []) add('secrets', s.name, true);
	for (const name of extra) add('persistentvolumeclaims', name, false);
	return uses;
}
