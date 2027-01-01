import type { AssistantView, MemoryFact, MemoryView } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, SlidersHorizontal } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useOutletContext, useParams } from 'react-router';
import { ApiError, api, errorText } from '../api';
import { Loading } from '../components/loading';
import { ConfirmDialog, RowMenu } from '../components/overlay';
import { PageHead } from '../components/page-head';
import { LoadProblem } from '../components/page-state';
import { SaveBar } from '../components/save-bar';
import { Button, Field, Notice, SegmentedChoice } from '../components/ui';
import { formatDate } from '../i18n/format';
import { addNote, changeNote, notesOf, oneLine } from './memory-notes';
import { useSaved } from './settings-pages';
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
  if (me.memoryMode === 'off') return <Navigate to=".." relative="path" replace />;
  if (assistant.isPending || memory.isPending) return <Loading shape="rows" label={t('memory.loading')} page />;
  if (!assistant.data || !memory.data)
    return (
      <LoadProblem
        error={assistant.error ?? memory.error}
        title={t('memory.loadFailed')}
        gone={t('pages.assistantGone')}
        whole
        busy={assistant.isFetching || memory.isFetching}
        onRetry={() => void Promise.all([assistant.refetch(), memory.refetch()])}
      />
    );
  const name = assistant.data.name;
  const view = memory.data;

  return (
    <div className="page stack-24">
      <PageHead
        title={t('memory.title', { name })}
        intro={t(view.mode === 'basic' ? 'memory.basicIntro' : 'memory.advancedIntro', { name })}
      />
      {view.mode === 'basic' && (
        <Notes
          assistantId={assistantId}
          name={name}
          notes={view}
          // The notes as they are now, or null when they could not be read again.
          reload={async () => {
            const fresh = await memory.refetch();
            return fresh.isSuccess && fresh.data.mode === 'basic' ? fresh.data.notes : null;
          }}
        />
      )}
      {view.mode === 'advanced' && <FactsList assistantId={assistantId} name={name} facts={view.facts} />}
    </div>
  );
}

type NotesProps = {
  assistantId: string;
  name: string;
  notes: { notes: string; used: number; max: number };
  reload: () => Promise<string | null>;
};

// From here on the notes are nearly full, and the page says how full.
const NEARLY_FULL = 0.8;

