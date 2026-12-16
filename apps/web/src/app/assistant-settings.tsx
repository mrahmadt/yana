import {
  type AssistantDetail,
  type AssistantDraft,
  type AssistantUpdate,
  EFFORT_LEVELS,
  type EffortLevel,
  type ModelChoices,
  type ModelRef,
  type Personality,
  type ReadAloudView,
  type Voice,
  type VoiceList,
} from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useState } from 'react';
import { useNavigate, useOutletContext, useParams } from 'react-router';
import { api, errorText } from '../api';
import { asChoice, asVoice, findDeviceVoice, speakOnDevice, useDeviceVoices } from '../chat/device-voice';
import { AssistantMark, Kite, KitePicker, kiteName } from '../components/kite';
import { Loading } from '../components/loading';
import { ConfirmDialog, Dialog } from '../components/overlay';
import { PhotoPicker } from '../components/photo-picker';
import { Button, Field, Notice } from '../components/ui';
import { VoicePicker } from '../components/voice-picker';
import { ModelFields } from '../setup/step-ai';
import { PERSONALITY, PersonalityDialog, WritingHelp } from '../setup/step-assistant';
import { useAssistantDetail } from './settings-nav';
import { LEVEL_TEXT, SettingsPage, useSaved } from './settings-pages';
import type { ShellContext } from './shell';

type PageProps = { assistant: AssistantDetail };

