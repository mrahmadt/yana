import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useAssistants } from '../app/data';
import { type IconAction, usePhone } from './bridge';

// The chat's address with it begins to listen at once.
export const DICTATE = '?dictate';

// Holding the app's icon offers the main assistant of the space used last: its chat, and speaking a message to it.
// Rendered once, by the app's frame: without a person signed in there is nothing to offer.
export function IconActions({ spaceId }: { spaceId: string | undefined }) {
  const { t } = useTranslation();
  const phone = usePhone();
  const assistants = useAssistants(spaceId).data;
  const main = assistants?.find((assistant) => assistant.isMain);
  const { id, name } = main ?? {};
  const speak = t('chat.voice.start');
  useEffect(() => {
    if (!phone || !id || !name) return;
    const path = `/s/${spaceId}/a/${id}`;
    const actions: IconAction[] = [
      { id: 'chat', title: name, path },
      { id: 'dictate', title: speak, subtitle: name, path: path + DICTATE },
    ];
    // An older app has none.
    phone.call('icon-actions', actions).catch(() => {});
  }, [phone, spaceId, id, name, speak]);
  useEffect(() => () => void phone?.call('icon-actions', []).catch(() => {}), [phone]);
  return null;
}
