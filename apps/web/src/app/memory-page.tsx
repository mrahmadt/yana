import type { AssistantView, MemoryFact, MemoryView } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, SlidersHorizontal } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useOutletContext, useParams } from 'react-router';
import { ApiError, api, errorText } from '../api';
import { Loading } from '../components/loading';
import { ConfirmDialog, RowMenu } from '../components/overlay';
import { Button, Field, Notice, SegmentedChoice } from '../components/ui';
import { formatDate } from '../i18n/format';
import { SettingsPage, useSaved } from './settings-pages';
import type { ShellContext } from './shell';

const FACT_MAX = 500;
// The count shows only near the limit.
const FACT_COUNT_FROM = 400;

const dateOf = (iso: string) => formatDate(iso, { dateStyle: 'medium' });

// An assistant's memory, as the server keeps it: Basic's notes or Advanced's facts.
export function MemoryPage() {
  const { t } = useTranslation();
  const { assistantId = '' } = useParams();
  const { me } = useOutletContext<ShellContext>();
  const assistant = useQuery({
    queryKey: ['assistant', assistantId],
    queryFn: () => api<AssistantView>('GET', `/api/assistants/${assistantId}`),
  });
  const memory = useQuery({
    enabled: me.memoryMode !== 'off',
    queryKey: ['memory', assistantId],
    queryFn: () => api<MemoryView>('GET', `/api/assistants/${assistantId}/memory`),
    // The assistant may save while the page is open.
    refetchOnWindowFocus: true,
  });

  // With memory Off, the page is hidden.
  if (me.memoryMode === 'off') return <Navigate to={`/settings/assistant/${assistantId}/profile`} replace />;
  if (assistant.isPending || memory.isPending) return <Loading shape="rows" label={t('memory.loading')} page />;
  if (!assistant.data || !memory.data)
    return <Notice tone="error">{(assistant.error ?? memory.error)?.message ?? t('common.notFound')}</Notice>;
  const name = assistant.data.name;
  const view = memory.data;

  return (
    <SettingsPage group="assistant" groupName={name} title={t('memory.title')}>
      {view.mode === 'basic' && (
        <>
          <p className="supporting">{t('memory.basicIntro', { name })}</p>
          <NotesEditor
            assistantId={assistantId}
            name={name}
            notes={view}
            // The notes as they are now, or null when they could not be read again.
            reload={async () => {
              const fresh = await memory.refetch();
              return fresh.isSuccess && fresh.data.mode === 'basic' ? fresh.data.notes : null;
            }}
          />
        </>
      )}
      {view.mode === 'advanced' && (
        <>
          <p className="supporting">{t('memory.advancedIntro', { name })}</p>
          <FactsList assistantId={assistantId} name={name} facts={view.facts} />
        </>
      )}
    </SettingsPage>
  );
}

function NotesEditor({
  assistantId,
  name,
  notes,
  reload,
}: {
  assistantId: string;
  name: string;
  notes: { notes: string; max: number };
  reload: () => Promise<string | null>;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState<string | null>(null);
  // The notes that the person's text was written from: a save names them, so that it never erases a note that the
  // assistant saved meanwhile.
  const [base, setBase] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saved = useSaved();
  const stored = notes.notes;
  const value = text ?? stored;
  const dirty = text !== null && text !== (base ?? stored);
  const used = [...value].length;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      // The server keeps the notes trimmed.
      const sent = value.trim();
      await api('PUT', `/api/assistants/${assistantId}/memory`, { notes: sent, before: base ?? stored });
      saved.show();
      // The notes as saved, or, when they could not be read again, as the person wrote them.
      if ((await reload()) !== null) {
        setText(null);
        setBase(null);
      } else {
        setText(sent);
        setBase(sent);
      }
    } catch (cause) {
      setError(errorText(cause));
      // The notes changed meanwhile. The person's text stays in the box, and a second Save replaces what is there now.
      if (cause instanceof ApiError && cause.status === 409) setBase(await reload());
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="stack" onSubmit={save} noValidate>
      <Field label={t('memory.notes')} hint={t('memory.characters', { used, max: notes.max })}>
        {(props) => (
          <textarea
            {...props}
            className="textarea"
            rows={14}
            dir="auto"
            placeholder={t('memory.notesPlaceholder', { name })}
            value={value}
            readOnly={busy}
            aria-invalid={used > notes.max || undefined}
            onChange={(event) => {
              if (text === null) setBase(stored);
              setText(event.target.value);
            }}
          />
        )}
      </Field>
      {error && <Notice tone="error">{error}</Notice>}
      {saved.notice}
      <div className="row">
        <Button type="submit" variant="primary" busy={busy} disabled={!dirty || used > notes.max}>
          {t('common.save')}
        </Button>
        {dirty && <span className="supporting">{t('memory.unsaved')}</span>}
      </div>
    </form>
  );
}

