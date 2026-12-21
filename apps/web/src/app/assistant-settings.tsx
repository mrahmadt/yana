import {
  type AssistantDetail,
  type AssistantDraft,
  type AssistantUpdate,
  CHAT_SEARCH_MODES,
  type ComputerSize,
  type ComputerView,
  EFFORT_LEVELS,
  type ModelChoices,
  type ModelRef,
  type Personality,
  type ReadAloudView,
  type VoiceList,
} from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, Search, Waypoints } from 'lucide-react';
import { type FormEvent, type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useOutletContext, useParams } from 'react-router';
import { api, errorText } from '../api';
import { asChoice, asVoice, findDeviceVoice, speakSample, useDeviceVoices } from '../chat/device-voice';
import { AssistantMark, Kite, KitePicker, kiteName } from '../components/kite';
import { Loading } from '../components/loading';
import { ConfirmDialog, Dialog } from '../components/overlay';
import { PhotoPicker } from '../components/photo-picker';
import { Button, Field, Notice, SegmentedChoice, Switch } from '../components/ui';
import { type HearVoice, playSound, VoiceSelect } from '../components/voice-select';
import { ModelFields } from '../setup/step-ai';
import { PERSONALITY, PersonalityDialog, WritingHelp } from '../setup/step-assistant';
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
    if (!assistant.data) return <Notice tone="error">{assistant.error?.message ?? t('common.notFound')}</Notice>;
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
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  return { save, busy, error, notice: saved.notice };
}

// The fields of `next` that differ from `before`.
function changed<T extends object>(before: T, next: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(next).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(before[key as keyof T])),
  ) as Partial<T>;
}

function SaveBar({ busy, dirty, disabled }: { busy: boolean; dirty: boolean; disabled?: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="save-bar">
      <Button type="submit" variant="primary" busy={busy} disabled={!dirty || disabled}>
        {t('common.save')}
      </Button>
    </div>
  );
}

function Page({ assistant, title, children }: { assistant: AssistantDetail; title: string; children: ReactNode }) {
  return (
    <SettingsPage group="assistant" groupName={assistant.name} title={title}>
      {children}
    </SettingsPage>
  );
}

