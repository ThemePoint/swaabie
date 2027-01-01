import type { Locale } from './i18n';

/** Channel names shared by main, preload and renderer. Kubernetes itself is in ./k8s. */
export const IPC = {
	APP_INFO: 'app:info',
	SESSION_STATE: 'session:state',
	SESSION_LOCKED: 'session:locked',
	RELOAD_BLOCKED: 'app:reload-blocked',
	RELOAD: 'app:reload',
	ACCOUNT_CREATE_LOCAL: 'account:create-local',
	ACCOUNT_RENAME: 'account:rename',
	ACCOUNT_DELETE: 'account:delete',
	VAULT_UNLOCK: 'vault:unlock',
	VAULT_LOCK: 'vault:lock',
	VAULT_CHANGE_PASSWORD: 'vault:change-password',
	TOUCHID_STATUS: 'touchid:status',
	TOUCHID_ENABLE: 'touchid:enable',
	TOUCHID_DISABLE: 'touchid:disable',
	TOUCHID_UNLOCK: 'touchid:unlock',
	PREFERENCES_GET: 'preferences:get',
	PREFERENCES_UPDATE: 'preferences:update',
	CATEGORIES_LIST: 'categories:list',
	CATEGORY_CREATE: 'categories:create',
	CATEGORY_UPDATE: 'categories:update',
	CATEGORY_DELETE: 'categories:delete',
	CATEGORIES_REORDER: 'categories:reorder',
	ENVIRONMENTS_LIST: 'environments:list',
	ENVIRONMENT_CREATE: 'environments:create',
	ENVIRONMENT_UPDATE: 'environments:update',
	ENVIRONMENT_DELETE: 'environments:delete',
	ENVIRONMENTS_REORDER: 'environments:reorder',
	LOGS_LIST: 'logs:list',
	LOGS_ENTRY: 'logs:entry',
	LOGS_WRITE: 'logs:write',
	LOGS_OPEN_FILE: 'logs:open-file',
	TABS_GET: 'tabs:get',
	TABS_SAVE: 'tabs:save',
	VIEWS_GET: 'views:get',
	VIEWS_SAVE: 'views:save',
	CLUSTERS_LIST: 'clusters:list',
	CLUSTER_CREATE: 'clusters:create',
	CLUSTER_UPDATE: 'clusters:update',
	CLUSTER_DELETE: 'clusters:delete',
	KUBECONFIG_DETECT: 'kubeconfig:detect',
	KUBECONFIG_PICK: 'kubeconfig:pick',
	KUBECONFIG_PARSE: 'kubeconfig:parse',
	KUBECONFIG_IMPORT: 'kubeconfig:import',
	CLOUD_PROVIDERS: 'cloud:providers',
	CLOUD_AWS_PROFILES: 'cloud:aws-profiles',
	CLOUD_DISCOVER: 'cloud:discover',
	COPILOT_SETTINGS_GET: 'copilot:settings',
	COPILOT_SETTINGS_UPDATE: 'copilot:update-settings',
	COPILOT_KEY_SET: 'copilot:set-key',
	COPILOT_KEY_REMOVE: 'copilot:remove-key',
	COPILOT_TEST: 'copilot:test',
	COPILOT_SEND: 'copilot:send',
	COPILOT_STOP: 'copilot:stop',
	COPILOT_CHATS_LIST: 'copilot:chats',
	COPILOT_CHAT_LOAD: 'copilot:load-chat',
	COPILOT_CHAT_RENAME: 'copilot:rename-chat',
	COPILOT_CHAT_DELETE: 'copilot:delete-chat',
	/** main → window: CopilotEvent */
	COPILOT_EVENT: 'copilot:event',
} as const;

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

export const CATEGORY_COLORS = ['rose', 'amber', 'sky', 'emerald', 'violet', 'zinc'] as const;
export type CategoryColor = (typeof CATEGORY_COLORS)[number];

