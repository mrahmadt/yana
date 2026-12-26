import { createHash, X509Certificate } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createCertificate, createKey, fingerprint } from './certificate';

describe('the certificate of the direct way', () => {
  it('is signed by its own key, which the fingerprint names, and lasts ten years', () => {
    const key = createKey();
    const certificate = new X509Certificate(createCertificate(key));
    expect(certificate.verify(certificate.publicKey)).toBe(true);
    expect(certificate.subject).toBe('CN=Yana');
    expect(certificate.issuer).toBe('CN=Yana');
    expect(certificate.ca).toBe(false);
    const spki = certificate.publicKey.export({ type: 'spki', format: 'der' });
    expect(createHash('sha256').update(spki).digest('hex')).toBe(fingerprint(key));
    expect(Math.abs(certificate.validFromDate.getTime() - Date.now())).toBeLessThan(5_000);
    expect(certificate.validToDate.getUTCFullYear()).toBe(new Date().getUTCFullYear() + 10);
  });

  it('keeps the fingerprint in a new certificate for the same key', () => {
    const key = createKey();
    const [one, two] = [createCertificate(key), createCertificate(key)].map((pem) => new X509Certificate(pem));
    expect(one?.serialNumber).not.toBe(two?.serialNumber);
    expect(one?.publicKey.equals(two?.publicKey as never)).toBe(true);
  });
});
