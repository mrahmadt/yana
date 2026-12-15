import type { RemoteState } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api, errorText } from '../api';
import { Button, Field, Loading, Notice } from '../components/ui';
import { StepFooter, type StepProps } from './footer';

type Choice = 'cloud' | 'custom' | 'local';

const CHOICES: { id: Choice; title: string; text: string }[] = [
  {
    id: 'cloud',
    title: 'Yana Cloud',
    text: 'Get a secure public address through Yana Cloud, with no router or domain setup. Needs a free Yana Cloud account.',
  },
  {
    id: 'custom',
    title: 'My own address',
    text: 'You already reach this server through your own domain or reverse proxy.',
  },
  { id: 'local', title: 'This network only', text: 'Use Yana only at home or in the office.' },
];

export function RemoteStep({ onNext, onBack, onLater }: StepProps) {
  const queryClient = useQueryClient();
  const remote = useQuery({ queryKey: ['remote'], queryFn: () => api<RemoteState>('GET', '/api/remote') });
  const [choice, setChoice] = useState<Choice | null>(null);
  const [customUrl, setCustomUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const state = remote.data;
  const linking = state?.cloud?.status === 'linking' ? state.cloud : null;

  useEffect(() => {
    if (state && choice === null) {
      setChoice(state.cloud && state.cloud.status !== 'linking' && state.mode === 'cloud' ? 'cloud' : state.mode);
      setCustomUrl(state.customUrl ?? '');
    }
  }, [state, choice]);

  // While the person approves the link on Yana Cloud, ask every few seconds.
  useEffect(() => {
    if (!linking) return;
    const timer = setInterval(async () => {
      try {
        queryClient.setQueryData(['remote'], await api<RemoteState>('POST', '/api/remote/cloud/poll'));
      } catch (cause) {
        setError(errorText(cause));
        await remote.refetch();
      }
    }, 4000);
    return () => clearInterval(timer);
  }, [linking, queryClient, remote]);

  const call = async (path: string, method = 'POST', body?: unknown) => {
    setBusy(true);
    setError(null);
    try {
      const next = await api<RemoteState>(method, path, body);
      queryClient.setQueryData(['remote'], next);
      return next;
    } catch (cause) {
      setError(errorText(cause));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (choice === 'cloud') {
      if (state?.mode === 'cloud' && state.cloud && state.cloud.status !== 'linking') return onNext();
      await call('/api/remote/cloud');
      return;
    }
    const next =
      choice === 'custom'
        ? await call('/api/remote', 'PUT', { mode: 'custom', customUrl: customUrl.trim() })
        : await call('/api/remote', 'PUT', { mode: 'local' });
    if (next) onNext();
  };

  if (remote.isPending) return <Loading />;
  if (remote.error) return <Notice tone="error">{remote.error.message}</Notice>;
  const linked = state?.mode === 'cloud' && state.cloud && state.cloud.status !== 'linking' ? state.cloud : null;

  return (
    <div className="stack-24">
      <p className="supporting">
        Right now people reach this server at <span className="code">{state?.localUrl}</span>. Choose how you and the
        phone app reach it from anywhere else.
      </p>
      <fieldset className="plain-fieldset stack-8">
        <legend className="visually-hidden">Access from anywhere</legend>
        {CHOICES.map((item) => (
          <label key={item.id} className="choice">
            <input
              type="radio"
              name="remote"
              checked={choice === item.id}
              onChange={() => setChoice(item.id)}
              disabled={Boolean(linking)}
            />
            <span className="stack-8">
              <span className="label">{item.title}</span>
              <span className="supporting">{item.text}</span>
            </span>
          </label>
        ))}
      </fieldset>

      {choice === 'cloud' && linking && (
        <div className="card stack">
          <h2>Approve this server on Yana Cloud</h2>
          <p>
            Open{' '}
            <a href={linking.verificationUrl} target="_blank" rel="noreferrer">
              Yana Cloud ↗
            </a>
            , sign in or create an account, and check that it shows this code:
          </p>
          <p className="user-code">{linking.userCode}</p>
          <Loading label="Waiting for your approval…" />
          <div>
            <Button variant="quiet" onClick={() => call('/api/remote/cloud/cancel')}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {choice === 'cloud' && linked && (
        <Notice tone={linked.status === 'connected' ? 'success' : 'information'}>
          <p>
            {linked.status === 'connected' ? 'Connected. ' : 'Connecting to Yana Cloud… '}
            This server’s public address is{' '}
            <a href={linked.publicUrl} target="_blank" rel="noreferrer">
              {linked.publicUrl} ↗
            </a>
          </p>
        </Notice>
      )}
      {choice === 'custom' && (
        <Field
          label="Your address"
          hint="Saving it lets people sign in there. It does not set up DNS, certificates or your proxy."
        >
          {(props) => (
            <input
              {...props}
              className="input"
              type="url"
              placeholder="https://yana.example.com"
              value={customUrl}
              onChange={(event) => setCustomUrl(event.target.value)}
            />
          )}
        </Field>
      )}

      {error && <Notice tone="error">{error}</Notice>}
      <StepFooter onBack={onBack} later={onLater}>
        {!linking && (
          <Button
            variant="primary"
            onClick={save}
            busy={busy}
            disabled={!choice || (choice === 'custom' && !customUrl.trim())}
          >
            {choice === 'cloud' && !linked ? 'Connect to Yana Cloud' : 'Save and continue'}
          </Button>
        )}
      </StepFooter>
    </div>
  );
}
