import type { ForwardRequest, PortForwardInfo } from './k8s';

/** Named sets of port forwards that start and stop together. */
export const FORWARDS = {
	PROFILES: 'forwards:profiles',
	PROFILE_SAVE: 'forwards:profile-save',
	PROFILE_DELETE: 'forwards:profile-delete',
	PROFILE_START: 'forwards:profile-start',
	PROFILE_STOP: 'forwards:profile-stop',
} as const;

export const PROFILE_NAME_MAX = 60;
export const PROFILES_MAX = 50;
export const PROFILE_FORWARDS_MAX = 50;

/** One forward of a profile; `localPort` 0: any free one. */
export interface ProfileForward extends ForwardRequest {
	clusterId: string;
}
export interface ForwardProfile {
	id: string;
	name: string;
	forwards: ProfileForward[];
}
/** Without an id: a new one. */
export type ForwardProfileInput = Omit<ForwardProfile, 'id'> & { id?: string };
export interface ProfileStart {
	started: number;
	/** Were running before. */
	running: number;
	/** Clusters, by id, whose forwards were left out. */
	notConnected: string[];
	failed: { name: string; message: string }[];
}

/** Whether a running forward is the one a profile means. */
export const isForwardOf = (running: PortForwardInfo, wanted: ProfileForward): boolean =>
	running.clusterId === wanted.clusterId &&
	running.port === wanted.port &&
	running.ref.type === wanted.ref.type &&
	running.ref.namespace === wanted.ref.namespace &&
	running.ref.name === wanted.ref.name &&
	(!wanted.localPort || running.localPort === wanted.localPort);
