import {
  type AboutYouHelpStep,
  type AiDefaultsView,
  COMPUTER_SIZES,
  type ComputerSettings,
  type ComputerSettingsView,
  type ComputerSize,
  EFFORT_FIELDS,
  EFFORT_LEVELS,
  type EffortField,
  type EffortLevel,
  type EffortSettings,
  type Me,
  type Person,
  type ServerDetails,
  type SpaceView,
  YANA_EFFORT,
} from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, House, Image as ImageIcon, Pencil, Server, Trash2, UserRound } from 'lucide-react';
import { type ChangeEvent, type FormEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate, useOutletContext, useParams } from 'react-router';
import { api, errorText } from '../api';
import { authClient, authErrorText } from '../auth';
import { ConfirmDialog, Dialog, Disclosure, RowMenu } from '../components/overlay';
import { Button, Field, Loading, Notice } from '../components/ui';
import { AiStep } from '../setup/step-ai';
import { TwoStepStep } from '../setup/step-basics';
import { MemoryStep } from '../setup/step-memory';
import { RemoteStep } from '../setup/step-remote';
import { SearchStep } from '../setup/step-search';
import { GROUP_CAPTION, type SettingsGroup } from './settings-nav';
import type { ShellContext } from './shell';
import { PersonMark, SpaceMark } from './sidebar';

function timeZones(): string[] {
  try {
    return Intl.supportedValuesOf('timeZone');
  } catch {
    return ['UTC'];
  }
}

// A settings page: which group it belongs to and whom it affects, then its title and content.
export function SettingsPage({
  group,
  groupName,
  title,
  intro,
  action,
  children,
}: {
  group: SettingsGroup;
  groupName: string;
  title: string;
  intro?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  const Icon = group === 'server' ? Server : group === 'space' ? House : UserRound;
  return (
    <div className="page stack-24">
      <span className="scope">
        <Icon size={14} aria-hidden="true" />
        {groupName} · {GROUP_CAPTION[group]}
      </span>
      <div className="row spread">
        <h1>{title}</h1>
        {action}
      </div>
      {intro && <p className="supporting">{intro}</p>}
      {children}
    </div>
  );
}

function useSaved() {
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(false), 3000);
    return () => clearTimeout(timer);
  }, [saved]);
  return {
    notice: saved ? <Notice tone="success">Saved.</Notice> : null,
    show: () => setSaved(true),
  };
}

function TimeZoneSelect({
  value,
  onChange,
  inherit,
  ...props
}: {
  value: string | null;
  onChange: (value: string | null) => void;
  inherit: string;
  id?: string;
}) {
  const zones = useMemo(timeZones, []);
  return (
    <select
      {...props}
      className="select"
      value={value ?? ''}
      onChange={(event) => onChange(event.target.value || null)}
    >
      <option value="">{inherit}</option>
      {zones.map((zone) => (
        <option key={zone} value={zone}>
          {zone.replaceAll('_', ' ')}
        </option>
      ))}
    </select>
  );
}

// Space

function useSpace(): { me: Me; space: SpaceView | undefined } {
  const { me } = useOutletContext<ShellContext>();
  const { spaceId } = useParams();
  return { me, space: me.spaces.find((item) => item.id === spaceId) };
}

// A photo is cut to a square and made 256 pixels wide, so that it stays small.
async function squarePhoto(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  canvas
    .getContext('2d')
    ?.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 256, 256);
  return canvas.toDataURL('image/jpeg', 0.85);
}

// Each space gets its own form.
export function SpaceDetailsRoute() {
  const { spaceId } = useParams();
  return <SpaceDetailsPage key={spaceId} />;
}

