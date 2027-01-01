import type { Cluster } from '../shared/ipc';

const BY_DISTRIBUTION: Record<string, string> = { GKE: 'googlecloud', EKS: 'amazonaws', AKS: 'microsoftazure', DigitalOcean: 'digitalocean', k3s: 'k3s', RKE2: 'rancher' };

/** The logo for a cluster: who runs it, as far as its access tells or, once connected, its version; otherwise Kubernetes. */
export function brandOf(cluster: Pick<Cluster, 'server' | 'authCommand' | 'context'>, distribution?: string | null): string {
	const host = URL.canParse(cluster.server) ? new URL(cluster.server).hostname : '';
	const context = cluster.context ?? '';
	if (/gke-gcloud-auth-plugin/.test(cluster.authCommand ?? '') || /\.gke\.goog$/.test(host) || context.startsWith('gke_')) return 'googlecloud';
	if (/\.eks\.amazonaws\.com(\.cn)?$/.test(host) || /^arn:aws[\w-]*:eks:/.test(context) || /aws-iam-authenticator/.test(cluster.authCommand ?? '')) return 'amazonaws';
	if (/\.azmk8s\.(io|us|cn)$/.test(host)) return 'microsoftazure';
	if (/\.k8s\.ondigitalocean\.com$/.test(host)) return 'digitalocean';
	if (/\.openshiftapps\.com$/.test(host)) return 'redhatopenshift';
	return BY_DISTRIBUTION[distribution ?? ''] ?? 'kubernetes';
}
