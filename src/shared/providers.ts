/** What the cloud a cluster runs on says about it and its nodes. */

export type CloudName = 'google' | 'aws' | 'azure';

export interface CloudInfo {
	provider: CloudName;
	/** Project, account or subscription. */
	account?: string;
	/** Azure only. */
	resourceGroup?: string;
	region?: string;
	/** The cluster's page in the provider's console. */
	consoleUrl?: string;
	zones: string[];
	machines: { type: string; count: number; spot: number }[];
	gke?: GkeInfo;
	/** Why Google Cloud did not answer. */
	error?: string;
}
export interface GkeInfo {
	autopilot: boolean;
	channel?: string;
	nodeVersions: string[];
	/** The next version Google will install by itself, when it has one in mind. */
	upgradeTo?: string;
	endOfSupport?: string;
	/** When maintenance may happen; `rrule` as in calendars, times in UTC. */
	maintenance?: { start: string; end?: string; rrule?: string };
}

export interface NodeInfo {
	pool?: string;
	machine?: string;
	zone?: string;
	/** Cheaper, but may be taken away at any time. */
	spot: boolean;
}

/** What the well-known labels of a node say. */
export function nodeInfo(labels: Record<string, string> = {}): NodeInfo {
	const first = (...keys: string[]): string | undefined => keys.map(k => labels[k]).find(Boolean);
	return {
		pool: first('cloud.google.com/gke-nodepool', 'eks.amazonaws.com/nodegroup', 'karpenter.sh/nodepool', 'kubernetes.azure.com/agentpool', 'agentpool', 'doks.digitalocean.com/node-pool'),
		machine: first('node.kubernetes.io/instance-type', 'beta.kubernetes.io/instance-type'),
		zone: first('topology.kubernetes.io/zone', 'failure-domain.beta.kubernetes.io/zone'),
		spot:
			labels['cloud.google.com/gke-spot'] === 'true' ||
			labels['cloud.google.com/gke-preemptible'] === 'true' ||
			labels['eks.amazonaws.com/capacityType'] === 'SPOT' ||
			labels['karpenter.sh/capacity-type'] === 'spot' ||
			labels['kubernetes.azure.com/scalesetpriority'] === 'spot',
	};
}
