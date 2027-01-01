/** Makes sense of log lines: how serious one is, its fields, and which ones say the same. */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export interface ParsedLog {
	level: LogLevel | null;
	/** Null: plain text. */
	fields: Record<string, unknown> | null;
	message: string;
}

const LEVEL_KEYS = ['level', 'severity', 'lvl', 'loglevel', 'log.level', 'level_name', 'levelname', 'severity_text', 'severityText', '@l', 's'];
const MESSAGE_KEYS = ['message', 'msg', '@m', '@mt', 'event', 'body', 'text', 'log', 'error', 'err'];
/** Shown on their own or said by the line itself. */
export const TIME_KEYS = ['time', 'timestamp', 'ts', '@timestamp', '@t', 'datetime', 'date', 't'];

function named(value: unknown): LogLevel | null {
	// Pino and bunyan count: 10 trace, 20 debug, 30 info, 40 warn, 50 error, 60 fatal.
	if (typeof value === 'number') return value >= 100 ? (value >= 400 ? 'error' : value >= 300 ? 'warn' : value >= 200 ? 'info' : 'debug') : value >= 50 ? 'error' : value >= 40 ? 'warn' : value >= 30 ? 'info' : value >= 10 ? 'debug' : null;
	if (typeof value !== 'string') return null;
	const text = value.toLowerCase();
	if (/^(e|f|a|c|err|error|fatal|panic|dpanic|critical|crit|alert|emerg|emergency|severe)$/.test(text)) return 'error';
	if (/^(w|warn|warning)$/.test(text)) return 'warn';
	if (/^(i|info|information|informational|notice|default|log)$/.test(text)) return 'info';
	return /^(d|t|v|debug|trace|verbose|fine|finer|finest)$/.test(text) ? 'debug' : null;
}

function levelOfText(text: string): LogLevel | null {
	const head = text.slice(0, 240);
	// klog: `E0102 …`
	const klog = /^([IWEF])\d{4} /.exec(head);
	if (klog) return named(klog[1]);
	// A level in its usual place beats a word further on.
	const marked = /(?:^|[\s[(|:])(TRACE|DEBUG|INFO|NOTICE|WARN|WARNING|ERROR|FATAL|CRITICAL|PANIC)(?=$|[\s\])|:])/.exec(head.slice(0, 80));
	if (marked) return named(marked[1]);
	if (/\b(error|err|fatal|panic|critical|exception)\b/i.test(head)) return 'error';
	if (/\b(warn|warning)\b/i.test(head)) return 'warn';
	return /\b(debug|trace)\b/i.test(head) ? 'debug' : /\b(info|notice)\b/i.test(head) ? 'info' : null;
}

/** Objects in objects by their path, so each gets a column. */
function flat(value: Record<string, unknown>, prefix: string = '', into: Record<string, unknown> = {}, depth: number = 0): Record<string, unknown> {
	for (const [key, v] of Object.entries(value)) {
		if (v && typeof v === 'object' && !Array.isArray(v) && depth < 3) flat(v as Record<string, unknown>, `${prefix}${key}.`, into, depth + 1);
		else into[prefix + key] = v;
	}
	return into;
}

const PAIR = /([\w.@/-]+)=("(?:[^"\\]|\\.)*"|[^\s"]*)(?=\s|$)/g;
function logfmt(text: string): Record<string, unknown> | null {
	if (!/^[\w.@/-]+=/.test(text)) return null;
	const fields: Record<string, unknown> = {};
	let used = 0;
	for (const m of text.matchAll(PAIR)) {
		used += m[0].length + 1;
		let value = m[2];
		if (value.startsWith('"')) {
			try {
				value = JSON.parse(value) as string;
			} catch {
				value = value.slice(1, -1);
			}
		}
		fields[m[1]] = value;
	}
	// A URL with a query is no list of fields.
	return Object.keys(fields).length > 1 && used >= text.length * 0.9 ? fields : null;
}

function fieldsOf(text: string): Record<string, unknown> | null {
	const line = text.trim();
	if (line.startsWith('{') && line.endsWith('}')) {
		try {
			return flat(JSON.parse(line) as Record<string, unknown>);
		} catch {
			return null;
		}
	}
	return logfmt(line);
}

export const asText = (value: unknown): string => (value === undefined || value === null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value));

export function parseLog(text: string): ParsedLog {
	const fields = fieldsOf(text);
	if (!fields) return { level: levelOfText(text), fields: null, message: text };
	const level = LEVEL_KEYS.map(k => named(fields[k])).find(Boolean) ?? null;
	const key = MESSAGE_KEYS.find(k => typeof fields[k] === 'string' && fields[k] !== '');
	return { level: level ?? (fields.error || fields.err ? 'error' : null), fields, message: key ? (fields[key] as string) : text };
}

/** The fields worth a column: those most lines have, without what is shown anyway. */
export function columnsOf(lines: ParsedLog[]): { key: string; share: number; varies: boolean }[] {
	const counts = new Map<string, { count: number; first: string; varies: boolean }>();
	let n = 0;
	for (const line of lines) {
		if (!line.fields) continue;
		n++;
		const message = MESSAGE_KEYS.find(k => line.fields![k] === line.message);
		for (const [key, value] of Object.entries(line.fields)) {
			const text = asText(value);
			if (key === message || LEVEL_KEYS.includes(key) || TIME_KEYS.includes(key) || !text) continue;
			const seen = counts.get(key);
			if (!seen) counts.set(key, { count: 1, first: text, varies: false });
			else {
				seen.count++;
				seen.varies ||= seen.first !== text;
			}
		}
	}
	return [...counts].map(([key, { count, varies }]) => ({ key, share: count / n, varies })).sort((a, b) => b.share - a.share || a.key.localeCompare(b.key));
}

/** What stays of a message when everything that changes from one time to the next is taken out. */
export const patternOf = (message: string): string =>
	message
		.slice(0, 400)
		.replace(/\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:[.,]\d+)?(?:Z|[+-]\d\d:?\d\d)?/g, '…')
		.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '…')
		.replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{8,}\b/gi, '…')
		.replace(/\d+(?:[.:]\d+)*/g, '…')
		.replace(/(…[\s,;]*){2,}/g, '… ')
		.trim();
