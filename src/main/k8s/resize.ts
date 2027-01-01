import { templateChanges, type RevisionChange } from '../../shared/findings';
import { includes, VERSIONED, type KubeObject, type ObjectRef } from '../../shared/k8s';
import type { NewResources } from '../../shared/resize';
import { connectionLog } from '../logger';
import type { Any } from './read';
import { pathOfRef } from './resources';
import { sessionOf, writableSession } from './sessions';

const QUANTITY = /^\d+(m|Mi)$/;

/** Changes what the containers of a workload ask for. `dry`: the cluster only works out what would change. */
export async function setResources(id: string, ref: ObjectRef, wanted: NewResources[], dry: boolean): Promise<RevisionChange[]> {
	const session = dry ? sessionOf(id) : writableSession(id);
	if (!includes(VERSIONED, ref.type)) throw new Error(`The requests of ${ref.type} cannot be changed here`);
	const path = pathOfRef(session, ref);
	const before = await session.http.json<KubeObject>(path);
	const names = new Set(((before.spec?.template?.spec?.containers ?? []) as Any[]).map(c => c.name));
	const pick = (list: NewResources['requests']): Record<string, string> => Object.fromEntries(Object.entries(list).filter(([k, v]) => (k === 'cpu' || k === 'memory') && QUANTITY.test(v)));
	// One the template does not have would be added to it.
	const containers = wanted.filter(w => names.has(w.container)).map(w => ({ name: w.container, resources: { requests: pick(w.requests), limits: pick(w.limits) } }));
	if (!containers.length) throw new Error('There is nothing to change');
	const after = await session.http.json<KubeObject>(path, {
		method: 'PATCH',
		contentType: 'application/strategic-merge-patch+json',
		// Refused when someone else changed it since it was read.
		body: { metadata: { resourceVersion: before.metadata.resourceVersion }, spec: { template: { spec: { containers } } } },
		query: { fieldManager: 'swaabie', ...(dry ? { dryRun: 'All' } : {}) },
	});
	if (!dry) connectionLog(id).info(`Changed the requests of ${ref.type} ${ref.namespace}/${ref.name}`);
	return templateChanges(before.spec?.template, after.spec?.template);
}
