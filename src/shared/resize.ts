import type { Advice, ScaledResource } from './autoscaling';

/** What one container should ask for from now on, as the advice of a vertical autoscaler says. */
export interface NewResources {
	container: string;
	requests: Partial<Record<ScaledResource, string>>;
	limits: Partial<Record<ScaledResource, string>>;
}
const quantity = (resource: ScaledResource, n: number): string => (resource === 'cpu' ? `${Math.max(1, Math.ceil(n * 1000 - 1e-6))}m` : `${Math.max(1, Math.ceil(n / 2 ** 20 - 1e-6))}Mi`);

/**
 * `limits`: they grow and shrink with the requests, as the autoscaler itself does it. Otherwise one only
 * moves where the request would be above it, which Kubernetes does not take.
 */
export function newResources(advice: Advice[], limits: boolean): NewResources[] {
	return [...Map.groupBy(advice, a => a.container)].flatMap(([container, list]) => {
		const result: NewResources = { container, requests: {}, limits: {} };
		for (const { resource, set, target } of list) {
			// Not in the template: a sidecar that something else puts into the pods.
			if (!set) continue;
			result.requests[resource] = quantity(resource, target);
			if (set.limit === null) continue;
			const grown = limits && set.request ? (set.limit / set.request) * target : set.limit;
			if (grown !== set.limit || target > set.limit) result.limits[resource] = quantity(resource, Math.max(grown, target));
		}
		return Object.keys(result.requests).length ? [result] : [];
	});
}
