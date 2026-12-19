import {
  type AboutYouHelpStep,
  type AiDefaultsView,
  COMPUTER_SIZES,
  type ComputerSettings,
  type ComputerSettingsView,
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
import { Bot, House, Server, UserRound } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useNavigate, useOutletContext, useParams } from 'react-router';
import { api, errorText } from '../api';
import { authClient, authErrorText } from '../auth';
import { Loading, Waiting } from '../components/loading';
import { ConfirmDialog, Dialog, Disclosure, RowMenu } from '../components/overlay';
import { PhotoPicker } from '../components/photo-picker';
import { Button, Field, Notice } from '../components/ui';
import { i18n } from '../i18n';
import { AiStep } from '../setup/step-ai';
import { TwoStepStep } from '../setup/step-basics';
import { MemoryStep } from '../setup/step-memory';
import { RemoteStep } from '../setup/step-remote';
import { SearchStep } from '../setup/step-search';
import { saveAboutYou } from './about-you-save';
import { groupCaption, type SettingsGroup } from './settings-nav';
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
  const Icon = group === 'server' ? Server : group === 'space' ? House : group === 'assistant' ? Bot : UserRound;
  return (
    <div className="page stack-24">
      <span className="scope">
        <Icon size={14} aria-hidden="true" />
        {groupName} · {groupCaption(group)}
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

export function useSaved() {
  const { t } = useTranslation();
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(false), 3000);
    return () => clearTimeout(timer);
  }, [saved]);
  return {
    notice: saved ? <Notice tone="success">{t('settings.saved')}</Notice> : null,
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

// Each space gets its own form.
export function SpaceDetailsRoute() {
  const { spaceId } = useParams();
  return <SpaceDetailsPage key={spaceId} />;
}

function SpaceDetailsPage() {
  const { t } = useTranslation();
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
    <SettingsPage group="space" groupName={space.name} title={t('settings.pages.space.details')}>
      <form className="stack-24" onSubmit={save} noValidate>
        <PhotoPicker
          photo={photo}
          onChange={setPhoto}
          title={t('settings.space.photo')}
          mark={<SpaceMark space={{ ...space, name, photo }} large />}
        />
        <Field label={t('settings.space.name')} hint={t('settings.space.nameHint')}>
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
        <Field label={t('settings.space.timeZone')} hint={t('settings.space.timeZoneHint')}>
          {(props) => (
            <TimeZoneSelect
              {...props}
              value={timeZone}
              onChange={setTimeZone}
              inherit={t('settings.space.yourTimeZone', { zone: personZone })}
            />
          )}
        </Field>
        {error && <Notice tone="error">{error}</Notice>}
        {saved.notice}
        <div className="save-bar">
          <Button type="submit" variant="primary" busy={busy} disabled={!name.trim()}>
            {t('common.save')}
          </Button>
        </div>
      </form>
      {me.spaces.length > 1 && (
        <section className="delete-row">
          <div className="delete-row-text">
            <h2>{t('settings.space.deleteTitle')}</h2>
            <p className="supporting">{t('settings.space.deleteText')}</p>
          </div>
          <Button
            variant="danger-outline"
            aria-label={t('settings.space.deleteTitle')}
            onClick={() => setDeleting(true)}
          >
            {t('common.delete')}
          </Button>
        </section>
      )}
      <ConfirmDialog
        open={deleting}
        title={t('settings.space.confirmTitle', { name: space.name })}
        body={<p>{t('settings.space.confirmBody')}</p>}
        confirmLabel={t('settings.space.confirmLabel')}
        onClose={() => setDeleting(false)}
        onConfirm={remove}
      />
    </SettingsPage>
  );
}

// Account

