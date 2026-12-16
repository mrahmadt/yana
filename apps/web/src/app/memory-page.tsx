import type { AssistantView, MemoryFact, MemoryView } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Link, Navigate, useOutletContext, useParams } from 'react-router';
import { ApiError, api, errorText } from '../api';
import { Kite } from '../components/kite';
import { ConfirmDialog, RowMenu } from '../components/overlay';
import { Button, Field, Loading, Notice } from '../components/ui';
import { useSaved } from './settings-pages';
import type { ShellContext } from './shell';

const FACT_MAX = 500;

const SOURCE: Record<MemoryFact['source'], string> = {
  chat: 'Saved in the chat',
  learned: 'Learned from the chat',
  person: 'Added by you',
  notes: 'From earlier notes',
};

const dateOf = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });

// An assistant's memory, as the server keeps it: Basic's notes, Advanced's facts, or a notice for Mem0.
export function MemoryPage() {
  const { assistantId = '' } = useParams();
  const { me, space } = useOutletContext<ShellContext>();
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
  if (me.memoryMode === 'off') return <Navigate to={space ? `/s/${space.id}/a/${assistantId}` : '/'} replace />;
  if (assistant.isPending || memory.isPending) return <Loading />;
  if (!assistant.data || !memory.data)
    return <Notice tone="error">{(assistant.error ?? memory.error)?.message ?? 'Not found'}</Notice>;
  const name = assistant.data.name;
  const view = memory.data;
  const back = space && (
    <Link className="button quiet" to={`/s/${space.id}/a/${assistantId}`}>
      Back to the chat
    </Link>
  );

  return (
    <div className="page stack-24">
      <div className="row">
        <Kite kite={assistant.data.kite} size="small" />
        <h1>Memory of {name}</h1>
      </div>
      {view.mode === 'basic' && (
        <>
          <p className="supporting">
            {name} keeps short notes about you, one to a line, and reads them in every reply. It saves a note when you
            tell it something lasting, or ask it to remember. Keep passwords and codes out of these notes. Only you can
            see them.
          </p>
          <NotesEditor
            assistantId={assistantId}
            name={name}
            notes={view}
            back={back}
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
          <p className="supporting">
            {name} keeps facts about you and recalls the ones that fit what you write. It saves them when you ask, and
            learns them from what you tell it; each one shows under the reply. Keep passwords and codes out of memory.
            Only you can see these facts.
          </p>
          <FactsList assistantId={assistantId} name={name} facts={view.facts} />
          <div className="row">{back}</div>
        </>
      )}
      {view.mode === 'mem0' && (
        <>
          <Notice>
            <p>This server uses Mem0, which comes in a later step. Until then {name} keeps no memory.</p>
            {me.user.role === 'admin' && (
              <p>
                <Link to="/settings/server/memory">Change memory in Settings</Link>
              </p>
            )}
          </Notice>
          <div className="row">{back}</div>
        </>
      )}
    </div>
  );
}

function NotesEditor({
  assistantId,
  name,
  notes,
  back,
  reload,
}: {
  assistantId: string;
  name: string;
  notes: { notes: string; max: number };
  back: React.ReactNode;
  reload: () => Promise<string | null>;
}) {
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
      <Field label="Notes" hint={`${used} of ${notes.max} characters`}>
        {(props) => (
          <textarea
            {...props}
            className="textarea"
            rows={14}
            dir="auto"
            placeholder={`No notes yet. ${name} adds them as you chat.`}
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
          Save
        </Button>
        {dirty && <span className="supporting">Unsaved changes</span>}
        {back}
      </div>
    </form>
  );
}

function FactsList({ assistantId, name, facts }: { assistantId: string; name: string; facts: MemoryFact[] }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState('');
  const [preference, setPreference] = useState(false);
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
        kind: preference ? 'preference' : 'fact',
      });
      setDraft('');
      setPreference(false);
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
      <form className="stack" onSubmit={add} noValidate>
        <Field label="Add a fact" hint={`What ${name} should know about you. ${length} of ${FACT_MAX} characters`}>
          {(props) => (
            <input
              {...props}
              className="input"
              dir="auto"
              value={draft}
              readOnly={busy}
              aria-invalid={length > FACT_MAX || undefined}
              onChange={(event) => setDraft(event.target.value)}
            />
          )}
        </Field>
        <label className="check">
          <input type="checkbox" checked={preference} onChange={(event) => setPreference(event.target.checked)} />
          It is a preference: how I want {name} to help
        </label>
        <div className="row">
          <Button type="submit" variant="primary" busy={busy} disabled={length === 0 || length > FACT_MAX}>
            Add
          </Button>
        </div>
      </form>
      {error && <Notice tone="error">{error}</Notice>}
      <section className="stack" aria-labelledby="facts-title">
        <h2 id="facts-title">{facts.length === 1 ? '1 fact' : `${facts.length} facts`}</h2>
        {facts.length === 0 ? (
          <p className="supporting">No facts yet. {name} adds them as you chat.</p>
        ) : (
          <ul className="list">
            {facts.map((fact) => (
              <li key={fact.id}>
                <div className="stack-8 grow">
                  <span dir="auto">{fact.content}</span>
                  <span className="supporting">
                    {fact.kind === 'preference' ? 'Preference · ' : ''}
                    {SOURCE[fact.source]} · {dateOf(fact.updatedAt)}
                  </span>
                </div>
                <RowMenu
                  label={`More actions for ${fact.content}`}
                  items={[{ label: 'Delete', danger: true, onSelect: () => setDeleting(fact) }]}
                />
              </li>
            ))}
          </ul>
        )}
      </section>
      <ConfirmDialog
        open={deleting !== null}
        title="Delete this fact?"
        body={
          <p>
            {name} will no longer know: “{deleting?.content}”. It may still see it in the earlier part of the chat.
          </p>
        }
        confirmLabel="Delete fact"
        onClose={() => setDeleting(null)}
        onConfirm={() => deleting && void remove(deleting)}
      />
    </div>
  );
}
