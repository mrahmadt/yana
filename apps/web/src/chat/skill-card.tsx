import type {
  SkillSuggestionCard as Card,
  OwnPluginInput,
  SkillRemovalCard as Removal,
  SkillDraft,
  SkillSuggestionAnswer,
  SkillSuggestionStates,
} from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { GraduationCap } from 'lucide-react';
import { useId, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { api, errorText } from '../api';
import { TextToggle } from '../components/overlay';
import { Button } from '../components/ui';
import { formatDate } from '../i18n/format';
import { usePlugins } from '../plugins/data';
import { LineChanges } from '../plugins/line-changes';
import { SkillDialog } from '../plugins/skill-dialog';
import { AskEnd, AskFacts, AskShell } from './ask-shell';

const text = ({ description, instructions }: SkillDraft) => `${description}\n\n${instructions}`;
const names = ({ title, name }: SkillDraft) => `${title} (${name})`;

// A skill the assistant wrote, or a change of one, where its call would be in the reply: all of it, Save, Edit and Don't
// save. It waits while the person keeps chatting, and once answered it is one line. It never makes "Needs you".
export function SkillCard({ card, assistantId }: { card: Card; assistantId: string }) {
  const { t } = useTranslation();
  const { spaceId } = useParams();
  const queryClient = useQueryClient();
  const titleId = useId();
  const queryKey = ['assistant', assistantId, 'skill-suggestions'];
  const states = useQuery({
    queryKey,
    queryFn: () => api<SkillSuggestionStates>('GET', `/api/assistants/${assistantId}/skill-suggestions`),
  });
  const plugins = usePlugins();
  const [busy, setBusy] = useState<'save' | 'dismiss' | null>(null);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const answer = async (body: SkillSuggestionAnswer) => {
    try {
      await api('POST', `/api/assistants/skill-suggestions/${card.id}`, body);
    } finally {
      // Also when it failed: it may have been answered in another window.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey }),
        queryClient.invalidateQueries({ queryKey: ['plugins'] }),
      ]);
    }
  };
  const press = async (decision: 'save' | 'dismiss') => {
    setBusy(decision);
    setError(null);
    try {
      await answer({ decision });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };
  if (states.isPending) return null;
  const { status, pluginId } = states.data?.[card.id] ?? { status: 'waiting', pluginId: null };
  if (status !== 'waiting') {
    const saved = plugins.data?.find((plugin) => plugin.id === pluginId);
    return (
      <li className="tool-line">
        <span role="status">
          <Trans
            i18nKey={`plugins.written.${status}`}
            values={{ name: saved?.name ?? card.title }}
            components={{ name: <bdi /> }}
          />{' '}
          {saved && <Link to={`/s/${spaceId}/plugins/${saved.id}`}>{t('plugins.written.open')}</Link>}
        </span>
      </li>
    );
  }
  return (
    <li className="tool-line approval">
      <AskShell
        id={titleId}
        icon={GraduationCap}
        title={
          <Trans
            i18nKey={card.changes ? 'plugins.written.changeTitle' : 'plugins.written.title'}
            values={{ name: card.changes?.before.title ?? card.title }}
            components={{ name: <bdi /> }}
          />
        }
      >
        {card.changes ? (
          <>
            {names(card) !== names(card.changes.before) && (
              <AskFacts facts={[{ name: t('plugins.written.newName'), value: <bdi>{names(card)}</bdi> }]} />
            )}
            {text(card) !== text(card.changes.before) && (
              <LineChanges before={text(card.changes.before)} after={text(card)} />
            )}
          </>
        ) : (
          <AskFacts
            facts={[
              { name: t('plugins.skill.when'), value: <span dir="auto">{card.description}</span> },
              { name: t('plugins.skill.instructions'), value: <Instructions text={card.instructions} /> },
            ]}
          />
        )}
        <AskEnd error={error} notes={[t('plugins.written.waits')]}>
          <Button variant="primary" busy={busy === 'save'} disabled={busy !== null} onClick={() => void press('save')}>
            {t('common.save')}
          </Button>
          <Button disabled={busy !== null} onClick={() => setEditing(true)}>
            {t('plugins.written.edit')}
          </Button>
          <Button busy={busy === 'dismiss'} disabled={busy !== null} onClick={() => void press('dismiss')}>
            {t('plugins.written.dismiss')}
          </Button>
        </AskEnd>
      </AskShell>
      {editing && (
        <SkillDialog
          draft={{ skill: card, save: (plugin: OwnPluginInput) => answer({ decision: 'save', plugin }) }}
          onClose={() => setEditing(false)}
        />
      )}
    </li>
  );
}

// A skill that its assistant has not used for long and proposes to remove, under its look back: Remove or Keep. The
// answer is on the card, and comes with the chat's message.
export function SkillRemovalCard({ card, messageId }: { card: Removal; messageId: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const titleId = useId();
  const [busy, setBusy] = useState<'remove' | 'keep' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const name = { values: { name: card.title }, components: { name: <bdi /> } };
  if (card.decision)
    return (
      <li className="tool-line">
        <span role="status">
          <Trans i18nKey={`plugins.unused.${card.decision}`} {...name} />
        </span>
      </li>
    );
  const press = async (decision: 'remove' | 'keep') => {
    setBusy(decision);
    setError(null);
    try {
      await api('POST', `/api/assistants/skill-removals/${messageId}/${card.id}`, { decision });
      if (decision === 'remove') void queryClient.invalidateQueries({ queryKey: ['plugins'] });
    } catch (cause) {
      setError(errorText(cause));
      setBusy(null);
    }
  };
  return (
    <li className="tool-line approval">
      <AskShell id={titleId} icon={GraduationCap} title={<Trans i18nKey="plugins.unused.title" {...name} />}>
        <AskFacts
          facts={[{ name: t('plugins.unused.since'), value: formatDate(card.since, { dateStyle: 'medium' }) }]}
        />
        <AskEnd error={error} notes={[t('plugins.unused.waits')]}>
          <Button
            variant="primary"
            busy={busy === 'remove'}
            disabled={busy !== null}
            onClick={() => void press('remove')}
          >
            {t('plugins.unused.remove')}
          </Button>
          <Button busy={busy === 'keep'} disabled={busy !== null} onClick={() => void press('keep')}>
            {t('plugins.unused.keep')}
          </Button>
        </AskEnd>
      </AskShell>
    </li>
  );
}

// As written, folded when long.
function Instructions({ text }: { text: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const id = useId();
  const long = text.length > 600 || text.split('\n').length > 10;
  return (
    <>
      <span id={id} className={`reminder-text skill-text${long && !open ? ' folded' : ''}`} dir="auto">
        {text}
      </span>
      {long && (
        <TextToggle
          label={t(open ? 'plugins.written.showLess' : 'plugins.written.showAll')}
          expanded={open}
          controls={id}
          onClick={() => setOpen(!open)}
        />
      )}
    </>
  );
}
