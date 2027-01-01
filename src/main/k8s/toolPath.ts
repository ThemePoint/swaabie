import os from 'node:os';
import path from 'node:path';
import { isLinux, isWindows } from '../platform';

/**
 * kubeconfigs often sign in through a program (gke-gcloud-auth-plugin, aws, kubelogin). An app started from
 * the Dock, the Start menu or a desktop launcher gets a short PATH, so the usual install places are added.
 */
function installDirs(): string[] {
	const home = os.homedir();
	if (isWindows) {
		const env = process.env;
		const under = (base: string | undefined, ...parts: string[]): string[] => (base ? [path.win32.join(base, ...parts)] : []);
		return [
			...under(env.LOCALAPPDATA, 'Google', 'Cloud SDK', 'google-cloud-sdk', 'bin'),
			...under(env.ProgramFiles, 'Google', 'Cloud SDK', 'google-cloud-sdk', 'bin'),
			...under(env.ProgramFiles, 'Amazon', 'AWSCLIV2'),
			...under(env.ProgramFiles, 'Microsoft SDKs', 'Azure', 'CLI2', 'wbin'),
			...under(env.USERPROFILE, '.azure-kubelogin'),
			...under(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'),
			...under(env.USERPROFILE, 'scoop', 'shims'),
			...under(env.ProgramData, 'chocolatey', 'bin'),
		];
	}
	const common = [path.join(home, 'google-cloud-sdk/bin'), path.join(home, '.local/bin'), path.join(home, '.krew/bin'), path.join(home, '.asdf/shims'), '/usr/local/bin', '/usr/bin'];
	if (isLinux) return [...common, '/usr/lib/google-cloud-sdk/bin', '/home/linuxbrew/.linuxbrew/bin', '/snap/bin'];
	return ['/opt/homebrew/bin', ...common, '/opt/homebrew/share/google-cloud-sdk/bin', '/usr/local/share/google-cloud-sdk/bin', '/opt/homebrew/Caskroom/google-cloud-sdk/latest/google-cloud-sdk/bin'];
}

/** Adds the install places behind what PATH has already. */
export function extendPath(): void {
	process.env.PATH = [...new Set([...(process.env.PATH ?? '').split(path.delimiter).filter(Boolean), ...installDirs()])].join(path.delimiter);
}
