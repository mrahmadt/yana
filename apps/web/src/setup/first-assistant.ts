import type { FirstAssistant, FirstAssistantView } from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { FIRST_KITES } from '../components/assistant-look';

// Names, not text.
const NAMES = ['Felix', 'Adam', 'Lina', 'Omar', 'Maya'] as const;

const oneOf = (list: readonly string[]) => list[Math.floor(Math.random() * list.length)] ?? '';

// The admin's first assistant. Nobody is asked about it: the server makes it from this when there is none yet, else it
// answers with the one that is there.
export function useFirstAssistant() {
  const { t } = useTranslation();
  return useQuery({
    // Not under 'setup', which each step reads again.
    queryKey: ['first-assistant'],
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: () =>
      api<FirstAssistantView>('POST', '/api/setup/assistant', {
        name: oneOf(NAMES),
        kite: oneOf(FIRST_KITES),
        photo: null,
        personality: 'warm',
        instructions: t('setup.firstAssistant.instructions'),
        about: t('setup.firstAssistant.about'),
      } satisfies FirstAssistant),
  });
}
