import { parse } from 'yaml';
import type { CloudProvider, CloudProviderInfo } from '../../shared/ipc';
import { assemble, readKubeconfig, type KubeContext } from '../k8s/kubeconfig';
import { findTool, pooled, runJson, runTool } from './cloudTools';
import { forgetGoogleToken, GoogleError, googleGet } from './googleApi';

/**
 * Finds the Kubernetes clusters of a cloud account. Signing in stays with gcloud, aws and az: Swaabie uses the
 * sign-in they have and stores none of it. Only reads; the kubeconfig files of these tools are not touched.
 */

export interface CloudResult {
	contexts: KubeContext[];
	/** What could not be looked at, e.g. a project without access. */
	failures: string[];
	/** A program that connecting needs but that is not installed. */
	missingTool?: { name: string; install: string };
}

const CLI: Record<CloudProvider, { command: string; title: string }> = {
	google: { command: 'gcloud', title: 'gcloud CLI' },
	aws: { command: 'aws', title: 'AWS CLI' },
	azure: { command: 'az', title: 'Azure CLI' },
};

export const cloudProviders = (): CloudProviderInfo[] => (Object.keys(CLI) as CloudProvider[]).map(id => ({ id, tool: CLI[id].title, installed: !!findTool(CLI[id].command) }));

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const missing = (name: string, install: string): Pick<CloudResult, 'missingTool'> => (findTool(name) ? {} : { missingTool: { name, install } });

/** The clusters in a fixed order, numbered for the import request. Finding nothing because everything failed is an error. */
function collect(results: PromiseSettledResult<KubeContext[]>[], names: string[]): Pick<CloudResult, 'contexts' | 'failures'> {
	const contexts = results.flatMap(r => (r.status === 'fulfilled' ? r.value : []));
	const failures = results.flatMap((r, i) => {
		const message = r.status === 'rejected' ? messageOf(r.reason) : null;
		return message === null ? [] : [`${names[i]}: ${message}`];
	});
	if (!contexts.length && failures.length && failures.length === results.length) throw new Error(failures[0]);
	contexts.sort((a, b) => (a.scope ?? '').localeCompare(b.scope ?? '') || a.context.localeCompare(b.context));
	return { contexts: contexts.map((c, i) => ({ ...c, key: String(i) })), failures };
}

// ---- Google Cloud ----

interface GkeCluster {
	name: string;
	location: string;
	endpoint?: string;
	masterAuth?: { clusterCaCertificate?: string };
	controlPlaneEndpointsConfig?: {
		dnsEndpointConfig?: { endpoint?: string; allowExternalTraffic?: boolean };
		ipEndpointsConfig?: { enabled?: boolean; enablePublicEndpoint?: boolean };
	};
}

async function google(): Promise<CloudResult> {
	forgetGoogleToken();
	const projects: string[] = [];
	let page = '';
	do {
		const list = await googleGet<{ projects?: { projectId: string }[]; nextPageToken?: string }>(
			`https://cloudresourcemanager.googleapis.com/v1/projects?filter=lifecycleState:ACTIVE&pageSize=500${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`,
		);
		// `sys-…` are the hidden projects of Apps Script files.
		projects.push(...(list.projects ?? []).map(p => p.projectId).filter(id => !id.startsWith('sys-')));
		page = list.nextPageToken ?? '';
	} while (page);

	const results = await pooled(projects, 12, async project => {
		const { clusters = [] } = await googleGet<{ clusters?: GkeCluster[] }>(`https://container.googleapis.com/v1/projects/${encodeURIComponent(project)}/locations/-/clusters`).catch((err: unknown) => {
			// A project that never turned on Kubernetes has no clusters.
			if (err instanceof GoogleError && err.reasons.includes('SERVICE_DISABLED')) return { clusters: [] };
			throw err;
		});
		return clusters.map(c => gkeContext(project, c));
	});
	return { ...collect(results, projects), ...missing('gke-gcloud-auth-plugin', 'gcloud components install gke-gcloud-auth-plugin') };
}

