import { ipcMain } from 'electron';
import { randomUUID } from 'node:crypto';
import { FORWARDS, isForwardOf, PROFILES_MAX, type ForwardProfile, type ForwardProfileInput, type ProfileStart } from '../../shared/forwards';
import { forwardProfileSchema } from '../storage/schema';
import { getVaultData, updateVaultData } from '../storage/vaultStore';
import { isConnected, told } from './sessions';
import { listForwards, startForward, stopForward } from './streams';

/** Sets of port forwards that start and stop together. They live in the vault. */

const profiles = (): ForwardProfile[] => getVaultData().forwardProfiles ?? [];

function profileOf(id: string): ForwardProfile {
	const profile = profiles().find(p => p.id === id);
	if (!profile) throw new Error('This profile does not exist any more');
	return profile;
}

function write(change: (list: ForwardProfile[]) => ForwardProfile[]): ForwardProfile[] {
	return updateVaultData(d => void (d.forwardProfiles = change(d.forwardProfiles ?? []))).forwardProfiles ?? [];
}

function save(input: ForwardProfileInput): ForwardProfile[] {
	const profile = forwardProfileSchema.parse({ ...input, id: input.id ?? randomUUID() });
	if (input.id) profileOf(input.id);
	else if (profiles().length >= PROFILES_MAX) throw new Error(`There is room for ${PROFILES_MAX} profiles`);
	return write(list => (input.id ? list.map(p => (p.id === profile.id ? profile : p)) : [...list, profile]));
}

const starting = new Set<string>();
async function start(id: string): Promise<ProfileStart> {
	const { forwards } = profileOf(id);
	if (starting.has(id)) throw new Error('This profile is being started');
	starting.add(id);
	const result: ProfileStart = { started: 0, running: 0, notConnected: [], failed: [] };
	try {
		await Promise.all(
			forwards.map(async f => {
				if (!isConnected(f.clusterId)) {
					if (!result.notConnected.includes(f.clusterId)) result.notConnected.push(f.clusterId);
				} else if (listForwards().some(x => isForwardOf(x, f))) result.running++;
				else
					await told(f.clusterId, () => startForward(f.clusterId, { ref: f.ref, port: f.port, localPort: f.localPort })).then(
						() => result.started++,
						(err: unknown) => result.failed.push({ name: f.ref.name, message: (err as Error).message }),
					);
			}),
		);
	} finally {
		starting.delete(id);
	}
	return result;
}

function stop(id: string): void {
	const { forwards } = profileOf(id);
	for (const running of listForwards()) if (forwards.some(f => isForwardOf(running, f))) stopForward(running.id);
}

export function registerForwardProfilesIpc(): void {
	ipcMain.handle(FORWARDS.PROFILES, () => profiles());
	ipcMain.handle(FORWARDS.PROFILE_SAVE, (_e, input: ForwardProfileInput) => save(input));
	ipcMain.handle(FORWARDS.PROFILE_DELETE, (_e, id: string) => write(list => list.filter(p => p.id !== id)));
	ipcMain.handle(FORWARDS.PROFILE_START, (_e, id: string) => start(id));
	ipcMain.handle(FORWARDS.PROFILE_STOP, (_e, id: string) => stop(id));
}
