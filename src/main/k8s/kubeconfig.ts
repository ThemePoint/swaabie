import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse, stringify } from 'yaml';
import type { ClusterAuth, KubeContextInfo, ManualAccess } from '../../shared/ipc';
import { expandHome } from '../platform';

/**
 * Reads kubeconfigs and cuts them into one small, self-contained kubeconfig per context: one cluster, one
 * user, one context, with certificate and key files read in. That piece goes into the vault, so a cluster
 * keeps working when the original file is moved or rewritten.
 */

type Dict = Record<string, unknown>;
const dict = (value: unknown): Dict => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Dict) : {});
const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);

export interface KubeContext extends Omit<KubeContextInfo, 'known'> {
	kubeconfig: string;
	/** Fetches the kubeconfig when the cluster is imported (AKS), instead of `kubeconfig`. */
	load?: () => Promise<KubeContext>;
}

/** The files kubectl would use: $KUBECONFIG (several, separated), else ~/.kube/config. */
export function defaultKubeconfigFiles(): string[] {
	const fromEnv = (process.env.KUBECONFIG ?? '').split(path.delimiter).filter(Boolean).map(expandHome);
	const files = fromEnv.length ? fromEnv : [path.join(os.homedir(), '.kube', 'config')];
	return files.filter(f => fs.existsSync(f));
}

function authOf(user: Dict): { auth: ClusterAuth; authCommand?: string } {
	const exec = dict(user.exec);
	if (text(exec.command)) return { auth: 'exec', authCommand: text(exec.command) };
	if (user['auth-provider']) return { auth: 'oidc' };
	if (user.token || user.tokenFile) return { auth: 'token' };
	if (user['client-certificate-data']) return { auth: 'cert' };
	if (user.username) return { auth: 'basic' };
	return { auth: 'none' };
}

/** Replaces `<key>: file` by `<key>-data: base64`. Relative paths count from the kubeconfig's folder, as in kubectl. */
function embedFiles(source: Dict, keys: string[], dir: string | null): Dict {
	const out = { ...source };
	for (const key of keys) {
		const file = text(out[key]);
		delete out[key];
		if (!file || out[`${key}-data`]) continue;
		const full = expandHome(file);
		if (!path.isAbsolute(full) && !dir) throw new Error(`${key} is a relative path (${file}); import the kubeconfig as a file`);
		out[`${key}-data`] = fs.readFileSync(path.resolve(dir ?? '/', full)).toString('base64');
	}
	return out;
}

/** A kubeconfig with just this cluster and user. */
export const assemble = (name: string, cluster: Dict, user: Dict, namespace?: string): string =>
	stringify(
		{
			apiVersion: 'v1',
			kind: 'Config',
			'current-context': name,
			clusters: [{ name, cluster }],
			users: [{ name, user }],
			contexts: [{ name, context: { cluster: name, user: name, ...(namespace ? { namespace } : {}) } }],
		},
		{ lineWidth: 0 },
	);

/** The client refuses plain http unless certificate checks are off, which mean nothing there anyway (kubectl proxy). */
const withHttp = (cluster: Dict, server: string): Dict => (server.startsWith('http://') ? { ...cluster, 'insecure-skip-tls-verify': true } : cluster);

/** `dir`: the folder of the file, for relative paths; null for pasted text. */
export function readKubeconfig(content: string, dir: string | null): KubeContext[] {
	let doc: Dict;
	try {
		doc = dict(parse(content));
	} catch (err) {
		throw new Error(`This is not valid YAML: ${(err as Error).message.split('\n')[0]}`);
	}
	if (!Array.isArray(doc.contexts) || !Array.isArray(doc.clusters)) throw new Error('This is not a kubeconfig: it has no clusters or contexts');
	const named = (list: unknown, key: string): Map<string, Dict> => new Map((Array.isArray(list) ? list : []).map(item => [String(dict(item).name), dict(dict(item)[key])]));
	const clusters = named(doc.clusters, 'cluster');
	const users = named(doc.users, 'user');
	return [...named(doc.contexts, 'context')].map(([name, context], i): KubeContext => {
		const base = { key: String(i), context: name, namespace: text(context.namespace) };
		const cluster = clusters.get(String(context.cluster));
		const server = text(cluster?.server);
		if (!cluster || !server || !/^https?:\/\//.test(server)) return { ...base, server: server ?? '', auth: 'none', problem: `cluster "${String(context.cluster)}" is missing or has no server`, kubeconfig: '' };
		const rawUser = users.get(String(context.user)) ?? {};
		try {
			const user = embedFiles(rawUser, ['client-certificate', 'client-key'], dir);
			const tokenFile = text(user.tokenFile);
			// Token files are rotated by whoever writes them, so they stay files.
			if (tokenFile) user.tokenFile = path.resolve(dir ?? os.homedir(), expandHome(tokenFile));
			const exec = dict(user.exec);
			const command = text(exec.command);
			if (command && /[\\/]/.test(command) && !path.isAbsolute(command) && dir) user.exec = { ...exec, command: path.resolve(dir, command) };
			return { ...base, server, ...authOf(user), kubeconfig: assemble(name, withHttp(embedFiles(cluster, ['certificate-authority'], dir), server), user, base.namespace) };
		} catch (err) {
			return { ...base, server, ...authOf(rawUser), problem: (err as Error).message, kubeconfig: '' };
		}
	});
}

/** A kubeconfig from a server address and a token. */
export function manualKubeconfig(access: ManualAccess): { kubeconfig: string; server: string; auth: ClusterAuth } {
	const server = access.server.trim().replace(/\/+$/, '');
	if (!/^https?:\/\/[^\s/]+/.test(server)) throw new Error('The server must be a URL like https://10.0.0.1:6443');
	const token = access.token.trim();
	if (/\s/.test(token)) throw new Error('The token must not contain spaces or line breaks');
	const ca = access.ca.trim();
	if (ca && !ca.includes('-----BEGIN CERTIFICATE-----')) throw new Error('The CA certificate must be in PEM format');
	const cluster: Dict = { server };
	if (access.skipTlsVerify) cluster['insecure-skip-tls-verify'] = true;
	else if (ca) cluster['certificate-authority-data'] = Buffer.from(`${ca}\n`).toString('base64');
	return { kubeconfig: assemble('swaabie', withHttp(cluster, server), token ? { token } : {}), server, auth: token ? 'token' : 'none' };
}
