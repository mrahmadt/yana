import type { AssistantView, CatalogPlugin } from '@app/contracts';
import { CalendarDays, Check, FolderOpen, ListChecks, Mail } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Dialog } from '../components/overlay';
import { Notice } from '../components/ui';
import { isolate } from '../i18n/format';
import { about, isOf, useCatalog } from '../plugins/catalog';
import { usePlugins } from '../plugins/data';
import { EnableSuggestion, SuggestedIcon, SuggestionNeeds } from '../plugins/suggested';

// What most people use. Only the kinds are named here: the plugins of each are looked up in the catalog by these words,
// so that a new one of the catalog shows by itself.
const KINDS = [
  { key: 'email', Icon: Mail, words: ['mail', 'email'] },
  { key: 'calendar', Icon: CalendarDays, words: ['calendar'] },
  { key: 'files', Icon: FolderOpen, words: ['file'] },
  { key: 'tasks', Icon: ListChecks, words: ['task', 'to-do'] },
] as const;

// In a main assistant's first chat: what to connect, and for each kind its plugins over the chat, so that the person
// stays in it. `children` shows instead when the catalog has none of them, such as when it is off, or the person's
// plugins could not be read.
export function FirstPlugins({
  assistant,
  away,
  children,
}: {
  assistant: AssistantView;
  away: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const catalog = useCatalog();
  const plugins = usePlugins();
  const titleId = useId();
  const [open, setOpen] = useState<(typeof KINDS)[number]['key'] | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (plugins.isError && !plugins.data) return children;
  if (catalog.isPending || plugins.isPending) return null;

  const has = (entry: CatalogPlugin) =>
    plugins.data?.some((plugin) => isOf(plugin, entry) && plugin.assistants.includes(assistant.id));
  const kinds = KINDS.map((kind) => {
    const entries = about(catalog.data?.plugins ?? [], [...kind.words]);
    return { ...kind, entries, added: entries.find(has) };
  }).filter(({ entries }) => entries.length > 0);
  if (kinds.length === 0) return children;

  const shown = kinds.find(({ key }) => key === open);
  const show = (key: typeof open) => {
    setError(null);
    setOpen(key);
  };
  return (
    <section className={`first-plugins ${away ? 'away' : ''}`} aria-labelledby={titleId}>
      <div className="tight">
        <h3 id={titleId}>{t('chat.connect.title')}</h3>
        <p className="supporting">{t('chat.connect.text')}</p>
      </div>
      <ul className="starters">
        {kinds.map(({ key, Icon, added }) => (
          <li key={key}>
            <button type="button" className="starter" aria-haspopup="dialog" onClick={() => show(key)}>
              <span className={`starter-icon ${added ? 'done' : ''}`}>
                {added ? <Check size={18} aria-hidden="true" /> : <Icon size={18} aria-hidden="true" />}
              </span>
              <span className="tight">
                <span className="label">{t(`chat.connect.${key}.name`)}</span>
                <span className="supporting">
                  {added ? t('chat.connect.added', { name: isolate(added.name) }) : t(`chat.connect.${key}.hint`)}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      <Dialog
        open={shown !== undefined}
        title={shown && t(`chat.connect.${shown.key}.title`)}
        intro={t('chat.connect.intro', { name: isolate(assistant.name) })}
        className="sheet"
        onClose={() => show(null)}
      >
        <ul className="card row-card">
          {shown?.entries.map((entry) => {
            const suggestion = { key: entry.id, name: entry.name };
            return (
              <li key={entry.id} className="row-line">
                <SuggestedIcon suggestion={suggestion} small={false} />
                <span className="tight grow">
                  <bdi className="label">{entry.name}</bdi>
                  <span className="supporting" dir="auto">
                    {entry.summary}
                  </span>
                  {!has(entry) && <SuggestionNeeds suggestion={suggestion} />}
                </span>
                {has(entry) ? (
                  <span className="supporting">{t('plugins.suggested.added')}</span>
                ) : (
                  <EnableSuggestion
                    suggestion={suggestion}
                    assistantId={assistant.id}
                    label={t('plugins.suggested.add')}
                    ariaLabel={t('plugins.suggested.addLabel', { name: isolate(entry.name) })}
                    onEnabled={() => show(null)}
                    onError={setError}
                  />
                )}
              </li>
            );
          })}
        </ul>
        {error && <Notice tone="error">{error}</Notice>}
        <p>
          <Link to={`/s/${assistant.spaceId}/plugins?tab=browse`}>{t('chat.connect.browse')}</Link>
        </p>
      </Dialog>
    </section>
  );
}
