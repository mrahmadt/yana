import {
  type AssistantDetail,
  type AssistantDraft,
  type AssistantUpdate,
  CHAT_SEARCH_MODES,
  type ComputerSize,
  type ComputerView,
  type DescribingView,
  defaultKite,
  EFFORT_LEVELS,
  type ModelChoices,
  type ModelRef,
  type Personality,
  type PluginSuggestion,
  type ReadAloudView,
  type VoiceList,
} from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Microscope, Scale, Zap } from 'lucide-react';
import { type FormEvent, type ReactNode, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useOutletContext, useParams } from 'react-router';
import { api, errorText } from '../api';
import { asChoice, asVoice, canReadAloud, findDeviceVoice, speakSample, useDeviceVoices } from '../chat/device-voice';
import { LookChoice, PersonalityChoice } from '../components/assistant-look';
import { AssistantMark } from '../components/kite';
import { Loading } from '../components/loading';
import { ConfirmDialog, Disclosure } from '../components/overlay';
import { LoadProblem } from '../components/page-state';
import { same } from '../components/same';
import { SaveBar } from '../components/save-bar';
import { Button, Field, Notice, Switch } from '../components/ui';
import { type HearVoice, playSound, VoiceSelect } from '../components/voice-select';
import { saidText } from '../i18n/said';
import { SuggestedPlugins } from '../plugins/suggested';
import { EffortField, ModelSelect } from '../setup/step-ai';
import { WritingHelp } from '../setup/step-assistant';
import { useAssistantDetail } from './settings-nav';
import { levelName, levelText, SettingsPage, useSaved } from './settings-pages';
import type { ShellContext } from './shell';

type PageProps = { assistant: AssistantDetail };

// Loads the assistant whose settings are open and gives each one its own form.
export function withAssistant(Page: (props: PageProps) => ReactNode) {
  return function AssistantSettingsRoute() {
    const { t } = useTranslation();
    const { assistantId } = useParams();
    const { me } = useOutletContext<ShellContext>();
    const assistant = useAssistantDetail(assistantId, me.user.id);
    if (assistant.isPending) return <Loading label={t('assistantSettings.loading')} page />;
    if (!assistant.data)
      return (
        <LoadProblem
          error={assistant.error}
          gone={t('pages.assistantGone')}
          whole
          busy={assistant.isFetching}
          onRetry={() => void assistant.refetch()}
        />
      );
    return <Page key={assistant.data.id} assistant={assistant.data} />;
  };
}

