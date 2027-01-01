import { z } from 'zod';
import {
	AUTO_LOCK_MINUTES,
	CATEGORY_COLORS,
	CATEGORY_NAME_MAX,
	CLUSTER_AUTH,
	DEFAULT_ENVIRONMENTS,
	ENVIRONMENT_SHORT_MAX,
	TAB_KINDS,
	THEMES,
	type Account,
	type AutoLockMinutes,
	type Category,
	type Cluster,
	type EnvironmentDef,
	type OpenTab,
	type Preferences,
} from '../../shared/ipc';
import { VIEW_NAME_MAX, VIEWS_MAX, type SavedView } from '../../shared/care';
import { PROFILE_FORWARDS_MAX, PROFILE_NAME_MAX, PROFILES_MAX, type ForwardProfile } from '../../shared/forwards';
import { COPILOT_CHATS_MAX, COPILOT_MODEL_MAX, COPILOT_PROVIDERS, COPILOT_URL_MAX } from '../../shared/copilot';
import { messages, type Locale } from '../../shared/i18n';

/**
 * On-disk formats. Bump a format version on every breaking change and add a migration
 * (migrations.ts for config.json).
 *
 * - config.json: app-level, unencrypted, only what is needed before anyone has unlocked
 *   (preferences, the list of accounts). Never put clusters or credentials in here.
 * - vaults/<accountId>.vault.json: everything of one account, encrypted (vaultStore.ts).
 */
export const CONFIG_VERSION = 1;
export const VAULT_VERSION = 1;

const id = z.string().min(1).max(100);
const base64 = z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/);

/** Names the API server accepts for namespaces; checked before they go into a URL. */
export const NAMESPACE_PATTERN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

export const categorySchema = z.object({
	id,
	name: z.string().trim().min(1).max(CATEGORY_NAME_MAX),
	color: z.enum(CATEGORY_COLORS),
}) satisfies z.ZodType<Category>;

export const environmentSchema = z.object({
	id,
	name: z.string().trim().max(CATEGORY_NAME_MAX),
	short: z.string().trim().max(ENVIRONMENT_SHORT_MAX),
	color: z.enum(CATEGORY_COLORS),
	frame: z.boolean(),
	confirm: z.boolean(),
}) satisfies z.ZodType<EnvironmentDef>;

export const clusterSchema = z.object({
	id,
	name: z.string().trim().min(1).max(100),
	categoryId: id.nullable(),
	favorite: z.boolean(),
	environment: id.optional(),
	readOnly: z.boolean().optional(),
	namespace: z.string().regex(NAMESPACE_PATTERN, 'expected a namespace name').optional(),
	server: z.url({ protocol: /^https?$/ }).max(2000),
	auth: z.enum(CLUSTER_AUTH),
	authCommand: z.string().max(1000).optional(),
	context: z.string().max(500).optional(),
}) satisfies z.ZodType<Cluster>;

const openTabSchema = z.object({
	kind: z.enum(TAB_KINDS),
	clusterId: id,
	type: z.string().max(300),
	namespace: z.string().max(253).optional(),
	name: z.string().max(253).optional(),
	container: z.string().max(253).optional(),
	more: z.array(z.object({ namespace: z.string().max(253).optional(), name: z.string().max(253) })).optional(),
	id: z.string().max(100).optional(),
}) satisfies z.ZodType<OpenTab>;

export const savedViewSchema = z.object({
	id,
	name: z.string().trim().min(1).max(VIEW_NAME_MAX),
	type: z.string().min(1).max(300),
	scope: z.union([z.object({ kind: z.literal('all') }), z.object({ kind: z.enum(['category', 'environment']), id }), z.object({ kind: z.literal('clusters'), ids: z.array(id).max(500) })]),
	namespace: z.string().regex(NAMESPACE_PATTERN).optional(),
	filter: z.string().max(200),
	facets: z.record(z.string().max(100), z.array(z.string().max(500)).max(200)).optional(),
	problems: z.boolean(),
}) satisfies z.ZodType<SavedView>;

export const forwardProfileSchema = z.object({
	id,
	name: z.string().trim().min(1).max(PROFILE_NAME_MAX),
	forwards: z
		.array(
			z.object({
				clusterId: id,
				ref: z.object({ type: z.string().min(1).max(300), namespace: z.string().max(253).optional(), name: z.string().min(1).max(253) }),
				port: z.number().int().min(1).max(65535),
				localPort: z.number().int().min(0).max(65535),
			}),
		)
		.min(1)
		.max(PROFILE_FORWARDS_MAX),
}) satisfies z.ZodType<ForwardProfile>;

// ---- config.json ----

export const preferencesSchema = z.object({
	locale: z.enum(Object.keys(messages) as [Locale, ...Locale[]]),
	theme: z.enum(THEMES).default('system'),
	autoLockMinutes: z
		.number()
		.refine((n): n is AutoLockMinutes => (AUTO_LOCK_MINUTES as readonly number[]).includes(n))
		.default(15),
	lockOnSleep: z.boolean().default(true),
}) satisfies z.ZodType<Preferences>;

