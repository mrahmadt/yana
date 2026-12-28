import type {
  AiDefaults,
  AiDefaultsView,
  ChatGptStart,
  Connection,
  CopilotPoll,
  CopilotStart,
  MemorySettings,
  Model,
  ModelRef,
  ModelTestResult,
  Provider,
  ReasoningEffort,
  Voice,
} from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, ChevronRight } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { SpaceMark } from '../app/sidebar';
import { asVoice, speakSample, useDeviceVoices } from '../chat/device-voice';
import { Loading, Waiting } from '../components/loading';
import { ConfirmDialog, Dialog, Disclosure, RowMenu } from '../components/overlay';
import { LoadProblem } from '../components/page-state';
import { same } from '../components/same';
import { SaveBar } from '../components/save-bar';
import { Button, Field, Notice, Switch } from '../components/ui';
import { type HearVoice, playSound, VoiceSelect } from '../components/voice-select';
import { i18n } from '../i18n';
import { formatList, formatNumber } from '../i18n/format';
import { OutLink } from '../i18n/links';
import { saidText } from '../i18n/said';
import { StepFooter, type StepProps } from './footer';

// The name of a reasoning effort, in the interface's language.
const effortName = (effort: ReasoningEffort) => i18n.t(`setup.ai.effort.names.${effort}`);

type List = 'models' | 'embeddingModels' | 'transcriptionModels' | 'imageModels' | 'videoModels';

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

function useProviders() {
  return useQuery({ queryKey: ['ai', 'providers'], queryFn: () => api<Provider[]>('GET', '/api/ai/providers') });
}

// A model picker: each model is shown with its connection, "gpt-5.4 · OpenAI".
export function ModelSelect({
  connections,
  value,
  onChange,
  list = 'models',
  empty,
  missing,
  ...props
}: {
  connections: ModelSource[];
  value: ModelRef | null;
  onChange: (value: ModelRef | null) => void;
  list?: List;
  empty: string;
  // The label of a saved model that no connection offers any more, so it shows until another is chosen.
  missing?: string | null;
  id?: string;
  disabled?: boolean;
}) {
  const gone = missing && value && !findModel(connections, value, list);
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
      {gone && <option value={key(value)}>{missing}</option>}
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
  missing,
  disabled,
  pair = false,
}: {
  label: string;
  hint?: string;
  empty: string;
  connections: ModelSource[];
  value: ModelRef | null;
  onChange: (value: ModelRef | null) => void;
  // What the effort follows while no model is chosen.
  emptyEffort?: string;
  missing?: string | null;
  disabled?: boolean;
  // Model and reasoning effort side by side where there is room.
  pair?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className={pair ? 'model-pair' : 'stack'}>
      <Field label={label} hint={hint}>
        {(props) => (
          <ModelSelect
            {...props}
            connections={connections}
            value={value}
            empty={empty}
            missing={missing}
            disabled={disabled}
            onChange={onChange}
          />
        )}
      </Field>
      <EffortField
        label={t('setup.ai.effort.label')}
        connections={connections}
        value={value}
        onChange={onChange}
        empty={emptyEffort}
        disabled={disabled}
      />
    </div>
  );
}