// Profile: photo, name, personality and kite; whether it is the main assistant; deleting it.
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
  };
  const [draft, setDraft] = useState(before);
  const [picker, setPicker] = useState<'personality' | 'kite' | null>(null);
  const voices = useVoiceChoices(me.readAloud);
  // A voice of another connection than the one that reads now is not used: Default is.
  const voice = draft.voice?.provider === voices.provider ? draft.voice : null;
  const defaultVoice = me.readAloud.voice?.provider === voices.provider ? me.readAloud.voice : null;
  const [deleting, setDeleting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const { save, busy, error, notice } = useSave(assistant);
  const changes = changed(before, draft);
  const space = me.spaces.find((item) => item.id === assistant.spaceId);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void save({ ...changes, ...(changes.name !== undefined && { name: changes.name.trim() }) });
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
        <PhotoPicker
          photo={draft.photo}
          onChange={(photo) => setDraft({ ...draft, photo })}
          title={t('assistantSettings.profile.photoOf', { name: assistant.name })}
          mark={<AssistantMark assistant={{ ...assistant, ...draft }} size="large" />}
        />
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
        <div className="identity-rows">
          <div className="identity-row">
            <div className="stack-8">
              <span className="label">{t('assistantSettings.profile.personality')}</span>
              <span className="supporting" id="personality-summary">
                {draft.personality ? PERSONALITY[draft.personality].about() : t('assistantSettings.profile.none')}
              </span>
            </div>
            <Button aria-describedby="personality-summary" onClick={() => setPicker('personality')}>
              {t('assistantSettings.profile.changePersonality')}
            </Button>
          </div>
          <div className="identity-row">
            <div className="row">
              <Kite kite={draft.kite} size="small" />
              <div className="stack-8">
                <span className="label">{t('assistantSettings.profile.kite')}</span>
                <span className="supporting" id="kite-summary">
                  {draft.photo
                    ? t('assistantSettings.profile.kiteWithPhoto', { kite: kiteName(draft.kite) })
                    : kiteName(draft.kite)}
                </span>
              </div>
            </div>
            <Button aria-describedby="kite-summary" onClick={() => setPicker('kite')}>
              {t('assistantSettings.profile.changeKite')}
            </Button>
          </div>
        </div>
        {me.readAloud.mode !== 'off' && (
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
        {error && <Notice tone="error">{error}</Notice>}
        {notice}
        <SaveBar busy={busy} dirty={Object.keys(changes).length > 0} disabled={!draft.name.trim()} />
      </form>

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

      <PersonalityDialog
        open={picker === 'personality'}
        value={draft.personality}
        onClose={() => setPicker(null)}
        onPick={(personality: Personality | null) => {
          setDraft({ ...draft, personality });
          setPicker(null);
        }}
      />
      <Dialog
        open={picker === 'kite'}
        title={t('assistantSettings.profile.chooseKite')}
        onClose={() => setPicker(null)}
      >
        <KitePicker
          value={draft.kite}
          onPick={(kite) => {
            // No choice keeps the kite it has.
            setDraft({ ...draft, kite: kite ?? assistant.kite });
            setPicker(null);
          }}
        />
      </Dialog>
      <ConfirmDialog
        open={deleting}
        title={t('assistantSettings.profile.confirmTitle', { name: assistant.name })}
        body={<p>{t('assistantSettings.profile.confirmBody')}</p>}
        confirmLabel={t('assistantSettings.profile.confirmDelete')}
        onClose={() => setDeleting(false)}
        onConfirm={() => {
          setDeleting(false);
          void act('DELETE', `/api/assistants/${assistant.id}`, () => navigate(`/s/${assistant.spaceId}`));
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
export const AssistantInstructionsPage = withAssistant(function Instructions({ assistant }) {
  const { t } = useTranslation();
  const choices = useModelChoices();
  const before = { instructions: assistant.instructions, about: assistant.about };
  const [draft, setDraft] = useState(before);
  const [aboutBusy, setAboutBusy] = useState(false);
  const [aboutError, setAboutError] = useState<string | null>(null);
  const { save, busy, error, notice } = useSave(assistant);
  const changes = changed(before, draft);
  const aiReady = Boolean(assistant.model ?? choices.data?.defaults.model);

  const rewriteAbout = async () => {
    setAboutBusy(true);
    setAboutError(null);
    try {
      const written = await api<AssistantDraft>('POST', '/api/assistants/draft', {
        mode: 'about',
        goal: draft.instructions.trim(),
        name: assistant.name,
        personality: assistant.personality,
      });
      setDraft((current) => ({ ...current, about: written.about }));
    } catch (cause) {
      setAboutError(errorText(cause) || t('assistantSettings.instructions.aboutFailed'));
    } finally {
      setAboutBusy(false);
    }
  };

  return (
    <Page assistant={assistant} title={t('settings.pages.assistant.instructions')}>
      <form
        className="stack-24"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save({
            ...(changes.instructions !== undefined && { instructions: draft.instructions.trim() }),
            ...(changes.about !== undefined && { about: draft.about.trim() }),
          });
        }}
      >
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
                onChange={(event) => setDraft({ ...draft, instructions: event.target.value })}
              />
            )}
          </Field>
          {aiReady && draft.instructions.trim() && (
            <WritingHelp
              improving
              text={draft.instructions}
              name={assistant.name}
              personality={assistant.personality}
              onText={(instructions) => setDraft((current) => ({ ...current, instructions }))}
              // The About changes only with its own button.
              onAbout={() => {}}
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
                onChange={(event) => setDraft({ ...draft, about: event.target.value })}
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
        {error && <Notice tone="error">{error}</Notice>}
        {notice}
        <SaveBar busy={busy} dirty={Object.keys(changes).length > 0} />
      </form>
    </Page>
  );
});

const CHAT_SEARCH_ICONS = { off: Ban, keyword: Search, semantic: Waypoints } as const;

// The models that write its replies and do its background work, and how much work it may do.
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
  const { save, busy, error, notice } = useSave(assistant);
  const changes = changed(before, draft);

  if (choices.isPending) return <Loading label={t('assistantSettings.model.loading')} page />;
  if (!choices.data)
    return <Notice tone="error">{choices.error?.message ?? t('assistantSettings.model.failed')}</Notice>;
  const { connections, defaults } = choices.data;
  const nameOf = (ref: ModelRef | null) =>
    connections.find((item) => item.id === ref?.connectionId)?.models.find((model) => model.id === ref?.model)?.name ??
    null;
  const defaultModel = nameOf(defaults.model);
  const defaultBackground = nameOf(defaults.backgroundModel) ?? defaultModel;
  const highest = EFFORT_LEVELS.indexOf(defaults.highestLevel);
  const level = draft.effortLevel ?? defaults.effortLevel;

  return (
    <Page assistant={assistant} title={t('settings.pages.assistant.model')}>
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
        <div className="stack-24 model-settings">
          <section className="card stack">
            <h2>{t('assistantSettings.model.assistantTitle')}</h2>
            <ModelFields
              pair
              label={t('assistantSettings.model.label')}
              hint={t('assistantSettings.model.assistantHint', { name: assistant.name })}
              empty={
                defaultModel
                  ? t('assistantSettings.model.defaultNamed', { name: defaultModel })
                  : t('assistantSettings.model.default')
              }
              emptyEffort={t('assistantSettings.model.followsDefault')}
              connections={connections}
              value={draft.model}
              onChange={(model) => setDraft({ ...draft, model })}
            />
          </section>
          <section className="card stack">
            <h2>{t('assistantSettings.model.backgroundTitle')}</h2>
            <ModelFields
              pair
              label={t('assistantSettings.model.label')}
              hint={t('assistantSettings.model.backgroundHint')}
              empty={
                defaultBackground
                  ? t('assistantSettings.model.defaultNamed', { name: defaultBackground })
                  : t('assistantSettings.model.default')
              }
              emptyEffort={t('assistantSettings.model.followsDefault')}
              connections={connections}
              value={draft.backgroundModel}
              onChange={(backgroundModel) => setDraft({ ...draft, backgroundModel })}
            />
          </section>
          <section className="card stack">
            <h2>{t('assistantSettings.model.effortTitle')}</h2>
            <SegmentedChoice
              label={t('assistantSettings.model.effortLevel')}
              hint={
                highest < EFFORT_LEVELS.length - 1 ? (
                  <>
                    {levelText(level)}{' '}
                    {t('assistantSettings.model.highest', { level: levelName(defaults.highestLevel) })}
                  </>
                ) : (
                  levelText(level)
                )
              }
              options={[
                {
                  value: '',
                  label: t('assistantSettings.model.defaultNamed', { name: levelName(defaults.effortLevel) }),
                },
                ...EFFORT_LEVELS.map((item, index) => ({
                  value: item,
                  label: levelName(item),
                  disabled: index > highest,
                })),
              ]}
              value={draft.effortLevel ?? ''}
              onChange={(value) => setDraft({ ...draft, effortLevel: value || null })}
            />
          </section>
          <section className="card stack">
            <h2 id="chat-search-title">{t('assistantSettings.chatSearch.title')}</h2>
            <fieldset
              className="choice-cards chat-search-cards"
              aria-labelledby="chat-search-title"
              aria-describedby={choices.data.semanticChatSearch ? undefined : 'chat-search-unavailable'}
            >
              {CHAT_SEARCH_MODES.map((mode) => {
                const disabled = mode === 'semantic' && !choices.data.semanticChatSearch;
                const Icon = CHAT_SEARCH_ICONS[mode];
                return (
                  <label key={mode} className={disabled ? 'choice-card disabled' : 'choice-card'}>
                    <input
                      type="radio"
                      name="chat-search"
                      checked={draft.chatSearch === mode}
                      disabled={disabled}
                      onChange={() => setDraft({ ...draft, chatSearch: mode })}
                    />
                    <span className="choice-card-text">
                      <Icon size={20} aria-hidden="true" />
                      <span className="choice-card-title">{t(`assistantSettings.chatSearch.${mode}.title`)}</span>
                      {!disabled && (
                        <span className="supporting">{t(`assistantSettings.chatSearch.${mode}.text`)}</span>
                      )}
                    </span>
                  </label>
                );
              })}
            </fieldset>
            {!choices.data.semanticChatSearch && (
              <p className="supporting" id="chat-search-unavailable">
                {draft.chatSearch === 'semantic'
                  ? t('assistantSettings.chatSearch.fallback')
                  : t('assistantSettings.chatSearch.unavailable')}
              </p>
            )}
          </section>
        </div>
        {error && <Notice tone="error">{error}</Notice>}
        {notice}
        <SaveBar busy={busy} dirty={Object.keys(changes).length > 0} />
      </form>
    </Page>
  );
});

// Turns the assistant's descriptions of new files on or off; the server answers with nothing to show but the change.
export const saveDescribeFiles = (assistantId: string, describeFiles: boolean, request: typeof api = api) =>
  request('PATCH', `/api/assistants/${assistantId}`, { describeFiles });

// Files: whether the assistant writes a short description of each new file. It applies at once.
export function DescribeFiles({ assistant }: { assistant: AssistantDetail }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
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
      {error && <Notice tone="error">{error}</Notice>}
    </section>
  );
}

const STATE_TONE = { ready: 'passed', starting: 'muted', asleep: 'muted', none: 'muted', problem: 'failed' } as const;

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
    if (queryClient.getQueryData<ComputerView>(['computer', assistant.id])?.problem !== failure) setError(failure);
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
                    problem: (view.problem ?? '').replace(/\.$/, ''),
                    name: assistant.name,
                  })
                : !assistant.computer && state !== 'ready'
                  ? t('assistantSettings.computer.stateText.disabled')
                  : state === 'ready' && assistant.alwaysOn
                    ? t('assistantSettings.computer.stateText.alwaysOn')
                    : t(`assistantSettings.computer.stateText.${state}`, { name: assistant.name })}
            </p>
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
        body={<p>{t('assistantSettings.computer.rebuildConfirm')}</p>}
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
