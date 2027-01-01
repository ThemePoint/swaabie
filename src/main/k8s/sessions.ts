import { KubeConfig } from '@kubernetes/client-node';
import type { Cluster } from '../../shared/ipc';
import type { ConnectResult, ResourceType } from '../../shared/k8s';
import { getVaultData, secretKeys } from '../storage/vaultStore';
import { attemptLog, connectionLog } from '../logger';
import { discover } from './discovery';
import { ApiError, explain, KubeHttp } from './http';

/** A connected cluster. Everything that lives as long as the connection (streams, forwards) hooks into `closers`. */
export interface KubeSession {
	id: string;
	server: string;
	config: KubeConfig;
	http: KubeHttp;
	types: Map<string, ResourceType>;
	closers: Set<() => void>;
	/** What connecting found, for a window that loads again. */
	found: Omit<ConnectResult, 'types'>;
}

const sessions = new Map<string, KubeSession>();
/** Attempts under way; a newer one, or disconnecting, cancels them. */
const attempts = new Map<string, AbortController>();

export function clusterOf(id: string): Cluster {
	const cluster = getVaultData().clusters.find(c => c.id === id);
	if (!cluster) throw new Error(`Unknown cluster: ${id}`);
	return cluster;
}

export function sessionOf(id: string): KubeSession {
	const session = sessions.get(id);
	if (!session) throw new Error('This cluster is not connected');
	return session;
}

export const isConnected = (id: string): boolean => sessions.has(id);
/** False once a session was closed, also when the cluster was connected again since. */
export const isCurrent = (session: KubeSession): boolean => [...sessions.values()].includes(session);

/** The session, for something that changes the cluster. Read-only clusters refuse here, whatever the window asks. */
export function writableSession(id: string): KubeSession {
	if (clusterOf(id).readOnly) throw new Error('This cluster is set to read-only in Swaabie');
	return sessionOf(id);
}

export function typeOf(session: KubeSession, key: string): ResourceType {
	const type = session.types.get(key);
	if (!type) throw new Error(`The cluster does not serve ${key}`);
	return type;
}

function distributionOf(version: string, server: string): string | null {
	if (/-gke\./.test(version)) return 'GKE';
	if (/-eks-/.test(version)) return 'EKS';
	if (/\.azmk8s\.io/.test(server)) return 'AKS';
	if (/\+k3s/.test(version)) return 'k3s';
	if (/\+rke2/.test(version)) return 'RKE2';
	if (/\+k0s/.test(version)) return 'k0s';
	if (/\.k8s\.ondigitalocean\.com/.test(server)) return 'DigitalOcean';
	return null;
}

async function readNamespaces(session: Pick<KubeSession, 'http'>, signal?: AbortSignal): Promise<string[]> {
	try {
		const list = await session.http.json<{ items: { metadata: { name: string } }[] }>('/api/v1/namespaces', { signal, accept: 'application/json;as=PartialObjectMetadataList;v=v1;g=meta.k8s.io' });
		return list.items.map(n => n.metadata.name).sort();
	} catch (err) {
		// Many users may not list namespaces; the one set for the cluster still works.
		if (err instanceof ApiError && err.status === 403) return [];
		throw err;
	}
}
export const namespaces = (id: string): Promise<string[]> => readNamespaces(sessionOf(id));

export async function connect(id: string): Promise<ConnectResult> {
	const cluster = clusterOf(id);
	await disconnect(id);
	const attempt = new AbortController();
	attempts.set(id, attempt);
	const { signal } = attempt;
	const steps = attemptLog(id);
	steps.start(`connecting to ${cluster.server}`);
	let http: KubeHttp | null = null;
	try {
		const kubeconfig = getVaultData().secrets[secretKeys.kubeconfig(id)];
		if (!kubeconfig) throw new Error('The kubeconfig of this cluster is missing. Please enter its access again.');
		const config = new KubeConfig();
		config.loadFromString(kubeconfig);
		http = new KubeHttp(config);
		if (cluster.auth === 'exec') steps.info(`signing in with ${cluster.authCommand}`);
		const version = await http.json<{ gitVersion: string }>('/version', { signal });
		// A second request on the open connection: the round trip without sign-in and TLS.
		const started = performance.now();
		await http.json('/version', { signal });
		const latencyMs = Math.max(1, Math.round(performance.now() - started));
		steps.ok(`API server answered: Kubernetes ${version.gitVersion}`);
		// /version is open to everyone by default, so the credentials show their worth only now.
		const types = await discover(http, signal);
		const names = await readNamespaces({ http }, signal);
		steps.ok(`${types.length} resource types, ${names.length ? `${names.length} namespaces` : 'namespaces may not be listed'}`);
		if (signal.aborted) throw new Error('Cancelled');
		const found = { version: version.gitVersion, distribution: distributionOf(version.gitVersion, cluster.server), latencyMs, namespaces: names };
		sessions.set(id, { id, server: cluster.server, config, http, types: new Map(types.map(t => [t.key, t])), closers: new Set(), found });
		steps.done(`connected in ${latencyMs} ms round trip`);
		return { ...found, types };
	} catch (err) {
		http?.close();
		const message = signal.aborted ? 'Cancelled' : explain(err, cluster.server);
		steps.fail(message);
		throw new Error(message);
	} finally {
		if (attempts.get(id) === attempt) attempts.delete(id);
	}
}

/** The live connections: a reloaded window takes them over instead of starting without any. */
export const connected = (): Record<string, ConnectResult> => Object.fromEntries([...sessions].map(([id, s]) => [id, { ...s.found, types: [...s.types.values()] }]));

export async function disconnect(id: string): Promise<void> {
	attempts.get(id)?.abort();
	attempts.delete(id);
	const session = sessions.get(id);
	if (!session) return;
	sessions.delete(id);
	for (const close of [...session.closers]) close();
	session.http.close();
	connectionLog(id).info('Disconnected');
}

export async function disconnectAll(): Promise<void> {
	await Promise.all([...new Set([...sessions.keys(), ...attempts.keys()])].map(disconnect));
}

/** Runs a request and turns its failure into words (IPC only carries the message). */
export async function told<T>(id: string, run: () => Promise<T>): Promise<T> {
	try {
		return await run();
	} catch (err) {
		throw new Error(explain(err, clusterOf(id).server));
	}
}
