import { app } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { deriveKey, KEY_BYTES, newKdfParams, open, seal } from './crypto';
import { VAULT_VERSION, normalizeCopilotChats, vaultDataSchema, vaultFileSchema, type VaultData, type VaultFile } from './schema';
import { readJson, writeJsonAtomic } from './jsonFile';
import log from '../logger';

/**
 * One encrypted vault per account: `<userData>/vaults/<accountId>.vault.json`.
 *
 *   master password ──scrypt(salt)──▶ key-encryption key ──AES-GCM──▶ vault key ──AES-GCM──▶ data
 *
 * The master password is never stored. The vault key is random and only exists decrypted in memory
 * while the vault is unlocked; changing the password later only re-encrypts `keyWrap`.
 * Every write re-encrypts the whole data blob with a fresh IV.
 */

export class VaultLockedError extends Error {
	constructor() {
		super('The vault is locked');
	}
}

interface Session {
	accountId: string;
	key: Buffer;
	file: VaultFile;
	data: VaultData;
}

let session: Session | null = null;

/** Naming scheme for entries in VaultData.secrets. */
export const secretKeys = {
	/** A kubeconfig with just this cluster, its user and one context. */
	kubeconfig: (clusterId: string): string => `cluster:${clusterId}:kubeconfig`,
	/** The copilot's API key for one provider. */
	copilot: (provider: string): string => `copilot:${provider}:apiKey`,
};

const vaultPath = (accountId: string): string => path.join(app.getPath('userData'), 'vaults', `${accountId}.vault.json`);

// Ties each ciphertext to its account and purpose, so blobs can't be moved between vaults or fields.
// Bound into every vault ever written: never change it.
const aad = (accountId: string, part: 'key' | 'data'): string => `swaabie/vault/v${VAULT_VERSION}/${accountId}/${part}`;

/** Drops duplicate ids, references to deleted categories and environments, and what belonged to deleted clusters. */
export function normalize(data: VaultData): VaultData {
	const unique = <T extends { id: string }>(items: T[]): T[] => items.filter((item, i) => items.findIndex(other => other.id === item.id) === i);
	const categories = unique(data.categories);
	const environments = unique(data.environments);
	const knownCategories = new Set(categories.map(c => c.id));
	const knownEnvironments = new Set(environments.map(e => e.id));
	const clusters = unique(data.clusters).map(({ environment, ...c }) => ({
		...c,
		categoryId: c.categoryId && knownCategories.has(c.categoryId) ? c.categoryId : null,
		...(environment && knownEnvironments.has(environment) ? { environment } : {}),
	}));
	const clusterIds = new Set(clusters.map(c => c.id));
	return {
		categories,
		environments,
		clusters,
		secrets: Object.fromEntries(Object.entries(data.secrets).filter(([key]) => !key.startsWith('cluster:') || clusterIds.has(key.split(':')[1]))),
		openTabs: data.openTabs.filter(t => clusterIds.has(t.clusterId)),
		views: unique(data.views).map(v => (v.scope.kind === 'clusters' ? { ...v, scope: { kind: 'clusters' as const, ids: v.scope.ids.filter(x => clusterIds.has(x)) } } : v)),
		...(data.forwardProfiles
			? {
					forwardProfiles: unique(data.forwardProfiles)
						.map(p => ({ ...p, forwards: p.forwards.filter(f => clusterIds.has(f.clusterId)) }))
						.filter(p => p.forwards.length),
				}
			: {}),
		...(data.preferences ? { preferences: data.preferences } : {}),
		...(data.copilot ? { copilot: data.copilot } : {}),
		...(data.copilotChats ? { copilotChats: normalizeCopilotChats(data.copilotChats) } : {}),
	};
}

function write(accountId: string, key: Buffer, kdfAndWrap: Pick<VaultFile, 'kdf' | 'keyWrap'>, data: VaultData): VaultFile {
	const file: VaultFile = { formatVersion: VAULT_VERSION, ...kdfAndWrap, data: seal(key, Buffer.from(JSON.stringify(data), 'utf8'), aad(accountId, 'data')) };
	writeJsonAtomic(vaultPath(accountId), file);
	return file;
}

export const vaultExists = (accountId: string): boolean => fs.existsSync(vaultPath(accountId));

/** The vault file of a deleted account, for the trash (never of the open one). */
export function vaultFileOf(accountId: string): string {
	if (session?.accountId === accountId) throw new Error('Lock the vault before removing it');
	return vaultPath(accountId);
}

/** Creates a new vault for `accountId` and leaves it unlocked. */
export async function createVault(accountId: string, password: string, initial: VaultData): Promise<void> {
	if (vaultExists(accountId)) throw new Error(`Vault for ${accountId} already exists`);
	const kdf = newKdfParams();
	const kek = await deriveKey(password, kdf);
	const key = randomBytes(KEY_BYTES);
	try {
		const keyWrap = seal(kek, key, aad(accountId, 'key'));
		const data = normalize(vaultDataSchema.parse(initial));
		lock();
		session = { accountId, key, data, file: write(accountId, key, { kdf, keyWrap }, data) };
	} finally {
		kek.fill(0);
	}
	log.info(`[vault] created vault for ${accountId}`);
}