function SpaceDetailsPage() {
  const { me, space } = useSpace();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState(space?.name ?? '');
  const [photo, setPhoto] = useState<string | null>(space?.photo ?? null);
  const [timeZone, setTimeZone] = useState<string | null>(space?.timeZone ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const saved = useSaved();
  const [photoSheet, setPhotoSheet] = useState(false);
  const choosePhoto = useRef<HTMLInputElement>(null);
  const takePhoto = useRef<HTMLInputElement>(null);
  // Only a touch screen has a camera to open from the page.
  const canTakePhoto = useMemo(() => window.matchMedia('(pointer: coarse)').matches, []);
  const photoInput = {
    type: 'file',
    accept: 'image/png,image/jpeg,image/webp',
    className: 'visually-hidden',
    tabIndex: -1,
    'aria-hidden': true,
    onChange: async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (file) setPhoto(await squarePhoto(file).catch(() => photo));
    },
  } as const;
  if (!space) return <Navigate to="/" replace />;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('PATCH', `/api/spaces/${space.id}`, { name: name.trim(), photo, timeZone });
      await queryClient.invalidateQueries({ queryKey: ['me'] });
      saved.show();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setDeleting(false);
    try {
      await api('DELETE', `/api/spaces/${space.id}`);
      await queryClient.invalidateQueries({ queryKey: ['me'] });
      navigate('/', { replace: true });
    } catch (cause) {
      setError(errorText(cause));
    }
  };

  const personZone = me.user.timeZone ?? me.serverTimeZone;
  return (
    <SettingsPage group="space" groupName={space.name} title="Space details">
      <form className="stack-24" onSubmit={save} noValidate>
        <div className="space-photo">
          <button
            type="button"
            className="space-photo-mark"
            aria-label="Edit photo"
            title="Edit photo"
            onClick={() => setPhotoSheet(true)}
          >
            <SpaceMark space={{ ...space, name, photo }} large />
            <span className="space-photo-badge" aria-hidden="true">
              <Pencil size={16} />
            </span>
          </button>
          <input ref={choosePhoto} {...photoInput} />
          <input ref={takePhoto} capture="environment" {...photoInput} />
        </div>
        <Field label="Name" hint="Just for you, to know what the space is about.">
          {(props) => (
            <input
              {...props}
              className="input"
              maxLength={60}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </Field>
        <Field label="Time zone" hint="Routines and times of this space's assistants use it.">
          {(props) => (
            <TimeZoneSelect
              {...props}
              value={timeZone}
              onChange={setTimeZone}
              inherit={`Your time zone (${personZone})`}
            />
          )}
        </Field>
        {error && <Notice tone="error">{error}</Notice>}
        {saved.notice}
        <div className="save-bar">
          <Button type="submit" variant="primary" busy={busy} disabled={!name.trim()}>
            Save
          </Button>
        </div>
      </form>
      {me.spaces.length > 1 && (
        <section className="delete-row">
          <div className="delete-row-text">
            <h2>Delete this space</h2>
            <p className="supporting">Its assistants, their instructions and its vault are deleted.</p>
          </div>
          <Button variant="danger-outline" aria-label="Delete this space" onClick={() => setDeleting(true)}>
            Delete
          </Button>
        </section>
      )}
      <Dialog open={photoSheet} title="Space photo" className="sheet" onClose={() => setPhotoSheet(false)}>
        <div className="sheet-items">
          {[
            { label: 'Choose a photo', Icon: ImageIcon, input: choosePhoto, show: true },
            { label: 'Take a photo', Icon: Camera, input: takePhoto, show: canTakePhoto },
          ]
            .filter((item) => item.show)
            .map(({ label, Icon, input }) => (
              <button
                key={label}
                type="button"
                className="menu-item"
                onClick={() => {
                  setPhotoSheet(false);
                  input.current?.click();
                }}
              >
                <Icon size={20} aria-hidden="true" />
                {label}
              </button>
            ))}
          {photo && (
            <>
              <hr className="menu-separator" />
              <button
                type="button"
                className="menu-item danger"
                onClick={() => {
                  setPhotoSheet(false);
                  setPhoto(null);
                }}
              >
                <Trash2 size={20} aria-hidden="true" />
                Remove photo
              </button>
            </>
          )}
        </div>
      </Dialog>
      <ConfirmDialog
        open={deleting}
        title={`Delete ${space.name}?`}
        body={<p>Its assistants, their chats and instructions, and its vault are deleted. This cannot be undone.</p>}
        confirmLabel="Delete space"
        onClose={() => setDeleting(false)}
        onConfirm={remove}
      />
    </SettingsPage>
  );
}

// Account

export function ProfilePage() {
  const { me } = useOutletContext<ShellContext>();
  const queryClient = useQueryClient();
  const [name, setName] = useState(me.user.name);
  const [timeZone, setTimeZone] = useState<string | null>(me.user.timeZone);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saved = useSaved();
  const changed = name.trim() !== me.user.name || timeZone !== me.user.timeZone;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('PUT', '/api/me/profile', { name: name.trim(), timeZone });
      await queryClient.invalidateQueries({ queryKey: ['me'] });
      saved.show();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsPage group="account" groupName="Your account" title="Profile">
      <div className="profile-card">
        <span className="person-mark large" aria-hidden="true">
          {(name.trim()[0] ?? '?').toUpperCase()}
        </span>
        <div className="tight">
          <span className="profile-name">{name.trim() || me.user.name}</span>
          <span className="supporting">{me.user.email}</span>
          <span className="supporting">
            {me.user.role === 'admin' ? 'Admin of this server' : 'Member of this server'}
          </span>
        </div>
      </div>
      <form className="stack-24" onSubmit={save} noValidate>
        <Field label="Your name" hint="Your assistants call you by it.">
          {(props) => (
            <input
              {...props}
              className="input"
              maxLength={80}
              autoComplete="name"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </Field>
        <Field
          label="Email address"
          hint={
            me.user.role === 'admin'
              ? 'You sign in with it. Change it in People.'
              : 'You sign in with it. Ask the admin to change it.'
          }
        >
          {(props) => <input {...props} className="input" value={me.user.email} readOnly />}
        </Field>
        <Field label="Time zone" hint="Used for times and routines, unless a space chooses another.">
          {(props) => (
            <TimeZoneSelect
              {...props}
              value={timeZone}
              onChange={setTimeZone}
              inherit={`The server's time zone (${me.serverTimeZone})`}
            />
          )}
        </Field>
        {error && <Notice tone="error">{error}</Notice>}
        {saved.notice}
        <div>
          <Button type="submit" variant="primary" busy={busy} disabled={!name.trim() || !changed}>
            Save profile
          </Button>
        </div>
      </form>
    </SettingsPage>
  );
}

// The password and two-step sign-in together.
export function SecurityPage() {
  return (
    <SettingsPage group="account" groupName="Your account" title="Sign-in and security">
      <ChangePassword />
      <hr className="nav-rule" />
      <TwoStepSection />
    </SettingsPage>
  );
}

function ChangePassword() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [signOutOthers, setSignOutOthers] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saved = useSaved();
  const mismatch = repeat !== '' && repeat !== next;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (next.length < 8) return setError('Use at least 8 characters for the new password.');
    if (next !== repeat) return setError('The new passwords do not match.');
    setBusy(true);
    setError(null);
    const result = await authClient.changePassword({
      currentPassword: current,
      newPassword: next,
      revokeOtherSessions: signOutOthers,
    });
    setBusy(false);
    if (result.error) return setError(authErrorText(result.error));
    setCurrent('');
    setNext('');
    setRepeat('');
    saved.show();
  };

  return (
    <form className="stack" onSubmit={submit} noValidate aria-labelledby="password-title">
      <h2 id="password-title">Password</h2>
      <Field label="Current password">
        {(props) => (
          <input
            {...props}
            className="input"
            type="password"
            autoComplete="current-password"
            value={current}
            onChange={(event) => setCurrent(event.target.value)}
          />
        )}
      </Field>
      <div className="grid-2">
        <Field label="New password" hint="At least 8 characters.">
          {(props) => (
            <input
              {...props}
              className="input"
              type="password"
              autoComplete="new-password"
              value={next}
              onChange={(event) => setNext(event.target.value)}
            />
          )}
        </Field>
        <Field label="Repeat new password" error={mismatch ? 'The passwords do not match.' : null}>
          {(props) => (
            <input
              {...props}
              className="input"
              type="password"
              autoComplete="new-password"
              value={repeat}
              onChange={(event) => setRepeat(event.target.value)}
            />
          )}
        </Field>
      </div>
      <label className="check">
        <input type="checkbox" checked={signOutOthers} onChange={(event) => setSignOutOthers(event.target.checked)} />
        <span className="tight">
          <span>Sign out of other devices</span>
          <span className="supporting">
            Other browsers and phones signed in to your account will need the new password.
          </span>
        </span>
      </label>
      {error && <Notice tone="error">{error}</Notice>}
      {saved.notice && <Notice tone="success">Password changed.</Notice>}
      <div>
        <Button type="submit" variant="primary" busy={busy} disabled={!current || !next || !repeat}>
          Change password
        </Button>
      </div>
    </form>
  );
}