/** The same entry `gcloud container clusters get-credentials` writes. */
function gkeContext(project: string, c: GkeCluster): KubeContext {
	const context = `gke_${project}_${c.location}_${c.name}`;
	const base = { key: '', context, scope: project, location: c.location, name: c.name, auth: 'exec', authCommand: 'gke-gcloud-auth-plugin' } as const;
	const dns = c.controlPlaneEndpointsConfig?.dnsEndpointConfig;
	const ip = c.controlPlaneEndpointsConfig?.ipEndpointsConfig;
	// Without a public address the DNS endpoint is the way in from outside, when it is open.
	const useDns = !!dns?.endpoint && !!dns.allowExternalTraffic && (!c.endpoint || ip?.enabled === false || ip?.enablePublicEndpoint === false);
	const host = useDns ? dns.endpoint : c.endpoint;
	if (!host) return { ...base, server: '', problem: 'The cluster has no address yet', kubeconfig: '' };
	const server = `https://${host}`;
	const ca = c.masterAuth?.clusterCaCertificate;
	const user = { exec: { apiVersion: 'client.authentication.k8s.io/v1beta1', command: 'gke-gcloud-auth-plugin', provideClusterInfo: true } };
	return { ...base, server, kubeconfig: assemble(context, { server, ...(!useDns && ca ? { 'certificate-authority-data': ca } : {}) }, user) };
}

// ---- AWS ----

/** The profiles of the AWS CLI. Each is an account (or role), so one is chosen before searching. */
export async function awsProfiles(): Promise<string[]> {
	return (await runTool('aws', ['configure', 'list-profiles']))
		.split(/\r?\n/)
		.map(l => l.trim())
		.filter(Boolean);
}

interface EksCluster {
	name: string;
	arn: string;
	endpoint?: string;
	certificateAuthority?: { data?: string };
}

async function aws(profile?: string): Promise<CloudResult> {
	// Without a profile the CLI takes what it finds itself, such as environment variables.
	const account = profile ? ['--profile', profile] : [];
	const call = <T>(args: string[], region?: string): Promise<T> => runJson<T>('aws', [...args, ...account, ...(region ? ['--region', region] : []), '--output', 'json'], { AWS_PAGER: '' });
	const configured = (await runTool('aws', ['configure', 'get', 'region', ...account]).catch(() => '')).trim();
	const failures: string[] = [];
	let regions: string[];
	try {
		regions = (await call<{ Regions: { RegionName: string }[] }>(['ec2', 'describe-regions'], configured || 'us-east-1')).Regions.map(r => r.RegionName).sort();
	} catch (err) {
		// Not everyone may list regions. An expired sign-in fails here too, and then again below.
		if (!configured) throw err;
		regions = [configured];
		failures.push(`Only ${configured} was searched, the other regions may not be listed: ${messageOf(err)}`);
	}
	const results = await pooled(regions, 6, async region => {
		const { clusters } = await call<{ clusters: string[] }>(['eks', 'list-clusters'], region);
		const found = await pooled(clusters, 3, async name => eksContext((await call<{ cluster: EksCluster }>(['eks', 'describe-cluster', '--name', name], region)).cluster, region, profile));
		return found.map((r, i): KubeContext =>
			r.status === 'fulfilled' ? r.value : { key: '', context: clusters[i], name: clusters[i], scope: profile, location: region, server: '', auth: 'exec', authCommand: 'aws', problem: messageOf(r.reason), kubeconfig: '' },
		);
	});
	const found = collect(results, regions);
	return { ...found, failures: [...failures, ...found.failures] };
}

/** The same entry `aws eks update-kubeconfig` writes. */
function eksContext(c: EksCluster, region: string, profile?: string): KubeContext {
	const base = { key: '', context: c.arn, name: c.name, scope: profile, location: region, auth: 'exec', authCommand: 'aws' } as const;
	if (!c.endpoint) return { ...base, server: '', problem: 'The cluster has no address yet', kubeconfig: '' };
	const user = {
		exec: {
			apiVersion: 'client.authentication.k8s.io/v1beta1',
			command: 'aws',
			args: ['--region', region, 'eks', 'get-token', '--cluster-name', c.name, '--output', 'json'],
			...(profile ? { env: [{ name: 'AWS_PROFILE', value: profile }] } : {}),
		},
	};
	const ca = c.certificateAuthority?.data;
	return { ...base, server: c.endpoint, kubeconfig: assemble(c.arn, { server: c.endpoint, ...(ca ? { 'certificate-authority-data': ca } : {}) }, user) };
}