/** `false` for a wrong password. Throws if the file is missing or damaged. */
export async function unlockVault(accountId: string, password: string): Promise<boolean> {
	const file = vaultFileSchema.parse(readJson(vaultPath(accountId)));
	const kek = await deriveKey(password, file.kdf);
	let key: Buffer;
	try {
		key = open(kek, file.keyWrap, aad(accountId, 'key'));
	} catch {
		return false; // GCM tag mismatch: wrong password
	} finally {
		kek.fill(0);
	}
	// The key is right, so a failure from here on means the data blob itself is damaged or tampered with.
	const data = normalize(vaultDataSchema.parse(JSON.parse(open(key, file.data, aad(accountId, 'data')).toString('utf8'))));
	lock();
	session = { accountId, key, file, data };
	log.info(`[vault] unlocked ${accountId}`);
	return true;
}

/**
 * Unlocks with the vault key itself (Touch ID keeps it, sealed by the OS keychain). `false` when the
 * key does not open this vault, e.g. a blob left from an older vault.
 */
export function unlockVaultWithKey(accountId: string, key: Buffer): boolean {
	const file = vaultFileSchema.parse(readJson(vaultPath(accountId)));
	let plain: Buffer;
	try {
		plain = open(key, file.data, aad(accountId, 'data'));
	} catch {
		return false;
	}
	const data = normalize(vaultDataSchema.parse(JSON.parse(plain.toString('utf8'))));
	lock();
	session = { accountId, key: Buffer.from(key), file, data };
	log.info(`[vault] unlocked ${accountId} with its stored key`);
	return true;
}

/** Whether `password` opens the unlocked vault (asked again before changing security settings). */
export async function verifyPassword(password: string): Promise<boolean> {
	const current = session;
	if (!current) throw new VaultLockedError();
	const kek = await deriveKey(password, current.file.kdf);
	try {
		const key = open(kek, current.file.keyWrap, aad(current.accountId, 'key'));
		const same = key.length === current.key.length && timingSafeEqual(key, current.key);
		key.fill(0);
		return same;
	} catch {
		return false;
	} finally {
		kek.fill(0);
	}
}

/**
 * New master password for the unlocked vault: a fresh salt and key-encryption key wrap the same
 * vault key; the data is re-sealed and the file replaced atomically. The vault key itself stays,
 * so a Touch ID unlock keeps working. `false` when `current` is wrong.
 */
export async function changeMasterPassword(current: string, next: string): Promise<boolean> {
	if (!(await verifyPassword(current))) return false;
	const active = session;
	if (!active) throw new VaultLockedError();
	const kdf = newKdfParams();
	const kek = await deriveKey(next, kdf);
	try {
		// Locked or switched while scrypt ran: change nothing.
		if (session !== active) throw new VaultLockedError();
		const keyWrap = seal(kek, active.key, aad(active.accountId, 'key'));
		// Written before the session takes it: a failed write leaves the old file (and password) in place.
		active.file = write(active.accountId, active.key, { kdf, keyWrap }, active.data);
	} finally {
		kek.fill(0);
	}
	log.info(`[vault] master password changed for ${active.accountId}`);
	return true;
}

/** A copy of the unlocked vault's key, for sealing it with the OS keychain (Touch ID). Wipe it after use. */
export function vaultKeyCopy(): { accountId: string; key: Buffer } {
	if (!session) throw new VaultLockedError();
	return { accountId: session.accountId, key: Buffer.from(session.key) };
}

const lockListeners = new Set<() => void>();
/** Runs `listener` whenever the vault locks (also before another account's vault opens), to drop decrypted state. */
export function onVaultLock(listener: () => void): void {
	lockListeners.add(listener);
}

/** Wipes the vault key from memory. Decrypted data objects are dropped for the GC. */
export function lock(): void {
	if (!session) return;
	session.key.fill(0);
	log.info(`[vault] locked ${session.accountId}`);
	session = null;
	for (const listener of lockListeners) listener();
}

export const unlockedAccountId = (): string | null => session?.accountId ?? null;

export function getVaultData(): VaultData {
	if (!session) throw new VaultLockedError();
	return session.data;
}

/** `mutate` works on a copy; the result is validated, re-encrypted and written atomically. */
export function updateVaultData(mutate: (draft: VaultData) => void): VaultData {
	if (!session) throw new VaultLockedError();
	const draft = structuredClone(session.data);
	mutate(draft);
	const data = normalize(vaultDataSchema.parse(draft));
	session.file = write(session.accountId, session.key, session.file, data);
	session.data = data;
	return data;
}