export function ProfilePage() {
  const { t } = useTranslation();
  const { me } = useOutletContext<ShellContext>();
  const queryClient = useQueryClient();
  const [name, setName] = useState(me.user.name);
  const [timeZone, setTimeZone] = useState<string | null>(me.user.timeZone);
  const [photo, setPhoto] = useState<string | null>(me.user.photo);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saved = useSaved();
  const changed = name.trim() !== me.user.name || timeZone !== me.user.timeZone || photo !== me.user.photo;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('PUT', '/api/me/profile', { name: name.trim(), timeZone, photo });
      await queryClient.invalidateQueries({ queryKey: ['me'] });
      saved.show();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsPage group="account" groupName={t('settings.groups.account')} title={t('settings.pages.account.profile')}>
      <div className="profile-card">
        <PhotoPicker
          photo={photo}
          onChange={setPhoto}
          title={t('settings.profile.photo')}
          className="small"
          mark={<PersonMark name={name.trim() || me.user.name} photo={photo} large />}
        />
        <div className="tight">
          <span className="profile-name">{name.trim() || me.user.name}</span>
          <span className="supporting">{me.user.email}</span>
          <span className="supporting">
            {me.user.role === 'admin' ? t('settings.profile.admin') : t('settings.profile.member')}
          </span>
        </div>
      </div>
      <form className="stack-24" onSubmit={save} noValidate>
        <Field label={t('settings.profile.name')} hint={t('settings.profile.nameHint')}>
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
          label={t('settings.profile.email')}
          hint={me.user.role === 'admin' ? t('settings.profile.emailHintAdmin') : t('settings.profile.emailHintMember')}
        >
          {(props) => <input {...props} className="input" value={me.user.email} readOnly />}
        </Field>
        <Field label={t('settings.profile.timeZone')} hint={t('settings.profile.timeZoneHint')}>
          {(props) => (
            <TimeZoneSelect
              {...props}
              value={timeZone}
              onChange={setTimeZone}
              inherit={t('settings.profile.serverTimeZone', { zone: me.serverTimeZone })}
            />
          )}
        </Field>
        {error && <Notice tone="error">{error}</Notice>}
        {saved.notice}
        <div>
          <Button type="submit" variant="primary" busy={busy} disabled={!name.trim() || !changed}>
            {t('settings.profile.save')}
          </Button>
        </div>
      </form>
    </SettingsPage>
  );
}

// The password and two-step sign-in together.
export function SecurityPage() {
  const { t } = useTranslation();
  return (
    <SettingsPage group="account" groupName={t('settings.groups.account')} title={t('settings.pages.account.security')}>
      <ChangePassword />
      <hr className="nav-rule" />
      <TwoStepSection />
    </SettingsPage>
  );
}

function ChangePassword() {
  const { t } = useTranslation();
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
    if (next.length < 8) return setError(t('settings.security.password.tooShort'));
    if (next !== repeat) return setError(t('settings.security.password.noMatch'));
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
      <h2 id="password-title">{t('settings.security.password.title')}</h2>
      <Field label={t('settings.security.password.current')}>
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
        <Field label={t('settings.security.password.new')} hint={t('settings.security.password.newHint')}>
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
        <Field
          label={t('settings.security.password.repeat')}
          error={mismatch ? t('settings.security.password.mismatch') : null}
        >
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
          <span>{t('settings.security.password.signOutOthers')}</span>
          <span className="supporting">{t('settings.security.password.signOutOthersText')}</span>
        </span>
      </label>
      {error && <Notice tone="error">{error}</Notice>}
      {saved.notice && <Notice tone="success">{t('settings.security.password.changed')}</Notice>}
      <div>
        <Button type="submit" variant="primary" busy={busy} disabled={!current || !next || !repeat}>
          {t('settings.security.password.change')}
        </Button>
      </div>
    </form>
  );
}