// ---- Azure ----

interface AksCluster {
	name: string;
	resourceGroup: string;
	location: string;
	fqdn?: string;
	privateFqdn?: string;
	aadProfile?: unknown;
}

async function azure(): Promise<CloudResult> {
	let accounts: { id: string; name: string; state: string; tenantId?: string }[];
	try {
		accounts = await runJson<typeof accounts>('az', ['account', 'list', '--output', 'json']);
	} catch (err) {
		throw new Error(`az is not signed in. Run "az login" in a terminal and try again. (${messageOf(err)})`);
	}
	if (!accounts.length) throw new Error('az is not signed in. Run "az login" in a terminal and try again.');
	// Someone without a subscription gets their tenant listed in its place, under the tenant's own id.
	const subscriptions = accounts.filter(a => a.state === 'Enabled' && a.id !== a.tenantId);
	if (!subscriptions.length) throw new Error('This Azure sign-in has no active subscription, so there are no clusters to find.');
	const results = await pooled(subscriptions, 4, async s => (await runJson<AksCluster[]>('az', ['aks', 'list', '--subscription', s.id, '--output', 'json'])).map(c => aksContext(s, c)));
	const found = collect(
		results,
		subscriptions.map(s => s.name),
	);
	return { ...found, ...(found.contexts.some(c => c.authCommand === 'kubelogin') ? missing('kubelogin', 'az aks install-cli') : {}) };
}

/** AKS gives out a kubeconfig per cluster, with credentials in it. So it is asked for only when the cluster is imported. */
function aksContext(subscription: { id: string; name: string }, c: AksCluster): KubeContext {
	const host = c.fqdn ?? c.privateFqdn;
	const base = { key: '', context: c.name, name: c.name, scope: subscription.name, location: c.location, ...(c.aadProfile ? { auth: 'exec' as const, authCommand: 'kubelogin' } : { auth: 'cert' as const }) };
	if (!host) return { ...base, server: '', problem: 'The cluster has no address yet', kubeconfig: '' };
	return {
		...base,
		server: `https://${host}:443`,
		kubeconfig: '',
		load: async () => {
			const content = await runTool('az', ['aks', 'get-credentials', '--subscription', subscription.id, '--resource-group', c.resourceGroup, '--name', c.name, '--file', '-', '--only-show-errors']);
			const [read] = readKubeconfig(withAzureLogin(content), null);
			if (!read || read.problem) throw new Error(read?.problem ?? `az returned no kubeconfig for ${c.name}`);
			return read;
		},
	};
}

/**
 * Entra ID clusters sign in through kubelogin, which asks for a device code in the terminal by default. There is
 * none here, so it uses the sign-in of az instead (what `kubelogin convert-kubeconfig -l azurecli` does).
 */
export function withAzureLogin(content: string): string {
	const doc = parse(content) as { users?: { user?: { exec?: { command?: string; args?: string[]; env?: unknown } } }[] };
	for (const { user } of doc.users ?? []) {
		if (!user?.exec?.command || !/(^|[\\/])kubelogin(\.exe)?$/.test(user.exec.command)) continue;
		const args = user.exec.args ?? [];
		const at = args.indexOf('--server-id');
		const serverId = at >= 0 ? args[at + 1] : args.find(a => a.startsWith('--server-id='))?.slice('--server-id='.length);
		if (!serverId) continue;
		user.exec = { ...user.exec, args: ['get-token', '--login', 'azurecli', '--server-id', serverId], env: null };
	}
	return JSON.stringify(doc);
}

export const discoverClusters = (provider: CloudProvider, profile?: string): Promise<CloudResult> => (provider === 'google' ? google() : provider === 'aws' ? aws(profile) : azure());
