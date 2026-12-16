import type {
  AiDefaults,
  AiDefaultsView,
  ChatGptStart,
  Connection,
  CopilotPoll,
  CopilotStart,
  Model,
  ModelRef,
  ModelTestResult,
  Provider,
  ReasoningEffort,
  Voice,
} from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, errorText } from '../api';
import { asVoice, speakOnDevice, useDeviceVoices } from '../chat/device-voice';
import { Loading, Waiting } from '../components/loading';
import { Dialog, Disclosure, RowMenu } from '../components/overlay';
import { Button, Field, Notice } from '../components/ui';
import { VoicePicker } from '../components/voice-picker';
import { StepFooter, type StepProps } from './footer';

const EFFORT_NAMES: Record<ReasoningEffort, string> = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Maximum',
};

type List = 'models' | 'embeddingModels' | 'transcriptionModels';

const key = (ref: { connectionId: string; model: string } | null) => (ref ? `${ref.connectionId}::${ref.model}` : '');

function parseKey(value: string): ModelRef | null {
  const [connectionId, ...rest] = value.split('::');
  return connectionId && rest.length ? { connectionId, model: rest.join('::') } : null;
}

// A connection as a model picker needs it: the admin's full connection, or a person's list of models.
type ModelSource = { id: string; label: string } & Partial<Record<List, Model[]>>;

function findModel(connections: ModelSource[], ref: ModelRef | null, list: List = 'models'): Model | undefined {
  return connections.find((item) => item.id === ref?.connectionId)?.[list]?.find((model) => model.id === ref?.model);
}

export function useConnections() {
  return useQuery({ queryKey: ['ai', 'connections'], queryFn: () => api<Connection[]>('GET', '/api/ai/connections') });
}

// A model picker: each model is shown with its connection, "gpt-5.4 · OpenAI".
export function ModelSelect({
  connections,
  value,
  onChange,
  list = 'models',
  empty,
  ...props
}: {
  connections: ModelSource[];
  value: ModelRef | null;
  onChange: (value: ModelRef | null) => void;
  list?: List;
  empty: string;
  id?: string;
}) {
  return (
    <select
      {...props}
      className="select"
      value={key(value)}
      onChange={(event) => {
        const next = parseKey(event.target.value);
        onChange(next && { ...next, effort: null });
      }}
    >
      <option value="">{empty}</option>
      {connections
        .filter((connection) => (connection[list]?.length ?? 0) > 0)
        .map((connection) => (
          <optgroup key={connection.id} label={connection.label}>
            {(connection[list] ?? []).map((model) => (
              <option key={model.id} value={key({ connectionId: connection.id, model: model.id })}>
                {model.name} · {connection.label}
              </option>
            ))}
          </optgroup>
        ))}
    </select>
  );
}

// A model with its reasoning effort. The effort box is off for a model without effort levels.
export function ModelFields({
  label,
  hint,
  empty,
  connections,
  value,
  onChange,
  emptyEffort,
}: {
  label: string;
  hint?: string;
  empty: string;
  connections: ModelSource[];
  value: ModelRef | null;
  onChange: (value: ModelRef | null) => void;
  // What the effort follows while no model is chosen.
  emptyEffort?: string;
}) {
  const efforts = findModel(connections, value)?.efforts ?? [];
  return (
    <div className="stack">
      <Field label={label} hint={hint}>
        {(props) => (
          <ModelSelect {...props} connections={connections} value={value} empty={empty} onChange={onChange} />
        )}
      </Field>
      <Field
        label="Reasoning effort"
        hint={value ? (efforts.length === 0 ? 'This model has no effort setting.' : undefined) : emptyEffort}
      >
        {(props) => (
          <select
            {...props}
            className="select"
            value={value?.effort ?? ''}
            disabled={!value || efforts.length === 0}
            onChange={(event) =>
              value && onChange({ ...value, effort: (event.target.value || null) as ReasoningEffort | null })
            }
          >
            <option value="">Provider default</option>
            {efforts.map((effort) => (
              <option key={effort} value={effort}>
                {EFFORT_NAMES[effort]}
              </option>
            ))}
          </select>
        )}
      </Field>
    </div>
  );
}

