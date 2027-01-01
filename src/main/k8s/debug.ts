import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { DEBUG_HOURS, DEBUG_PREFIX, IMAGE_NAME } from '../../shared/debug';
import type { KubeObject } from '../../shared/k8s';
import { connectionLog } from '../logger';
import { ApiError } from './http';
import type { Any } from './read';
import { pathOfRef } from './resources';
import type { KubeSession } from './sessions';

/**
 * An ephemeral container in a running pod. Kubernetes cannot take one out again, so it ends by itself:
 * as soon as its flag is gone, which closing the shell sees to, or after some hours.
 */

const START_MS = 120_000;
const POLL_MS = 700;
const TICK_SECONDS = 3;
const FLAG = '/tmp/.swaabie-debug';
const WAIT = `touch ${FLAG} || exit 1; i=0; while [ -e ${FLAG} ] && [ $i -lt ${(DEBUG_HOURS * 3600) / TICK_SECONDS} ]; do sleep ${TICK_SECONDS}; i=$((i+1)); done`;
export const END_DEBUG = ['/bin/sh', '-c', `rm -f ${FLAG}`];

const isStrict = (pod: KubeObject, target: Any): boolean => !!(target?.securityContext?.runAsNonRoot ?? pod.spec?.securityContext?.runAsNonRoot);

export async function startDebug(session: KubeSession, namespace: string, name: string, container: string, image: string): Promise<string> {
	if (!IMAGE_NAME.test(image)) throw new Error(`${image} is not the name of an image`);
	const path = pathOfRef(session, { type: 'pods', namespace, name });
	const pod = await session.http.json<KubeObject>(path);
	const target = ((pod.spec?.containers ?? []) as Any[]).find(c => c.name === container);
	if (!target) throw new Error(`The pod has no container named ${container}`);
	if (pod.status?.phase !== 'Running') throw new Error('The pod is not running');
	const own = `${DEBUG_PREFIX}${randomUUID().slice(0, 8)}`;
	// The same user as the container sees its files and processes.
	const user = target.securityContext?.runAsUser ?? pod.spec?.securityContext?.runAsUser;
	const add = async (strict: boolean): Promise<unknown> =>
		session.http.json(`${path}/ephemeralcontainers`, {
			method: 'PATCH',
			contentType: 'application/strategic-merge-patch+json',
			query: { fieldManager: 'swaabie' },
			body: {
				spec: {
					ephemeralContainers: [
						{
							name: own,
							image,
							imagePullPolicy: 'IfNotPresent',
							command: ['/bin/sh', '-c', WAIT],
							targetContainerName: container,
							...(strict ? { securityContext: { runAsNonRoot: true, runAsUser: user || 65534, allowPrivilegeEscalation: false, capabilities: { drop: ['ALL'] }, seccompProfile: { type: 'RuntimeDefault' } } } : {}),
						},
					],
				},
			},
		});
	const strict = isStrict(pod, target);
	await add(strict).catch(async (err: unknown) => {
		if (strict || !(err instanceof ApiError && err.status === 403 && /PodSecurity|securityContext|runAsNonRoot|capabilit/i.test(err.message))) throw err;
		return add(true);
	});
	connectionLog(session.id).info(`Added the debug container ${own} to ${namespace}/${name}`);

	const until = Date.now() + START_MS;
	let last = '';
	while (Date.now() < until) {
		const now = await session.http.json<KubeObject>(path);
		const state = ((now.status?.ephemeralContainerStatuses ?? []) as Any[]).find(c => c.name === own)?.state ?? {};
		if (state.running) return own;
		if (state.terminated) throw new Error(state.terminated.message || `The debug container ended at once (${state.terminated.reason ?? state.terminated.exitCode})`);
		const { reason = '', message = '' } = state.waiting ?? {};
		if (/^(ErrImagePull|ImagePullBackOff|InvalidImageName|ErrImageNeverPull|CreateContainerConfigError|CreateContainerError|RunContainerError)$/.test(reason)) throw new Error(message || reason);
		last = message || reason;
		await sleep(POLL_MS);
	}
	throw new Error(`The debug container did not start in time${last ? `: ${last}` : ''}`);
}