// Loads the assistant whose settings are open and gives each one its own form.
function withAssistant(Page: (props: PageProps) => ReactNode) {
  return function AssistantSettingsRoute() {
    const { assistantId } = useParams();
    const assistant = useAssistantDetail(assistantId);
    if (assistant.isPending) return <Loading label="Loading settings…" page />;
    if (!assistant.data) return <Notice tone="error">{assistant.error?.message ?? 'Not found'}</Notice>;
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
  return (
    <div className="save-bar">
      <Button type="submit" variant="primary" busy={busy} disabled={!dirty || disabled}>
        Save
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
  const [picker, setPicker] = useState<'personality' | 'kite' | 'voice' | null>(null);
  const voices = useVoiceChoices(me.readAloud, picker === 'voice');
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
    <Page assistant={assistant} title="Profile">
      <form className="stack-24" onSubmit={submit} noValidate>
        <PhotoPicker
          photo={draft.photo}
          onChange={(photo) => setDraft({ ...draft, photo })}
          title={`Photo of ${assistant.name}`}
          mark={<AssistantMark assistant={{ ...assistant, ...draft }} size="large" />}
        />
        <Field label="Name">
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
              <span className="label">Personality</span>
              <span className="supporting" id="personality-summary">
                {draft.personality ? PERSONALITY[draft.personality].about : 'None'}
              </span>
            </div>
            <Button aria-describedby="personality-summary" onClick={() => setPicker('personality')}>
              Change personality
            </Button>
          </div>
          <div className="identity-row">
            <div className="row">
              <Kite kite={draft.kite} size="small" />
              <div className="stack-8">
                <span className="label">Kite</span>
                <span className="supporting" id="kite-summary">
                  {kiteName(draft.kite)}
                  {draft.photo ? ' · shown when there is no photo' : ''}
                </span>
              </div>
            </div>
            <Button aria-describedby="kite-summary" onClick={() => setPicker('kite')}>
              Change kite
            </Button>
          </div>
          {me.readAloud.mode !== 'off' && (
            <div className="identity-row">
              <div className="stack-8">
                <span className="label">Voice</span>
                <span className="supporting" id="voice-summary">
                  {voice?.name ?? `Default — ${defaultVoice?.name ?? 'Standard voice'}`}
                </span>
              </div>
              <Button aria-describedby="voice-summary" onClick={() => setPicker('voice')}>
                Change voice
              </Button>
            </div>
          )}
        </div>
        {error && <Notice tone="error">{error}</Notice>}
        {notice}
        <SaveBar busy={busy} dirty={Object.keys(changes).length > 0} disabled={!draft.name.trim()} />
      </form>

      <section className="stack-8">
        <h2>Main assistant</h2>
        {assistant.isMain ? (
          <p className="supporting">
            {assistant.name} is the main assistant of {space?.name ?? 'this space'}. It hands work to the other
            assistants there.
          </p>
        ) : (
          <>
            <p className="supporting">
              The main assistant of {space?.name ?? 'this space'} hands work to the other assistants there.
            </p>
            <div>
              <Button onClick={() => act('POST', `/api/assistants/${assistant.id}/main`)}>Make main assistant</Button>
            </div>
          </>
        )}
      </section>
      {actionError && <Notice tone="error">{actionError}</Notice>}
      {!assistant.isMain && (
        <section className="delete-row">
          <div className="delete-row-text">
            <h2>Delete this assistant</h2>
            <p className="supporting">Its chat, memory, instructions and About are deleted.</p>
          </div>
          <Button variant="danger-outline" aria-label={`Delete ${assistant.name}`} onClick={() => setDeleting(true)}>
            Delete
          </Button>
        </section>
      )}

      <VoicePicker
        open={picker === 'voice'}
        title={`Voice of ${assistant.name}`}
        voices={voices.list}
        value={voice?.id ?? null}
        defaultLabel={`Default — ${defaultVoice?.name ?? 'Standard voice'}`}
        loading={voices.loading}
        error={voices.error}
        onHear={voices.hear}
        onClose={() => setPicker(null)}
        onPick={(picked) => {
          setDraft({
            ...draft,
            voice: picked && voices.provider ? { provider: voices.provider, id: picked.id, name: picked.name } : null,
          });
          setPicker(null);
        }}
      />
      <PersonalityDialog
        open={picker === 'personality'}
        value={draft.personality}
        onClose={() => setPicker(null)}
        onPick={(personality: Personality | null) => {
          setDraft({ ...draft, personality });
          setPicker(null);
        }}
      />
      <Dialog open={picker === 'kite'} title="Choose a kite" onClose={() => setPicker(null)}>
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
        title={`Delete ${assistant.name}?`}
        body={<p>Its chat, memory, instructions and About are deleted. This cannot be undone.</p>}
        confirmLabel="Delete assistant"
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
function useVoiceChoices(readAloud: ReadAloudView, open: boolean) {
  const device = readAloud.mode === 'device';
  const deviceVoices = useDeviceVoices(device);
  const server = useQuery({
    enabled: open && readAloud.mode === 'server',
    queryKey: ['voices'],
    queryFn: () => api<VoiceList>('GET', '/api/voices'),
  });
  const hear = async (voice: Voice | null) => {
    if (device) {
      const found = findDeviceVoice(deviceVoices, voice && asChoice(voice), readAloud.voice);
      await new Promise<void>((resolve, reject) =>
        speakOnDevice(VOICE_SAMPLE, found, (ok) =>
          ok ? resolve() : reject(new Error('This device could not read it.')),
        ),
      );
      return;
    }
    const choice =
      voice && readAloud.provider ? { provider: readAloud.provider, id: voice.id, name: voice.name } : null;
    let sample: { mimeType: string; data: string };
    try {
      sample = await api<{ mimeType: string; data: string }>('POST', '/api/voices/sample', { voice: choice });
    } catch (cause) {
      throw new Error(errorText(cause));
    }
    await new Promise<void>((resolve, reject) => {
      const audio = new Audio(`data:${sample.mimeType};base64,${sample.data}`);
      audio.onended = () => resolve();
      audio.onerror = () => reject(new Error('The sample could not be played.'));
      audio.play().catch(reject);
    });
  };
  return {
    provider: device ? 'device' : readAloud.provider,
    list: device ? deviceVoices.map(asVoice) : (server.data?.voices ?? []),
    loading: !device && server.isFetching,
    error: server.error ? errorText(server.error) : null,
    hear,
  };
}

const VOICE_SAMPLE = 'Hello! This is how I sound when I read a reply aloud.';

function useModelChoices() {
  return useQuery({ queryKey: ['models'], queryFn: () => api<ModelChoices>('GET', '/api/models') });
}

// Instructions and About, each with the AI's help.
export const AssistantInstructionsPage = withAssistant(function Instructions({ assistant }) {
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
      setAboutError(errorText(cause) || 'Couldn’t write the About just now. Try again.');
    } finally {
      setAboutBusy(false);
    }
  };

  return (
    <Page assistant={assistant} title="Instructions">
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
            label={`What ${assistant.name} should do and how`}
            hint={`${assistant.name} reads these in every reply.`}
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
          <Field label={`What ${assistant.name} can do`} hint="Your other assistants read this to choose who helps.">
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
                Rewrite from instructions
              </Button>
            </div>
          )}
          {aboutError && <Notice tone="error">{aboutError}</Notice>}
        </div>
        {!aiReady && choices.isSuccess && (
          <Notice>
            <p>Writing help needs an AI connection and a default model.</p>
          </Notice>
        )}
        {error && <Notice tone="error">{error}</Notice>}
        {notice}
        <SaveBar busy={busy} dirty={Object.keys(changes).length > 0} />
      </form>
    </Page>
  );
});

