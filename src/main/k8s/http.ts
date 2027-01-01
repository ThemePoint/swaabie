import http from 'node:http';
import https from 'node:https';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import type { Readable } from 'node:stream';
import type { KubeConfig } from '@kubernetes/client-node';

/** An answer of the API server that is not 2xx, with the message of its Status object. */
export class ApiError extends Error {
	constructor(
		readonly status: number,
		message: string,
		readonly reason?: string,
	) {
		super(message);
	}
}

export interface RequestOptions {
	method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
	query?: Record<string, string | number | boolean | undefined>;
	body?: unknown;
	contentType?: string;
	accept?: string;
	signal?: AbortSignal;
	timeoutMs?: number;
}

/** Waiting for a sign-in program (it may open a browser) is not cut off with the request's own timeout. */
const AUTH_TIMEOUT_MS = 90_000;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_ERROR_BYTES = 256 * 1024;

/** HTTP to one cluster: signs in as its kubeconfig says and keeps connections open between requests. */
export class KubeHttp {
	private readonly agent: http.Agent;
	private readonly base: URL;
	private readonly proxied: boolean;

	constructor(private readonly config: KubeConfig) {
		const cluster = config.getCurrentCluster();
		if (!cluster) throw new Error('The kubeconfig has no cluster');
		this.base = new URL(cluster.server);
		this.proxied = !!cluster.proxyUrl;
		const options = { keepAlive: true, maxSockets: 12 };
		this.agent = this.base.protocol === 'http:' ? new http.Agent(options) : new https.Agent(options);
	}

	close(): void {
		this.agent.destroy();
	}

	private async authorize(signal?: AbortSignal): Promise<https.RequestOptions> {
		const options: https.RequestOptions = { headers: {} };
		let timer: NodeJS.Timeout | undefined;
		let onAbort: (() => void) | undefined;
		try {
			await Promise.race([
				this.config.applyToHTTPSOptions(options),
				new Promise((_resolve, reject) => {
					timer = setTimeout(() => reject(new Error('The sign-in program did not answer in time')), AUTH_TIMEOUT_MS);
					onAbort = () => reject(new Error('Cancelled'));
					signal?.addEventListener('abort', onAbort, { once: true });
				}),
			]);
		} finally {
			clearTimeout(timer);
			if (onAbort) signal?.removeEventListener('abort', onAbort);
		}
		if (!this.proxied) options.agent = this.agent;
		return options;
	}

	/** The raw response, for streams; the caller reads (or destroys) it. */
	async open(path: string, options: RequestOptions = {}): Promise<http.IncomingMessage> {
		const auth = await this.authorize(options.signal);
		const url = new URL(this.base.pathname.replace(/\/+$/, '') + path, this.base);
		for (const [key, value] of Object.entries(options.query ?? {})) if (value !== undefined) url.searchParams.set(key, String(value));
		const body = options.body === undefined ? undefined : typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
		const headers: http.OutgoingHttpHeaders = { ...(auth.headers as http.OutgoingHttpHeaders), Accept: options.accept ?? 'application/json', 'User-Agent': 'swaabie' };
		if (body !== undefined) {
			headers['Content-Type'] = options.contentType ?? 'application/json';
			headers['Content-Length'] = Buffer.byteLength(body);
		}
		const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
			const client = url.protocol === 'http:' ? http : https;
			const request = client.request(url, { ...auth, method: options.method ?? 'GET', headers, signal: options.signal }, resolve);
			request.setTimeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS, () => request.destroy(Object.assign(new Error('The API server did not answer in time'), { code: 'ETIMEDOUT' })));
			request.on('error', reject);
			request.end(body);
		});
		const status = response.statusCode ?? 0;
		if (status >= 200 && status < 300) return response;
		const raw = (await readAll(response, MAX_ERROR_BYTES)).toString('utf8');
		let message = raw.trim().slice(0, 500) || (response.statusMessage ?? '');
		let reason: string | undefined;
		try {
			const parsed = JSON.parse(raw) as { message?: string; reason?: string };
			message = parsed.message || message;
			reason = parsed.reason;
		} catch {
			// Not a Status object (a proxy's or load balancer's page).
		}
		throw new ApiError(status, message || `HTTP ${status}`, reason);
	}

	async json<T>(path: string, options: RequestOptions = {}): Promise<T> {
		const response = await this.open(path, options);
		const raw = (await readAll(response)).toString('utf8');
		const value = (raw ? JSON.parse(raw) : null) as { items?: unknown } | null;
		// An empty list may arrive as null.
		if (value?.items === null) value.items = [];
		return value as T;
	}
}

function readAll(response: http.IncomingMessage, max: number = Infinity): Promise<Buffer> {
	const encoding = response.headers['content-encoding'];
	const stream: Readable = encoding === 'gzip' ? response.pipe(createGunzip()) : encoding === 'deflate' ? response.pipe(createInflate()) : encoding === 'br' ? response.pipe(createBrotliDecompress()) : response;
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let size = 0;
		stream.on('data', (chunk: Buffer) => {
			size += chunk.length;
			if (size <= max) chunks.push(chunk);
		});
		stream.on('end', () => resolve(Buffer.concat(chunks)));
		stream.on('error', reject);
		response.on('error', reject);
		response.on('aborted', () => reject(new Error('The connection was closed')));
	});
}

const INSTALL_HINTS: Record<string, string> = {
	'gke-gcloud-auth-plugin': 'gcloud components install gke-gcloud-auth-plugin',
	aws: 'https://aws.amazon.com/cli/',
	kubelogin: 'https://azure.github.io/kubelogin/',
	'kubectl-oidc_login': 'kubectl krew install oidc-login',
};

/** What went wrong, in words that say what to do. */
export function explain(err: unknown, server: string): string {
	const e = err as NodeJS.ErrnoException & { errors?: Error[]; path?: string; syscall?: string };
	const host = server.replace(/^https?:\/\//, '');
	if (err instanceof ApiError) {
		if (err.status === 401) return `The cluster rejected the credentials (401). They may have expired. ${err.message}`;
		if (err.status === 403) return `Not allowed (403): ${err.message}`;
		return `${err.message} (${err.status})`;
	}
	if (e.code === 'ENOENT' && e.syscall?.startsWith('spawn')) {
		const command = (e.path ?? '').split(/[\\/]/).pop() ?? '';
		return `The sign-in program ${command} was not found.${INSTALL_HINTS[command] ? ` Install it: ${INSTALL_HINTS[command]}` : ''}`;
	}
	if (e.code === 'ECONNREFUSED') return `${host} refused the connection. Is the cluster running?`;
	if (e.code === 'ENOTFOUND' || e.code === 'EAI_AGAIN') return `The host name of ${host} could not be resolved. Is a VPN needed?`;
	if (e.code === 'ETIMEDOUT' || e.code === 'EHOSTUNREACH' || e.code === 'ENETUNREACH') return `${host} did not answer. Is a VPN needed, or is your IP address not allowed?`;
	if (e.code === 'CERT_HAS_EXPIRED') return `The certificate of ${host} has expired.`;
	if (e.code === 'ERR_TLS_CERT_ALTNAME_INVALID') return `The certificate of ${host} was issued for another name.`;
	if (e.code && /SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER/.test(e.code)) return `The certificate of ${host} is not trusted: its CA is missing in the kubeconfig.`;
	if (e.errors?.length) return explain(e.errors[0], server);
	return (e.message || String(err)).trim() || 'Unknown error';
}