function TwoStepSection() {
  const { t } = useTranslation();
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
        <h2 id="two-step-title">{t('settings.security.twoStep.title')}</h2>
        <span className={`status ${me.user.twoFactorEnabled ? 'passed' : 'muted'}`}>
          {me.user.twoFactorEnabled ? t('settings.security.twoStep.on') : t('settings.security.twoStep.off')}
        </span>
      </div>
      {me.user.twoFactorEnabled ? (
        <>
          <p className="supporting">{t('settings.security.twoStep.onText')}</p>
          {me.mfaRequired ? (
            <p className="supporting">{t('settings.security.twoStep.required')}</p>
          ) : turningOff ? (
            <form className="stack" onSubmit={turnOff} noValidate>
              <Field label={t('settings.security.twoStep.password')} hint={t('settings.security.twoStep.passwordHint')}>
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
                  {t('common.cancel')}
                </Button>
                <Button type="submit" variant="danger" busy={busy} disabled={!password}>
                  {t('settings.security.twoStep.turnOff')}
                </Button>
              </div>
            </form>
          ) : (
            <div>
              <Button variant="danger-outline" onClick={() => setTurningOff(true)}>
                {t('settings.security.twoStep.turnOff')}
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
  const { t } = useTranslation();
  const { me } = useOutletContext<ShellContext>();
  return (
    <AboutYouEditor
      key={me.user.id}
      userId={me.user.id}
      path="/api/me/about-you"
      group="account"
      groupName={t('settings.groups.account')}
      intro={t('settings.aboutYou.intro')}
      placeholder={t('settings.aboutYou.placeholder')}
    />
  );
}

export function SpaceAboutYouPage() {
  const { t } = useTranslation();
  const { me, space } = useSpace();
  if (!space) return <Navigate to="/" replace />;
  return (
    <AboutYouEditor
      key={`${me.user.id}:${space.id}`}
      userId={me.user.id}
      path={`/api/spaces/${space.id}/about-you`}
      spaceId={space.id}
      group="space"
      groupName={space.name}
      intro={t('settings.aboutYou.spaceIntro', { name: space.name })}
      placeholder={t('settings.aboutYou.spacePlaceholder')}
    />
  );
}

function AboutYouEditor({
  userId,
  path,
  spaceId,
  group,
  groupName,
  intro,
  placeholder,
}: {
  userId: string;
  path: string;
  spaceId?: string;
  group: SettingsGroup;
  groupName: string;
  intro: string;
  placeholder: string;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const queryKey = ['about-you', userId, path];
  const about = useQuery({ queryKey, queryFn: () => api<{ aboutYou: string }>('GET', path) });
  const defaults = useQuery({
    queryKey: ['ai', 'defaults'],
    queryFn: () => api<AiDefaultsView>('GET', '/api/ai/defaults'),
  });
  const [text, setText] = useState<string | null>(null);
  // About you as it was when the person's text was started: a save names it, so that it never erases a line added
  // meanwhile, as from a suggestion in a chat.
  const [base, setBase] = useState<string | null>(null);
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
      const done = await saveAboutYou(
        path,
        value,
        base ?? savedText,
        async () => (await about.refetch()).data?.aboutYou,
      );
      if (!done.ok) {
        // The text stays in the box; after a 409, a second Save replaces About you as it is now.
        setError(done.line);
        if (done.before !== undefined) setBase(done.before);
        return;
      }
      // If the owner has signed out while saving, don't read /me again as the next person.
      await queryClient.invalidateQueries({ queryKey, exact: true });
      setText(null);
      setBase(null);
      setUndo(null);
      saved.show();
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsPage group={group} groupName={groupName} title={t('settings.pages.account.aboutYou')} intro={intro}>
      {about.isPending ? (
        <Loading label={t('settings.aboutYou.loading')} page />
      ) : (
        <form className="stack" onSubmit={save} noValidate>
          {defaults.data?.defaults && !helping && (
            <div>
              <Button variant="tonal" onClick={() => setHelping(true)}>
                {value.trim() ? t('settings.aboutYou.helpImprove') : t('settings.aboutYou.helpWrite')}
              </Button>
            </div>
          )}
          {helping && (
            <AboutYouHelp
              notes={value}
              spaceId={spaceId}
              onCancel={() => setHelping(false)}
              onUse={(draft) => {
                if (text === null) setBase(savedText);
                setUndo(value);
                setText(draft);
                setHelping(false);
              }}
            />
          )}
          <Field
            label={t('settings.aboutYou.notes')}
            hint={t('settings.aboutYou.length', { length: [...value].length })}
          >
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
                  if (text === null) setBase(savedText);
                  setText(event.target.value);
                  setUndo(null);
                }}
              />
            )}
          </Field>
          {undo !== null && (
            <div className="row">
              <span className="supporting">{t('settings.aboutYou.draftInBox')}</span>
              <Button
                variant="quiet"
                onClick={() => {
                  setText(undo);
                  setUndo(null);
                }}
              >
                {t('settings.aboutYou.undo')}
              </Button>
            </div>
          )}
          {error && <Notice tone="error">{error}</Notice>}
          {saved.notice}
          <div className="row">
            <Button type="submit" variant="primary" busy={busy} disabled={!dirty || helping}>
              {t('common.save')}
            </Button>
            {dirty && <span className="supporting">{t('settings.aboutYou.unsaved')}</span>}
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
  const { t } = useTranslation();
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
          <h2>{t('settings.aboutYou.help.title')}</h2>
          <p>{t('settings.aboutYou.help.intro')}</p>
          <p className="supporting">{t('settings.aboutYou.help.privacy')}</p>
          <div className="row">
            <Button variant="quiet" onClick={onCancel}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="primary"
              busy={busy !== null}
              onClick={() => {
                setStarted(true);
                void step([], false);
              }}
            >
              {t('settings.aboutYou.help.start')}
            </Button>
          </div>
        </>
      ) : draft !== null ? (
        <>
          <h2>{t('settings.aboutYou.help.draftTitle')}</h2>
          <div className={notes.trim() ? 'grid-2' : ''}>
            {notes.trim() && (
              <div className="stack-8">
                <span className="label">{t('settings.aboutYou.help.before')}</span>
                <p className="draft-text">{notes}</p>
              </div>
            )}
            <div className="stack-8">
              <span className="label">
                {notes.trim() ? t('settings.aboutYou.help.after') : t('settings.aboutYou.help.newText')}
              </span>
              <p className="draft-text">{draft}</p>
            </div>
          </div>
          <div className="row">
            <Button variant="quiet" onClick={onCancel}>
              {t('settings.aboutYou.help.discard')}
            </Button>
            <Button variant="primary" onClick={() => onUse(draft)}>
              {t('settings.aboutYou.help.useDraft')}
            </Button>
          </div>
        </>
      ) : (
        <>
          {busy === null && (
            <span className="supporting">{t('settings.aboutYou.help.progress', { number: answers.length + 1 })}</span>
          )}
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
            <Waiting
              label={busy === 'draft' ? t('settings.aboutYou.help.writing') : t('settings.aboutYou.help.thinking')}
            />
          )}
          {error && <Notice tone="error">{error}</Notice>}
          <div className="row">
            <Button variant="quiet" onClick={onCancel}>
              {t('settings.aboutYou.help.stop')}
            </Button>
            <Button
              disabled={busy !== null || (answers.length === 0 && !answer.trim())}
              onClick={() => step(answer.trim() ? withCurrent(false) : answers, true)}
            >
              {t('settings.aboutYou.help.finish')}
            </Button>
            <Button
              disabled={busy !== null || !question}
              onClick={() => step(withCurrent(true), answers.length + 1 >= 10)}
            >
              {t('settings.aboutYou.help.skip')}
            </Button>
            <Button
              variant="primary"
              disabled={busy !== null || !answer.trim()}
              onClick={() => step(withCurrent(false), answers.length + 1 >= 10)}
            >
              {t('settings.aboutYou.help.next')}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

// Server

export function PeoplePage() {
  const { t } = useTranslation();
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
      groupName={t('settings.groups.server')}
      title={t('settings.pages.server.people')}
      intro={t('settings.people.intro')}
      action={
        <Button variant="primary" onClick={() => setEditing('new')}>
          {t('settings.people.add')}
        </Button>
      }
    >
      {people.isPending && <Loading shape="rows" label={t('settings.people.loading')} />}
      {error && <Notice tone="error">{error}</Notice>}
      <ul className="list">
        {people.data?.map((person) => (
          <li key={person.id}>
            <div className="row grow">
              <PersonMark name={person.name} photo={person.photo} />
              <div className="stack-8">
                <span className="label">{person.name}</span>
                <span className="supporting">{person.email}</span>
              </div>
            </div>
            <div className="row">
              {person.role === 'admin' && <span className="badge">{t('settings.people.admin')}</span>}
              <span className="badge">
                {person.twoFactorEnabled ? t('settings.people.twoStepOn') : t('settings.people.twoStepOff')}
              </span>
              <RowMenu
                label={t('settings.people.moreActions', { name: person.name })}
                items={[
                  { label: t('settings.people.edit'), onSelect: () => setEditing(person) },
                  { label: t('settings.people.resetPassword'), onSelect: () => setResetting(person) },
                  ...(person.id === me.user.id
                    ? []
                    : [{ label: t('settings.people.delete'), danger: true, onSelect: () => setDeleting(person) }]),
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
        title={t('settings.people.confirmTitle', { name: deleting?.name ?? '' })}
        body={<p>{t('settings.people.confirmBody')}</p>}
        confirmLabel={t('settings.people.delete')}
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
  const { t } = useTranslation();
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
    <Dialog
      open={person !== null}
      title={adding ? t('settings.people.dialog.addTitle') : t('settings.people.dialog.editTitle')}
      onClose={onClose}
    >
      <form className="stack" onSubmit={submit} noValidate>
        <Field label={t('settings.people.dialog.name')}>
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
        <Field label={t('settings.people.dialog.email')} hint={t('settings.people.dialog.emailHint')}>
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
          <Field label={t('settings.people.dialog.password')} hint={t('settings.people.dialog.passwordHint')}>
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
            {t('common.cancel')}
          </Button>
          <Button
            type="submit"
            variant="primary"
            busy={busy}
            disabled={!name.trim() || !email.trim() || (adding && password.length < 8)}
          >
            {adding ? t('settings.people.dialog.add') : t('common.save')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function ResetPasswordDialog({ person, onClose }: { person: Person | null; onClose: () => void }) {
  const { t } = useTranslation();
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
    <Dialog
      open={person !== null}
      title={t('settings.people.reset.title', { name: person?.name ?? '' })}
      onClose={onClose}
    >
      <form className="stack" onSubmit={submit} noValidate>
        <p className="supporting">{t('settings.people.reset.text')}</p>
        <Field label={t('settings.people.reset.password')} hint={t('settings.people.reset.passwordHint')}>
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
            {t('common.cancel')}
          </Button>
          <Button type="submit" variant="primary" busy={busy} disabled={password.length < 8}>
            {t('settings.people.reset.submit')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function ServerDetailsPage() {
  const { t } = useTranslation();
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
    <SettingsPage group="server" groupName={t('settings.groups.server')} title={t('settings.pages.server.details')}>
      {!value ? (
        <Loading label={t('settings.server.loading')} page />
      ) : (
        <form className="stack-24" onSubmit={save} noValidate>
          <Field label={t('settings.server.name')} hint={t('settings.server.nameHint')}>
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
          <Field label={t('settings.server.timeZone')} hint={t('settings.server.timeZoneHint')}>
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
              <span>{t('settings.server.requireTwoStep')}</span>
            </label>
            <p className="supporting">
              {me.user.twoFactorEnabled ? t('settings.server.requireText') : t('settings.server.requireTextOwnFirst')}
            </p>
          </div>
          {error && <Notice tone="error">{error}</Notice>}
          {saved.notice}
          <div>
            <Button type="submit" variant="primary" busy={busy} disabled={!value.name.trim()}>
              {t('common.save')}
            </Button>
          </div>
        </form>
      )}
    </SettingsPage>
  );
}

// The onboarding screens, saving in place.
export function StepPage({ step }: { step: 'ai' | 'memory' | 'search' | 'remote' }) {
  const { t } = useTranslation();
  const saved = useSaved();
  const Step = { ai: AiStep, memory: MemoryStep, search: SearchStep, remote: RemoteStep }[step];
  return (
    <SettingsPage group="server" groupName={t('settings.groups.server')} title={t(`settings.pages.server.${step}`)}>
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
  const { t } = useTranslation();
  return (
    <SettingsPage group={group} groupName={groupName} title={title} intro={text}>
      <Notice>
        <p>{t('settings.laterStep')}</p>
      </Notice>
    </SettingsPage>
  );
}

export function SpaceLaterPage({ title, text }: { title: string; text: string }) {
  const { space } = useSpace();
  if (!space) return <Navigate to="/" replace />;
  return <LaterPage group="space" groupName={space.name} title={title} text={text} />;
}

// An effort level's name and what it is for, in the interface's language.
export const levelName = (level: EffortLevel) => i18n.t(`settings.effort.levels.${level}.name`);
export const levelText = (level: EffortLevel) => i18n.t(`settings.effort.levels.${level}.text`);

export function EffortPage() {
  const { t } = useTranslation();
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
      <SettingsPage group="server" groupName={t('settings.groups.server')} title={t('settings.pages.server.effort')}>
        <Loading label={t('settings.effort.loading')} page />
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
              {levelName(level)}
            </option>
          ))}
        </select>
      )}
    </Field>
  );

  return (
    <SettingsPage
      group="server"
      groupName={t('settings.groups.server')}
      title={t('settings.pages.server.effort')}
      intro={t('settings.effort.intro')}
    >
      <ul className="list">
        {EFFORT_LEVELS.map((level) => (
          <li key={level}>
            <div className="stack-8">
              <span className="label">{levelName(level)}</span>
              <span className="supporting">{levelText(level)}</span>
            </div>
          </li>
        ))}
      </ul>
      <form className="stack-24" onSubmit={save} noValidate>
        <div className="grid-2">
          {levelSelect(
            t('settings.effort.defaultLevel'),
            t('settings.effort.defaultLevelHint'),
            'defaultLevel',
            tooHigh ? t('settings.effort.tooHigh') : null,
          )}
          {levelSelect(t('settings.effort.highestLevel'), t('settings.effort.highestLevelHint'), 'highestLevel')}
        </div>
        <Disclosure label={t('settings.effort.advanced')}>
          <p className="supporting">{t('settings.effort.advancedText')}</p>
          {EFFORT_LEVELS.map((level) => {
            const edited = (Object.keys(EFFORT_FIELDS) as EffortField[]).some(
              (field) => value.levels[level][field] !== YANA_EFFORT[level][field],
            );
            return (
              <section key={level} className="card stack" aria-labelledby={`effort-${level}`}>
                <div className="row spread">
                  <h3 id={`effort-${level}`} className="label">
                    {levelName(level)}
                    {edited && <span className="supporting"> · {t('settings.effort.edited')}</span>}
                  </h3>
                  <Button variant="quiet" onClick={() => reset(level)} disabled={!edited}>
                    {t('settings.effort.reset')}
                  </Button>
                </div>
                <div className="grid-2">
                  {(Object.keys(EFFORT_FIELDS) as EffortField[]).map((field) => {
                    const key = `${level}.${field}`;
                    const { min, max } = EFFORT_FIELDS[field];
                    const bad = invalid.some(([item]) => item === key);
                    return (
                      <Field
                        key={field}
                        label={t(`settings.effort.fields.${field}`)}
                        hint={t('settings.effort.yanaDefault', { value: YANA_EFFORT[level][field] })}
                        error={bad ? t('settings.effort.wholeNumber', { min, max }) : null}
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
            {t('settings.effort.save')}
          </Button>
        </div>
      </form>
    </SettingsPage>
  );
}

export function ComputerSettingsPage() {
  const { t } = useTranslation();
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
      <SettingsPage group="server" groupName={t('settings.groups.server')} title={t('settings.pages.server.computers')}>
        <Loading label={t('settings.computers.loading')} page />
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
      groupName={t('settings.groups.server')}
      title={t('settings.pages.server.computers')}
      intro={t('settings.computers.intro')}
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
          <legend className="section-title">{t('settings.computers.sizeTitle')}</legend>
          <p className="supporting">
            {t('settings.computers.machine', { cpus: machine.cpus, memory: machine.memoryGb })}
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
                    <span className="label">{t(`settings.computers.sizes.${size}`)}</span>
                    <span className="supporting">
                      {spec
                        ? t('settings.computers.spec', { count: spec.cpus, memory: spec.memoryGb })
                        : t('settings.computers.customText')}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
          {value.size === 'custom' && (
            <div className="grid-3">
              {numberField(
                t('settings.computers.cpus'),
                t('settings.computers.cpusHint', { max: Math.min(16, machine.cpus) }),
                'cpus',
              )}
              {numberField(
                t('settings.computers.memory'),
                t('settings.computers.memoryHint', { max: Math.min(64, machine.memoryGb) }),
                'memoryGb',
                0.5,
              )}
              {numberField(t('settings.computers.disk'), t('settings.computers.diskHint'), 'diskGb')}
            </div>
          )}
          {customBad && <Notice tone="error">{t('settings.computers.tooBig')}</Notice>}
          <p className="supporting">{t('settings.computers.diskNote')}</p>
        </fieldset>
        <Field
          label={t('settings.computers.sleep')}
          hint={t('settings.computers.sleepHint')}
          error={sleepBad ? t('settings.computers.sleepBad') : null}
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
            {t('settings.computers.save')}
          </Button>
        </div>
      </form>

      <section className="stack-8" aria-labelledby="protection-title">
        <div className="row spread">
          <h2 id="protection-title">{t('settings.computers.protection.title')}</h2>
          <span className={`status ${view.browserProtection ? 'passed' : 'warning'}`}>
            {view.browserProtection ? t('settings.computers.protection.on') : t('settings.computers.protection.off')}
          </span>
        </div>
        {view.browserProtection ? (
          <>
            <p className="supporting">{t('settings.computers.protection.onText')}</p>
            <div>
              <Button variant="danger-outline" onClick={() => setProtecting(true)}>
                {t('settings.computers.protection.turnOff')}
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="supporting">{t('settings.computers.protection.offText')}</p>
            <div>
              <Button busy={busy} onClick={() => store({ ...view, browserProtection: true })}>
                {t('settings.computers.protection.turnOn')}
              </Button>
            </div>
          </>
        )}
      </section>
      <section className="stack-8">
        <h2>{t('settings.computers.machines.title')}</h2>
        <p className="supporting">{t('settings.computers.machines.text')}</p>
      </section>
      <ConfirmDialog
        open={protecting}
        title={t('settings.computers.protection.confirmTitle')}
        body={<p>{t('settings.computers.protection.confirmBody')}</p>}
        confirmLabel={t('settings.computers.protection.confirmLabel')}
        onClose={() => setProtecting(false)}
        onConfirm={() => {
          setProtecting(false);
          void store({ ...view, browserProtection: false });
        }}
      />
    </SettingsPage>
  );
}