// Basic memory: a row for each note, a box to add one, and all of them as one text for a bigger change.
function Notes({ assistantId, name, notes, reload }: NotesProps) {
  const { t } = useTranslation();
  const [asText, setAsText] = useState(false);
  const [draft, setDraft] = useState('');
  // The note being changed, by its place, and its new words.
  const [editing, setEditing] = useState<{ at: number; note: string; text: string } | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [busy, setBusy] = useState<'add' | 'edit' | 'delete' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const list = notesOf(notes.notes);
  // After an edit, the keyboard goes on from that row's menu.
  const rows = useRef<HTMLUListElement>(null);
  const left = useRef<number | null>(null);
  useEffect(() => {
    if (editing || left.current === null) return;
    rows.current?.children[left.current]?.querySelector('button')?.focus();
    left.current = null;
  }, [editing]);
  const stopEditing = () => {
    left.current = editing?.at ?? null;
    setEditing(null);
  };
  const full = notes.used / notes.max;

  // Saves the notes as `edit` makes them. The assistant can save a note of its own meanwhile: then the change is made
  // once more, on the notes as they are now.
  const save = async (kind: 'add' | 'edit' | 'delete', edit: (text: string) => string | null): Promise<boolean> => {
    setBusy(kind);
    setError(null);
    try {
      let before: string | null = notes.notes;
      for (let tries = 0; before !== null; tries++) {
        const after = edit(before);
        if (after === null) throw new Error(t('memory.noteGone'));
        if ([...after.trim()].length > notes.max && after.length > before.length) throw new Error(t('memory.full'));
        try {
          await api('PUT', `/api/assistants/${assistantId}/memory`, { notes: after.trim(), before });
          break;
        } catch (cause) {
          if (!(cause instanceof ApiError && cause.status === 409) || tries > 1) throw cause;
          before = await reload();
          if (before === null) throw cause;
        }
      }
      await reload();
      return true;
    } catch (cause) {
      setError(errorText(cause));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const add = async (event: FormEvent) => {
    event.preventDefault();
    const note = oneLine(draft);
    if (note && (await save('add', (text) => addNote(text, note)))) setDraft('');
  };
  const change = async (event: FormEvent) => {
    event.preventDefault();
    if (!editing || busy) return;
    const next = oneLine(editing.text);
    if (next && (await save('edit', (text) => changeNote(text, editing.note, next)))) stopEditing();
  };

  if (asText)
    return (
      <NotesEditor
        assistantId={assistantId}
        name={name}
        notes={notes}
        reload={reload}
        onDone={() => setAsText(false)}
      />
    );
  return (
    <div className="stack-24">
      <form className="note-add" onSubmit={add} noValidate>
        <input
          className="note-input"
          dir="auto"
          aria-label={t('memory.addFact')}
          placeholder={t('memory.addFactPlaceholder', { name })}
          value={draft}
          readOnly={busy !== null}
          onChange={(event) => setDraft(event.target.value)}
        />
        <Button type="submit" variant="tonal" busy={busy === 'add'} disabled={!draft.trim() || busy !== null}>
          {t('common.add')}
        </Button>
      </form>
      {error && <Notice tone="error">{error}</Notice>}
      {list.length === 0 ? (
        <p className="supporting">{t('memory.notesPlaceholder', { name })}</p>
      ) : (
        <ul ref={rows} className="card list note-list">
          {list.map((note, at) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: two notes can say the same.
            <li key={at}>
              {editing?.at === at ? (
                <form className="note-edit" onSubmit={change} noValidate>
                  <textarea
                    className="textarea"
                    rows={2}
                    dir="auto"
                    aria-label={t('memory.editNote')}
                    // biome-ignore lint/a11y/noAutofocus: the person asked to change this note.
                    autoFocus
                    value={editing.text}
                    readOnly={busy !== null}
                    onChange={(event) => setEditing({ ...editing, text: event.target.value })}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') stopEditing();
                      // A note is one line, so Enter saves it.
                      if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                        event.preventDefault();
                        event.currentTarget.form?.requestSubmit();
                      }
                    }}
                  />
                  <div className="row">
                    <Button type="submit" variant="primary" busy={busy === 'edit'} disabled={!editing.text.trim()}>
                      {t('common.save')}
                    </Button>
                    <Button variant="quiet" onClick={stopEditing}>
                      {t('common.cancel')}
                    </Button>
                  </div>
                </form>
              ) : (
                <>
                  <span className="grow note-text" dir="auto">
                    {note}
                  </span>
                  <RowMenu
                    label={t('memory.moreActions', { fact: note })}
                    disabled={busy !== null}
                    items={[
                      {
                        label: t('memory.edit'),
                        onSelect: () => {
                          setError(null);
                          setEditing({ at, note, text: note });
                        },
                      },
                      { label: t('common.delete'), danger: true, onSelect: () => setDeleting(note) },
                    ]}
                  />
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="note-foot">
        <span className="note-room">
          <meter
            className={`note-meter ${full >= NEARLY_FULL ? 'high' : ''}`}
            min={0}
            max={notes.max}
            value={notes.used}
            aria-label={t('memory.room')}
          />
          <span className="supporting">
            {full >= 1
              ? t('memory.full')
              : full >= NEARLY_FULL
                ? t('memory.nearlyFull', { used: notes.used, max: notes.max })
                : t('memory.roomLeft')}
          </span>
        </span>
        {list.length > 0 && (
          <Button
            onClick={() => {
              setEditing(null);
              setError(null);
              setAsText(true);
            }}
          >
            {t('memory.editAll')}
          </Button>
        )}
      </div>
      <ConfirmDialog
        open={deleting !== null}
        title={t('memory.deleteTitle')}
        body={<p>{t('memory.deleteBody', { name, fact: deleting ?? '' })}</p>}
        confirmLabel={t('memory.deleteConfirm')}
        busy={busy === 'delete'}
        onClose={() => setDeleting(null)}
        onConfirm={async () => {
          if (deleting === null) return;
          await save('delete', (text) => changeNote(text, deleting, null));
          setDeleting(null);
        }}
      />
    </div>
  );
}

// All the notes as one text.
function NotesEditor({ assistantId, name, notes, reload, onDone }: NotesProps & { onDone: () => void }) {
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
      <div>
        <Button disabled={busy} onClick={onDone}>
          {dirty ? t('saveBar.discard') : t('memory.backToList')}
        </Button>
      </div>
      <SaveBar dirty={dirty} saved={saved.saved} busy={busy} error={error} disabled={!dirty || used > notes.max} />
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

  const changeKind = async (fact: MemoryFact) => {
    setError(null);
    try {
      await api('PATCH', `/api/assistants/${assistantId}/memory/facts/${fact.id}`, {
        kind: fact.kind === 'preference' ? 'fact' : 'preference',
      });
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
                      items={[
                        {
                          label: t(kind === 'preference' ? 'memory.changeToFact' : 'memory.changeToPreference'),
                          onSelect: () => void changeKind(fact),
                        },
                        { label: t('common.delete'), danger: true, onSelect: () => setDeleting(fact) },
                      ]}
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