export interface Category {
	id: string;
	name: string;
	color: CategoryColor;
}
export type CategoryInput = Pick<Category, 'name' | 'color'>;
export const CATEGORY_NAME_MAX = 40;

// ---- environments ----

/** The environments a new account starts with (their names come from the translations while unrenamed). */
export const ENVIRONMENTS = ['development', 'test', 'staging', 'production'] as const;

export interface EnvironmentDef {
	id: string;
	/** Empty: the translated default name (only the built-in ids have one). */
	name: string;
	/** Compact label for the tree; empty: derived from the name. */
	short: string;
	color: CategoryColor;
	/** A coloured frame around the window while one of its clusters is shown. */
	frame: boolean;
	/** Asks before anything that changes the cluster; deleting means typing the name. */
	confirm: boolean;
}
export type EnvironmentInput = Pick<EnvironmentDef, 'name' | 'short' | 'color' | 'frame' | 'confirm'>;
export const ENVIRONMENT_SHORT_MAX = 8;

export const DEFAULT_ENVIRONMENTS: EnvironmentDef[] = [
	{ id: 'development', name: '', short: '', color: 'zinc', frame: false, confirm: false },
	{ id: 'test', name: '', short: '', color: 'sky', frame: false, confirm: false },
	{ id: 'staging', name: '', short: '', color: 'amber', frame: true, confirm: false },
	{ id: 'production', name: '', short: '', color: 'rose', frame: true, confirm: true },
];

// ---- clusters ----

/** How a cluster's user signs in, as its kubeconfig says. */
export const CLUSTER_AUTH = ['exec', 'token', 'cert', 'basic', 'oidc', 'none'] as const;
export type ClusterAuth = (typeof CLUSTER_AUTH)[number];

/** What the window knows about a cluster. Its kubeconfig (with the credentials) stays in main, in the vault. */
export interface Cluster {
	id: string;
	name: string;
	/** `null`: uncategorized. */
	categoryId: string | null;
	favorite: boolean;
	/** Id of an EnvironmentDef. */
	environment?: string;
	/** Main refuses everything that changes the cluster, and shells. */
	readOnly?: boolean;
	/** Namespace shown first; unset: all of them. */
	namespace?: string;
	server: string;
	auth: ClusterAuth;
	/** The sign-in program of an `exec` user, e.g. gke-gcloud-auth-plugin. */
	authCommand?: string;
	/** The kubeconfig context it came from. */
	context?: string;
}

export type ClusterMeta = Pick<Cluster, 'name' | 'categoryId' | 'favorite' | 'environment' | 'readOnly' | 'namespace'>;

/** Access entered by hand instead of a kubeconfig. */
export interface ManualAccess {
	server: string;
	token: string;
	/** PEM; empty: the system's certificate authorities. */
	ca: string;
	skipTlsVerify: boolean;
}

/** `access` unset on update: keeps the stored one. */
export interface ClusterInput extends ClusterMeta {
	access?: ManualAccess;
}

export interface UpdateClusterResult {
	clusters: Cluster[];
	/** The access changed, so a live connection was closed. */
	disconnected: boolean;
}

/** One context of a kubeconfig, without its credentials. */
export interface KubeContextInfo {
	/** Names the context in the import request. */
	key: string;
	context: string;
	server: string;
	auth: ClusterAuth;
	authCommand?: string;
	namespace?: string;
	/** From a cloud account: the cluster's short name, its project, profile or subscription, and its region. */
	name?: string;
	scope?: string;
	location?: string;
	/** A cluster with the same server and context is there already. */
	known: boolean;
	/** Why it can not be imported. */
	problem?: string;
}

/** A kubeconfig main has read; its contexts are imported by key. */
export interface KubeconfigSource {
	id: string;
	/** Path, or empty for pasted text. */
	file: string;
	contexts: KubeContextInfo[];
	/** Set when the contexts are the clusters of a cloud account. */
	cloud?: {
		provider: CloudProvider;
		/** What could not be looked at. */
		failures: string[];
		/** A program that connecting needs but that is not installed, and how to get it. */
		missingTool?: { name: string; install: string };
	};
}

