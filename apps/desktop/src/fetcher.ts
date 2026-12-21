import { net } from 'electron';
import type { Fetcher } from './connect';

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 64 * 1024;

// The Fetcher of the app, with Electron's network stack (the system's proxy settings). net.fetch does not say where
// redirects ended, so this uses net.request and notes each redirect.
export const electronFetcher: Fetcher = (url) =>
  new Promise((resolve, reject) => {
    let finalUrl = url;
    const request = net.request({ url, redirect: 'follow' });
    const timer = setTimeout(() => {
      request.abort();
      reject(new Error('timeout'));
    }, TIMEOUT_MS);
    request.on('redirect', (_status, _method, redirectUrl) => {
      finalUrl = redirectUrl;
    });
    request.on('response', (response) => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk) => {
        size += chunk.length;
        if (size <= MAX_BYTES) chunks.push(chunk);
      });
      response.on('end', () => {
        clearTimeout(timer);
        let body: unknown = null;
        const ok = response.statusCode >= 200 && response.statusCode < 300;
        if (ok && size <= MAX_BYTES) {
          try {
            body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch {}
        }
        resolve({ url: finalUrl, body });
      });
      response.on('error', (error: Error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    request.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    request.end();
  });