// The models that write its replies and do its background work, and how much work it may do.
export const AssistantModelPage = withAssistant(function ModelPage({ assistant }) {
  const choices = useModelChoices();
  const before = {
    model: assistant.model,
    backgroundModel: assistant.backgroundModel,
    effortLevel: assistant.effortLevel,
  };
  const [draft, setDraft] = useState(before);
  const { save, busy, error, notice } = useSave(assistant);
  const changes = changed(before, draft);

  if (choices.isPending) return <Loading label="Loading models…" page />;
  if (!choices.data) return <Notice tone="error">{choices.error?.message ?? 'Couldn’t load the models.'}</Notice>;
  const { connections, defaults } = choices.data;
  const nameOf = (ref: ModelRef | null) =>
    connections.find((item) => item.id === ref?.connectionId)?.models.find((model) => model.id === ref?.model)?.name ??
    null;
  const defaultModel = nameOf(defaults.model);
  const defaultBackground = nameOf(defaults.backgroundModel) ?? defaultModel;
  const highest = EFFORT_LEVELS.indexOf(defaults.highestLevel);
  const level = draft.effortLevel ?? defaults.effortLevel;

  return (
    <Page assistant={assistant} title="Model and effort">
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
            <p>No AI connection is set up yet. The admin adds one in This server › AI and voice.</p>
          </Notice>
        )}
        <section className="stack">
          <h2>Assistant model</h2>
          <ModelFields
            label="Model"
            hint={`Writes ${assistant.name}'s replies in the chat.`}
            empty={defaultModel ? `Default — ${defaultModel}` : 'Default'}
            emptyEffort="Follows the default model."
            connections={connections}
            value={draft.model}
            onChange={(model) => setDraft({ ...draft, model })}
          />
        </section>
        <section className="stack">
          <h2>Background model</h2>
          <ModelFields
            label="Model"
            hint="For work in the background, such as routines and summaries."
            empty={defaultBackground ? `Default — ${defaultBackground}` : 'Default'}
            emptyEffort="Follows the default model."
            connections={connections}
            value={draft.backgroundModel}
            onChange={(backgroundModel) => setDraft({ ...draft, backgroundModel })}
          />
        </section>
        <section className="stack">
          <h2>Effort</h2>
          <Field label="Effort level" hint={LEVEL_TEXT[level].text}>
            {(props) => (
              <select
                {...props}
                className="select"
                value={draft.effortLevel ?? ''}
                onChange={(event) =>
                  setDraft({ ...draft, effortLevel: (event.target.value || null) as EffortLevel | null })
                }
              >
                <option value="">Default — {LEVEL_TEXT[defaults.effortLevel].name}</option>
                {EFFORT_LEVELS.map((item, index) => (
                  <option key={item} value={item} disabled={index > highest}>
                    {LEVEL_TEXT[item].name}
                    {index > highest ? ' (above this server’s highest level)' : ''}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </section>
        {error && <Notice tone="error">{error}</Notice>}
        {notice}
        <SaveBar busy={busy} dirty={Object.keys(changes).length > 0} />
      </form>
    </Page>
  );
});
