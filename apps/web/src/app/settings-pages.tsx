import type { Me, Person, ServerDetails, SpaceView } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { House, Server, UserRound } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useMemo, useState } from 'react';
import { Navigate, useNavigate, useOutletContext, useParams } from 'react-router';
import { api, errorText } from '../api';
import { authClient, authErrorText } from '../auth';
import { ConfirmDialog, Dialog, RowMenu } from '../components/overlay';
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
        <div className="row">
          <SpaceMark space={{ ...space, name, photo }} large />
          <label className="button">
            Choose a photo
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="visually-hidden"
              onChange={async (event) => {
                const file = event.target.files?.[0];
                if (file) setPhoto(await squarePhoto(file).catch(() => photo));
              }}
            />
          </label>
          {photo && (
            <Button variant="quiet" onClick={() => setPhoto(null)}>
              Remove photo
            </Button>
          )}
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
        <div>
          <Button type="submit" variant="primary" busy={busy} disabled={!name.trim()}>
            Save
          </Button>
        </div>
      </form>
      {me.spaces.length > 1 && (
        <section className="stack-8">
          <h2>Delete this space</h2>
          <p className="supporting">Its assistants, their instructions and its vault are deleted.</p>
          <div>
            <Button variant="danger-outline" onClick={() => setDeleting(true)}>
              Delete space
            </Button>
          </div>
        </section>
      )}
      <ConfirmDialog
        open={deleting}
        title={`Delete ${space.name}?`}
        body={<p>Its assistants, their instructions and its vault are deleted. This cannot be undone.</p>}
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
    <SettingsPage group="account" groupName="Your account" title="Profile and password">
      <form className="stack" onSubmit={save} noValidate>
        <Field label="Your name">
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
        <Field label="Email address" hint="Only the admin can change it.">
          {(props) => <input {...props} className="input" value={me.user.email} readOnly />}
        </Field>
        <Field label="Time zone">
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
          <Button type="submit" variant="primary" busy={busy} disabled={!name.trim()}>
            Save
          </Button>
        </div>
      </form>
      <ChangePassword />
    </SettingsPage>
  );
}

function ChangePassword() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saved = useSaved();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (next.length < 8) return setError('Use at least 8 characters for the new password.');
    setBusy(true);
    setError(null);
    const result = await authClient.changePassword({
      currentPassword: current,
      newPassword: next,
      revokeOtherSessions: true,
    });
    setBusy(false);
    if (result.error) return setError(authErrorText(result.error));
    setCurrent('');
    setNext('');
    saved.show();
  };

  return (
    <form className="stack" onSubmit={submit} noValidate>
      <h2>Change password</h2>
      <p className="supporting">Your other devices are signed out.</p>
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
      {error && <Notice tone="error">{error}</Notice>}
      {saved.notice}
      <div>
        <Button type="submit" busy={busy} disabled={!current || !next}>
          Change password
        </Button>
      </div>
    </form>
  );
}

export function TwoStepPage() {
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
    <SettingsPage group="account" groupName="Your account" title="Two-step sign-in">
      {me.user.twoFactorEnabled ? (
        <div className="stack">
          <Notice tone="success">
            <p>Two-step sign-in is on. You enter a code from your authenticator app when you sign in.</p>
          </Notice>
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
        </div>
      ) : (
        <TwoStepStep onNext={refresh} />
      )}
    </SettingsPage>
  );
}

export function AboutYouPage() {
  const about = useQuery({
    queryKey: ['about-you'],
    queryFn: () => api<{ aboutYou: string }>('GET', '/api/me/about-you'),
  });
  const [text, setText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saved = useSaved();
  const value = text ?? about.data?.aboutYou ?? '';

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('PUT', '/api/me/about-you', { aboutYou: value });
      saved.show();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsPage
      group="account"
      groupName="Your account"
      title="About you"
      intro="What every one of your assistants should know about you: how to address you, your work, your family, what you like. Assistants read it; only you write it."
    >
      {about.isPending ? (
        <Loading />
      ) : (
        <form className="stack" onSubmit={save} noValidate>
          <Field label="About you">
            {(props) => (
              <textarea
                {...props}
                className="textarea"
                rows={10}
                maxLength={8000}
                placeholder="For example: Call me Ahmad. I work as a product manager in Riyadh and have two kids."
                value={value}
                onChange={(event) => setText(event.target.value)}
              />
            )}
          </Field>
          {error && <Notice tone="error">{error}</Notice>}
          {saved.notice}
          <div>
            <Button type="submit" variant="primary" busy={busy}>
              Save
            </Button>
          </div>
        </form>
      )}
    </SettingsPage>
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
