import type {
  AiDefaults,
  ChatGptStart,
  Connection,
  CopilotPoll,
  CopilotStart,
  Model,
  ModelRef,
  ModelTestResult,
  Provider,
} from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api, errorText } from '../api';
import { Button, Field, Loading, Notice } from '../components/ui';
import { StepFooter, type StepProps } from './footer';

const key = (ref: ModelRef | null) => (ref ? `${ref.connectionId}::${ref.model}` : '');
const ref = (value: string): ModelRef | null => {
  const [connectionId, ...rest] = value.split('::');
  return connectionId && rest.length ? { connectionId, model: rest.join('::') } : null;
};

export function ModelSelect({
  connections,
  value,
  onChange,
  list = 'models',
  empty,
  ...props
}: {
  connections: Connection[];
  value: ModelRef | null;
  onChange: (value: ModelRef | null) => void;
  list?: 'models' | 'embeddingModels';
  empty: string;
  id?: string;
}) {
  return (
    <select {...props} className="select" value={key(value)} onChange={(event) => onChange(ref(event.target.value))}>
      <option value="">{empty}</option>
      {connections
        .filter((connection) => connection[list].length > 0)
        .map((connection) => (
          <optgroup key={connection.id} label={connection.label}>
            {connection[list].map((model: Model) => (
              <option key={model.id} value={key({ connectionId: connection.id, model: model.id })}>
                {model.name}
              </option>
            ))}
          </optgroup>
        ))}
    </select>
  );
}

export function useConnections() {
  return useQuery({ queryKey: ['ai', 'connections'], queryFn: () => api<Connection[]>('GET', '/api/ai/connections') });
}