function TwoStepSection() {
  const { me } = useOutletContext<ShellContext>();
  const queryClient = useQueryClient();
  const [turningOff, setTurningOff] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['me'] });

  const turnOff = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const result = await authClient.twoFactor.disable({ password });
    setBusy(false);
    if (result.error) return setError(authErrorText(result.error));
    setTurningOff(false);
    setPassword('');
    await refresh();
  };

  return (
    <section className="stack" aria-labelledby="two-step-title">
      <div className="row spread">
        <h2 id="two-step-title">Two-step sign-in</h2>
        <span className={`status ${me.user.twoFactorEnabled ? 'passed' : 'muted'}`}>
          {me.user.twoFactorEnabled ? 'On' : 'Off'}
        </span>
      </div>
      {me.user.twoFactorEnabled ? (
        <>
          <p className="supporting">You enter a code from your authenticator app when you sign in.</p>
          {me.mfaRequired ? (
            <p className="supporting">This server requires two-step sign-in, so it cannot be turned off.</p>
          ) : turningOff ? (
            <form className="stack" onSubmit={turnOff} noValidate>
              <Field label="Password" hint="To confirm it's you.">
                {(props) => (
                  <input
                    {...props}
                    className="input"
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                  />
                )}
              </Field>
              {error && <Notice tone="error">{error}</Notice>}
              <div className="row">
                <Button variant="quiet" onClick={() => setTurningOff(false)}>
                  Cancel
                </Button>
                <Button type="submit" variant="danger" busy={busy} disabled={!password}>
                  Turn off two-step sign-in
                </Button>
              </div>
            </form>
          ) : (
            <div>
              <Button variant="danger-outline" onClick={() => setTurningOff(true)}>
                Turn off two-step sign-in
              </Button>
            </div>
          )}
        </>
      ) : (
        <TwoStepStep inSettings onNext={refresh} />
      )}
    </section>
  );
}

type HelpAnswer = { question: string; answer: string } | { question: string; skipped: true };

export function AboutYouPage() {
  return (
    <AboutYouEditor
      path="/api/me/about-you"
      group="account"
      groupName="Your account"
      intro="Every one of your assistants, in every space, reads these notes when it talks to you, so you don't have to repeat yourself. Only you can see them, and only you can change them."
      placeholder="For example: I work as a product manager and have two kids. I write in Arabic and English."
    />
  );
}

export function SpaceAboutYouPage() {
  const { space } = useSpace();
  if (!space) return <Navigate to="/" replace />;
  return (
    <AboutYouEditor
      key={space.id}
      path={`/api/spaces/${space.id}/about-you`}
      spaceId={space.id}
      group="space"
      groupName={space.name}
      intro={`The assistants of ${space.name} read these notes after your general About you. Write here what only matters in ${space.name}, such as your job and team for a Work space.`}
      placeholder="For example: I lead the product team of six people. Our weekly planning is on Sunday."
    />
  );
}