export const CLOUD_PROVIDERS = ['google', 'aws', 'azure'] as const;
export type CloudProvider = (typeof CLOUD_PROVIDERS)[number];
export interface CloudProviderInfo {
	id: CloudProvider;
	/** Name of its command line tool, which does the signing in. */
	tool: string;
	installed: boolean;
}

export interface KubeconfigImport {
	sourceId: string;
	items: { key: string; name: string; categoryId: string | null; environment?: string }[];
}

// ---- tabs ----

export const TAB_KINDS = ['resource', 'object', 'logs', 'shell'] as const;
export interface OpenTab {
	kind: (typeof TAB_KINDS)[number];
	clusterId: string;
	/** Resource type key (`pods`, `deployments.apps`). */
	type: string;
	namespace?: string;
	name?: string;
	container?: string;
	/** Logs of several objects of this type: those besides the named one. */
	more?: { namespace?: string; name: string }[];
	/** Shells: in a container made from this image, next to the named one. */
	debugImage?: string;
	/** Tells shells to the same container apart. */
	id?: string;
}

// ---- accounts ----

interface AccountBase {
	id: string;
	name: string;
	createdAt: string;
}
/** Lives only on this machine; its vault is unlocked with the master password. */
export interface LocalAccount extends AccountBase {
	kind: 'local';
}
export type Account = LocalAccount;

/** Recommended, not enforced: any non-empty master password is accepted, shorter ones get a warning. */
export const MASTER_PASSWORD_RECOMMENDED = 12;

export interface SessionState {
	accounts: Account[];
	/** Pre-selected on the unlock screen. */
	lastAccountId: string | null;
	/** Account whose vault is currently open, `null` while locked. */
	unlockedAccountId: string | null;
}

export type UnlockResult = { ok: true } | { ok: false; reason: 'wrongPassword' | 'tooManyAttempts'; retryAfterMs?: number };
export type ChangePasswordResult = UnlockResult;
export type DeleteAccountResult = { ok: true; state: SessionState } | { ok: false; reason: 'wrongPassword' | 'tooManyAttempts'; retryAfterMs?: number };

export interface TouchIdStatus {
	available: boolean;
	enabled: boolean;
}
export type TouchIdUnlockResult = { ok: true } | { ok: false; reason: 'cancelled' | 'unavailable' };

// ---- preferences ----

/** `system` follows the operating system's light or dark appearance. */
export const THEMES = ['system', 'light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];
export const AUTO_LOCK_MINUTES = [0, 5, 15, 30, 60] as const;
export type AutoLockMinutes = (typeof AUTO_LOCK_MINUTES)[number];

export interface Preferences {
	locale: Locale;
	theme: Theme;
	/** Lock after this many minutes without keyboard or mouse input; 0 = never. */
	autoLockMinutes: AutoLockMinutes;
	/** Lock when the computer sleeps or its screen locks. */
	lockOnSleep: boolean;
}

export interface AppInfo {
	name: string;
	version: string;
	platform: NodeJS.Platform;
}

// ---- logs ----

export type LogLevel = 'error' | 'warn' | 'info' | 'debug';
/** `start` opens an attempt, `done` ends it connected, `fail` ends it failed; `ok` / `info` are steps in between. */
export type LogStep = 'start' | 'ok' | 'done' | 'fail' | 'info';

export interface LogEntry {
	id: number;
	/** ISO timestamp */
	time: string;
	level: LogLevel;
	source: 'main' | 'renderer';
	/** Set for entries about one cluster. */
	connectionId?: string;
	/** Entries of one connection attempt share this id. */
	attempt?: string;
	step?: LogStep;
	/** Part of the app the entry is about, taken from a `[area]` prefix. */
	area?: string;
	text: string;
}
