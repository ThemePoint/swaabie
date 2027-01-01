import { shareOf, type ScaleTarget } from '../shared/autoscaling';
import { formatCompact, formatCpu, formatMemory } from './format';

const amount = (t: ScaleTarget, n: number): string => (t.unit === 'cpu' ? formatCpu(n) : t.unit === 'bytes' ? formatMemory(n) : formatCompact(n));

export const targetName = (t: ScaleTarget): string => t.name.replace(/^cpu\b/, 'CPU').replace(/^memory\b/, 'RAM');
/** Without the kind of queue, where room is short: the name of the queue says more. */
export const shortName = (t: ScaleTarget): string => (t.trigger === undefined ? targetName(t) : t.name.startsWith('cron-') ? 'cron' : t.name.replace(/^(rabbitmq|kafka|redis|aws-sqs|gcp-ps|azure-queue)-(?=.)/, ''));
/** "4 / 80 %", "60 / 400 MiB" */
export function targetText(t: ScaleTarget): string {
	if (t.unit === 'percent') return `${t.current ?? '–'} / ${t.target} %`;
	const target = amount(t, t.target);
	const current = t.current === null ? '–' : amount(t, t.current);
	const unit = / \S+$/.exec(target)?.[0];
	return `${unit && current.endsWith(unit) ? current.slice(0, -unit.length) : current} / ${target}`;
}
/** Above its target: the autoscaler wants more pods. */
export const isOver = (t: ScaleTarget): boolean => (shareOf(t) ?? 0) > 1;
export const targetsText = (targets: ScaleTarget[]): string => targets.map(t => `${targetName(t)} ${targetText(t)}`).join(' · ');