// The reasoning effort of a chosen model. `empty`: what it follows while no model is chosen.
export function EffortField({
  label,
  connections,
  value,
  onChange,
  empty,
  disabled,
}: {
  label: string;
  connections: ModelSource[];
  value: ModelRef | null;
  onChange: (value: ModelRef | null) => void;
  empty?: string;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const found = findModel(connections, value);
  const efforts = found?.efforts ?? [];
  // A saved effort that the model no longer offers shows until another is chosen.
  const goneEffort = found && value?.effort && !efforts.includes(value.effort) ? value.effort : null;
  return (
    <Field label={label} hint={value ? (efforts.length === 0 ? t('setup.ai.effort.noSetting') : undefined) : empty}>
      {(props) => (
        <select
          {...props}
          className="select"
          value={value?.effort ?? ''}
          disabled={disabled || !value || (efforts.length === 0 && !goneEffort)}
          onChange={(event) =>
            value && onChange({ ...value, effort: (event.target.value || null) as ReasoningEffort | null })
          }
        >
          <option value="">{t('setup.ai.effort.providerDefault')}</option>
          {goneEffort && (
            <option value={goneEffort}>{t('setup.ai.effort.unavailable', { name: effortName(goneEffort) })}</option>
          )}
          {efforts.map((effort) => (
            <option key={effort} value={effort}>
              {effortName(effort)}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

export function AiStep({ onNext, onBack, onLater, inSettings, justSaved = false }: StepProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const connections = useConnections();
  const saved = useQuery({
    queryKey: ['ai', 'defaults'],
    queryFn: () => api<AiDefaultsView>('GET', '/api/ai/defaults'),
  });
  const memory = useQuery({
    queryKey: ['settings', 'memory'],
    queryFn: () => api<{ memory: MemorySettings | null }>('GET', '/api/settings/memory'),
  }).data?.memory;
  const [draft, setDraft] = useState<Partial<AiDefaults>>({});
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const list = connections.data ?? [];
  // The ones that are on, whose models can be chosen.
  const offered = list.filter((connection) => connection.enabled);
  const stored = saved.data?.defaults;
  const recommended = saved.data?.recommendedJudge;
  const recommendedName = recommended && findModel(offered, recommended)?.name;
  const first = offered.find((connection) => connection.models.length);
  const firstModel = first?.models[0];
  const current: Omit<AiDefaults, 'assistantModel'> & { assistantModel: ModelRef | null } = {
    // Start with the first connection that offers a chat model.
    assistantModel:
      draft.assistantModel ??
      stored?.assistantModel ??
      (first && firstModel ? { connectionId: first.id, model: firstModel.id, effort: null } : null),
    backgroundModel: draft.backgroundModel !== undefined ? draft.backgroundModel : (stored?.backgroundModel ?? null),
    judgeModel: draft.judgeModel !== undefined ? draft.judgeModel : (stored?.judgeModel ?? null),
    dictation: draft.dictation ?? stored?.dictation ?? { kind: 'device' },
    readAloud: draft.readAloud ?? stored?.readAloud ?? { kind: 'automatic' },
    pictures: draft.pictures ?? stored?.pictures ?? { kind: 'automatic' },
    videos: draft.videos ?? stored?.videos ?? { kind: 'automatic' },
  };
  const edit = (change: Partial<AiDefaults>) => {
    setDraft({ ...draft, ...change });
    setError(null);
  };

  const changed = async () => {
    await queryClient.invalidateQueries({ queryKey: ['ai'] });
    // The models that an assistant or a routine can choose.
    await queryClient.invalidateQueries({ queryKey: ['models'] });
    // The account names the companies that the server uses.
    await queryClient.invalidateQueries({ queryKey: ['me'] });
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('PUT', '/api/ai/defaults', current);
      await changed();
      setDraft({});
      onNext();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  if (connections.isPending || saved.isPending) return <Loading label={t('setup.ai.loading')} page />;
  if (saved.error)
    return <LoadProblem error={saved.error} busy={saved.isFetching} onRetry={() => void saved.refetch()} />;
  const differs = !same(current, stored);
  // A saved model that its connection no longer offers shows by its id, so that another can be chosen.
  const missing = (ref: ModelRef | null) => ref && t('setup.ai.effort.unavailable', { name: ref.model });
  // The server's own choices of a chat model, which keep it on.
  const uses: ModelUse[] = [
    { place: t('setup.ai.models.assistant'), ref: stored?.assistantModel },
    { place: t('setup.ai.models.background'), ref: stored?.backgroundModel },
    { place: t('setup.ai.models.judge'), ref: stored?.judgeModel },
    { place: t('setup.memory.memoryModel'), ref: memory?.mode === 'advanced' ? memory.memoryModel : null },
  ];
  const readAloud = stored?.readAloud;
  // And of anything of a connection, which keep the whole connection on. Automatic with a default voice uses the
  // connection that reads aloud now.
  const connectionUses: ConnectionUse[] = [
    ...uses.map(({ place, ref }) => ({ place, id: ref?.connectionId })),
    {
      place: t('setup.memory.embeddingModel'),
      id: memory?.mode === 'advanced' ? memory.embeddingModel.connectionId : null,
    },
    ...(['pictures', 'videos'] as const).map((makes) => {
      const choice = stored?.[makes];
      return { place: t(`setup.ai.${makes}.label`), id: choice?.kind === 'model' ? choice.model.connectionId : null };
    }),
    {
      place: t('setup.ai.voice.dictation'),
      id: stored?.dictation.kind === 'model' ? stored.dictation.model.connectionId : null,
    },
    {
      place: t('setup.ai.voice.readAloud'),
      id:
        readAloud?.kind === 'connection'
          ? readAloud.connectionId
          : readAloud?.kind === 'automatic' && readAloud.voice
            ? offered.find((connection) => connection.speech)?.id
            : null,
    },
  ];
  // More settings starts open when one of them was changed, so that the change is seen.
  const customized =
    !!stored &&
    !!(
      stored.assistantModel.effort ||
      stored.backgroundModel ||
      stored.judgeModel ||
      stored.dictation.kind !== 'device' ||
      !same(stored.readAloud, { kind: 'automatic' }) ||
      stored.pictures.kind !== 'automatic' ||
      stored.videos.kind !== 'automatic'
    );

  return (
    <div className="stack-24">
      <p className="supporting">{t('setup.ai.intro')}</p>
      {connections.error && <Notice tone="error">{connections.error.message}</Notice>}

      <section className="stack" aria-labelledby="connections-title">
        <h2 id="connections-title">{t('setup.ai.connections')}</h2>
        <div className="panel">
          {list.length === 0 ? (
            <p className="supporting">{t('setup.ai.noConnections')}</p>
          ) : (
            <ul className="list">
              {list.map((connection) => (
                <ConnectionRow
                  key={connection.id}
                  connection={connection}
                  defaultModel={findModel([connection], current.assistantModel) ?? null}
                  isDefault={stored?.assistantModel.connectionId === connection.id}
                  forMemory={
                    memory?.mode === 'advanced' &&
                    [memory.memoryModel, memory.embeddingModel].some((ref) => ref.connectionId === connection.id)
                  }
                  uses={uses}
                  places={connectionUses.filter(({ id }) => id === connection.id).map(({ place }) => place)}
                  onChanged={changed}
                />
              ))}
            </ul>
          )}
          <Button variant={list.length === 0 ? 'primary' : 'secondary'} onClick={() => setAdding(true)}>
            {t('setup.ai.addConnection')}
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

      {offered.length === 0 ? (
        <p className="supporting">{t('setup.ai.chooseModelsLater')}</p>
      ) : (
        <>
          <section className="stack-24" aria-labelledby="models-title">
            <h2 id="models-title">{t('setup.ai.models.title')}</h2>
            <Field
              label={t('setup.ai.models.assistant')}
              hint={
                inSettings || current.backgroundModel || !current.assistantModel
                  ? t('setup.ai.models.assistantHint')
                  : recommendedName && !current.judgeModel
                    ? t('setup.ai.models.setupHint')
                    : t('setup.ai.models.backgroundDefault')
              }
            >
              {(props) => (
                <ModelSelect
                  {...props}
                  connections={offered}
                  value={current.assistantModel}
                  empty={t('setup.ai.models.choose')}
                  missing={missing(current.assistantModel)}
                  onChange={(value) => value && edit({ assistantModel: value })}
                />
              )}
            </Field>
          </section>

          <Disclosure label={t('setup.ai.models.more')} startOpen={customized}>
            <div className="stack-24 model-settings">
              <EffortField
                label={t('setup.ai.models.assistantEffort')}
                connections={offered}
                value={current.assistantModel}
                onChange={(value) => value && edit({ assistantModel: value })}
              />
              <ModelFields
                pair
                label={t('setup.ai.models.background')}
                hint={t('setup.ai.models.backgroundHint')}
                empty={t('setup.ai.models.sameAsAssistant')}
                missing={missing(current.backgroundModel)}
                connections={offered}
                value={current.backgroundModel}
                onChange={(value) => edit({ backgroundModel: value })}
              />
              <ModelFields
                pair
                label={t('setup.ai.models.judge')}
                hint={t('setup.ai.models.judgeHint')}
                empty={
                  recommendedName
                    ? t('setup.ai.models.recommended', { name: recommendedName })
                    : t('setup.ai.models.recommendedNone')
                }
                missing={missing(current.judgeModel)}
                connections={offered}
                value={current.judgeModel}
                onChange={(value) => edit({ judgeModel: value })}
              />
              <MakerField
                makes="pictures"
                connections={offered}
                value={current.pictures}
                onChange={(pictures) => edit({ pictures })}
              />
              <MakerField
                makes="videos"
                connections={offered}
                value={current.videos}
                onChange={(videos) => edit({ videos })}
              />
              <VoiceSection connections={offered} value={current} onChange={edit} />
            </div>
          </Disclosure>

          <Disclosure label={t('setup.ai.test.title')}>
            <ModelTest connections={offered} onTested={changed} />
          </Disclosure>
        </>
      )}

      {inSettings ? (
        offered.length > 0 && (
          // The suggested first model can be saved as it is, but it is not a change of the person's.
          <SaveBar
            dirty={differs && Object.keys(draft).length > 0}
            saved={justSaved}
            busy={busy}
            error={error}
            disabled={!differs || !current.assistantModel}
            onSave={save}
          />
        )
      ) : (
        <>
          {error && <Notice tone="error">{error}</Notice>}
          <StepFooter onBack={onBack} later={onLater}>
            {offered.length > 0 && (
              <Button variant="primary" onClick={save} busy={busy} disabled={!current.assistantModel}>
                {t('setup.ai.saveAndContinue')}
              </Button>
            )}
          </StepFooter>
        </>
      )}
    </div>
  );
}

// With less than this, Yana leaves out some abilities.
const GOOD_WINDOW = 32_000;

// `defaultModel`: the chosen or suggested default model, when it is one of this connection's. `isDefault`: the server's
// default model is one of this connection's. `forMemory`: Advanced memory uses one of them.
function ConnectionRow({
  connection,
  defaultModel,
  isDefault,
  forMemory,
  uses,
  places,
  onChanged,
}: {
  connection: Connection;
  defaultModel: Model | null;
  isDefault: boolean;
  forMemory: boolean;
  uses: ModelUse[];
  // Where the server's settings use the connection.
  places: string[];
  onChanged: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const providers = useProviders();
  const hasKey = providers.data?.find((item) => item.id === connection.provider)?.kind === 'api_key';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = (path: string, method: string, body?: unknown) => async () => {
    setBusy(true);
    setError(null);
    try {
      await api(method, path, body);
      await onChanged();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  const count = connection.models.length;
  const [windows, setWindows] = useState(false);
  const [switches, setSwitches] = useState(false);
  const [turningOff, setTurningOff] = useState(false);
  const turn = (enabled: boolean) => run(`/api/ai/connections/${connection.id}/enabled`, 'PUT', { enabled });
  // On the admin's own server, a default model of unknown or small size gives poor long chats: the page says what helps.
  const size = defaultModel?.contextWindow ?? null;
  const sizeHint =
    connection.provider === 'openai-compatible' && defaultModel && (size === null || size < GOOD_WINDOW)
      ? size === null
        ? t('setup.ai.windows.unknown', { model: defaultModel.name })
        : t('setup.ai.windows.small', { model: defaultModel.name, amount: formatNumber(size) })
      : null;
  const [replacing, setReplacing] = useState(false);
  const [removing, setRemoving] = useState(false);
  return (
    <li>
      <div className="stack-8">
        <span className="label">{connection.label}</span>
        {connection.providerLabel !== connection.label && (
          <span className="supporting">{connection.providerLabel}</span>
        )}
        {error && (
          <span className="field-error" role="alert">
            {error}
          </span>
        )}
        {sizeHint && (
          <>
            <span className="supporting">{sizeHint}</span>
            {size === null && (
              <div>
                <Button onClick={() => setWindows(true)}>{t('setup.ai.windows.title')}</Button>
              </div>
            )}
          </>
        )}
      </div>
      <div className="row">
        {busy ? (
          <Waiting label={t('setup.ai.connection.updating')} />
        ) : connection.enabled ? (
          <span className="status passed">
            <CheckCircle2 size={16} aria-hidden="true" />
            {t('setup.ai.connection.connected', { count })}
          </span>
        ) : (
          <span className="status muted">{t('setup.ai.power.off')}</span>
        )}
        <RowMenu
          label={t('setup.ai.connection.moreActions', { name: connection.label })}
          items={[
            { label: t('setup.ai.switches.action'), onSelect: () => setSwitches(true) },
            {
              label: t('setup.ai.connection.refresh'),
              onSelect: run(`/api/ai/connections/${connection.id}/refresh`, 'POST'),
            },
            ...(hasKey ? [{ label: t('setup.ai.replaceKey.action'), onSelect: () => setReplacing(true) }] : []),
            ...(connection.provider === 'openai-compatible' && count > 0
              ? [{ label: t('setup.ai.windows.title'), onSelect: () => setWindows(true) }]
              : []),
            {
              label: t('setup.ai.connection.remove'),
              danger: true,
              onSelect: () => setRemoving(true),
            },
          ]}
        />
      </div>
      <div className="connection-power">
        <Switch
          label={t('setup.ai.power.label', { name: connection.label })}
          description={
            !connection.enabled
              ? t('setup.ai.power.offHint')
              : places.length > 0
                ? t('setup.ai.power.inUse', { places: formatList(places) })
                : undefined
          }
          checked={connection.enabled}
          busy={busy}
          disabled={connection.enabled && places.length > 0}
          onChange={(enabled) => (enabled ? void turn(true)() : setTurningOff(true))}
        />
      </div>
      <ConfirmDialog
        open={turningOff}
        title={t('setup.ai.power.title', { name: connection.label })}
        body={
          <>
            <p>{t('setup.ai.power.assistants')}</p>
            <p>{t('setup.ai.power.kept')}</p>
          </>
        }
        confirmLabel={t('setup.ai.power.confirm')}
        variant="primary"
        onConfirm={() => {
          setTurningOff(false);
          void turn(false)();
        }}
        onClose={() => setTurningOff(false)}
      />
      {switches && (
        <ModelsDialog connection={connection} uses={uses} onClose={() => setSwitches(false)} onChanged={onChanged} />
      )}
      {windows && <WindowsDialog connection={connection} onClose={() => setWindows(false)} onChanged={onChanged} />}
      <ReplaceKeyDialog
        open={replacing}
        connection={connection}
        onClose={() => setReplacing(false)}
        onChanged={onChanged}
      />
      <ConfirmDialog
        open={removing}
        title={t('setup.ai.remove.title', { name: connection.label })}
        body={
          <>
            <p>{isDefault ? t('setup.ai.remove.default') : t('setup.ai.remove.other')}</p>
            {forMemory && <p>{t('setup.ai.remove.memory')}</p>}
            <p>{t('setup.ai.remove.again')}</p>
          </>
        }
        confirmLabel={t('setup.ai.remove.confirm')}
        onConfirm={() => {
          setRemoving(false);
          void run(`/api/ai/connections/${connection.id}`, 'DELETE')();
        }}
        onClose={() => setRemoving(false)}
      />
    </li>
  );
}

function ReplaceKeyDialog({
  open,
  connection,
  onClose,
  onChanged,
}: {
  open: boolean;
  connection: Connection;
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    setApiKey('');
    setError(null);
    onClose();
  };
  const replace = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('PUT', `/api/ai/connections/${connection.id}/key`, { apiKey: apiKey.trim() });
      await onChanged();
      close();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title={t('setup.ai.replaceKey.title', { name: connection.label })} onClose={close} busy={busy}>
      <form className="stack" onSubmit={replace} noValidate>
        <Field label={t('setup.ai.replaceKey.label')} hint={t('setup.ai.replaceKey.hint')} error={error}>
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
        <div className="row spread">
          <Button variant="quiet" onClick={close} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" variant="primary" busy={busy} disabled={!apiKey.trim()}>
            {t('setup.ai.replaceKey.confirm')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

// A place in the server's settings that uses a chat model.
type ModelUse = { place: string; ref: ModelRef | null | undefined };
// The same for a connection, by its id.
type ConnectionUse = { place: string; id: string | null | undefined };

// More models than this get a search box.
const SEARCH_FROM = 10;

// The chat models of a connection, each with a switch that turns it on or off for everyone. In order of name, so that
// a model stays in its place when it is switched.
export function ModelsDialog({
  connection,
  uses,
  onClose,
  onChanged,
}: {
  connection: Connection;
  uses: ModelUse[];
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const models = [
    ...connection.models.map((model) => ({ ...model, on: true })),
    ...connection.disabledModels.map((model) => ({ ...model, on: false })),
  ].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const found = models.filter((model) => {
    const text = `${model.name} ${model.id}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  return (
    <Dialog open title={t('setup.ai.switches.title', { name: connection.label })} onClose={onClose}>
      <p className="supporting">{t('setup.ai.switches.intro')}</p>
      {models.length > SEARCH_FROM && (
        <input
          type="search"
          className="input"
          aria-label={t('setup.ai.switches.search')}
          placeholder={t('setup.ai.switches.search')}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      )}
      {found.length === 0 ? (
        <p className="supporting" role="status">
          {t('setup.ai.switches.none')}
        </p>
      ) : (
        <div className="stack">
          {found.map((model) => (
            <ModelSwitch
              key={model.id}
              connectionId={connection.id}
              model={model}
              on={model.on}
              places={uses
                .filter(({ ref }) => ref?.connectionId === connection.id && ref.model === model.id)
                .map(({ place }) => place)}
              onChanged={onChanged}
            />
          ))}
        </div>
      )}
      <div className="row">
        <Button onClick={onClose}>{t('setup.ai.switches.done')}</Button>
      </div>
    </Dialog>
  );
}

function ModelSwitch({
  connectionId,
  model,
  on,
  places,
  onChanged,
}: {
  connectionId: string;
  model: Model;
  on: boolean;
  // Where the server's settings use the model.
  places: string[];
  onChanged: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = async (enabled: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await api('PUT', `/api/ai/connections/${connectionId}/models`, { model: model.id, enabled });
      await onChanged();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="stack-8">
      <Switch
        label={model.name}
        description={places.length > 0 ? t('setup.ai.switches.inUse', { places: formatList(places) }) : undefined}
        checked={on}
        busy={busy}
        disabled={on && places.length > 0}
        onChange={(enabled) => void change(enabled)}
      />
      {error && (
        <span className="field-error" role="alert">
          {error}
        </span>
      )}
    </div>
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
  const { t } = useTranslation();
  return (
    <Dialog open title={t('setup.ai.windows.title')} onClose={onClose}>
      <p className="supporting">{t('setup.ai.windows.intro')}</p>
      <div className="stack">
        {connection.models.map((model) => (
          <WindowField key={model.id} connectionId={connection.id} model={model} onChanged={onChanged} />
        ))}
      </div>
      <div className="row">
        <Button onClick={onClose}>{t('setup.ai.windows.done')}</Button>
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
  const { t } = useTranslation();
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
      if (tokens !== null && !Number.isFinite(tokens)) throw new Error(t('setup.ai.windows.notANumber'));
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
    <Field label={model.name} hint={saved ? t('setup.ai.windows.saved') : t('setup.ai.windows.hint')} error={error}>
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
            {t('common.save')}
          </Button>
        </div>
      )}
    </Field>
  );
}

// The API key providers shown first; the others are under More providers.
const COMMON_IDS = ['openai', 'anthropic', 'google', 'openrouter'] as const;
const COMMON: readonly string[] = COMMON_IDS;
// The providers with a line that says what they are.
const KNOWN = ['chatgpt', 'github-copilot', ...COMMON_IDS, 'openai-compatible'] as const;
const isKnown = (id: string): id is (typeof KNOWN)[number] => (KNOWN as readonly string[]).includes(id);

function AddConnectionDialog({
  open,
  onClose,
  onAdded,
}: {
  open: boolean;
  onClose: () => void;
  onAdded: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const providers = useProviders();
  const [provider, setProvider] = useState<Provider | null>(null);
  // The provider came from More providers, which is still open after Back.
  const [fromMore, setFromMore] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setProvider(null);
      setFromMore(false);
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

  const missing = provider?.kind === 'api_key' ? !apiKey.trim() : !baseUrl.trim();
  // The buttons of the first view are gone once one is pressed: the focus goes to the first field.
  const fields = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (provider) fields.current?.querySelector('input')?.focus();
  }, [provider]);

  // A Claude plan has no sign-in for other apps: its line leads to the API key.
  const anthropic = providers.data?.find((item) => item.id === 'anthropic');
  const tiles = (shown: (item: Provider) => boolean) => (
    <div className="provider-tiles">
      {providers.data?.filter(shown).map((item) => (
        <button
          key={item.id}
          type="button"
          className="provider-tile"
          onClick={() => {
            setProvider(item);
            setFromMore(item.kind !== 'subscription' && !COMMON.includes(item.id));
          }}
        >
          <SpaceMark space={{ id: item.id, name: item.label, photo: null }} />
          <span className="tight grow">
            <span className="label">{item.label}</span>
            {isKnown(item.id) && <span className="supporting">{t(`setup.ai.add.about.${item.id}`)}</span>}
          </span>
          <ChevronRight className="flip-rtl" size={16} aria-hidden="true" />
        </button>
      ))}
    </div>
  );

  return (
    <Dialog
      open={open}
      title={provider ? t('setup.ai.add.connectTo', { name: provider.label }) : t('setup.ai.add.title')}
      intro={!provider && t('setup.ai.add.intro')}
      icon={provider && <SpaceMark space={{ id: provider.id, name: provider.label, photo: null }} />}
      onClose={onClose}
    >
      {!provider ? (
        <div className="stack-24">
          <div className="stack-8">
            <h3 className="provider-group">
              <Trans
                i18nKey="setup.ai.add.groups.subscription"
                components={{ more: <span className="supporting" /> }}
              />
            </h3>
            {tiles((item) => item.kind === 'subscription')}
            {anthropic && (
              <p className="supporting">
                <Trans
                  i18nKey="setup.ai.add.claudePlan"
                  components={{
                    connect: <button type="button" className="link-button" onClick={() => setProvider(anthropic)} />,
                  }}
                />
              </p>
            )}
          </div>
          <div className="stack-8">
            <h3 className="provider-group">
              <Trans i18nKey="setup.ai.add.groups.apiKey" components={{ more: <span className="supporting" /> }} />
            </h3>
            {tiles((item) => COMMON.includes(item.id))}
          </div>
          <Disclosure label={t('setup.ai.add.more')} startOpen={fromMore}>
            {tiles((item) => item.kind === 'server')}
            {tiles((item) => item.kind === 'api_key' && !COMMON.includes(item.id))}
          </Disclosure>
        </div>
      ) : (
        <form
          className="stack"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (!missing && !busy) void connect();
          }}
        >
          <div ref={fields} className="stack">
            {provider.kind === 'server' && (
              <Field label={t('setup.ai.add.serverAddress')} hint={t('setup.ai.add.serverAddressHint')}>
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
              <Field
                label={provider.kind === 'server' ? t('setup.ai.add.apiKeyOptional') : t('setup.ai.add.apiKey')}
                hint={
                  <>
                    {provider.keyUrl && (
                      <>
                        <OutLink href={provider.keyUrl}>{t('setup.ai.add.getKey', { name: provider.label })}</OutLink>
                        <br />
                      </>
                    )}
                    {t('setup.ai.add.keyKept')}
                  </>
                }
              >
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
          </div>
          {provider.id === 'chatgpt' && <ChatGptSignIn onAdded={onAdded} />}
          {provider.id === 'github-copilot' && <CopilotSignIn onAdded={onAdded} />}
          {busy && <p className="supporting">{t('setup.ai.add.checking')}</p>}
          {error && <Notice tone="error">{error}</Notice>}
          <div className="setup-footer">
            <Button
              onClick={() => {
                // A key typed for one provider is never sent to another.
                setProvider(null);
                setApiKey('');
                setBaseUrl('');
                setError(null);
              }}
            >
              {t('setup.ai.add.back')}
            </Button>
            {provider.kind !== 'subscription' && (
              <div className="end">
                <Button variant="primary" type="submit" busy={busy} disabled={missing}>
                  {t('setup.ai.add.connect')}
                </Button>
              </div>
            )}
          </div>
        </form>
      )}
    </Dialog>
  );
}

function ChatGptSignIn({ onAdded }: { onAdded: () => Promise<void> }) {
  const { t } = useTranslation();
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
      <p className="supporting">{t('setup.ai.chatgpt.intro')}</p>
      {!attempt ? (
        <div>
          <Button variant="primary" onClick={start}>
            {t('setup.ai.chatgpt.signIn')}
          </Button>
        </div>
      ) : (
        <>
          <p className="supporting">
            <Trans
              i18nKey="setup.ai.chatgpt.tabDidNotOpen"
              components={{ page: <OutLink href={attempt.authorizeUrl} /> }}
            />
          </p>
          <Field
            label={t('setup.ai.chatgpt.address')}
            hint={t('setup.ai.chatgpt.addressHint', { url: attempt.redirectUri })}
          >
            {(props) => (
              <input
                {...props}
                className="input"
                dir="ltr"
                value={pasted}
                onChange={(event) => setPasted(event.target.value)}
              />
            )}
          </Field>
          <div>
            <Button variant="primary" onClick={finish} busy={busy} disabled={!pasted.trim()}>
              {t('setup.ai.chatgpt.finish')}
            </Button>
          </div>
        </>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}

function CopilotSignIn({ onAdded }: { onAdded: () => Promise<void> }) {
  const { t } = useTranslation();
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
        if (result.status === 'failed') setError(saidText(result));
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
      <p className="supporting">{t('setup.ai.copilot.intro')}</p>
      {!attempt ? (
        <div>
          <Button variant="primary" onClick={start} busy={busy}>
            {t('setup.ai.copilot.signIn')}
          </Button>
        </div>
      ) : (
        <div className="stack">
          <p>
            <Trans
              i18nKey="setup.ai.copilot.openAndEnter"
              values={{ url: attempt.verificationUri }}
              components={{ page: <OutLink href={attempt.verificationUri} /> }}
            />
          </p>
          <p className="user-code">{attempt.userCode}</p>
          <Waiting label={t('setup.ai.copilot.waiting')} />
        </div>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}

// The model that makes pictures, or videos.
function MakerField({
  makes,
  connections,
  value,
  onChange,
}: {
  makes: 'pictures' | 'videos';
  connections: Connection[];
  value: AiDefaults['pictures'];
  onChange: (value: AiDefaults['pictures']) => void;
}) {
  const { t } = useTranslation();
  const models = makes === 'pictures' ? 'imageModels' : 'videoModels';
  const makers = connections.filter((connection) => connection[models].length > 0);
  // As for the other models: a saved one that is no longer offered shows by its id.
  const gone = value.kind === 'model' && !findModel(connections, value.model, models) ? value.model : null;
  return (
    <Field
      label={t(`setup.ai.${makes}.label`)}
      hint={makers.length === 0 ? t(`setup.ai.${makes}.none`) : t(`setup.ai.${makes}.hint`)}
    >
      {(props) => (
        <select
          {...props}
          className="select"
          value={value.kind === 'model' ? key(value.model) : value.kind}
          onChange={(event) => {
            const model = parseKey(event.target.value);
            onChange(model ? { kind: 'model', model } : { kind: event.target.value === 'off' ? 'off' : 'automatic' });
          }}
        >
          <option value="automatic">{t(`setup.ai.${makes}.automatic`)}</option>
          {gone && <option value={key(gone)}>{t('setup.ai.effort.unavailable', { name: gone.model })}</option>}
          {makers.map((connection) => (
            <optgroup key={connection.id} label={connection.label}>
              {connection[models].map((model) => (
                <option key={model.id} value={key({ connectionId: connection.id, model: model.id })}>
                  {model.name} · {connection.label}
                </option>
              ))}
            </optgroup>
          ))}
          <option value="off">{t(`setup.ai.${makes}.off`)}</option>
        </select>
      )}
    </Field>
  );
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
  const { t } = useTranslation();
  const speakers = connections.filter((connection) => connection.speech);
  const dictation = value.dictation.kind === 'model' ? key(value.dictation.model) : 'device';
  // As for the other models: a saved one that is no longer offered shows by its id.
  const goneDictation =
    value.dictation.kind === 'model' && !findModel(connections, value.dictation.model, 'transcriptionModels')
      ? value.dictation.model
      : null;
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
    enabled: Boolean(speaker),
    queryKey: ['ai', 'voices', speaker?.id],
    queryFn: () => api<Voice[]>('GET', `/api/ai/connections/${speaker?.id}/voices`),
  });
  const deviceVoices = useDeviceVoices(device);
  const voices = device ? deviceVoices.map(asVoice) : (serverVoices.data ?? []);

  // A short sample of a voice: through the admin's chosen connection, or on this device.
  const hear: HearVoice = async (choice, signal) => {
    if (device) {
      const found = choice ? deviceVoices.find((item) => item.voiceURI === choice.id) : undefined;
      return speakSample(t('setup.ai.voice.sample'), found, signal);
    }
    let sound: { mimeType: string; data: string };
    try {
      sound = await api('POST', '/api/ai/voice/sample', {
        connectionId: speaker?.id ?? null,
        voice: choice?.id ?? null,
      });
    } catch (cause) {
      throw new Error(errorText(cause));
    }
    return playSound(sound, signal);
  };

  return (
    <section className="stack" aria-labelledby="voice-title">
      <h2 id="voice-title">{t('setup.ai.voice.title')}</h2>
      <div className="grid-2">
        <Field label={t('setup.ai.voice.dictation')} hint={t('setup.ai.voice.dictationHint')}>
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
              <option value="device">{t('setup.ai.voice.dictationDevice')}</option>
              {goneDictation && (
                <option value={key(goneDictation)}>
                  {t('setup.ai.effort.unavailable', { name: goneDictation.model })}
                </option>
              )}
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
            label={t('setup.ai.voice.readAloud')}
            hint={
              speakers.length === 0 && value.readAloud.kind === 'automatic'
                ? t('setup.ai.voice.noSpeakers')
                : t('setup.ai.voice.readAloudHint')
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
                <option value="automatic">{t('setup.ai.voice.automatic')}</option>
                {speakers.map((connection) => (
                  <option key={connection.id} value={connection.id}>
                    {connection.label}
                  </option>
                ))}
                <option value="device">{t('setup.ai.voice.readAloudDevice')}</option>
                <option value="off">{t('setup.ai.voice.off')}</option>
              </select>
            )}
          </Field>
          {(device || speaker) && (
            <VoiceSelect
              label={t('setup.ai.voice.defaultVoice')}
              voices={voices}
              value={voice?.id ?? null}
              defaultLabel={t('setup.ai.voice.standardVoice')}
              loading={!device && serverVoices.isFetching}
              error={serverVoices.error ? errorText(serverVoices.error) : null}
              onHear={hear}
              onChange={(picked) => {
                if (value.readAloud.kind !== 'off' && provider)
                  onChange({
                    readAloud: {
                      ...value.readAloud,
                      voice: picked ? { provider, id: picked.id, name: picked.name } : null,
                    },
                  });
              }}
            />
          )}
        </div>
      </div>
    </section>
  );
}

function ModelTest({ connections, onTested }: { connections: Connection[]; onTested: () => Promise<void> }) {
  const { t } = useTranslation();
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
      // The person's own server says a model's size once the model runs.
      void onTested();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <p className="supporting">{t('setup.ai.test.intro')}</p>
      <ModelFields
        label={t('setup.ai.test.model')}
        empty={t('setup.ai.models.choose')}
        connections={connections}
        value={model}
        onChange={(value) => {
          setModel(value);
          setResult(null);
        }}
      />
      <div>
        <Button onClick={run} busy={busy} disabled={!model}>
          {busy ? t('setup.ai.test.running') : t('setup.ai.test.run')}
        </Button>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      {result?.ok && (
        <Notice tone={result.toolUse ? 'success' : 'warning'}>
          <p>
            {t('setup.ai.test.answered', {
              seconds: formatNumber(result.ms / 1000, { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
            })}{' '}
            {result.toolUse ? t('setup.ai.test.toolUse') : t('setup.ai.test.noToolUse')}
          </p>
        </Notice>
      )}
      {result && !result.ok && <Notice tone="error">{saidText(result)}</Notice>}
    </>
  );
}
