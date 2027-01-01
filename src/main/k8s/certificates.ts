import { X509Certificate } from 'node:crypto';
import type { Certificate, CertificateList, CertificateUse } from '../../shared/care';
import type { KubeObject } from '../../shared/k8s';
import { readAll } from './overview';
import { readKind, refOf, type Any } from './read';
import { pathOf } from './resources';
import { sessionOf } from './sessions';

/** Every TLS certificate of a cluster with its end. Only the certificate is looked at; private keys do not leave this file. */

const MANAGED = 'managedcertificates.networking.gke.io';
const ISSUED = 'certificates.cert-manager.io';
const INGRESSES = 'ingresses.networking.k8s.io';
const GATEWAYS = 'gateways.gateway.networking.k8s.io';

/** `*.example.com` covers one level, not the domain itself. */
export function covers(names: string[], host: string): boolean {
	const wanted = host.toLowerCase();
	return names.some(n => {
		const name = n.toLowerCase();
		return name === wanted || (name.startsWith('*.') && wanted.includes('.') && wanted.slice(wanted.indexOf('.')) === name.slice(1));
	});
}
const part = (subject: string | undefined, key: string): string | undefined =>
	(subject ?? '')
		.split('\n')
		.find(l => l.startsWith(`${key}=`))
		?.slice(key.length + 1);
const iso = (date: string): string | null => (Number.isNaN(Date.parse(date)) ? null : new Date(date).toISOString());

/** Who may only read one namespace still sees the certificates in it. */
export async function certificates(id: string, namespace: string): Promise<CertificateList> {
	const session = sessionOf(id);
	const failures: string[] = [];
	const type = session.types.get('secrets');
	const secretsIn = (ns?: string): Promise<KubeObject[]> => readAll(session, pathOf(type!, ns), { fieldSelector: 'type=kubernetes.io/tls' });
	const readSecrets = async (): Promise<KubeObject[]> => {
		if (!type) return [];
		try {
			return await secretsIn();
		} catch (err) {
			const own = namespace ? await secretsIn(namespace).catch(() => null) : null;
			if (own) return own;
			failures.push(`secrets: ${(err as Error).message}`);
			return [];
		}
	};
	const read = async (key: string): Promise<KubeObject[]> => {
		const errors: string[] = [];
		const all = (await readKind(session, key, undefined, errors)) ?? (namespace ? await readKind(session, key, namespace) : null);
		if (!all) failures.push(...errors);
		return all ?? [];
	};
	const [secrets, issued, managed, ingresses, gateways] = await Promise.all([readSecrets(), read(ISSUED), read(MANAGED), read(INGRESSES), read(GATEWAYS)]);

	const uses = new Map<string, { ref: CertificateUse['ref']; hosts: string[] }[]>();
	const note = (key: string, ref: CertificateUse['ref'], hosts: string[]): void => void uses.set(key, [...(uses.get(key) ?? []), { ref, hosts }]);
	for (const i of ingresses) {
		for (const t of i.spec?.tls ?? []) if (t.secretName) note(`${i.metadata.namespace}/${t.secretName}`, refOf(INGRESSES, i), t.hosts ?? []);
		for (const name of String(i.metadata.annotations?.['networking.gke.io/managed-certificates'] ?? '').split(',')) if (name.trim()) note(`gke:${i.metadata.namespace}/${name.trim()}`, refOf(INGRESSES, i), []);
	}
	for (const g of gateways)
		for (const l of g.spec?.listeners ?? []) for (const c of l.tls?.certificateRefs ?? []) if ((c.kind ?? 'Secret') === 'Secret') note(`${c.namespace ?? g.metadata.namespace}/${c.name}`, refOf(GATEWAYS, g), l.hostname ? [l.hostname] : []);
	const usedBy = (key: string, names: string[]): CertificateUse[] => (uses.get(key) ?? []).map(u => ({ ...u, uncovered: names.length ? u.hosts.filter(h => !covers(names, h)) : [] }));

	const bySecret = new Map(issued.map(c => [`${c.metadata.namespace}/${c.spec?.secretName}`, c]));
	const notReady = (c: KubeObject | undefined): string | undefined => {
		const ready = (c?.status?.conditions ?? []).find((x: Any) => x.type === 'Ready');
		return ready && ready.status !== 'True' ? String(ready.message || ready.reason) : undefined;
	};
	const found: Certificate[] = [];
	for (const secret of secrets) {
		const key = `${secret.metadata.namespace}/${secret.metadata.name}`;
		const owner = bySecret.get(key);
		let cert: X509Certificate;
		try {
			cert = new X509Certificate(Buffer.from(secret.data?.['tls.crt'] ?? '', 'base64'));
		} catch {
			continue;
		}
		bySecret.delete(key);
		const alternative = (cert.subjectAltName ?? '').split(', ').flatMap(n => (/^(DNS|IP Address):/.test(n) ? n.slice(n.indexOf(':') + 1) : []));
		const common = part(cert.subject, 'CN');
		const names = alternative.length ? alternative : common ? [common] : [];
		const problem = notReady(owner);
		found.push({
			ref: refOf('secrets', secret),
			names,
			issuer: cert.issuer === cert.subject ? '' : (part(cert.issuer, 'O') ?? part(cert.issuer, 'CN') ?? cert.issuer),
			from: iso(cert.validFrom),
			until: iso(cert.validTo),
			usedBy: usedBy(key, names),
			renewal: owner || secret.metadata.annotations?.['cert-manager.io/certificate-name'] ? 'cert-manager' : null,
			...(problem ? { problem } : {}),
		});
	}
	// Ordered, but never issued.
	for (const [key, c] of bySecret) {
		const problem = notReady(c);
		if (problem) found.push({ ref: refOf(ISSUED, c), names: c.spec?.dnsNames ?? [], issuer: c.spec?.issuerRef?.name ?? '', from: null, until: null, usedBy: usedBy(key, []), renewal: 'cert-manager', problem });
	}
	for (const m of managed) {
		const status = String(m.status?.certificateStatus ?? '');
		const names: string[] = m.spec?.domains ?? [];
		found.push({
			ref: refOf(MANAGED, m),
			names,
			issuer: 'Google',
			from: null,
			until: m.status?.expireTime ? iso(m.status.expireTime) : null,
			usedBy: usedBy(`gke:${m.metadata.namespace}/${m.metadata.name}`, names),
			renewal: 'google',
			...(status && status !== 'Active' ? { problem: status } : {}),
		});
	}
	return { certificates: found, failures };
}
