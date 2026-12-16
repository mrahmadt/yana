import type { AssistantView } from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Link, Navigate, useOutletContext, useParams } from 'react-router';
import { ApiError, api, errorText } from '../api';
import { Kite } from '../components/kite';
import { Button, Field, Loading, Notice } from '../components/ui';
import { useSaved } from './settings-pages';
import type { ShellContext } from './shell';

type Memory = { notes: string; used: number; max: number; mode: 'off' | 'basic' | 'advanced' | 'mem0' };

// What the person sees when the server's memory is not Basic, the only kind built so far.
const NOT_BASIC: Record<'advanced' | 'mem0', string> = {
  advanced:
    'This server uses Advanced memory, which comes in a later step. Until then {name} saves no notes and does not read these.',
  mem0: 'This server uses Mem0, which comes in a later step. Until then {name} saves no notes and does not read these.',
};

// An assistant's notes about its person: what it reads in every reply, and what the person can change.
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
    queryFn: () => api<Memory>('GET', `/api/assistants/${assistantId}/memory`),
    // The assistant may save a note while the page is open.
    refetchOnWindowFocus: true,
  });
  const [text, setText] = useState<string | null>(null);
  // The notes that the person's text was written from: a save names them, so that it never erases a note that the
  // assistant saved meanwhile.
  const [base, setBase] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saved = useSaved();

  // With memory Off, the page is hidden.
  if (me.memoryMode === 'off') return <Navigate to={space ? `/s/${space.id}/a/${assistantId}` : '/'} replace />;
  if (assistant.isPending || memory.isPending) return <Loading />;
  if (!assistant.data || !memory.data)
    return <Notice tone="error">{(assistant.error ?? memory.error)?.message ?? 'Not found'}</Notice>;
  const name = assistant.data.name;
  const stored = memory.data.notes;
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
      const fresh = await memory.refetch();
      // The notes as saved, or, when they could not be read again, as the person wrote them.
      if (fresh.isSuccess) {
        setText(null);
        setBase(null);
      } else {
        setText(sent);
        setBase(sent);
      }
    } catch (cause) {
      setError(errorText(cause));
      // The notes changed meanwhile. The person's text stays in the box, and a second Save replaces what is there now.
      if (cause instanceof ApiError && cause.status === 409) setBase((await memory.refetch()).data?.notes ?? null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page stack-24">
      <div className="row">
        <Kite kite={assistant.data.kite} size="small" />
        <h1>Memory of {name}</h1>
      </div>
      <p className="supporting">
        {name} keeps short notes about you, one to a line, and reads them in every reply. It saves a note when you tell
        it something lasting, or ask it to remember. Keep passwords and codes out of these notes. Only you can see them.
      </p>
      {(memory.data.mode === 'advanced' || memory.data.mode === 'mem0') && (
        <Notice>
          <p>{NOT_BASIC[memory.data.mode].replace('{name}', name)}</p>
          {me.user.role === 'admin' && (
            <p>
              <Link to="/settings/server/memory">Change memory in Settings</Link>
            </p>
          )}
        </Notice>
      )}
      <form className="stack" onSubmit={save} noValidate>
        <Field label="Notes" hint={`${used} of ${memory.data.max} characters`}>
          {(props) => (
            <textarea
              {...props}
              className="textarea"
              rows={14}
              dir="auto"
              placeholder={`No notes yet. ${name} adds them as you chat.`}
              value={value}
              readOnly={busy}
              aria-invalid={used > memory.data.max || undefined}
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
          <Button type="submit" variant="primary" busy={busy} disabled={!dirty || used > memory.data.max}>
            Save
          </Button>
          {dirty && <span className="supporting">Unsaved changes</span>}
          {space && (
            <Link className="button quiet" to={`/s/${space.id}/a/${assistantId}`}>
              Back to the chat
            </Link>
          )}
        </div>
      </form>
    </div>
  );
}
