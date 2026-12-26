import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

// The server's own certificate for the direct way at home, written as DER (ITU-T X.690) by hand: Node reads
// certificates but makes none.

const YEARS = 10;

const der = (tag: number, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  const { length } = body;
  const size = length < 128 ? [length] : length < 256 ? [0x81, length] : [0x82, length >> 8, length & 0xff];
  return Buffer.concat([Buffer.from([tag, ...size]), body]);
};
const sequence = (...parts: Buffer[]) => der(0x30, ...parts);
const oid = (hex: string) => der(0x06, Buffer.from(hex, 'hex'));
// The two digits of the year mean 1950 to 2049.
const utcTime = (date: Date) => der(0x17, Buffer.from(`${date.toISOString().replace(/\D/g, '').slice(2, 14)}Z`));
const bitString = (bytes: Buffer, unused = 0) => der(0x03, Buffer.from([unused]), bytes);
const TRUE = der(0x01, Buffer.from([0xff]));

const ECDSA_SHA256 = sequence(oid('2a8648ce3d040302'));
const NAME = sequence(der(0x31, sequence(oid('550403'), der(0x0c, Buffer.from('Yana')))));
const EXTENSIONS = sequence(
  // Not an authority; for signatures; for a web server.
  sequence(oid('551d13'), TRUE, der(0x04, sequence())),
  sequence(oid('551d0f'), TRUE, der(0x04, bitString(Buffer.from([0x80]), 7))),
  sequence(oid('551d25'), der(0x04, sequence(oid('2b06010505070301')))),
);

const publicKey = (key: string) => createPublicKey(key).export({ type: 'spki', format: 'der' });

export function createKey(): string {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
}

export function createCertificate(key: string): string {
  const from = new Date();
  const to = new Date(from);
  to.setUTCFullYear(from.getUTCFullYear() + YEARS);
  // A serial number is positive, and its first byte is not 0.
  const serial = randomBytes(16);
  serial[0] = ((serial[0] ?? 0) & 0x3f) | 0x40;
  const body = sequence(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, serial),
    ECDSA_SHA256,
    NAME,
    sequence(utcTime(from), utcTime(to)),
    NAME,
    publicKey(key),
    der(0xa3, EXTENSIONS),
  );
  const certificate = sequence(body, ECDSA_SHA256, bitString(sign('sha256', body, createPrivateKey(key))));
  const lines = certificate.toString('base64').match(/.{1,64}/g) ?? [];
  return ['-----BEGIN CERTIFICATE-----', ...lines, '-----END CERTIFICATE-----', ''].join('\n');
}

// What the apps know the server by: SHA-256 of its public key (SPKI).
export const fingerprint = (key: string) => createHash('sha256').update(publicKey(key)).digest('hex');
