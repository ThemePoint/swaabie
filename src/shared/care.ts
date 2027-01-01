import type { ObjectRef } from './k8s';
import type { Manager } from './managers';

/** Editing the data of ConfigMaps and Secrets, saved views over several clusters, certificates, and what nobody uses. */

// ---- data of ConfigMaps and Secrets ----

/** One key. Values are as the cluster stores them: plain in a ConfigMap, base64 in a Secret. */
export interface DataChange {
	key: string;
	/** What it was when it was edited; null: there was no such key. */
	before: string | null;
	/** Null removes the key. */
	after: string | null;
}
export const DATA_KEY = /^[-._a-zA-Z0-9]{1,253}$/;

/** `start`: read once when a container starts; `live`: a mounted file that follows by itself. */
export type DataUse = 'start' | 'live' | 'tls' | 'pull';
export interface DataUser {
	ref: ObjectRef;
	kind: string;
	use: DataUse;
}
export interface DataUsers {
	users: DataUser[];
	failures: string[];
}

// ---- saved views ----

export type ViewScope = { kind: 'all' } | { kind: 'category' | 'environment'; id: string } | { kind: 'clusters'; ids: string[] };
/** Chosen values by column, `manager` or `label`. */
export type Facets = Record<string, string[]>;
export interface SavedView {
	id: string;
	name: string;
	/** Resource type key. */
	type: string;
	scope: ViewScope;
	namespace?: string;
	filter: string;
	facets?: Facets;
	/** Only what is not as it should be. */
	problems: boolean;
}
export const VIEW_NAME_MAX = 60;
export const VIEWS_MAX = 100;

// ---- certificates ----

export interface CertificateUse {
	ref: ObjectRef;
	hosts: string[];
	/** Hosts the certificate is not valid for. */
	uncovered: string[];
}
export interface Certificate {
	ref: ObjectRef;
	names: string[];
	issuer: string;
	/** ISO times; null while there is no certificate yet. */
	from: string | null;
	until: string | null;
	usedBy: CertificateUse[];
	/** Who renews it, if anyone is known to. */
	renewal: 'cert-manager' | 'google' | null;
	/** What the one who renews it reports as wrong. */
	problem?: string;
}
export interface CertificateList {
	certificates: Certificate[];
	failures: string[];
}

// ---- cleaning up ----

export const LEFTOVERS = ['persistentvolumeclaims', 'persistentvolumes', 'configmaps', 'secrets', 'jobs.batch', 'pods'] as const;
export type LeftoverType = (typeof LEFTOVERS)[number];
export interface Leftover {
	ref: ObjectRef;
	/** Size, outcome or type, as the cluster writes it. */
	detail: string;
	createdAt: string | null;
	manager?: Manager;
	/** Deleting it deletes the data on the disk too; false: the disk stays. */
	losesData?: boolean;
}
export interface CleanupReport {
	items: Leftover[];
	failures: string[];
	/** Kinds left out because not everything that could use them was readable. */
	skipped: LeftoverType[];
}
