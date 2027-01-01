/**
 * What the copilot's provider must never see, taken out in main before a tool answers: values of
 * Secrets, credentials in environment variables, config files, arguments and logs, and copies of
 * objects in annotations. Rather too much than too little. Pure functions without imports.
 */
export const HIDDEN = '[hidden]';

/** `dbPassword`, `db-password`, `DB.PASSWORD` → `DB_PASSWORD`. */
const plain = (name: string): string =>
	name
		.replace(/([a-z\d])([A-Z])/g, '$1_$2')
		.replace(/[^A-Za-z\d]+/g, '_')
		.toUpperCase();

const LONG =
	/PASSWORD|PASSWD|PASSPHRASE|PASSCODE|REQUIREPASS|MASTERAUTH|SECRET|TOKEN|CREDENTIAL|API_?KEY|APP_?KEY|ACCESS_?KEY|ACCOUNT_?KEY|PRIVATE_?KEY|ENCRYPTION_?KEY|SIGNING_?KEY|MASTER_?KEY|LICENSE_?KEY|CLIENT_KEY_DATA|CONNECTION_?STRING|CONN_?STR|WEBHOOK|KUBECONFIG|HTPASSWD|DOCKERCONFIG|AUTHORIZATION|COOKIE/;
const SHORT = /(^|_)(PASS|PWD|PW|PSK|AUTH|DSN|SALT|PIN|OTP|JWT|KEYSTORE)(_?\d+)?$/;
/** Names that only point to a credential or describe it. */
const ABOUT =
	/_(NAMES?|REFS?|REFERENCE|URL|URI|PATH|FILE|DIR|TTL|EXPIRY|EXPIRATION|EXPIRES|SECONDS|MINUTES|ENABLED|LENGTH|TYPE|ID|ISSUER|AUDIENCE|HEADER|POLICY|COUNT|NAMESPACE|LIFETIME|VERSION|ALGORITHM|PERIOD|INTERVAL|MODE|KIND|CLASS|GROUP|STORE|ENDPOINT|HOST|PORT|PROVIDER|CONFIGURATION)$/;
/** Files that are keys themselves. */
const KEY_FILE = /\.(key|pem|p12|pfx|jks|keystore|kdbx|htpasswd)$/i;

/** Whether what goes by this name is probably a credential. */
export function isCredentialName(name: string): boolean {
	if (KEY_FILE.test(name)) return true;
	const n = plain(name);
	if (/WEBHOOK/.test(n) && !/_(NAMES?|REFS?|ID|PORT|PATH|KIND|CONFIGURATION)$/.test(n)) return true;
	return SHORT.test(n) || (LONG.test(n) && !ABOUT.test(n));
}

/** Says nothing by itself: empty, on or off, or only a reference to another variable. */
const harmless = (value: string): boolean => /^\s*(|true|false|null|~|<none>|\$\([\w.-]+\)|\$\{[\w.-]+\}|\[hidden\]?)\s*$/i.test(value);
const hide = (value: string): string => (harmless(value) ? value : HIDDEN);