export function AiStep({ onNext, onBack, onLater, inSettings }: StepProps) {
  const queryClient = useQueryClient();
  const connections = useConnections();
  const saved = useQuery({
    queryKey: ['ai', 'defaults'],
    queryFn: () => api<AiDefaultsView>('GET', '/api/ai/defaults'),
  });
  const [draft, setDraft] = useState<Partial<AiDefaults>>({});
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const list = connections.data ?? [];
  const stored = saved.data?.defaults;
  const firstModel = list[0]?.models[0];
  const current: Omit<AiDefaults, 'assistantModel'> & { assistantModel: ModelRef | null } = {
    // One connection is enough to continue: its first model is suggested.
    assistantModel:
      draft.assistantModel ??
      stored?.assistantModel ??
      (list[0] && firstModel ? { connectionId: list[0].id, model: firstModel.id, effort: null } : null),
    backgroundModel: draft.backgroundModel !== undefined ? draft.backgroundModel : (stored?.backgroundModel ?? null),
    judgeModel: draft.judgeModel !== undefined ? draft.judgeModel : (stored?.judgeModel ?? null),
    dictation: draft.dictation ?? stored?.dictation ?? { kind: 'device' },
    readAloud: draft.readAloud ?? stored?.readAloud ?? { kind: 'automatic' },
  };
  const edit = (change: Partial<AiDefaults>) => {
    setDraft({ ...draft, ...change });
    setError(null);
  };

  const changed = async () => {
    await queryClient.invalidateQueries({ queryKey: ['ai'] });
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('PUT', '/api/ai/defaults', current);
      onNext();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  if (connections.isPending || saved.isPending) return <Loading label="Loading AI connections…" page />;
  const recommended = saved.data?.recommendedJudge;
  const recommendedName = recommended && findModel(list, recommended)?.name;

  return (
    <div className="stack-24">
      <p className="supporting">
        Connect an AI you already use, then choose your models. Every assistant on this server uses these connections.
      </p>
      {connections.error && <Notice tone="error">{connections.error.message}</Notice>}

      <section className="stack" aria-labelledby="connections-title">
        <h2 id="connections-title">AI connections</h2>
        <div className="panel">
          {list.length === 0 ? (
            <p className="supporting">No AI connections yet.</p>
          ) : (
            <ul className="list">
              {list.map((connection) => (
                <ConnectionRow key={connection.id} connection={connection} onChanged={changed} />
              ))}
            </ul>
          )}
          <Button variant={list.length === 0 ? 'primary' : 'secondary'} onClick={() => setAdding(true)}>
            Add a connection
          </Button>
        </div>
      </section>
      <AddConnectionDialog
        open={adding}
        onClose={() => setAdding(false)}
        onAdded={async () => {
          setAdding(false);
          await changed();
        }}
      />

      {list.length === 0 ? (
        <p className="supporting">Choose your models after adding a connection.</p>
      ) : (
        <>
          <section className="stack-24" aria-labelledby="models-title">
            <h2 id="models-title">Your models</h2>
            <div className="grid-2">
              <ModelFields
                label="Default assistant model"
                hint="New assistants and their routines use this model."
                empty="Choose a model"
                connections={list}
                value={current.assistantModel}
                onChange={(value) => value && edit({ assistantModel: value })}
              />
              <ModelFields
                label="Background work"
                hint="Memory and conversation summaries. A small, fast model keeps costs down."
                empty="Same as the assistant model"
                connections={list}
                value={current.backgroundModel}
                onChange={(value) => edit({ backgroundModel: value })}
              />
            </div>
            <ModelFields
              label="Safety check"
              hint="When someone lets assistants act on their own (Auto), this model checks which actions are safe."
              empty={
                recommendedName
                  ? `Recommended (${recommendedName})`
                  : 'Recommended (none of your connections offers a trusted model yet)'
              }
              connections={list}
              value={current.judgeModel}
              onChange={(value) => edit({ judgeModel: value })}
            />
          </section>

          <VoiceSection connections={list} value={current} onChange={edit} />

          <Disclosure label="Test a model">
            <ModelTest connections={list} />
          </Disclosure>
        </>
      )}

      {error && <Notice tone="error">{error}</Notice>}
      <StepFooter onBack={onBack} later={onLater}>
        {list.length > 0 && (
          <Button variant="primary" onClick={save} busy={busy} disabled={!current.assistantModel}>
            {inSettings ? 'Save' : 'Save and continue'}
          </Button>
        )}
      </StepFooter>
    </div>
  );
}

function ConnectionRow({ connection, onChanged }: { connection: Connection; onChanged: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = (path: string, method: string) => async () => {
    setBusy(true);
    setError(null);
    try {
      await api(method, path);
      await onChanged();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  const count = connection.models.length;
  const [windows, setWindows] = useState(false);
  return (
    <li>
      <div className="stack-8">
        <span className="label">{connection.label}</span>
        {connection.providerLabel !== connection.label && (
          <span className="supporting">{connection.providerLabel}</span>
        )}
        {error && <span className="field-error">{error}</span>}
      </div>
      <div className="row">
        {busy ? (
          <Waiting label="Updating…" />
        ) : (
          <span className="status passed">
            <CheckCircle2 size={16} aria-hidden="true" />
            Connected · {count} {count === 1 ? 'model' : 'models'}
          </span>
        )}
        <RowMenu
          label={`More actions for ${connection.label}`}
          items={[
            { label: 'Refresh models', onSelect: run(`/api/ai/connections/${connection.id}/refresh`, 'POST') },
            ...(connection.provider === 'openai-compatible' && count > 0
              ? [{ label: 'Context windows', onSelect: () => setWindows(true) }]
              : []),
            { label: 'Remove', danger: true, onSelect: run(`/api/ai/connections/${connection.id}`, 'DELETE') },
          ]}
        />
      </div>
      {windows && <WindowsDialog connection={connection} onClose={() => setWindows(false)} onChanged={onChanged} />}
    </li>
  );
}

// The context window of each model of the admin's own server: how much of a chat Yana gives it at once.
function WindowsDialog({
  connection,
  onClose,
  onChanged,
}: {
  connection: Connection;
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  return (
    <Dialog open title="Context windows" onClose={onClose}>
      <p className="supporting">
        How many tokens each model of your server can read at once. Enter it when your server holds less than Yana
        assumes, so that long chats are summarized in time. Leave it empty for the server's own figure, or 32,000.
      </p>
      <div className="stack">
        {connection.models.map((model) => (
          <WindowField key={model.id} connectionId={connection.id} model={model} onChanged={onChanged} />
        ))}
      </div>
      <div className="row">
        <Button onClick={onClose}>Done</Button>
      </div>
    </Dialog>
  );
}

function WindowField({
  connectionId,
  model,
  onChanged,
}: {
  connectionId: string;
  model: Model;
  onChanged: () => Promise<void>;
}) {
  const [value, setValue] = useState(model.contextWindow ? String(model.contextWindow) : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const save = async () => {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const tokens = value.trim() === '' ? null : Number.parseInt(value.replace(/[,\s]/g, ''), 10);
      if (tokens !== null && !Number.isFinite(tokens)) throw new Error('Enter a number of tokens');
      await api('PUT', `/api/ai/connections/${connectionId}/window`, { model: model.id, tokens });
      await onChanged();
      setSaved(true);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Field label={model.name} hint={saved ? 'Saved' : 'Tokens, such as 32768'} error={error}>
      {(props) => (
        <div className="row">
          <input
            {...props}
            className="input grow"
            inputMode="numeric"
            value={value}
            onChange={(event) => {
              setValue(event.target.value);
              setSaved(false);
            }}
          />
          <Button busy={busy} onClick={() => void save()}>
            Save
          </Button>
        </div>
      )}
    </Field>
  );
}

const GROUPS: { title: string; kind: Provider['kind'] }[] = [
  { title: 'Use a plan you pay for', kind: 'subscription' },
  { title: 'API key', kind: 'api_key' },
  { title: 'Your own model server', kind: 'server' },
];

function AddConnectionDialog({
  open,
  onClose,
  onAdded,
}: {
  open: boolean;
  onClose: () => void;
  onAdded: () => Promise<void>;
}) {
  const providers = useQuery({
    queryKey: ['ai', 'providers'],
    queryFn: () => api<Provider[]>('GET', '/api/ai/providers'),
  });
  const [provider, setProvider] = useState<Provider | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setProvider(null);
      setApiKey('');
      setBaseUrl('');
      setError(null);
    }
  }, [open]);

  const connect = async () => {
    if (!provider) return;
    setBusy(true);
    setError(null);
    try {
      await api('POST', '/api/ai/connections', {
        provider: provider.id,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        ...(baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}),
      });
      await onAdded();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} title={provider ? `Connect ${provider.label}` : 'Add a connection'} onClose={onClose}>
      {!provider ? (
        <div className="stack-24">
          {GROUPS.map((group) => (
            <div key={group.kind} className="stack-8">
              <h3 className="label">{group.title}</h3>
              <div className="tiles">
                {providers.data
                  ?.filter((item) => item.kind === group.kind)
                  .map((item) => (
                    <Button key={item.id} className="tile" onClick={() => setProvider(item)}>
                      {item.label}
                    </Button>
                  ))}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="stack">
          {provider.kind === 'server' && (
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
          {provider.kind !== 'subscription' && (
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
          {provider.id === 'chatgpt' && <ChatGptSignIn onAdded={onAdded} />}
          {provider.id === 'github-copilot' && <CopilotSignIn onAdded={onAdded} />}
          {busy && <p className="supporting">Checking the connection and reading its models…</p>}
          {error && <Notice tone="error">{error}</Notice>}
          <div className="setup-footer">
            <Button onClick={() => setProvider(null)}>Back</Button>
            {provider.kind !== 'subscription' && (
              <div className="end">
                <Button
                  variant="primary"
                  onClick={connect}
                  busy={busy}
                  disabled={provider.kind === 'api_key' ? !apiKey.trim() : !baseUrl.trim()}
                >
                  Connect
                </Button>
              </div>
            )}
          </div>
        </div>
      )}
    </Dialog>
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
          <Waiting label="Waiting for GitHub…" />
        </div>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}

// A short sample of a voice: through the admin's chosen connection, or on this device.
const SAMPLE = 'Hello! This is how I sound when I read a reply aloud.';

function playSample(result: { mimeType: string; data: string }): Promise<void> {
  return new Promise((resolve, reject) => {
    const audio = new Audio(`data:${result.mimeType};base64,${result.data}`);
    audio.onended = () => resolve();
    audio.onerror = () => reject(new Error('The sample could not be played.'));
    audio.play().catch(reject);
  });
}

function VoiceSection({
  connections,
  value,
  onChange,
}: {
  connections: Connection[];
  value: Pick<AiDefaults, 'dictation' | 'readAloud'>;
  onChange: (change: Partial<AiDefaults>) => void;
}) {
  const speakers = connections.filter((connection) => connection.speech);
  const [picking, setPicking] = useState(false);
  const dictation = value.dictation.kind === 'model' ? key(value.dictation.model) : 'device';
  const readAloud = value.readAloud.kind === 'connection' ? value.readAloud.connectionId : value.readAloud.kind;
  const device = value.readAloud.kind === 'device';
  // The connection whose voices the default is chosen from: the one chosen, or for Automatic the first that can speak.
  const speaker =
    value.readAloud.kind === 'connection'
      ? speakers.find((connection) => connection.id === (value.readAloud as { connectionId: string }).connectionId)
      : value.readAloud.kind === 'automatic'
        ? speakers[0]
        : undefined;
  const provider = device ? 'device' : (speaker?.provider ?? null);
  const stored = value.readAloud.kind === 'off' ? null : (value.readAloud.voice ?? null);
  const voice = stored && stored.provider === provider ? stored : null;
  const serverVoices = useQuery({
    enabled: picking && Boolean(speaker),
    queryKey: ['ai', 'voices', speaker?.id],
    queryFn: () => api<Voice[]>('GET', `/api/ai/connections/${speaker?.id}/voices`),
  });
  const deviceVoices = useDeviceVoices(device);
  const voices = device ? deviceVoices.map(asVoice) : (serverVoices.data ?? []);

  const hear = async (choice: Voice | null) => {
    if (device) {
      const found = choice ? deviceVoices.find((item) => item.voiceURI === choice.id) : undefined;
      await new Promise<void>((resolve, reject) =>
        speakOnDevice(SAMPLE, found, (ok) =>
          ok ? resolve() : reject(new Error('This device could not read the sample.')),
        ),
      );
      return;
    }
    try {
      await playSample(
        await api<{ mimeType: string; data: string }>('POST', '/api/ai/voice/sample', {
          connectionId: speaker?.id ?? null,
          voice: choice?.id ?? null,
        }),
      );
    } catch (cause) {
      throw new Error(errorText(cause));
    }
  };

  return (
    <section className="stack" aria-labelledby="voice-title">
      <h2 id="voice-title">Voice</h2>
      <div className="grid-2">
        <Field label="Dictation" hint="Turns what people say into text in the chat.">
          {(props) => (
            <select
              {...props}
              className="select"
              value={dictation}
              onChange={(event) => {
                const model = parseKey(event.target.value);
                onChange({ dictation: model ? { kind: 'model', model } : { kind: 'device' } });
              }}
            >
              <option value="device">The phone’s or browser’s own</option>
              {connections
                .filter((connection) => connection.transcriptionModels.length > 0)
                .map((connection) => (
                  <optgroup key={connection.id} label={connection.label}>
                    {connection.transcriptionModels.map((model) => (
                      <option key={model.id} value={key({ connectionId: connection.id, model: model.id })}>
                        {model.name} · {connection.label}
                      </option>
                    ))}
                  </optgroup>
                ))}
            </select>
          )}
        </Field>
        <div className="stack-8">
          <Field
            label="Read aloud"
            hint={
              speakers.length === 0 && !device
                ? 'None of your connections can read aloud yet. Google, xAI, Groq, Mistral and OpenRouter can, and so can each phone or computer.'
                : 'Reads replies out loud.'
            }
          >
            {(props) => (
              <select
                {...props}
                className="select"
                value={readAloud}
                onChange={(event) => {
                  const choice = event.target.value;
                  onChange({
                    readAloud:
                      choice === 'automatic' || choice === 'device'
                        ? { kind: choice, voice: null }
                        : choice === 'off'
                          ? { kind: 'off' }
                          : { kind: 'connection', connectionId: choice, voice: null },
                  });
                }}
              >
                <option value="automatic">Automatic</option>
                {speakers.map((connection) => (
                  <option key={connection.id} value={connection.id}>
                    {connection.label}
                  </option>
                ))}
                <option value="device">The phone’s or computer’s own</option>
                <option value="off">Off</option>
              </select>
            )}
          </Field>
          {(device || speaker) && (
            <div className="identity-row">
              <div className="stack-8">
                <span className="label">Default voice</span>
                <span className="supporting" id="default-voice">
                  {voice?.name ?? 'Standard voice'}
                </span>
              </div>
              <Button aria-describedby="default-voice" onClick={() => setPicking(true)}>
                Choose voice
              </Button>
            </div>
          )}
        </div>
      </div>
      <VoicePicker
        open={picking}
        title="Default voice"
        voices={voices}
        value={voice?.id ?? null}
        defaultLabel="Standard voice"
        loading={!device && serverVoices.isFetching}
        error={serverVoices.error ? errorText(serverVoices.error) : null}
        onHear={hear}
        onClose={() => setPicking(false)}
        onPick={(picked) => {
          if (value.readAloud.kind !== 'off' && provider)
            onChange({
              readAloud: {
                ...value.readAloud,
                voice: picked ? { provider, id: picked.id, name: picked.name } : null,
              },
            });
          setPicking(false);
        }}
      />
    </section>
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
    <>
      <p className="supporting">
        Sends one short test message to the provider, which may charge for it. No chat is saved.
      </p>
      <ModelFields
        label="Model to test"
        empty="Choose a model"
        connections={connections}
        value={model}
        onChange={(value) => {
          setModel(value);
          setResult(null);
        }}
      />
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
    </>
  );
}