export function AiStep({ onNext, onBack, onLater }: StepProps) {
  const queryClient = useQueryClient();
  const connections = useConnections();
  const saved = useQuery({
    queryKey: ['ai', 'defaults'],
    queryFn: () => api<{ defaults: AiDefaults | null }>('GET', '/api/ai/defaults'),
  });
  const [assistantModel, setAssistantModel] = useState<ModelRef | null>(null);
  const [backgroundModel, setBackgroundModel] = useState<ModelRef | null>(null);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!touched && saved.data?.defaults) {
      setAssistantModel(saved.data.defaults.assistantModel);
      setBackgroundModel(saved.data.defaults.backgroundModel);
    }
  }, [saved.data, touched]);

  const list = connections.data ?? [];
  // A first connection suggests its first model, so that one connection is enough to continue.
  useEffect(() => {
    const first = list[0]?.models[0];
    if (!touched && !saved.data?.defaults && !assistantModel && list[0] && first)
      setAssistantModel({ connectionId: list[0].id, model: first.id });
  }, [list, touched, saved.data, assistantModel]);

  const changed = async () => {
    await queryClient.invalidateQueries({ queryKey: ['ai'] });
  };

  const save = async () => {
    if (!assistantModel) return;
    setBusy(true);
    setError(null);
    try {
      await api('PUT', '/api/ai/defaults', { assistantModel, backgroundModel });
      onNext();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  if (connections.isPending || saved.isPending) return <Loading />;

  return (
    <div className="stack-24">
      <p className="supporting">
        Connect an AI you already use, then choose your models. Every assistant on this server uses these connections.
      </p>
      {connections.error && <Notice tone="error">{connections.error.message}</Notice>}

      <section className="stack" aria-labelledby="connections-title">
        <h2 id="connections-title">AI connections</h2>
        {list.length === 0 ? (
          <p className="supporting">No AI connections yet.</p>
        ) : (
          <ul className="list">
            {list.map((connection) => (
              <ConnectionRow key={connection.id} connection={connection} onChanged={changed} />
            ))}
          </ul>
        )}
        <AddConnection onAdded={changed} first={list.length === 0} />
      </section>

      {list.length > 0 && (
        <>
          <ModelTest connections={list} />
          <section className="stack" aria-labelledby="models-title">
            <h2 id="models-title">Your models</h2>
            <Field
              label="Default assistant model"
              hint="New assistants use this model. You can change it per assistant."
            >
              {(props) => (
                <ModelSelect
                  {...props}
                  connections={list}
                  value={assistantModel}
                  empty="Choose a model"
                  onChange={(value) => {
                    setTouched(true);
                    setAssistantModel(value);
                  }}
                />
              )}
            </Field>
            <Field
              label="Background work"
              hint="Used for memory and conversation summaries. A small, fast model keeps costs down."
            >
              {(props) => (
                <ModelSelect
                  {...props}
                  connections={list}
                  value={backgroundModel}
                  empty="Same as the assistant model"
                  onChange={(value) => {
                    setTouched(true);
                    setBackgroundModel(value);
                  }}
                />
              )}
            </Field>
          </section>
        </>
      )}

      {error && <Notice tone="error">{error}</Notice>}
      <StepFooter onBack={onBack} later={onLater}>
        <Button variant="primary" onClick={save} busy={busy} disabled={!assistantModel}>
          Save and continue
        </Button>
      </StepFooter>
    </div>
  );
}

function ConnectionRow({ connection, onChanged }: { connection: Connection; onChanged: () => Promise<void> }) {
  const [busy, setBusy] = useState<'refresh' | 'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = (kind: 'refresh' | 'remove') => async () => {
    setBusy(kind);
    setError(null);
    try {
      if (kind === 'remove') await api('DELETE', `/api/ai/connections/${connection.id}`);
      else await api('POST', `/api/ai/connections/${connection.id}/refresh`);
      await onChanged();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };
  return (
    <li>
      <div className="stack-8">
        <span className="label">{connection.label}</span>
        <span className="supporting">
          {connection.models.length} {connection.models.length === 1 ? 'model' : 'models'}
        </span>
        {error && <span className="field-error">{error}</span>}
      </div>
      <div className="row">
        <Button variant="tonal" onClick={run('refresh')} busy={busy === 'refresh'}>
          Refresh models
        </Button>
        <Button variant="danger-outline" onClick={run('remove')} busy={busy === 'remove'}>
          Remove
        </Button>
      </div>
    </li>
  );
}

function AddConnection({ onAdded, first }: { onAdded: () => Promise<void>; first: boolean }) {
  const providers = useQuery({
    queryKey: ['ai', 'providers'],
    queryFn: () => api<Provider[]>('GET', '/api/ai/providers'),
  });
  const [open, setOpen] = useState(first);
  const [providerId, setProviderId] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const provider = providers.data?.find((item) => item.id === providerId);

  useEffect(() => setOpen(first), [first]);

  const reset = async () => {
    setProviderId('');
    setApiKey('');
    setBaseUrl('');
    setError(null);
    setOpen(false);
    await onAdded();
  };

  const add = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('POST', '/api/ai/connections', {
        provider: providerId,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        ...(baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}),
      });
      await reset();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  if (!open)
    return (
      <div>
        <Button variant="tonal" onClick={() => setOpen(true)}>
          Add a connection
        </Button>
      </div>
    );

  return (
    <div className="card stack">
      <Field label="Provider">
        {(props) => (
          <select
            {...props}
            className="select"
            value={providerId}
            onChange={(event) => {
              setProviderId(event.target.value);
              setError(null);
            }}
          >
            <option value="">Choose a provider</option>
            <optgroup label="Sign in with a plan you pay for">
              {providers.data
                ?.filter((item) => item.kind === 'subscription')
                .map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
            </optgroup>
            <optgroup label="API key">
              {providers.data
                ?.filter((item) => item.kind === 'api_key')
                .map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
            </optgroup>
            <optgroup label="Your own model server">
              {providers.data
                ?.filter((item) => item.kind === 'server')
                .map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
            </optgroup>
          </select>
        )}
      </Field>

      {provider?.kind === 'server' && (
        <Field label="Server address" hint="An OpenAI-compatible address, such as http://192.168.1.20:11434/v1.">
          {(props) => (
            <input
              {...props}
              className="input"
              type="url"
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
            />
          )}
        </Field>
      )}
      {(provider?.kind === 'api_key' || provider?.kind === 'server') && (
        <Field label={provider.kind === 'server' ? 'API key (if the server needs one)' : 'API key'}>
          {(props) => (
            <input
              {...props}
              className="input"
              type="password"
              autoComplete="off"
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
            />
          )}
        </Field>
      )}
      {provider?.id === 'chatgpt' && <ChatGptSignIn onAdded={reset} />}
      {provider?.id === 'github-copilot' && <CopilotSignIn onAdded={reset} />}

      {error && <Notice tone="error">{error}</Notice>}
      <div className="row">
        {(provider?.kind === 'api_key' || provider?.kind === 'server') && (
          <Button
            variant="primary"
            onClick={add}
            busy={busy}
            disabled={provider.kind === 'api_key' ? !apiKey.trim() : !baseUrl.trim()}
          >
            Connect
          </Button>
        )}
        {!first && (
          <Button variant="quiet" onClick={() => setOpen(false)}>
            Cancel
          </Button>
        )}
      </div>
      {busy && <p className="supporting">Checking the connection and reading its models…</p>}
    </div>
  );
}

function ChatGptSignIn({ onAdded }: { onAdded: () => Promise<void> }) {
  const [attempt, setAttempt] = useState<ChatGptStart | null>(null);
  const [pasted, setPasted] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    setError(null);
    try {
      const started = await api<ChatGptStart>('POST', '/api/ai/chatgpt/start');
      setAttempt(started);
      window.open(started.authorizeUrl, '_blank', 'noopener');
    } catch (cause) {
      setError(errorText(cause));
    }
  };

  const finish = async () => {
    if (!attempt) return;
    setBusy(true);
    setError(null);
    try {
      await api('POST', '/api/ai/chatgpt/finish', { attemptId: attempt.attemptId, pastedUrl: pasted.trim() });
      await onAdded();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <p className="supporting">
        Uses your ChatGPT plan. Sign in at OpenAI in a new tab. When it finishes, that tab shows a page that does not
        load: copy its whole address and paste it here.
      </p>
      {!attempt ? (
        <div>
          <Button variant="primary" onClick={start}>
            Sign in with ChatGPT ↗
          </Button>
        </div>
      ) : (
        <>
          <p className="supporting">
            The tab didn’t open?{' '}
            <a href={attempt.authorizeUrl} target="_blank" rel="noreferrer">
              Open the OpenAI sign-in ↗
            </a>
          </p>
          <Field label="Address of the page that did not load" hint={`It starts with ${attempt.redirectUri}`}>
            {(props) => (
              <input {...props} className="input" value={pasted} onChange={(event) => setPasted(event.target.value)} />
            )}
          </Field>
          <div>
            <Button variant="primary" onClick={finish} busy={busy} disabled={!pasted.trim()}>
              Finish sign-in
            </Button>
          </div>
        </>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}

function CopilotSignIn({ onAdded }: { onAdded: () => Promise<void> }) {
  const [attempt, setAttempt] = useState<CopilotStart | null>(null);
  const added = useRef(onAdded);
  added.current = onAdded;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!attempt) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const result = await api<CopilotPoll>('POST', '/api/ai/copilot/poll', { attemptId: attempt.attemptId });
        if (stopped) return;
        if (result.status === 'pending') {
          timer = setTimeout(poll, result.intervalMs);
          return;
        }
        setAttempt(null);
        if (result.status === 'failed') setError(result.message);
        else await added.current();
      } catch (cause) {
        if (!stopped) setError(errorText(cause));
      }
    };
    timer = setTimeout(poll, 5000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [attempt]);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      setAttempt(await api<CopilotStart>('POST', '/api/ai/copilot/start'));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <p className="supporting">Uses your GitHub Copilot plan. You approve Yana on GitHub with a short code.</p>
      {!attempt ? (
        <div>
          <Button variant="primary" onClick={start} busy={busy}>
            Sign in with GitHub
          </Button>
        </div>
      ) : (
        <div className="stack">
          <p>
            Open{' '}
            <a href={attempt.verificationUri} target="_blank" rel="noreferrer">
              {attempt.verificationUri} ↗
            </a>{' '}
            and enter this code:
          </p>
          <p className="user-code">{attempt.userCode}</p>
          <Loading label="Waiting for GitHub…" />
        </div>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}

function ModelTest({ connections }: { connections: Connection[] }) {
  const [model, setModel] = useState<ModelRef | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ModelTestResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    if (!model) return;
    setBusy(true);
    setResult(null);
    setError(null);
    try {
      setResult(await api<ModelTestResult>('POST', '/api/ai/test', model));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="stack" aria-labelledby="test-title">
      <h2 id="test-title">Test a model</h2>
      <p className="supporting">
        Sends one short test message to the provider, which may charge for it. No chat is saved.
      </p>
      <Field label="Model to test">
        {(props) => (
          <ModelSelect
            {...props}
            connections={connections}
            value={model}
            empty="Choose a model"
            onChange={(value) => {
              setModel(value);
              setResult(null);
            }}
          />
        )}
      </Field>
      <div>
        <Button onClick={run} busy={busy} disabled={!model}>
          {busy ? 'Running test…' : 'Run test'}
        </Button>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      {result?.ok && (
        <Notice tone={result.toolUse ? 'success' : 'warning'}>
          <p>
            The model answered in {(result.ms / 1000).toFixed(1)} seconds.{' '}
            {result.toolUse
              ? 'It can use tools, which assistants need to do work.'
              : 'It did not use the test tool. Assistants need a model that uses tools to do work.'}
          </p>
        </Notice>
      )}
      {result && !result.ok && <Notice tone="error">{result.message}</Notice>}
    </section>
  );
}