/** A whole Secret written into a text: its values can have any name. */
const SECRET_MANIFEST = /kind\\?["']?\s*:\s*\\?["']?\w*Secret\b/;
const PAIR_LINE = /^([ \t]*(?:-[ \t]+)?(?:export[ \t]+|set[ \t]+)?["']?([A-Za-z_][\w./-]*)["']?[ \t]*[:=][ \t]*)(\S.*)$/;

// Logs can hold anything, also texts made to keep a pattern busy: every name starts at a word's
// beginning only, and values always match to some end, so the time stays in proportion to the length.
/** `name=`, `"name": `, `\"name\":`, `name => ` */
const PAIR = /(?<![\w./-])([A-Za-z_][\w./-]*)(?:\\?["'])?\s*(?:=>|[:=])\s*/g;
/** `--name=`, `-name ` */
const FLAG = /(?<!\S)--?([A-Za-z][\w.-]*)(?:\s+|=)/g;
/** `name: X` and `value: ` next to each other, as in a list of variables. */
const NAMED = /\bname(?:\\?["'])?\s*[:=]\s*(?:\\?["'])?([\w.-]+)(?:\\?["'])?\s*,?\s*(?:\\?["'])?value(?:\\?["'])?\s*[:=]\s*/gi;
const VALUE = /\\"(?:(?!\\")[^\n])*(?:\\")?|"(?:[^"\\]|\\.)*"?|'[^']*'?|[^\s,;&"'}\]]+/y;

/** Hides the value behind each match whose name is that of a credential. What follows another name is looked at again. */
function hideAfter(text: string, head: RegExp): string {
	let out = '';
	let done = 0;
	head.lastIndex = 0;
	for (let m = head.exec(text); m; m = head.exec(text)) {
		if (!isCredentialName(m[1])) continue;
		VALUE.lastIndex = head.lastIndex;
		const value = VALUE.exec(text)?.[0];
		if (!value) continue;
		const inner = value.replace(/^\\?["']|\\?["']$/g, '');
		out += text.slice(done, head.lastIndex) + (harmless(inner) ? value : HIDDEN);
		done = head.lastIndex = head.lastIndex + value.length;
	}
	return out + text.slice(done);
}

/** Lines such as `password: …`; the lines of a YAML block below one go as well. */
function scrubLines(text: string): string {
	const out: string[] = [];
	/** Indentation of the credential whose block is being skipped. */
	let block = -1;
	for (const line of text.split('\n')) {
		const indent = line.length - line.trimStart().length;
		if (block >= 0) {
			if (!line.trim() || indent > block) continue;
			block = -1;
		}
		const m = PAIR_LINE.exec(line);
		if (!m || !isCredentialName(m[2])) {
			out.push(line);
			continue;
		}
		// The rest of a line of JSON or a log line has more than this one value; PAIR takes care of it.
		if (/^["'{[]/.test(m[3]) && /[,}\]]/.test(m[3])) out.push(line);
		else {
			out.push(m[1] + hide(m[3]));
			if (/^[|>][-+\d]*\s*(#.*)?$/.test(m[3])) block = indent;
		}
	}
	return out.join('\n');
}

/** Takes credentials out of free text: logs, messages, config files, arguments. */
export function scrubText(text: string): string {
	if (!text) return text;
	const masked = scrubLines(text.replace(/-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$)/g, HIDDEN))
		.replace(/(?<![a-z\d+.-])([a-z][a-z\d+.-]{0,30}:\/\/[^\s/@:"'<>]{0,200}):[^\s"'<>]{0,1000}@/gi, `$1:${HIDDEN}@`)
		.replace(/(?<![a-z\d+.-])([a-z][a-z\d+.-]{0,30}:\/\/)[^\s/@:"'<>]{8,1000}@/gi, `$1${HIDDEN}@`)
		.replace(/\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/gi, `$1 ${HIDDEN}`)
		.replace(/(?<![\w-])eyJ[\w-]{6,}\.[\w-]{6,}(?:\.[\w-]*)?/g, HIDDEN)
		.replace(/\bhttps:\/\/(hooks\.slack\.com|discord(?:app)?\.com\/api\/webhooks|[\w.-]{0,100}webhook\.office\.com)\/[^\s"'<>]+/g, `https://$1/${HIDDEN}`)
		.replace(
			/(?<![A-Za-z\d])(?:(?:AKIA|ASIA)[A-Z\d]{16}|gh[pousr]_\w{20,}|github_pat_\w{20,}|glpat-[\w-]{16,}|xox[abeprs]-[\w-]{10,}|(?:sk|rk|pk)[-_][\w-]{16,}|AIza[\w-]{30,}|ya29\.[\w-]{20,}|hf_\w{20,}|npm_\w{20,}|dop_v1_\w{20,}|hvs\.[\w-]{20,}|SG\.[\w-]{16,}\.[\w-]{16,})/g,
			HIDDEN,
		)
		.replace(/<([\w:.-]{1,200})>[^<]+(?=<\/)/g, (all, name: string) => (isCredentialName(name) ? `<${name}>${HIDDEN}` : all));
	return [NAMED, FLAG, PAIR].reduce(hideAfter, masked);
}

/** Annotations that hold a copy of the object, or of what was applied. */
const COPY = /last-applied|applied-config|\/applied$|\/original|\/last-|manifest|objectset\.rio\.cattle\.io/i;
const ANNOTATION_MAX = 400;
const STRING_MAX = 4000;

const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}… (${text.length - max} more characters)` : text);
/** A text inside of an object: gone as a whole when it holds a Secret. Masked before it is cut, never after. */
const leaf = (text: string, max: number = STRING_MAX): string => (SECRET_MANIFEST.test(text) ? HIDDEN : cut(scrubText(text), max));

type Plain = Record<string, unknown>;
const isObject = (value: unknown): value is Plain => !!value && typeof value === 'object' && !Array.isArray(value);
const keysOnly = (map: unknown): unknown => (isObject(map) ? Object.fromEntries(Object.keys(map).map(k => [k, HIDDEN])) : HIDDEN);

/** Everything below a name that stands for a credential; structure and names stay. */
function hideAll(value: unknown): unknown {
	if (typeof value === 'string') return hide(value);
	if (typeof value === 'number') return HIDDEN;
	if (Array.isArray(value)) return value.map(v => (isObject(v) ? redact(v) : hideAll(v)));
	if (!isObject(value)) return value;
	const copy = redact(value) as Plain;
	for (const key of ['value', 'plainText', 'inline', 'data']) if (typeof value[key] === 'string') copy[key] = hide(value[key]);
	return copy;
}

function annotations(map: Plain): Plain {
	return Object.fromEntries(
		Object.entries(map)
			.filter(([key]) => !COPY.test(key))
			.map(([key, value]) => [key, isCredentialName(key.split('/').pop() ?? key) ? hideAll(value) : typeof value === 'string' ? leaf(value, ANNOTATION_MAX) : redact(value)]),
	);
}

/** An object of the cluster as the provider may see it. Works at every depth, so lists and templates are covered too. */
export function redact(value: unknown): unknown {
	if (typeof value === 'string') return leaf(value);
	if (Array.isArray(value))
		return value.map((item, i) => {
			// `--password`, `hunter2` as two arguments.
			const flag = typeof item === 'string' && typeof value[i - 1] === 'string' ? /^--?([A-Za-z][\w.-]*)$/.exec(value[i - 1] as string) : null;
			return flag && isCredentialName(flag[1]) ? hide(item as string) : redact(item);
		});
	if (!isObject(value)) return value;
	const secret = typeof value.kind === 'string' && /Secret$/.test(value.kind);
	const named = [value.name, value.key].find(n => typeof n === 'string') as string | undefined;
	const out: Plain = {};
	for (const [key, v] of Object.entries(value)) {
		if (key === 'managedFields') continue;
		if ((secret && ['data', 'stringData', 'encryptedData'].includes(key)) || key === 'binaryData') out[key] = keysOnly(v);
		else if (key === 'annotations' && isObject(v)) out[key] = annotations(v);
		else if (key === 'value' && named && isCredentialName(named)) out[key] = hideAll(v);
		else if (key !== 'name' && key !== 'kind' && isCredentialName(key)) out[key] = hideAll(v);
		else out[key] = redact(v);
	}
	return out;
}

/** Takes known values (those of the Secrets a pod uses) out of a text, as they are, in base64 and as JSON writes them. */
export function without(text: string, values: Iterable<string>): string {
	const all = new Set<string>();
	for (const value of values)
		for (const part of [value, value.trim(), ...value.split(/\r?\n/).map(l => l.trim())]) {
			// Shorter ones would blank out ordinary words and numbers.
			if (part.length < 6 || harmless(part)) continue;
			for (const form of [part, Buffer.from(part, 'utf8').toString('base64'), JSON.stringify(part).slice(1, -1), encodeURIComponent(part)]) all.add(form);
		}
	let out = text;
	for (const form of [...all].sort((a, b) => b.length - a.length)) out = out.split(form).join(HIDDEN);
	return out;
}