// Saves the fields that changed, then reloads what shows the assistant.
function useSave(assistant: AssistantDetail) {
  const queryClient = useQueryClient();
  const saved = useSaved();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (changes: AssistantUpdate) => {
    setBusy(true);
    setError(null);
    try {
      await api('PATCH', `/api/assistants/${assistant.id}`, changes);
      await queryClient.invalidateQueries({ queryKey: ['assistant', assistant.id] });
      await queryClient.invalidateQueries({ queryKey: ['assistants', assistant.spaceId] });
      saved.show();
      return true;
    } catch (cause) {
      setError(errorText(cause));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { save, busy, error, saved: saved.saved };
}

// The fields of `next` that differ from `before`.
function changed<T extends object>(before: T, next: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(next).filter(([key, value]) => !same(value, before[key as keyof T])),
  ) as Partial<T>;
}

function Page({
  assistant,
  title,
  intro,
  children,
}: {
  assistant: AssistantDetail;
  title: string;
  intro?: string;
  children: ReactNode;
}) {
  return (
    <SettingsPage group="assistant" groupName={assistant.name} title={title} intro={intro}>
      {children}
    </SettingsPage>
  );
}

// The plugins come some seconds after Save, below its bar.
const showArrived = (section: HTMLElement | null) => section?.scrollIntoView({ block: 'nearest' });

// Profile: its look, name, personality and voice, what it does and how; whether it is the main assistant; deleting it.
export const AssistantProfilePage = withAssistant(function Profile({ assistant }) {
  const { t } = useTranslation();
  const { me } = useOutletContext<ShellContext>();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const before = {
    name: assistant.name,
    personality: assistant.personality,
    kite: assistant.kite,
    photo: assistant.photo,
    voice: assistant.voice,
    instructions: assistant.instructions,
    about: assistant.about,
  };
  const [draft, setDraft] = useState(before);
  const voices = useVoiceChoices(me.readAloud);
  // A voice of another connection than the one that reads now is not used: Default is.
  const voice = draft.voice?.provider === voices.provider ? draft.voice : null;
  const defaultVoice = me.readAloud.voice?.provider === voices.provider ? me.readAloud.voice : null;
  const [deleting, setDeleting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const { save, ...bar } = useSave(assistant);
  const changes = changed(before, draft);
  const dirty = Object.keys(changes).length > 0;
  const space = me.spaces.find((item) => item.id === assistant.spaceId);

  // Plugins that fit the instructions, and the text they are for.
  const [suggested, setSuggested] = useState<{ for: string; plugins: PluginSuggestion[] }>({ for: '', plugins: [] });
  const asked = useRef('');
  const suggestFor = async (goal: string) => {
    if (!goal || assistant.suggestions === false || suggested.for === goal) return;
    asked.current = goal;
    try {
      const { plugins } = await api<AssistantDraft>('POST', '/api/assistants/draft', {
        mode: 'plugins',
        assistantId: assistant.id,
        goal,
      });
      if (asked.current === goal) setSuggested({ for: goal, plugins });
    } catch {
      // No suggestions, then: the instructions are saved.
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const next = {
      ...draft,
      name: draft.name.trim(),
      instructions: draft.instructions.trim(),
      about: draft.about.trim(),
    };
    setDraft(next);
    const changes = changed(before, next);
    if ((await save(changes)) && changes.instructions !== undefined) void suggestFor(changes.instructions);
  };
  const act = async (method: string, path: string, after?: () => void) => {
    setActionError(null);
    try {
      await api(method, path);
      await queryClient.invalidateQueries({ queryKey: ['assistants', assistant.spaceId] });
      await queryClient.invalidateQueries({ queryKey: ['assistant', assistant.id] });
      await queryClient.invalidateQueries({ queryKey: ['me'] });
      after?.();
    } catch (cause) {
      setActionError(errorText(cause));
    }
  };

  return (
    <Page assistant={assistant} title={t('settings.pages.assistant.profile')}>
      <form className="stack-24" onSubmit={submit} noValidate>
        <div className="profile-start">
          <AssistantMark assistant={{ ...assistant, kite: draft.kite, photo: draft.photo }} size="large" />
          <Field label={t('assistantSettings.profile.name')}>
            {(props) => (
              <input
                {...props}
                className="input"
                maxLength={80}
                value={draft.name}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              />
            )}
          </Field>
        </div>
        <LookChoice
          kite={draft.kite}
          photo={draft.photo}
          automatic={defaultKite(assistant.id)}
          photoTitle={t('assistantSettings.profile.photoOf', { name: assistant.name })}
          onChange={(look) => setDraft({ ...draft, ...look })}
        />
        <PersonalityChoice value={draft.personality} onChange={(personality) => setDraft({ ...draft, personality })} />
        {canReadAloud(me.readAloud) && (
          <VoiceSelect
            label={t('assistantSettings.profile.voice')}
            voices={voices.list}
            value={voice?.id ?? null}
            defaultLabel={t('assistantSettings.profile.defaultVoice', {
              name: defaultVoice?.name ?? t('assistantSettings.profile.standardVoice'),
            })}
            loading={voices.loading}
            error={voices.error}
            onHear={voices.hear}
            onChange={(picked) =>
              setDraft({
                ...draft,
                voice:
                  picked && voices.provider ? { provider: voices.provider, id: picked.id, name: picked.name } : null,
              })
            }
          />
        )}
        <InstructionsFields
          assistant={assistant}
          draft={draft}
          change={(part) => setDraft((current) => ({ ...current, ...part }))}
          onPlugins={(plugins, goal) => {
            asked.current = goal;
            setSuggested({ for: goal, plugins });
          }}
        />
        <SaveBar {...bar} dirty={dirty} disabled={!dirty || !draft.name.trim()} />
      </form>

      {suggested.plugins.length > 0 && suggested.for === assistant.instructions && (
        <section className="stack" ref={showArrived}>
          <div className="stack-8">
            <h2>{t('plugins.suggested.title')}</h2>
            <p className="supporting" role="status">
              {t('plugins.suggested.afterSave', { name: assistant.name })}
            </p>
          </div>
          <SuggestedPlugins suggestions={suggested.plugins} assistantId={assistant.id} ignorable />
        </section>
      )}

      <DescribeFiles assistant={assistant} />

      <section className="stack-8">
        <h2>{t('assistantSettings.profile.mainTitle')}</h2>
        {assistant.isMain ? (
          <p className="supporting">
            {space
              ? t('assistantSettings.profile.isMain', { name: assistant.name, space: space.name })
              : t('assistantSettings.profile.isMainHere', { name: assistant.name })}
          </p>
        ) : (
          <>
            <p className="supporting">
              {space
                ? t('assistantSettings.profile.notMain', { space: space.name })
                : t('assistantSettings.profile.notMainHere')}
            </p>
            <div>
              <Button onClick={() => act('POST', `/api/assistants/${assistant.id}/main`)}>
                {t('assistantSettings.profile.makeMain')}
              </Button>
            </div>
          </>
        )}
      </section>
      {actionError && <Notice tone="error">{actionError}</Notice>}
      {!assistant.isMain && (
        <section className="delete-row">
          <div className="delete-row-text">
            <h2>{t('assistantSettings.profile.deleteTitle')}</h2>
            <p className="supporting">{t('assistantSettings.profile.deleteText')}</p>
          </div>
          <Button
            variant="danger-outline"
            aria-label={t('assistantSettings.profile.deleteLabel', { name: assistant.name })}
            onClick={() => setDeleting(true)}
          >
            {t('common.delete')}
          </Button>
        </section>
      )}

      <ConfirmDialog
        open={deleting}
        title={t('assistantSettings.profile.confirmTitle', { name: assistant.name })}
        body={<p>{t('assistantSettings.profile.confirmBody')}</p>}
        confirmLabel={t('assistantSettings.profile.confirmDelete')}
        onClose={() => setDeleting(false)}
        onConfirm={() => {
          setDeleting(false);
          void act('DELETE', `/api/assistants/${assistant.id}`, () =>
            navigate(`/s/${assistant.spaceId}`, { replace: true }),
          );
        }}
      />
    </Page>
  );
});

// The voices an assistant can have: the device's own, or the server's voice connection's. `hear` plays a sample.
function useVoiceChoices(readAloud: ReadAloudView) {
  const { t } = useTranslation();
  const device = readAloud.mode === 'device';
  const deviceVoices = useDeviceVoices(device);
  const server = useQuery({
    enabled: readAloud.mode === 'server',
    queryKey: ['voices'],
    queryFn: () => api<VoiceList>('GET', '/api/voices'),
  });
  const hear: HearVoice = async (voice, signal) => {
    if (device)
      return speakSample(
        t('setup.ai.voice.sample'),
        findDeviceVoice(deviceVoices, voice && asChoice(voice), readAloud.voice),
        signal,
      );
    const choice =
      voice && readAloud.provider ? { provider: readAloud.provider, id: voice.id, name: voice.name } : null;
    let sample: { mimeType: string; data: string };
    try {
      sample = await api<{ mimeType: string; data: string }>('POST', '/api/voices/sample', { voice: choice });
    } catch (cause) {
      throw new Error(errorText(cause));
    }
    return playSound(sample, signal);
  };
  return {
    provider: device ? 'device' : readAloud.provider,
    list: device ? deviceVoices.map(asVoice) : (server.data?.voices ?? []),
    loading: !device && server.isFetching,
    error: server.error ? errorText(server.error) : null,
    hear,
  };
}

function useModelChoices() {
  return useQuery({ queryKey: ['models'], queryFn: () => api<ModelChoices>('GET', '/api/models') });
}

// Instructions and About, each with the AI's help.
function InstructionsFields({
  assistant,
  draft,
  change,
  onPlugins,
}: {
  assistant: AssistantDetail;
  draft: { name: string; personality: Personality | null; instructions: string; about: string };
  change: (part: { instructions?: string; about?: string }) => void;
  onPlugins: (plugins: PluginSuggestion[], instructions: string) => void;
}) {
  const { t } = useTranslation();
  const choices = useModelChoices();
  const [aboutBusy, setAboutBusy] = useState(false);
  const [aboutError, setAboutError] = useState<string | null>(null);
  const aiReady = Boolean(assistant.model ?? choices.data?.defaults.model);

  const rewriteAbout = async () => {
    setAboutBusy(true);
    setAboutError(null);
    try {
      const written = await api<AssistantDraft>('POST', '/api/assistants/draft', {
        mode: 'about',
        goal: draft.instructions.trim(),
        name: draft.name.trim() || undefined,
        personality: draft.personality,
      });
      change({ about: written.about });
    } catch (cause) {
      setAboutError(errorText(cause) || t('assistantSettings.instructions.aboutFailed'));
    } finally {
      setAboutBusy(false);
    }
  };

  return (
    <>
      <div className="stack">
        <Field
          label={t('assistantSettings.instructions.label', { name: assistant.name })}
          hint={t('assistantSettings.instructions.hint', { name: assistant.name })}
        >
          {(props) => (
            <textarea
              {...props}
              className="textarea"
              rows={8}
              maxLength={20000}
              value={draft.instructions}
              onChange={(event) => change({ instructions: event.target.value })}
            />
          )}
        </Field>
        {aiReady && draft.instructions.trim() && (
          <WritingHelp
            improving
            text={draft.instructions}
            name={draft.name}
            personality={draft.personality}
            onText={(instructions) => change({ instructions })}
            // The About changes only with its own button.
            onAbout={() => {}}
            assistantId={assistant.id}
            onPlugins={onPlugins}
          />
        )}
      </div>
      <div className="stack">
        <Field
          label={t('assistantSettings.instructions.aboutLabel', { name: assistant.name })}
          hint={t('assistantSettings.instructions.aboutHint')}
        >
          {(props) => (
            <textarea
              {...props}
              className="textarea"
              rows={3}
              maxLength={1000}
              value={draft.about}
              onChange={(event) => change({ about: event.target.value })}
            />
          )}
        </Field>
        {aiReady && (
          <div>
            <Button variant="tonal" busy={aboutBusy} disabled={!draft.instructions.trim()} onClick={rewriteAbout}>
              {t('assistantSettings.instructions.rewriteAbout')}
            </Button>
          </div>
        )}
        {aboutError && <Notice tone="error">{aboutError}</Notice>}
      </div>
      {!aiReady && choices.isSuccess && (
        <Notice>
          <p>{t('assistantSettings.instructions.noAi')}</p>
        </Notice>
      )}
    </>
  );
}

const LEVEL_ICONS = { quick: Zap, balanced: Scale, thorough: Microscope } as const;

// How much work it may do, first; then the model that writes its replies; the rest under More settings.
export const AssistantModelPage = withAssistant(function ModelPage({ assistant }) {
  const { t } = useTranslation();
  const choices = useModelChoices();
  const before = {
    model: assistant.model,
    backgroundModel: assistant.backgroundModel,
    effortLevel: assistant.effortLevel,
    chatSearch: assistant.chatSearch,
  };
  const [draft, setDraft] = useState(before);
  const { save, ...bar } = useSave(assistant);
  const changes = changed(before, draft);
  const dirty = Object.keys(changes).length > 0;

  if (choices.isPending) return <Loading label={t('assistantSettings.model.loading')} page />;
  if (!choices.data)
    return (
      <LoadProblem
        error={choices.error}
        title={t('assistantSettings.model.loadFailed')}
        whole
        busy={choices.isFetching}
        onRetry={() => void choices.refetch()}
      />
    );
  const { connections, defaults } = choices.data;
  const nameOf = (ref: ModelRef | null) =>
    connections.find((item) => item.id === ref?.connectionId)?.models.find((model) => model.id === ref?.model)?.name ??
    null;
  const defaultModel = nameOf(defaults.model);
  const defaultBackground = nameOf(defaults.backgroundModel) ?? defaultModel;
  const highest = EFFORT_LEVELS.indexOf(defaults.highestLevel);
  const level = draft.effortLevel ?? defaults.effortLevel;

  return (
    <Page assistant={assistant} title={t('settings.pages.assistant.model')} intro={t('assistantSettings.model.intro')}>
      <form
        className="stack-24"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save(changes);
        }}
      >
        {connections.length === 0 && (
          <Notice>
            <p>{t('assistantSettings.model.noConnections')}</p>
          </Notice>
        )}
        <div className="stack-8">
          <fieldset className="plain-fieldset stack-8" aria-describedby="level-note">
            <legend className="label">{t('assistantSettings.model.levelTitle', { name: assistant.name })}</legend>
            <div className="level-cards">
              {EFFORT_LEVELS.map((item, index) => {
                const Icon = LEVEL_ICONS[item];
                return (
                  <label key={item} className="level-card">
                    <input
                      type="radio"
                      className="visually-hidden"
                      name="effort-level"
                      id={`level-${item}`}
                      checked={level === item}
                      disabled={index > highest}
                      onChange={() => setDraft({ ...draft, effortLevel: item })}
                    />
                    <span className="card-icon">
                      <Icon size={18} aria-hidden="true" />
                    </span>
                    <span className="label">{levelName(item)}</span>
                    <span className="supporting">{levelText(item)}</span>
                    {item === defaults.effortLevel && (
                      <span className="level-card-default">{t('assistantSettings.model.serverDefault')}</span>
                    )}
                  </label>
                );
              })}
            </div>
          </fieldset>
          <div className="row" id="level-note">
            <span className="supporting">
              {draft.effortLevel
                ? t('assistantSettings.model.own', { name: assistant.name })
                : t('assistantSettings.model.follows', { name: assistant.name })}
              {highest < EFFORT_LEVELS.length - 1 &&
                ` ${t('assistantSettings.model.highest', { level: levelName(defaults.highestLevel) })}`}
            </span>
            {draft.effortLevel && (
              <Button
                onClick={() => {
                  setDraft({ ...draft, effortLevel: null });
                  // The button goes away; the choice it changed keeps the focus.
                  document.querySelector<HTMLInputElement>(`#level-${defaults.effortLevel}`)?.focus();
                }}
              >
                {t('assistantSettings.model.useDefault')}
              </Button>
            )}
          </div>
        </div>
        <section className="card setting-rows">
          <Field
            label={t('assistantSettings.model.assistantModel')}
            hint={t('assistantSettings.model.assistantHint', { name: assistant.name })}
          >
            {(props) => (
              <ModelSelect
                {...props}
                connections={connections}
                value={draft.model}
                empty={
                  defaultModel
                    ? t('assistantSettings.model.defaultNamed', { name: defaultModel })
                    : t('assistantSettings.model.default')
                }
                onChange={(model) => setDraft({ ...draft, model })}
              />
            )}
          </Field>
          <Field
            label={t('assistantSettings.chatSearch.label')}
            hint={
              <>
                {t(`assistantSettings.chatSearch.${draft.chatSearch}.text`, { name: assistant.name })}
                {!choices.data.semanticChatSearch &&
                  ` ${
                    draft.chatSearch === 'semantic'
                      ? t('assistantSettings.chatSearch.fallback')
                      : t('assistantSettings.chatSearch.unavailable')
                  }`}
              </>
            }
          >
            {(props) => (
              <select
                {...props}
                className="select"
                value={draft.chatSearch}
                onChange={(event) =>
                  setDraft({ ...draft, chatSearch: event.target.value as (typeof CHAT_SEARCH_MODES)[number] })
                }
              >
                {CHAT_SEARCH_MODES.map((mode) => (
                  <option key={mode} value={mode} disabled={mode === 'semantic' && !choices.data.semanticChatSearch}>
                    {t(`assistantSettings.chatSearch.${mode}.title`)}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </section>
        <Disclosure
          label={t('assistantSettings.model.more')}
          // Open where something in it is not as the server has it.
          startOpen={Boolean(assistant.model?.effort || assistant.backgroundModel)}
        >
          <section className="card setting-rows">
            <EffortField
              label={t('assistantSettings.model.assistantEffort')}
              connections={connections}
              value={draft.model}
              onChange={(model) => setDraft({ ...draft, model })}
              empty={t('assistantSettings.model.followsDefault')}
            />
            <Field
              label={t('assistantSettings.model.backgroundModel')}
              hint={t('assistantSettings.model.backgroundHint')}
            >
              {(props) => (
                <ModelSelect
                  {...props}
                  connections={connections}
                  value={draft.backgroundModel}
                  empty={
                    defaultBackground
                      ? t('assistantSettings.model.defaultNamed', { name: defaultBackground })
                      : t('assistantSettings.model.default')
                  }
                  onChange={(backgroundModel) => setDraft({ ...draft, backgroundModel })}
                />
              )}
            </Field>
            <EffortField
              label={t('assistantSettings.model.backgroundEffort')}
              connections={connections}
              value={draft.backgroundModel}
              onChange={(backgroundModel) => setDraft({ ...draft, backgroundModel })}
              empty={t('assistantSettings.model.followsDefault')}
            />
          </section>
        </Disclosure>
        <SaveBar {...bar} dirty={dirty} />
      </form>
    </Page>
  );
});

// Turns the assistant's descriptions of new files on or off; the server answers with nothing to show but the change.
export const saveDescribeFiles = (assistantId: string, describeFiles: boolean, request: typeof api = api) =>
  request('PATCH', `/api/assistants/${assistantId}`, { describeFiles });

// Suggestions: whether plugins are suggested for the assistant. It applies at once.
export function SuggestionsSwitch({ assistant }: { assistant: AssistantDetail }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = async (suggestions: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await api('PATCH', `/api/assistants/${assistant.id}`, { suggestions });
      await queryClient.invalidateQueries({ queryKey: ['assistant', assistant.id] });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="stack-8">
      <h2>{t('plugins.suggested.switchTitle')}</h2>
      <Switch
        label={t('plugins.suggested.switch')}
        description={t('plugins.suggested.switchText', { name: assistant.name })}
        checked={assistant.suggestions !== false}
        busy={busy}
        onChange={(on) => void change(on)}
      />
      {error && <Notice tone="error">{error}</Notice>}
    </section>
  );
}

// Files: whether the assistant writes a short description of each new file. It applies at once.
export function DescribeFiles({ assistant }: { assistant: AssistantDetail }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  // Which models get the parts of a file, or the picture.
  const describing = useQuery({
    queryKey: ['describing', assistant.id],
    queryFn: () => api<DescribingView>('GET', `/api/assistants/${assistant.id}/describing`),
  });
  const models = describing.data?.on ? describing.data : null;
  const text = models?.text ?? models?.pictures;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = async (on: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await saveDescribeFiles(assistant.id, on);
      await queryClient.invalidateQueries({ queryKey: ['assistant', assistant.id] });
      await queryClient.invalidateQueries({ queryKey: ['describing', assistant.id] });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="stack-8">
      <h2>{t('assistantSettings.profile.filesTitle')}</h2>
      <Switch
        label={t('assistantSettings.profile.describeFiles')}
        description={t('assistantSettings.profile.describeFilesText', { name: assistant.name })}
        checked={assistant.describeFiles !== false}
        busy={busy}
        onChange={(on) => void change(on)}
      />
      {text && (
        <p className="supporting">
          {models?.pictures && models.pictures !== text
            ? t('assistantSettings.profile.describeToBoth', { text, pictures: models.pictures })
            : t('assistantSettings.profile.describeTo', { model: text })}
        </p>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </section>
  );
}

const STATE_TONE = { ready: 'passed', starting: 'muted', asleep: 'muted', none: 'muted', problem: 'failed' } as const;

const problemOf = ({ problem, problemKey }: ComputerView) =>
  problem ? saidText({ message: problem, textKey: problemKey }) : '';

// Computer: whether the assistant has a computer of its own, Always on, its size, its state with Start, Stop and
// Restart, and Rebuild computer.
export const AssistantComputerPage = withAssistant(function ComputerPage({ assistant }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const path = `/api/assistants/${assistant.id}/computer`;
  const computer = useQuery({
    queryKey: ['computer', assistant.id],
    queryFn: () => api<ComputerView>('GET', path),
    // The state follows a start elsewhere and the sleep after idle.
    refetchInterval: (query) => (query.state.data?.state === 'starting' ? 2000 : 15_000),
    refetchOnWindowFocus: true,
  });
  type Action = 'switch' | 'always' | 'size' | 'start' | 'stop' | 'restart' | 'rebuild';
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const act = async (kind: Action, work: () => Promise<unknown>) => {
    setBusy(kind);
    setError(null);
    let failure: string | null = null;
    try {
      await work();
    } catch (cause) {
      failure = errorText(cause);
    }
    await queryClient.invalidateQueries({ queryKey: ['assistant', assistant.id] });
    await queryClient.invalidateQueries({ queryKey: ['computer', assistant.id] });
    // A problem that the state already shows is not shown again below it.
    const now = queryClient.getQueryData<ComputerView>(['computer', assistant.id]);
    if (!now || problemOf(now) !== failure) setError(failure);
    setBusy(null);
  };
  const change = (kind: Action, update: AssistantUpdate) =>
    void act(kind, () => api('PATCH', `/api/assistants/${assistant.id}`, update));
  const view = computer.data;
  const state = busy === 'start' || busy === 'restart' || busy === 'rebuild' ? 'starting' : view?.state;
  const sizes = view?.sizes;
  const sizeName = (size: ComputerSize) => t(`settings.computers.sizes.${size}`);
  const shown = assistant.computerSize
    ? sizes?.sizes.find((each) => each.size === assistant.computerSize)
    : sizes?.defaultSpec;
  const working = busy !== null;
  return (
    <Page assistant={assistant} title={t('assistantSettings.computer.title')}>
      <section className="stack">
        <Switch
          label={t('assistantSettings.computer.switch')}
          description={t('assistantSettings.computer.switchText', { name: assistant.name })}
          checked={assistant.computer}
          busy={busy === 'switch'}
          onChange={(on) => change('switch', { computer: on })}
        />
        <Switch
          label={t('assistantSettings.computer.alwaysOn')}
          description={t('assistantSettings.computer.alwaysOnText')}
          checked={assistant.alwaysOn}
          busy={busy === 'always'}
          onChange={(on) => change('always', { alwaysOn: on })}
        />
      </section>
      {sizes && (
        <section className="stack-8">
          <Field
            label={t('assistantSettings.computer.size')}
            hint={
              shown &&
              `${t('settings.computers.spec', { count: shown.cpus, memory: shown.memoryGb })}. ${t('assistantSettings.computer.sizeText')}`
            }
          >
            {(props) => (
              <select
                {...props}
                className="select"
                value={assistant.computerSize ?? ''}
                disabled={working}
                onChange={(event) =>
                  change('size', { computerSize: (event.target.value || null) as ComputerSize | null })
                }
              >
                <option value="">
                  {t('assistantSettings.computer.sizeDefault', { size: sizeName(sizes.default) })}
                </option>
                {sizes.sizes.map((each) => (
                  <option key={each.size} value={each.size} disabled={!each.fits}>
                    {each.fits
                      ? sizeName(each.size)
                      : t('assistantSettings.computer.sizeTooBig', { size: sizeName(each.size) })}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </section>
      )}
      <section className="stack-8" aria-labelledby="computer-state">
        <h2 id="computer-state">{t('assistantSettings.computer.stateTitle')}</h2>
        {!view || !state ? (
          computer.error ? (
            <Notice tone="error">{errorText(computer.error)}</Notice>
          ) : (
            <Loading label={t('assistantSettings.computer.loading')} />
          )
        ) : state === 'off' ? (
          <Notice tone="warning">{t(`assistantSettings.computer.off.${view.off ?? 'unreachable'}`)}</Notice>
        ) : (
          <>
            <div>
              <span className={`status ${STATE_TONE[state]}`}>{t(`assistantSettings.computer.states.${state}`)}</span>
            </div>
            <p className="supporting">
              {state === 'problem'
                ? t('assistantSettings.computer.problemText', {
                    problem: problemOf(view).replace(/\.$/, ''),
                    name: assistant.name,
                  })
                : !assistant.computer && state !== 'ready'
                  ? t('assistantSettings.computer.stateText.disabled')
                  : state === 'ready' && assistant.alwaysOn
                    ? t('assistantSettings.computer.stateText.alwaysOn')
                    : t(`assistantSettings.computer.stateText.${state}`, { name: assistant.name })}
            </p>
            {view.jobs ? (
              <p className="supporting">{t('assistantSettings.computer.jobs', { count: view.jobs })}</p>
            ) : null}
            <div className="row">
              {state === 'problem' ? (
                <>
                  <Button
                    busy={busy === 'restart'}
                    disabled={!assistant.computer || working}
                    onClick={() => void act('restart', () => api('POST', `${path}/restart`))}
                  >
                    {t('assistantSettings.computer.restart')}
                  </Button>
                  <Button
                    variant="danger-outline"
                    disabled={!assistant.computer || working}
                    onClick={() => setConfirming(true)}
                  >
                    {t('assistantSettings.computer.rebuild')}
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    busy={busy === 'start'}
                    disabled={!assistant.computer || state === 'ready' || state === 'starting' || working}
                    onClick={() => void act('start', () => api('POST', `${path}/start`))}
                  >
                    {t('assistantSettings.computer.start')}
                  </Button>
                  <Button
                    busy={busy === 'stop'}
                    disabled={state !== 'ready' || assistant.alwaysOn || working}
                    title={assistant.alwaysOn ? t('assistantSettings.computer.stopAlwaysOn') : undefined}
                    onClick={() => void act('stop', () => api('POST', `${path}/stop`))}
                  >
                    {t('assistantSettings.computer.stop')}
                  </Button>
                  <Button
                    busy={busy === 'restart'}
                    disabled={!assistant.computer || state !== 'ready' || working}
                    onClick={() => void act('restart', () => api('POST', `${path}/restart`))}
                  >
                    {t('assistantSettings.computer.restart')}
                  </Button>
                </>
              )}
            </div>
          </>
        )}
        {error && <Notice tone="error">{error}</Notice>}
      </section>
      {view && view.state !== 'off' && view.state !== 'problem' && (
        <section className="stack-8" aria-labelledby="computer-rebuild">
          <h2 id="computer-rebuild">{t('assistantSettings.computer.rebuildTitle')}</h2>
          <p className="supporting">{t('assistantSettings.computer.rebuildText', { name: assistant.name })}</p>
          <div className="row">
            <Button
              variant="danger-outline"
              busy={busy === 'rebuild'}
              disabled={!assistant.computer || working}
              onClick={() => setConfirming(true)}
            >
              {t('assistantSettings.computer.rebuild')}
            </Button>
          </div>
        </section>
      )}
      <ConfirmDialog
        open={confirming}
        title={t('assistantSettings.computer.rebuildConfirmTitle', { name: assistant.name })}
        body={
          <>
            <p>{t('assistantSettings.computer.rebuildConfirm')}</p>
            {view?.jobs ? <p>{t('assistantSettings.computer.jobs', { count: view.jobs })}</p> : null}
          </>
        }
        confirmLabel={t('assistantSettings.computer.rebuild')}
        onClose={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          void act('rebuild', () => api('POST', `${path}/rebuild`));
        }}
      />
    </Page>
  );
});
