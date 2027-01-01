import { ipcMain, type WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { FILES, HELPER_CONTAINER, HELPER_ROOT, type HelperResult, type VolumePlace, type VolumeReport } from '../../shared/files';
import type { KubeObject } from '../../shared/k8s';
import { connectionLog } from '../logger';
import { ApiError, explain, KubeHttp } from './http';
import { readKind, type Any } from './read';
import { pathOf } from './resources';
import { clusterOf, sessionOf, told, typeOf, writableSession, type KubeSession } from './sessions';

/**
 * The files of a volume claim: through a container that has it mounted, or else through a small pod
 * made for it. That pod mounts the volume read-only and goes away again with the panel, the connection
 * or the app; should all of that fail, it ends by itself.
 */

const LABEL = 'swaabie-files';
const HELPER_SECONDS = 3600;
const START_MS = 180_000;
/** An autoscaler or a volume still being detached needs a moment before "does not fit" is the answer. */
const UNSCHEDULED_MS = 30_000;
const POLL_MS = 700;
const IMAGE = /^[a-zA-Z0-9][\w.\-/:@]{0,500}$/;

const isHelper = (pod: KubeObject): boolean => pod.metadata.labels?.['app.kubernetes.io/name'] === LABEL && pod.metadata.labels?.['app.kubernetes.io/managed-by'] === 'swaabie';
const isOver = (pod: KubeObject): boolean => ['Succeeded', 'Failed'].includes(pod.status?.phase);
/** The names of a pod's volumes that are this claim; a claim made for a pod is named after both. */
const volumesOf = (pod: KubeObject, claim: string): string[] => ((pod.spec?.volumes ?? []) as Any[]).filter(v => v.persistentVolumeClaim?.claimName === claim || (v.ephemeral && `${pod.metadata.name}-${v.name}` === claim)).map(v => v.name);

interface Found {
	pods: KubeObject[];
	claim: KubeObject;
}
async function look(session: KubeSession, namespace: string, claim: string): Promise<Found> {
	const failures: string[] = [];
	const [object, pods] = await Promise.all([session.http.json<KubeObject>(pathOf(typeOf(session, 'persistentvolumeclaims'), namespace, claim)), readKind(session, 'pods', namespace, failures)]);
	// Not knowing who uses it, the helper might go to the wrong node.
	if (!pods) throw new Error(failures[0]);
	return { claim: object, pods: pods.filter(p => !isOver(p) && volumesOf(p, claim).length) };
}

function helperFor(id: string, { claim, pods }: Found): VolumeReport['helper'] {
	if (claim.spec?.volumeMode === 'Block') return 'block';
	// Mounting it would be the first use, for which the cluster makes the disk.
	if (claim.status?.phase !== 'Bound' || claim.metadata.deletionTimestamp) return 'unbound';
	if (clusterOf(id).readOnly) return 'readOnlyCluster';
	return pods.length && (claim.spec?.accessModes ?? []).includes('ReadWriteOncePod') ? 'exclusive' : 'ok';
}

async function report(id: string, namespace: string, claim: string): Promise<VolumeReport> {
	const found = await look(sessionOf(id), namespace, claim);
	const places = found.pods
		.filter(p => !isHelper(p) && !p.metadata.deletionTimestamp)
		.flatMap(pod => {
			const names = volumesOf(pod, claim);
			const running = new Set([...(pod.status?.containerStatuses ?? []), ...(pod.status?.initContainerStatuses ?? [])].filter((c: Any) => c.state?.running).map((c: Any) => c.name));
			return ([...(pod.spec?.containers ?? []), ...(pod.spec?.initContainers ?? [])] as Any[])
				.filter(c => running.has(c.name))
				.flatMap(c =>
					((c.volumeMounts ?? []) as Any[])
						.filter(m => names.includes(m.name))
						.map((m): VolumePlace => ({
							pod: pod.metadata.name,
							container: c.name,
							root: `/${String(m.mountPath).replace(/^\/+|\/+$/g, '')}`,
							part: m.subPath || m.subPathExpr || null,
							readOnly: !!m.readOnly,
						})),
				);
		})
		// Those that show all of it first.
		.sort((a, b) => Number(!!a.part) - Number(!!b.part) || a.pod.localeCompare(b.pod));
	return { places, helper: helperFor(id, found) };
}

// ---- the helper ----

function helperPod(name: string, namespace: string, claim: string, image: string, node: string | null, user: number | null): object {
	return {
		apiVersion: 'v1',
		kind: 'Pod',
		metadata: {
			name,
			namespace,
			labels: { 'app.kubernetes.io/name': LABEL, 'app.kubernetes.io/managed-by': 'swaabie', 'sidecar.istio.io/inject': 'false' },
			annotations: { 'linkerd.io/inject': 'disabled' },
		},
		spec: {
			restartPolicy: 'Never',
			nodeSelector: { 'kubernetes.io/os': 'linux' },
			activeDeadlineSeconds: HELPER_SECONDS,
			terminationGracePeriodSeconds: 1,
			automountServiceAccountToken: false,
			enableServiceLinks: false,
			// A disk for one node at a time can only be mounted where it is already.
			...(node
				? {
						affinity: { nodeAffinity: { requiredDuringSchedulingIgnoredDuringExecution: { nodeSelectorTerms: [{ matchFields: [{ key: 'metadata.name', operator: 'In', values: [node] }] }] } } },
						tolerations: [{ operator: 'Exists' }],
					}
				: {}),
			// No fsGroup: it would change the owner of every file on the volume.
			securityContext: { seccompProfile: { type: 'RuntimeDefault' }, ...(user === null ? { runAsUser: 0 } : { runAsNonRoot: true, runAsUser: user }) },
			containers: [
				{
					name: HELPER_CONTAINER,
					image,
					command: ['sleep', String(HELPER_SECONDS)],
					resources: { requests: { cpu: '10m', memory: '16Mi' }, limits: { cpu: '200m', memory: '64Mi' } },
					securityContext: {
						allowPrivilegeEscalation: false,
						readOnlyRootFilesystem: true,
						// Reading what belongs to others; the mount keeps it from writing.
						capabilities: { drop: ['ALL'], ...(user === null ? { add: ['DAC_OVERRIDE'] } : {}) },
					},
					volumeMounts: [{ name: 'volume', mountPath: HELPER_ROOT, readOnly: true }],
				},
			],
			volumes: [{ name: 'volume', persistentVolumeClaim: { claimName: claim } }],
		},
	};
}

interface Helper {
	abort: AbortController;
	/** Set once the pod may exist. */
	remove: (() => Promise<void>) | null;
	release: () => void;
}
const helpers = new Map<string, Helper>();
/** Under way: removing a helper, or creating one, which would have to be removed again. */
const removals = new Set<Promise<unknown>>();

/** On a connection of its own, because the one of the session may just be closing. */
async function remove(session: KubeSession, path: string, label: string): Promise<void> {
	const http = new KubeHttp(session.config);
	try {
		for (let attempt = 1; ; attempt++) {
			try {
				await http.json(path, { method: 'DELETE', timeoutMs: 10_000 });
				return connectionLog(session.id).info(`Removed the helper pod ${label}`);
			} catch (err) {
				if (err instanceof ApiError && err.status === 404) return;
				if (attempt === 3) return connectionLog(session.id).warn(`Could not remove the helper pod ${label}, it ends by itself within an hour: ${explain(err, session.server)}`);
				await sleep(500 * attempt);
			}
		}
	} finally {
		http.close();
	}
}
function closeHelper(helperId: string): Promise<void> {
	const helper = helpers.get(helperId);
	if (!helper) return Promise.resolve();
	helpers.delete(helperId);
	helper.abort.abort();
	helper.release();
	if (!helper.remove) return Promise.resolve();
	return tracked(helper.remove());
}
function tracked<T>(work: Promise<T>): Promise<T> {
	removals.add(work);
	return work.finally(() => removals.delete(work));
}
/** What quitting should wait for a moment. */
export const helperRemovals = (): Promise<unknown> | null => (removals.size ? Promise.allSettled([...removals]) : null);

const bad = (reason: Extract<HelperResult, { ok: false }>['reason'], message: string = ''): HelperResult => ({ ok: false, reason, message });

async function waitFor(session: KubeSession, path: string, signal: AbortSignal): Promise<HelperResult | null> {
	const started = Date.now();
	let last = '';
	while (Date.now() - started < START_MS) {
		if (signal.aborted) return bad('cancelled');
		const pod = await session.http.json<KubeObject>(path);
		const status = pod.status ?? {};
		const own = (status.containerStatuses ?? []).find((c: Any) => c.name === HELPER_CONTAINER)?.state ?? {};
		if (own.running) return null;
		if (isOver(pod) || own.terminated) return bad('failed', own.terminated?.message || own.terminated?.reason || status.message || status.reason || '');
		const waiting = own.waiting ?? {};
		if (/^(ErrImagePull|ImagePullBackOff|InvalidImageName|ErrImageNeverPull|RegistryUnavailable)$/.test(waiting.reason ?? '')) return bad('image', waiting.message ?? '');
		if (/^(CreateContainerConfigError|CreateContainerError|RunContainerError)$/.test(waiting.reason ?? '')) return bad('failed', waiting.message ?? waiting.reason);
		const scheduled = (status.conditions ?? []).find((c: Any) => c.type === 'PodScheduled');
		if (scheduled?.status === 'False' && Date.now() - started > UNSCHEDULED_MS) return bad('unschedulable', scheduled.message ?? '');
		last = waiting.message || scheduled?.message || waiting.reason || '';
		await sleep(POLL_MS, undefined, { signal }).catch(() => undefined);
	}
	return bad('timeout', last);
}

async function openHelper(id: string, helperId: string, namespace: string, claim: string, image: string, own: (close: () => void) => void): Promise<HelperResult> {
	const session = writableSession(id);
	if (!IMAGE.test(image)) return bad('image', image);
	const close = (): void => void closeHelper(helperId);
	const helper: Helper = { abort: new AbortController(), remove: null, release: () => session.closers.delete(close) };
	const { signal } = helper.abort;
	helpers.set(helperId, helper);
	session.closers.add(close);
	own(close);
	try {
		const found = await look(session, namespace, claim);
		if (helperFor(id, found) !== 'ok') throw new Error('This volume cannot be mounted a second time');
		if (signal.aborted) return bad('cancelled');
		const modes: string[] = found.claim.status?.accessModes ?? found.claim.spec?.accessModes ?? [];
		const user = found.pods.find(p => p.spec?.nodeName);
		const shared = modes.some(m => m === 'ReadWriteMany' || m === 'ReadOnlyMany');
		const node = user && !shared ? (user.spec.nodeName as string) : null;

		const name = `${LABEL}-${randomUUID().slice(0, 8)}`;
		const pods = pathOf(typeOf(session, 'pods'), namespace);
		const path = `${pods}/${name}`;
		// Known before it is asked for: closing in between removes it as well.
		const removeIt = (): Promise<void> => remove(session, path, `${namespace}/${name}`);
		const create = async (as: number | null): Promise<unknown> => session.http.json(pods, { method: 'POST', body: helperPod(name, namespace, claim, image, node, as), query: { fieldManager: 'swaabie' } });
		// Left behind by an app that could not clean up, and long over.
		const old = (await readKind(session, 'pods', namespace)) ?? [];
		for (const pod of old.filter(p => isHelper(p) && isOver(p))) void tracked(remove(session, `${pods}/${pod.metadata.name}`, `${namespace}/${pod.metadata.name}`));
		const start = async (): Promise<HelperResult | null> => {
			try {
				await create(null).catch(async (err: unknown) => {
					if (!(err instanceof ApiError && err.status === 403 && /PodSecurity|security ?context|securityContext|runAsNonRoot|capabilit/i.test(err.message))) throw err;
					// Where nothing may run as root: as the user of whoever uses the volume, or nobody.
					const used = user?.spec?.containers?.[0]?.securityContext?.runAsUser ?? user?.spec?.securityContext?.runAsUser;
					return create(used || 65534);
				});
			} catch (err) {
				// It may have arrived all the same, when only the answer got lost.
				if (!(err instanceof ApiError)) await removeIt();
				return signal.aborted ? bad('cancelled') : bad('refused', explain(err, session.server));
			}
			if (signal.aborted) {
				await removeIt();
				return bad('cancelled');
			}
			helper.remove = removeIt;
			return null;
		};
		const refused = await tracked(start());
		if (refused) return refused;
		connectionLog(id).info(`Started the helper pod ${namespace}/${name} to read the volume claim ${claim}`);
		const problem = await waitFor(session, path, signal).catch((err: unknown) => (signal.aborted ? bad('cancelled') : bad('failed', explain(err, session.server))));
		if (!problem) return { ok: true, pod: name };
		await closeHelper(helperId);
		return problem;
	} finally {
		if (!helper.remove) await closeHelper(helperId);
	}
}

/** `own` removes the helper when its window reloads or closes. */
export function registerVolumesIpc(own: (contents: WebContents, close: () => void) => void): void {
	ipcMain.handle(FILES.VOLUME, (_e, id: string, namespace: string, claim: string) => told(id, () => report(id, namespace, claim)));
	ipcMain.handle(FILES.HELPER_OPEN, (e, id: string, helperId: string, namespace: string, claim: string, image: string) => told(id, () => openHelper(id, helperId, namespace, claim, image, close => own(e.sender, close))));
	ipcMain.handle(FILES.HELPER_CLOSE, (_e, helperId: string) => closeHelper(helperId));
}