function AboutYouEditor({
  path,
  spaceId,
  group,
  groupName,
  intro,
  placeholder,
}: {
  path: string;
  spaceId?: string;
  group: SettingsGroup;
  groupName: string;
  intro: string;
  placeholder: string;
}) {
  const about = useQuery({ queryKey: ['about-you', path], queryFn: () => api<{ aboutYou: string }>('GET', path) });
  const defaults = useQuery({
    queryKey: ['ai', 'defaults'],
    queryFn: () => api<AiDefaultsView>('GET', '/api/ai/defaults'),
  });
  const [text, setText] = useState<string | null>(null);
  const [undo, setUndo] = useState<string | null>(null);
  const [helping, setHelping] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saved = useSaved();
  const savedText = about.data?.aboutYou ?? '';
  const value = text ?? savedText;
  const dirty = value !== savedText;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('PUT', path, { aboutYou: value });
      await about.refetch();
      setText(null);
      setUndo(null);
      saved.show();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsPage group={group} groupName={groupName} title="About you" intro={intro}>
      {about.isPending ? (
        <Loading />
      ) : (
        <form className="stack" onSubmit={save} noValidate>
          {defaults.data?.defaults && !helping && (
            <div>
              <Button variant="tonal" onClick={() => setHelping(true)}>
                {value.trim() ? 'Help me improve this' : 'Help me write this'}
              </Button>
            </div>
          )}
          {helping && (
            <AboutYouHelp
              notes={value}
              spaceId={spaceId}
              onCancel={() => setHelping(false)}
              onUse={(draft) => {
                setUndo(value);
                setText(draft);
                setHelping(false);
              }}
            />
          )}
          <Field label="Notes about you" hint={`${[...value].length} of 8000 characters`}>
            {(props) => (
              <textarea
                {...props}
                className="textarea"
                rows={12}
                maxLength={8000}
                readOnly={helping}
                placeholder={placeholder}
                value={value}
                onChange={(event) => {
                  setText(event.target.value);
                  setUndo(null);
                }}
              />
            )}
          </Field>
          {undo !== null && (
            <div className="row">
              <span className="supporting">The draft is in the box. Save to keep it.</span>
              <Button
                variant="quiet"
                onClick={() => {
                  setText(undo);
                  setUndo(null);
                }}
              >
                Undo
              </Button>
            </div>
          )}
          {error && <Notice tone="error">{error}</Notice>}
          {saved.notice}
          <div className="row">
            <Button type="submit" variant="primary" busy={busy} disabled={!dirty || helping}>
              Save
            </Button>
            {dirty && <span className="supporting">Unsaved changes</span>}
          </div>
        </form>
      )}
    </SettingsPage>
  );
}