/** The preferences that belong to an account (kept in its vault). Missing ones fall back to config.json's. */
export const ACCOUNT_PREFERENCE_KEYS = ['autoLockMinutes', 'lockOnSleep'] as const;
export const accountPreferencesSchema = preferencesSchema.pick({ autoLockMinutes: true, lockOnSleep: true }).partial();

export const accountSchema = z.object({ id: z.uuid(), name: z.string().trim().min(1).max(100), createdAt: z.iso.datetime(), kind: z.literal('local') }) satisfies z.ZodType<Account>;

export const configSchema = z.object({
	formatVersion: z.literal(CONFIG_VERSION),
	preferences: preferencesSchema,
	accounts: z.array(accountSchema).refine(accounts => new Set(accounts.map(a => a.id)).size === accounts.length, 'account ids must be unique'),
	lastAccountId: z.uuid().nullable(),
});
export type ConfigFile = z.infer<typeof configSchema>;

// ---- vaults/<accountId>.vault.json ----

/** AES-256-GCM output, all parts base64. */
export const sealedSchema = z.object({ iv: base64, tag: base64, ciphertext: base64 });

/** Bounds keep a tampered file from making us burn gigabytes of RAM in scrypt. */
export const kdfSchema = z
	.object({
		name: z.literal('scrypt'),
		N: z
			.number()
			.int()
			.min(2 ** 14)
			.max(2 ** 20)
			.refine(n => (n & (n - 1)) === 0, 'N must be a power of two'),
		r: z.number().int().min(8).max(16),
		p: z.number().int().min(1).max(4),
		salt: base64,
	})
	.refine(kdf => 128 * kdf.N * kdf.r * kdf.p <= 1024 ** 3, 'scrypt parameters need more than 1 GiB');

export const vaultFileSchema = z.object({
	formatVersion: z.literal(VAULT_VERSION),
	kdf: kdfSchema,
	/** The random vault key, encrypted with the key derived from the master password. */
	keyWrap: sealedSchema,
	/** VaultData as JSON, encrypted with the vault key. */
	data: sealedSchema,
});

/** The decrypted content of a vault. */
export const vaultDataSchema = z.object({
	categories: z.array(categorySchema),
	environments: z.array(environmentSchema).default(() => DEFAULT_ENVIRONMENTS.map(e => ({ ...e }))),
	clusters: z.array(clusterSchema),
	/** Kubeconfigs with their credentials; key naming see vaultStore.secretKeys. */
	secrets: z.record(z.string(), z.string()),
	openTabs: z.array(openTabSchema).max(100).default([]).catch([]),
	views: z.array(savedViewSchema).max(VIEWS_MAX).default([]).catch([]),
	/** Port forwards that start together. */
	forwardProfiles: z.array(forwardProfileSchema).max(PROFILES_MAX).optional().catch(undefined),
	/** This account's preferences; a damaged value falls back to the device's. */
	preferences: accountPreferencesSchema.optional().catch(undefined),
	/** Copilot provider and models (the API keys are in `secrets`). */
	copilot: z
		.object({
			provider: z.enum(COPILOT_PROVIDERS).nullable(),
			models: z.record(z.string().max(40), z.string().max(COPILOT_MODEL_MAX)),
			baseUrl: z.string().max(COPILOT_URL_MAX),
			noticeAccepted: z.boolean(),
		})
		.optional()
		.catch(undefined),
	/** Copilot conversations, newest first; checked one by one (normalizeCopilotChats), so a damaged one does not keep the vault from opening. */
	copilotChats: z.array(z.unknown()).optional().catch(undefined),
});

const chatText = (max: number) => z.string().max(max).optional();
const copilotChatSchema = z.object({
	id: z.string().regex(/^[\w-]{1,64}$/),
	title: z.string().max(200),
	createdAt: z.string().max(40),
	updatedAt: z.string().max(40),
	context: z.object({ clusterId: chatText(100), clusterName: chatText(200), tab: chatText(20), type: chatText(300), namespace: chatText(253), name: chatText(253) }),
	/** Shapes are the app's own (shared/copilot, copilot/providers); written only by main. */
	messages: z.array(z.object({ id: z.number(), role: z.enum(['user', 'assistant']), text: z.string(), parts: z.array(z.unknown()) }).loose()),
	history: z.array(z.object({ role: z.enum(['user', 'assistant', 'tool']) }).loose()),
});

/** Valid conversations only, newest first, at most COPILOT_CHATS_MAX. */
export function normalizeCopilotChats(list: unknown[]): unknown[] {
	const valid = list.filter((item): item is z.infer<typeof copilotChatSchema> => copilotChatSchema.safeParse(item).success);
	const unique = valid.filter((c, i) => valid.findIndex(o => o.id === c.id) === i);
	return unique.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, COPILOT_CHATS_MAX);
}

export type KdfParams = z.infer<typeof kdfSchema>;
export type Sealed = z.infer<typeof sealedSchema>;
export type VaultFile = z.infer<typeof vaultFileSchema>;
export type VaultData = z.infer<typeof vaultDataSchema>;
