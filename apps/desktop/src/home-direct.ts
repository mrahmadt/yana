import { createHash, X509Certificate } from 'node:crypto';
import { type HomePin, serverOrigin } from './rules';

// The direct way at home (apps/web/src/direct.ts): whether the app accepts a certificate that Chromium does not trust.
// Only that of the pinned key, only at exactly the pinned address, and only for what the server's own page asks for,
// never for a page that the window itself opens.
export function acceptsHome(
  pin: HomePin | null,
  server: string,
  // `page`: what the window shows. `certificate`: as PEM.
  asked: { page: string; address: string; isMainFrame: boolean; certificate: string },
): boolean {
  if (!pin || asked.isMainFrame || serverOrigin(asked.page) !== server) return false;
  if (serverOrigin(asked.address) !== serverOrigin(`https://${pin.host}:${pin.port}`)) return false;
  try {
    const key = new X509Certificate(asked.certificate).publicKey.export({ type: 'spki', format: 'der' });
    return createHash('sha256').update(key).digest('hex') === pin.key;
  } catch {
    // A kind of key that cannot be read.
    return false;
  }
}
