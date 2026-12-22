import { afterAll, beforeAll, expect, it } from 'vitest';
import { resetPassword } from '../src/reset-password';
import { createSetupLink } from '../src/setup/links';
import { PUBLIC_URL, startYana, type Yana } from './harness';

let yana: Yana;

beforeAll(async () => {
  yana = await startYana();
});

afterAll(async () => {
  await yana?.close();
});

const ADMIN = { name: 'Admin', email: 'admin@example.com', password: 'correct horse 1' };
const DANA = { name: 'Dana', email: 'dana@example.com', password: 'correct horse 2' };

it('gives one person a new password and signs only them out', async () => {
  const link = await createSetupLink(yana.db.db, PUBLIC_URL);
  const token = new URL(link ?? '').searchParams.get('token') ?? '';
  const admin = yana.browser();
  expect((await admin.post('/api/auth/sign-up/email', ADMIN, { 'x-setup-token': token })).status).toBe(200);
  expect((await admin.post('/api/people', DANA)).status).toBeLessThan(300);
  const dana = yana.browser();
  const signIn = (who: typeof dana, email: string, password: string) =>
    who.post('/api/auth/sign-in/email', { email, password });
  expect((await signIn(dana, DANA.email, DANA.password)).status).toBe(200);

  expect(await resetPassword(yana.db.db, 'nobody@example.com')).toBeNull();
  const password = (await resetPassword(yana.db.db, ' Admin@Example.com ')) ?? '';
  expect(password.length).toBeGreaterThanOrEqual(16);

  expect((await admin.get('/api/me')).status).toBe(401);
  expect((await dana.get('/api/me')).status).toBe(200);
  const again = yana.browser();
  expect((await signIn(again, ADMIN.email, ADMIN.password)).status).toBe(401);
  expect((await signIn(again, ADMIN.email, password)).status).toBe(200);
  expect((await again.get('/api/me')).status).toBe(200);
  expect((await signIn(yana.browser(), DANA.email, DANA.password)).status).toBe(200);
});
