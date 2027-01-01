import type { ScaleTarget } from './autoscaling';
import type { KubeObject } from './k8s';

/** KEDA scales by what happens outside of a pod, such as the length of a queue, and down to none at all. */
export const SCALED_OBJECT = 'scaledobjects.keda.sh';
export const SCALED_JOB = 'scaledjobs.keda.sh';

export const PAUSED = 'autoscaling.keda.sh/paused';
/** Pauses as well, at a certain number of pods. */
export const PAUSED_REPLICAS = 'autoscaling.keda.sh/paused-replicas';

export interface KedaTrigger {
	/** `rabbitmq`, `cron`, … */
	type: string;
	/** What exactly it watches, such as the name of a queue. */
	subject: string;
	/** Against its target, where KEDA hands that on to the autoscaler. */
	value: ScaleTarget | null;
	/** Whether it asks for pods right now; null: not known. */
	active: boolean | null;
	/** How often in a row it could not be read. */
	failures: number;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
/** Only these are shown: others may hold addresses with a password in them. */
const SUBJECTS = ['queueName', 'topic', 'subscriptionName', 'subscription', 'topicName', 'stream', 'streamName', 'listName', 'bucketName', 'blobContainerName', 'eventHubName', 'workflowName', 'podSelector', 'metricName'];

export const isPaused = (o: KubeObject): boolean => {
	const notes = o.metadata.annotations ?? {};
	return (notes[PAUSED] !== undefined && notes[PAUSED] !== 'false') || notes[PAUSED_REPLICAS] !== undefined;
};

export function kedaTriggersOf(object: KubeObject, values: ScaleTarget[]): KedaTrigger[] {
	const { externalMetricNames = [], triggersActivity = {}, health = {} } = object.status ?? {};
	return ((object.spec?.triggers ?? []) as Any[]).map((trigger, i): KedaTrigger => {
		const meta = (trigger.metadata ?? {}) as Record<string, string>;
		const key = (externalMetricNames as string[]).find(n => n.startsWith(`s${i}-`)) ?? '';
		const subject = trigger.type === 'cron' ? [`${meta.start} → ${meta.end}`, meta.timezone].filter(Boolean).join(', ') : SUBJECTS.map(s => meta[s]).find(Boolean);
		return {
			type: trigger.type,
			subject: [trigger.name, subject].filter(Boolean).join(', '),
			value: values.find(v => v.trigger === i) ?? values.find(v => v.trigger === undefined && v.name === trigger.type) ?? null,
			active: triggersActivity[key]?.isActive ?? null,
			failures: health[key]?.status === 'Failing' ? (health[key].numberOfFailures ?? 1) : 0,
		};
	});
}