// Help me write About you: up to ten questions, one at a time, then a draft to review.
function AboutYouHelp({
  notes,
  spaceId,
  onCancel,
  onUse,
}: {
  notes: string;
  spaceId?: string;
  onCancel: () => void;
  onUse: (draft: string) => void;
}) {
  const [started, setStarted] = useState(false);
  const [answers, setAnswers] = useState<HelpAnswer[]>([]);
  const [question, setQuestion] = useState<string | null>(null);
  const [answer, setAnswer] = useState('');
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState<'question' | 'draft' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const step = async (given: HelpAnswer[], finish: boolean) => {
    setBusy(finish ? 'draft' : 'question');
    setError(null);
    try {
      const next = await api<AboutYouHelpStep>('POST', '/api/me/about-you/help', {
        notes,
        answers: given,
        finish,
        spaceId,
      });
      setAnswers(given);
      setAnswer('');
      if (next.kind === 'question') setQuestion(next.question);
      else {
        setQuestion(null);
        setDraft(next.content);
      }
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const withCurrent = (skipped: boolean): HelpAnswer[] =>
    question ? [...answers, skipped ? { question, skipped: true } : { question, answer: answer.trim() }] : answers;

  return (
    <div className="help-card stack">
      {!started ? (
        <>
          <h2>A few questions about you</h2>
          <p>
            I'll ask up to 10 short questions and write a draft of your notes. Skip any question, or finish whenever you
            like.
          </p>
          <p className="supporting">
            Your notes and answers are sent to the AI this server uses. Nothing changes until you save.
          </p>
          <div className="row">
            <Button variant="quiet" onClick={onCancel}>
              Cancel
            </Button>
            <Button
              variant="primary"
              busy={busy !== null}
              onClick={() => {
                setStarted(true);
                void step([], false);
              }}
            >
              Start
            </Button>
          </div>
        </>
      ) : draft !== null ? (
        <>
          <h2>Your draft</h2>
          <div className={notes.trim() ? 'grid-2' : ''}>
            {notes.trim() && (
              <div className="stack-8">
                <span className="label">Before</span>
                <p className="draft-text">{notes}</p>
              </div>
            )}
            <div className="stack-8">
              <span className="label">{notes.trim() ? 'After' : 'New text'}</span>
              <p className="draft-text">{draft}</p>
            </div>
          </div>
          <div className="row">
            <Button variant="quiet" onClick={onCancel}>
              Discard
            </Button>
            <Button variant="primary" onClick={() => onUse(draft)}>
              Use this draft
            </Button>
          </div>
        </>
      ) : (
        <>
          {busy === null && <span className="supporting">Question {answers.length + 1} of up to 10</span>}
          {question && busy === null && (
            <Field label={question}>
              {(props) => (
                <textarea
                  {...props}
                  className="textarea"
                  rows={3}
                  maxLength={2000}
                  value={answer}
                  onChange={(event) => setAnswer(event.target.value)}
                />
              )}
            </Field>
          )}
          {busy !== null && (
            <Loading label={busy === 'draft' ? 'Writing your draft…' : 'Thinking of the next question…'} />
          )}
          {error && <Notice tone="error">{error}</Notice>}
          <div className="row">
            <Button variant="quiet" onClick={onCancel}>
              Stop
            </Button>
            <Button
              disabled={busy !== null || (answers.length === 0 && !answer.trim())}
              onClick={() => step(answer.trim() ? withCurrent(false) : answers, true)}
            >
              Finish now
            </Button>
            <Button
              disabled={busy !== null || !question}
              onClick={() => step(withCurrent(true), answers.length + 1 >= 10)}
            >
              Skip
            </Button>
            <Button
              variant="primary"
              disabled={busy !== null || !answer.trim()}
              onClick={() => step(withCurrent(false), answers.length + 1 >= 10)}
            >
              Next
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

// Server

export function PeoplePage() {
  const { me } = useOutletContext<ShellContext>();
  const queryClient = useQueryClient();
  const people = useQuery({ queryKey: ['people'], queryFn: () => api<Person[]>('GET', '/api/people') });
  const [editing, setEditing] = useState<Person | 'new' | null>(null);
  const [resetting, setResetting] = useState<Person | null>(null);
  const [deleting, setDeleting] = useState<Person | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['people'] });

  return (
    <SettingsPage
      group="server"
      groupName="This server"
      title="People"
      intro="Everyone who can sign in to this server. Each person has their own spaces, assistants and vault. Tell a new person their email address and password; they can change the password after signing in."
      action={
        <Button variant="primary" onClick={() => setEditing('new')}>
          Add a person
        </Button>
      }
    >
      {people.isPending && <Loading />}
      {error && <Notice tone="error">{error}</Notice>}
      <ul className="list">
        {people.data?.map((person) => (
          <li key={person.id}>
            <div className="row grow">
              <PersonMark name={person.name} />
              <div className="stack-8">
                <span className="label">{person.name}</span>
                <span className="supporting">{person.email}</span>
              </div>
            </div>
            <div className="row">
              {person.role === 'admin' && <span className="badge">Admin</span>}
              <span className="badge">{person.twoFactorEnabled ? 'Two-step on' : 'Two-step off'}</span>
              <RowMenu
                label={`More actions for ${person.name}`}
                items={[
                  { label: 'Edit', onSelect: () => setEditing(person) },
                  { label: 'Reset password', onSelect: () => setResetting(person) },
                  ...(person.id === me.user.id
                    ? []
                    : [{ label: 'Delete person', danger: true, onSelect: () => setDeleting(person) }]),
                ]}
              />
            </div>
          </li>
        ))}
      </ul>
      <PersonDialog person={editing} onClose={() => setEditing(null)} onDone={refresh} />
      <ResetPasswordDialog key={resetting?.id ?? 'none'} person={resetting} onClose={() => setResetting(null)} />
      <ConfirmDialog
        open={deleting !== null}
        title={`Delete ${deleting?.name ?? ''}?`}
        body={<p>Their spaces, assistants, vault and everything else of theirs are deleted. This cannot be undone.</p>}
        confirmLabel="Delete person"
        onClose={() => setDeleting(null)}
        onConfirm={async () => {
          const person = deleting;
          setDeleting(null);
          if (!person) return;
          try {
            await api('DELETE', `/api/people/${person.id}`);
            await refresh();
          } catch (cause) {
            setError(errorText(cause));
          }
        }}
      />
    </SettingsPage>
  );
}

function PersonDialog({
  person,
  onClose,
  onDone,
}: {
  person: Person | 'new' | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const adding = person === 'new';
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setName(person && person !== 'new' ? person.name : '');
    setEmail(person && person !== 'new' ? person.email : '');
    setPassword('');
    setError(null);
  }, [person]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (adding) await api('POST', '/api/people', { name: name.trim(), email: email.trim(), password });
      else if (person) await api('PATCH', `/api/people/${person.id}`, { name: name.trim(), email: email.trim() });
      onDone();
      onClose();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={person !== null} title={adding ? 'Add a person' : 'Edit person'} onClose={onClose}>
      <form className="stack" onSubmit={submit} noValidate>
        <Field label="Name">
          {(props) => (
            <input
              {...props}
              className="input"
              maxLength={80}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </Field>
        <Field label="Email address" hint="They sign in with it. No email is sent.">
          {(props) => (
            <input
              {...props}
              className="input"
              type="email"
              autoComplete="off"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          )}
        </Field>
        {adding && (
          <Field label="Password" hint="At least 8 characters. Tell it to them; they can change it later.">
            {(props) => (
              <input
                {...props}
                className="input"
                type="text"
                autoComplete="off"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            )}
          </Field>
        )}
        {error && <Notice tone="error">{error}</Notice>}
        <div className="row spread">
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            busy={busy}
            disabled={!name.trim() || !email.trim() || (adding && password.length < 8)}
          >
            {adding ? 'Add person' : 'Save'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function ResetPasswordDialog({ person, onClose }: { person: Person | null; onClose: () => void }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!person) return;
    setBusy(true);
    setError(null);
    try {
      await api('POST', `/api/people/${person.id}/password`, { password });
      onClose();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={person !== null} title={`Reset ${person?.name ?? ''}'s password`} onClose={onClose}>
      <form className="stack" onSubmit={submit} noValidate>
        <p className="supporting">They are signed out everywhere. Tell them the new password.</p>
        <Field label="New password" hint="At least 8 characters.">
          {(props) => (
            <input
              {...props}
              className="input"
              type="text"
              autoComplete="off"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          )}
        </Field>
        {error && <Notice tone="error">{error}</Notice>}
        <div className="row spread">
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} disabled={password.length < 8}>
            Reset password
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function ServerDetailsPage() {
  const { me } = useOutletContext<ShellContext>();
  const queryClient = useQueryClient();
  const details = useQuery({
    queryKey: ['server-details'],
    queryFn: () => api<ServerDetails>('GET', '/api/settings/server'),
  });
  const [draft, setDraft] = useState<ServerDetails | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saved = useSaved();
  const value = draft ?? details.data;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!value) return;
    setBusy(true);
    setError(null);
    try {
      await api('PUT', '/api/settings/server', { ...value, name: value.name.trim() });
      await queryClient.invalidateQueries({ queryKey: ['me'] });
      await queryClient.invalidateQueries({ queryKey: ['server-details'] });
      saved.show();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsPage group="server" groupName="This server" title="Server details">
      {!value ? (
        <Loading />
      ) : (
        <form className="stack-24" onSubmit={save} noValidate>
          <Field label="Server name" hint="People see this name when they sign in.">
            {(props) => (
              <input
                {...props}
                className="input"
                maxLength={80}
                value={value.name}
                onChange={(event) => setDraft({ ...value, name: event.target.value })}
              />
            )}
          </Field>
          <Field label="Default time zone" hint="For people and spaces that choose none.">
            {(props) => (
              <TimeZoneSelect
                {...props}
                value={value.timeZone}
                onChange={(zone) => setDraft({ ...value, timeZone: zone ?? 'UTC' })}
                inherit="UTC"
              />
            )}
          </Field>
          <div className="stack-8">
            <label className="check">
              <input
                type="checkbox"
                checked={value.mfaRequired}
                onChange={(event) => setDraft({ ...value, mfaRequired: event.target.checked })}
              />
              <span>Require two-step sign-in for everyone</span>
            </label>
            <p className="supporting">
              People without it must set it up the next time they use Yana.
              {!me.user.twoFactorEnabled && ' Turn it on for your own account first, in Two-step sign-in.'}
            </p>
          </div>
          {error && <Notice tone="error">{error}</Notice>}
          {saved.notice}
          <div>
            <Button type="submit" variant="primary" busy={busy} disabled={!value.name.trim()}>
              Save
            </Button>
          </div>
        </form>
      )}
    </SettingsPage>
  );
}

// The onboarding screens, saving in place.
export function StepPage({ step }: { step: 'ai' | 'memory' | 'search' | 'remote' }) {
  const saved = useSaved();
  const title = { ai: 'AI and voice', memory: 'Memory', search: 'Web search', remote: 'Access from anywhere' }[step];
  const Step = { ai: AiStep, memory: MemoryStep, search: SearchStep, remote: RemoteStep }[step];
  return (
    <SettingsPage group="server" groupName="This server" title={title}>
      {saved.notice}
      <Step inSettings onNext={saved.show} />
    </SettingsPage>
  );
}

export function LaterPage({
  group,
  groupName,
  title,
  text,
}: {
  group: SettingsGroup;
  groupName: string;
  title: string;
  text: string;
}) {
  return (
    <SettingsPage group={group} groupName={groupName} title={title} intro={text}>
      <Notice>
        <p>This comes in a later step.</p>
      </Notice>
    </SettingsPage>
  );
}

export function SpaceLaterPage({ title, text }: { title: string; text: string }) {
  const { space } = useSpace();
  if (!space) return <Navigate to="/" replace />;
  return <LaterPage group="space" groupName={space.name} title={title} text={text} />;
}

const LEVEL_TEXT: Record<EffortLevel, { name: string; text: string }> = {
  quick: { name: 'Quick', text: 'Short answers and simple tasks. Lowest cost.' },
  balanced: { name: 'Balanced', text: 'Most everyday work, including research and connected apps.' },
  thorough: { name: 'Thorough', text: 'Long research and computer tasks. Can cost more.' },
};

export function EffortPage() {
  const saved = useQuery({
    queryKey: ['settings', 'effort'],
    queryFn: () => api<EffortSettings>('GET', '/api/settings/effort'),
  });
  const [draft, setDraft] = useState<EffortSettings | null>(null);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const done = useSaved();
  const value = draft ?? saved.data;
  if (!value)
    return (
      <SettingsPage group="server" groupName="This server" title="Assistant effort">
        {<Loading />}
      </SettingsPage>
    );

  const tooHigh = EFFORT_LEVELS.indexOf(value.defaultLevel) > EFFORT_LEVELS.indexOf(value.highestLevel);
  const invalid = Object.entries(typed).filter(([key, text]) => {
    const [, field] = key.split('.') as [EffortLevel, EffortField];
    const number = Number(text);
    return !Number.isInteger(number) || number < EFFORT_FIELDS[field].min || number > EFFORT_FIELDS[field].max;
  });
  const setLimit = (level: EffortLevel, field: EffortField, text: string) => {
    setTyped({ ...typed, [`${level}.${field}`]: text });
    const number = Number(text);
    if (Number.isInteger(number))
      setDraft({ ...value, levels: { ...value.levels, [level]: { ...value.levels[level], [field]: number } } });
  };
  const reset = (level: EffortLevel) => {
    setTyped(Object.fromEntries(Object.entries(typed).filter(([key]) => !key.startsWith(`${level}.`))));
    setDraft({ ...value, levels: { ...value.levels, [level]: { ...YANA_EFFORT[level] } } });
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('PUT', '/api/settings/effort', value);
      await saved.refetch();
      setDraft(null);
      setTyped({});
      done.show();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const levelSelect = (
    label: string,
    hint: string,
    key: 'defaultLevel' | 'highestLevel',
    fieldError?: string | null,
  ) => (
    <Field label={label} hint={hint} error={fieldError}>
      {(props) => (
        <select
          {...props}
          className="select"
          value={value[key]}
          onChange={(event) => setDraft({ ...value, [key]: event.target.value as EffortLevel })}
        >
          {EFFORT_LEVELS.map((level) => (
            <option key={level} value={level}>
              {LEVEL_TEXT[level].name}
            </option>
          ))}
        </select>
      )}
    </Field>
  );

  return (
    <SettingsPage
      group="server"
      groupName="This server"
      title="Assistant effort"
      intro="Effort sets how much work an assistant may do for one reply before it stops and offers Keep going. Yana's defaults suit most people, so you don't need to change anything here."
    >
      <ul className="list">
        {EFFORT_LEVELS.map((level) => (
          <li key={level}>
            <div className="stack-8">
              <span className="label">{LEVEL_TEXT[level].name}</span>
              <span className="supporting">{LEVEL_TEXT[level].text}</span>
            </div>
          </li>
        ))}
      </ul>
      <form className="stack-24" onSubmit={save} noValidate>
        <div className="grid-2">
          {levelSelect(
            'Default level',
            'Assistants use this level unless their own settings choose another.',
            'defaultLevel',
            tooHigh ? 'Choose a default level that is not above the highest level.' : null,
          )}
          {levelSelect(
            'Highest level assistants may use',
            'An assistant set above this level uses this level instead.',
            'highestLevel',
          )}
        </div>
        <Disclosure label="Advanced: adjust the numbers of each level">
          <p className="supporting">
            Changes apply to new replies only. The stuck guard always stays on: it ends a reply that keeps repeating the
            same action or failing.
          </p>
          {EFFORT_LEVELS.map((level) => {
            const edited = (Object.keys(EFFORT_FIELDS) as EffortField[]).some(
              (field) => value.levels[level][field] !== YANA_EFFORT[level][field],
            );
            return (
              <section key={level} className="card stack" aria-labelledby={`effort-${level}`}>
                <div className="row spread">
                  <h3 id={`effort-${level}`} className="label">
                    {LEVEL_TEXT[level].name}
                    {edited && <span className="supporting"> · Edited</span>}
                  </h3>
                  <Button variant="quiet" onClick={() => reset(level)} disabled={!edited}>
                    Reset to Yana defaults
                  </Button>
                </div>
                <div className="grid-2">
                  {(Object.keys(EFFORT_FIELDS) as EffortField[]).map((field) => {
                    const key = `${level}.${field}`;
                    const { label, min, max } = EFFORT_FIELDS[field];
                    const bad = invalid.some(([item]) => item === key);
                    return (
                      <Field
                        key={field}
                        label={label}
                        hint={`Yana default: ${YANA_EFFORT[level][field]}`}
                        error={bad ? `Enter a whole number from ${min} to ${max}.` : null}
                      >
                        {(props) => (
                          <input
                            {...props}
                            className="input"
                            inputMode="numeric"
                            value={typed[key] ?? String(value.levels[level][field])}
                            onChange={(event) => setLimit(level, field, event.target.value)}
                          />
                        )}
                      </Field>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </Disclosure>
        {error && <Notice tone="error">{error}</Notice>}
        {done.notice}
        <div>
          <Button type="submit" variant="primary" busy={busy} disabled={tooHigh || invalid.length > 0 || !draft}>
            Save effort settings
          </Button>
        </div>
      </form>
    </SettingsPage>
  );
}

const SIZE_TEXT: Record<ComputerSize, string> = {
  small: 'Small',
  standard: 'Standard',
  large: 'Large',
  custom: 'Custom',
};

export function ComputerSettingsPage() {
  const saved = useQuery({
    queryKey: ['settings', 'computers'],
    queryFn: () => api<ComputerSettingsView>('GET', '/api/settings/computers'),
  });
  const [draft, setDraft] = useState<ComputerSettings | null>(null);
  const [sleepText, setSleepText] = useState<string | null>(null);
  const [protecting, setProtecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const done = useSaved();
  const view = saved.data;
  if (!view)
    return (
      <SettingsPage group="server" groupName="This server" title="Computer settings">
        {<Loading />}
      </SettingsPage>
    );
  const value: ComputerSettings = draft ?? view;
  const machine = view.machine;
  const fits = (cpus: number, memoryGb: number) => cpus <= machine.cpus && memoryGb <= machine.memoryGb;
  const custom = value.custom ?? { cpus: 2, memoryGb: 4, diskGb: 20 };
  const sleep = sleepText === null ? value.sleepAfterMinutes : Number(sleepText);
  const sleepBad = !Number.isInteger(sleep) || sleep < 5 || sleep > 60;
  const customBad =
    value.size === 'custom' &&
    (!fits(custom.cpus, custom.memoryGb) ||
      custom.cpus < 1 ||
      custom.memoryGb < 2 ||
      custom.diskGb < 10 ||
      custom.diskGb > 200);

  const store = async (next: ComputerSettings) => {
    setBusy(true);
    setError(null);
    try {
      await api('PUT', '/api/settings/computers', next);
      await saved.refetch();
      setDraft(null);
      setSleepText(null);
      done.show();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const numberField = (label: string, hint: string, key: 'cpus' | 'memoryGb' | 'diskGb', step = 1) => (
    <Field label={label} hint={hint}>
      {(props) => (
        <input
          {...props}
          className="input"
          type="number"
          step={step}
          value={custom[key]}
          onChange={(event) => setDraft({ ...value, custom: { ...custom, [key]: Number(event.target.value) } })}
        />
      )}
    </Field>
  );

  return (
    <SettingsPage
      group="server"
      groupName="This server"
      title="Computer settings"
      intro="These settings apply to every computer on this server. Computers that already exist keep their size."
    >
      <form
        className="stack-24"
        onSubmit={(event) => {
          event.preventDefault();
          void store({ ...value, sleepAfterMinutes: sleep, custom: value.size === 'custom' ? custom : null });
        }}
        noValidate
      >
        <fieldset className="plain-fieldset stack-8">
          <legend className="section-title">Size of new computers</legend>
          <p className="supporting">
            This server has {machine.cpus} CPUs and {machine.memoryGb} GB of memory for computers.
          </p>
          <div className="size-grid">
            {(['small', 'standard', 'large', 'custom'] as const).map((size) => {
              const spec = size === 'custom' ? null : COMPUTER_SIZES[size];
              const disabled = spec ? !fits(spec.cpus, spec.memoryGb) : false;
              return (
                <label key={size} className={`choice ${disabled ? 'disabled' : ''}`}>
                  <input
                    type="radio"
                    name="size"
                    checked={value.size === size}
                    disabled={disabled}
                    onChange={() => setDraft({ ...value, size, custom: size === 'custom' ? custom : value.custom })}
                  />
                  <span className="stack-8">
                    <span className="label">{SIZE_TEXT[size]}</span>
                    <span className="supporting">
                      {spec
                        ? `${spec.cpus} CPU${spec.cpus > 1 ? 's' : ''} · ${spec.memoryGb} GB of memory`
                        : 'Choose CPUs, memory and disk'}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
          {value.size === 'custom' && (
            <div className="grid-3">
              {numberField('CPUs', `1 to ${Math.min(16, machine.cpus)}`, 'cpus')}
              {numberField('Memory (GB)', `2 to ${Math.min(64, machine.memoryGb)}, in steps of 0.5`, 'memoryGb', 0.5)}
              {numberField('Disk (GB)', '10 to 200', 'diskGb')}
            </div>
          )}
          {customBad && (
            <Notice tone="error">This size does not fit this server. Choose fewer CPUs or less memory.</Notice>
          )}
          <p className="supporting">
            Small, Standard and Large have 20 GB of disk. The disk size is a guide, not a hard limit: you're warned when
            a computer nears it.
          </p>
        </fieldset>
        <Field
          label="Sleep after this many minutes without use"
          hint="Between 5 and 60. Sleeping computers keep their files and wake in a few seconds."
          error={sleepBad ? 'Enter a whole number from 5 to 60.' : null}
        >
          {(props) => (
            <input
              {...props}
              className="input narrow"
              inputMode="numeric"
              value={sleepText ?? String(value.sleepAfterMinutes)}
              onChange={(event) => setSleepText(event.target.value)}
            />
          )}
        </Field>
        {error && <Notice tone="error">{error}</Notice>}
        {done.notice}
        <div>
          <Button
            type="submit"
            variant="primary"
            busy={busy}
            disabled={sleepBad || customBad || (draft === null && sleepText === null)}
          >
            Save settings
          </Button>
        </div>
      </form>

      <section className="stack-8" aria-labelledby="protection-title">
        <div className="row spread">
          <h2 id="protection-title">Browser protection</h2>
          <span className={`status ${view.browserProtection ? 'passed' : 'warning'}`}>
            {view.browserProtection ? 'On' : 'Off'}
          </span>
        </div>
        {view.browserProtection ? (
          <>
            <p className="supporting">Each computer's browser runs in its own sandbox.</p>
            <div>
              <Button variant="danger-outline" onClick={() => setProtecting(true)}>
                Turn off…
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="supporting">
              Computers may run without the browser's sandbox when it can't start. A page that broke into the browser
              could read a computer's sign-ins.
            </p>
            <div>
              <Button busy={busy} onClick={() => store({ ...view, browserProtection: true })}>
                Turn on
              </Button>
            </div>
          </>
        )}
      </section>
      <section className="stack-8">
        <h2>Machines</h2>
        <p className="supporting">
          Other servers that run computers for this one can be added once computers are built.
        </p>
      </section>
      <ConfirmDialog
        open={protecting}
        title="Turn off browser protection?"
        body={
          <p>
            Any computer on this server could run without the browser's sandbox when the sandbox can't start, so a page
            that broke into the browser could read that computer's sign-ins.
          </p>
        }
        confirmLabel="Turn off protection"
        onClose={() => setProtecting(false)}
        onConfirm={() => {
          setProtecting(false);
          void store({ ...view, browserProtection: false });
        }}
      />
    </SettingsPage>
  );
}
