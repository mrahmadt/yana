import type { WatchChoice, WatchGrant, WatchSettings } from '@app/contracts';
import { api } from '../api';
import { i18n } from '../i18n';
import { type PhoneBridge, phoneReady } from './bridge';

const path = '/api/phone/watch';
const PAIR_MS = 30_000;

async function watchStatus(phone: PhoneBridge) {
  await phoneReady();
  try {
    const status = await phone.call('watch-status');
    return window.location.protocol === 'https:' ? status : 'insecure';
  } catch {
    // An older app has no Watch support.
    return null;
  }
}

export async function readWatch(phone: PhoneBridge) {
  const status = await watchStatus(phone);
  if (!status) return null;
  const settings = await api<WatchSettings>('GET', path);
  // Even if the Watch is no longer paired with this iPhone, access can still be removed.
  return status === 'unsupported' && !settings.link ? null : { ...settings, status };
}

async function acknowledged(phone: PhoneBridge, grant: WatchGrant) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), PAIR_MS);
    });
    return (await Promise.race([phone.call('watch-pair', grant), timeout])) === true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// Do not put the credential in component state or the query cache. Only the link identifies a removal.
export async function connectWatch(phone: PhoneBridge, userId: string, current: () => boolean) {
  if ((await watchStatus(phone)) !== 'available' || !current()) throw new Error(i18n.t('settings.watch.failed'));
  const grant = await api<WatchGrant>('POST', path, {});
  const { link, person } = grant;
  if (person === userId && current() && (await acknowledged(phone, grant)) && current()) {
    try {
      await api('POST', `${path}/confirm`, { link });
      if (current()) return link;
    } catch {
      // A lost reply might mean the server already confirmed. Revoke the exact link below.
    }
  }
  await disconnectWatch(phone, link);
  throw new Error(i18n.t('settings.watch.failed'));
}

export async function disconnectWatch(phone: PhoneBridge, link: string) {
  let revoked = false;
  try {
    await api('DELETE', `${path}/${link}`);
    revoked = true;
  } catch {
    throw new Error(i18n.t('settings.watch.cleanup'));
  } finally {
    void phone.call('watch-clear', { link, revoked }).catch(() => {});
  }
}

export const saveWatchButtons = (buttons: WatchChoice[]) => api<WatchSettings>('PUT', path, { buttons });

export function watchButtons(buttons: WatchChoice[], id: string, change: 'add' | 'remove' | 'up' | 'down' | boolean) {
  if (change === 'add') return [...buttons, { id, confirm: true }];
  if (typeof change === 'boolean')
    return buttons.map((button) => (button.id === id ? { id, confirm: change } : button));
  const rest = buttons.filter((button) => button.id !== id);
  if (change === 'remove') return rest;
  const index = buttons.findIndex((button) => button.id === id);
  const button = buttons[index];
  if (button) rest.splice(index + (change === 'up' ? -1 : 1), 0, button);
  return rest;
}