function FactsList({ assistantId, name, facts }: { assistantId: string; name: string; facts: MemoryFact[] }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState('');
  const [kind, setKind] = useState<MemoryFact['kind']>('fact');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<MemoryFact | null>(null);
  const reload = () => queryClient.invalidateQueries({ queryKey: ['memory', assistantId] });
  const length = [...draft.trim()].length;

  const add = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('POST', `/api/assistants/${assistantId}/memory/facts`, {
        content: draft.trim(),
        kind,
      });
      setDraft('');
      setKind('fact');
      await reload();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (fact: MemoryFact) => {
    setDeleting(null);
    setError(null);
    try {
      await api('DELETE', `/api/assistants/${assistantId}/memory/facts/${fact.id}`);
    } catch (cause) {
      setError(errorText(cause));
    }
    await reload();
  };

  return (
    <div className="stack-24">
      <form className="card stack memory-add" onSubmit={add} noValidate>
        <Field
          label={t('memory.addFact')}
          hint={length > FACT_COUNT_FROM && t('memory.characters', { used: length, max: FACT_MAX })}
        >
          {(props) => (
            <input
              {...props}
              className="input"
              dir="auto"
              placeholder={t('memory.addFactPlaceholder', { name })}
              value={draft}
              readOnly={busy}
              aria-invalid={length > FACT_MAX || undefined}
              onChange={(event) => setDraft(event.target.value)}
            />
          )}
        </Field>
        <div className="memory-add-row">
          <SegmentedChoice
            label={t('memory.kind')}
            hint={t(kind === 'preference' ? 'memory.kindPreferenceHint' : 'memory.kindFactHint', { name })}
            options={[
              { value: 'fact', label: t('memory.kindFact') },
              { value: 'preference', label: t('memory.kindPreference') },
            ]}
            value={kind}
            onChange={setKind}
          />
          <Button type="submit" variant="primary" busy={busy} disabled={length === 0 || length > FACT_MAX}>
            {t('common.add')}
          </Button>
        </div>
      </form>
      {error && <Notice tone="error">{error}</Notice>}
      {facts.length === 0 ? (
        <p className="supporting">{t('memory.noFacts', { name })}</p>
      ) : (
        (['preference', 'fact'] as const).map((kind) => {
          const shown = facts.filter((fact) => fact.kind === kind);
          if (shown.length === 0) return null;
          const Icon = kind === 'preference' ? SlidersHorizontal : FileText;
          return (
            <section key={kind} className="card memory-group" aria-labelledby={`memory-${kind}-title`}>
              <div className="memory-group-head">
                <h2 id={`memory-${kind}-title`} className="memory-group-title">
                  <Icon size={20} aria-hidden="true" />
                  {t(kind === 'preference' ? 'memory.preferences' : 'memory.facts', { count: shown.length })}
                </h2>
                <p className="supporting">{t(kind === 'preference' ? 'memory.preferencesHint' : 'memory.factsHint')}</p>
              </div>
              <ul className="list">
                {shown.map((fact) => (
                  <li key={fact.id}>
                    <div className="tight grow">
                      <span dir="auto">{fact.content}</span>
                      <span className="supporting">
                        {t('memory.factDetails', {
                          source: t(`memory.source.${fact.source}`),
                          date: dateOf(fact.updatedAt),
                        })}
                      </span>
                    </div>
                    <RowMenu
                      label={t('memory.moreActions', { fact: fact.content })}
                      items={[{ label: t('common.delete'), danger: true, onSelect: () => setDeleting(fact) }]}
                    />
                  </li>
                ))}
              </ul>
            </section>
          );
        })
      )}
      <ConfirmDialog
        open={deleting !== null}
        title={t(deleting?.kind === 'preference' ? 'memory.deletePreferenceTitle' : 'memory.deleteTitle')}
        body={<p>{t('memory.deleteBody', { name, fact: deleting?.content ?? '' })}</p>}
        confirmLabel={t(deleting?.kind === 'preference' ? 'memory.deletePreferenceConfirm' : 'memory.deleteConfirm')}
        onClose={() => setDeleting(null)}
        onConfirm={() => deleting && void remove(deleting)}
      />
    </div>
  );
}
