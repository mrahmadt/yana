import {
  BACKUPS_KEEP_MAX,
  type BackupSchedule,
  type BackupsView,
  type BackupView,
  FIRST_BACKUP_SCHEDULE,
  type RecoveryKey,
} from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CalendarClock,
  ChevronRight,
  Copy,
  DatabaseBackup,
  Download,
  Folder,
  KeyRound,
  Laptop,
  Layers,
  type LucideIcon,
  Monitor,
  Server,
} from 'lucide-react';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, api, errorText } from '../api';
import { copyText } from '../chat/clipboard';
import { Loading, Waiting } from '../components/loading';
import { ConfirmDialog, Dialog, RowMenu } from '../components/overlay';
import { LoadProblem } from '../components/page-state';
import { Button, Field, Notice, PasswordInput, SegmentedChoice } from '../components/ui';
import { i18n } from '../i18n';
import { formatBytes, formatDate, formatList } from '../i18n/format';
import { BACKUPS_ATTENTION } from './data';
import { SettingsPage } from './settings-pages';

const API = '/api/settings/backups';
const FOLLOW_MS = 2000;
// The list starts with the newest ones.
const FIRST_SHOWN = 3;

// "Today, 03:00", "Yesterday, 03:00", "Tomorrow, 03:00", or the date.
export function backupTime(iso: string, now = new Date()): string {
  const at = new Date(iso);
  const time = formatDate(at, { timeStyle: 'short' });
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (at.toDateString() === now.toDateString()) return i18n.t('settings.backups.today', { time });
  if (at.toDateString() === yesterday.toDateString()) return i18n.t('settings.backups.yesterday', { time });
  if (at.toDateString() === tomorrow.toDateString()) return i18n.t('settings.backups.tomorrow', { time });
  return formatDate(at, { dateStyle: 'medium', timeStyle: 'short' });
}

function KeyBox({ value }: { value: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState<boolean | null>(null);
  const download = () => {
    const text = `${t('settings.backups.key.fileText')}\n\n${value}\n`;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    link.download = 'yana-recovery-key.txt';
    link.click();
    // Later: a browser may still be reading it.
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  };
  return (
    <div className="stack-8">
      <p className="command-box recovery-key" dir="ltr">
        {value}
      </p>
      <div className="row">
        <Button onClick={async () => setCopied(await copyText(value))}>
          <Copy size={16} aria-hidden="true" />
          {t('settings.backups.key.copy')}
        </Button>
        <Button onClick={download}>
          <Download size={16} aria-hidden="true" />
          {t('settings.backups.key.download')}
        </Button>
        <span className="supporting" role="status">
          {copied === true && t('settings.backups.key.copied')}
          {copied === false && t('settings.backups.key.copyFailed')}
        </span>
      </div>
    </div>
  );
}

// The recovery key is shown and saved before backups are on.
function TurnOnDialog({ onClose, onDone }: { onClose: () => void; onDone: () => Promise<unknown> }) {
  const { t } = useTranslation();
  const [key, setKey] = useState<string | null>(null);
  const [kept, setKept] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<RecoveryKey>('POST', `${API}/key`).then(
      (answer) => setKey(answer.key),
      (cause) => setError(errorText(cause)),
    );
  }, []);
  const turnOn = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('POST', `${API}/on`);
      await onDone();
      onClose();
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  };
  return (
    <Dialog open title={t('settings.backups.key.saveTitle')} onClose={onClose} busy={busy}>
      <p>{t('settings.backups.key.saveText')}</p>
      {key && <KeyBox value={key} />}
      {!key && !error && <Waiting label={t('settings.backups.key.loading')} />}
      {error && <Notice tone="error">{error}</Notice>}
      <label className="check">
        <input type="checkbox" checked={kept} disabled={!key} onChange={(event) => setKept(event.target.checked)} />
        {t('settings.backups.key.saved')}
      </label>
      <div className="row spread">
        <Button variant="quiet" onClick={onClose} disabled={busy}>
          {t('common.cancel')}
        </Button>
        <Button variant="primary" onClick={turnOn} busy={busy} disabled={!key || !kept}>
          {t('settings.backups.turnOn')}
        </Button>
      </div>
    </Dialog>
  );
}

// The recovery key again, after the admin's password.
function ShowKeyDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const [key, setKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const show = async (event: FormEvent) => {
    event.preventDefault();
    if (!password) return setError(t('vault.unlock.missing'));
    setBusy(true);
    setError(null);
    try {
      setKey((await api<RecoveryKey>('POST', `${API}/key/show`, { password })).key);
    } catch (cause) {
      const status = cause instanceof ApiError ? cause.status : 0;
      setError(status === 400 ? t('vault.unlock.wrong') : status === 429 ? t('vault.unlock.wait') : errorText(cause));
    } finally {
      setBusy(false);
      setPassword('');
    }
  };
  return (
    <Dialog open title={t('settings.backups.key.title')} onClose={onClose} busy={busy}>
      {key ? (
        <>
          <p>{t('settings.backups.key.text')}</p>
          <KeyBox value={key} />
        </>
      ) : (
        <form className="stack" onSubmit={show} noValidate>
          <Field label={t('settings.backups.key.password')} error={error}>
            {(props) => (
              <PasswordInput
                {...props}
                autoComplete="current-password"
                autoFocus
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            )}
          </Field>
          <div className="row spread">
            <Button variant="quiet" onClick={onClose} disabled={busy}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant="primary" busy={busy}>
              {t('settings.backups.key.show')}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

// Is the server protected? The one line that answers it.
function State({ view, onStop, stopping }: { view: BackupsView; onStop: () => void; stopping: boolean }) {
  const { t } = useTranslation();
  const { running, failure, folder } = view;
  const last = view.backups.find((backup) => !backup.beforeRestore);
  if (running)
    return (
      <Notice>
        <div className="row spread">
          <div>
            <p className="label">
              {running.restore
                ? t(`settings.backups.restoreOne.running${running.restore.kind === 'home' ? 'Home' : 'Shared'}`, {
                    name: running.restore.name,
                  })
                : running.folder
                  ? t(`settings.backups.running.${running.folder.kind}`, running.folder)
                  : t(`settings.backups.running.${running.part}`)}
            </p>
            {running.restore && <p>{t(`settings.backups.restoreOne.running.${running.restore.part}`)}</p>}
            <p className="supporting">
              {running.by
                ? t('settings.backups.running.startedBy', { time: backupTime(running.startedAt), name: running.by })
                : t('settings.backups.running.started', { time: backupTime(running.startedAt) })}
            </p>
          </div>
          {running.restore?.part !== 'swap' && (
            <Button onClick={onStop} busy={stopping}>
              {t('settings.backups.running.stop')}
            </Button>
          )}
        </div>
      </Notice>
    );
  const lastGood = last
    ? t('settings.backups.lastGood', { time: backupTime(last.createdAt) })
    : t('settings.backups.noneGood');
  const next = view.nextAt
    ? t('settings.backups.next', { time: backupTime(view.nextAt) })
    : !view.schedule && t('settings.backups.nextOff');
  if (!folder.ready)
    return (
      <Notice tone="error">
        <p className="label">{t('settings.backups.folder.notReady')}</p>
        <p>{t('settings.backups.folder.notReadyText')}</p>
        <p className="supporting">{lastGood}</p>
      </Notice>
    );
  if (failure)
    return (
      <Notice tone="error">
        <p className="label">{t('settings.backups.failure.title', { time: backupTime(failure.at) })}</p>
        <p>{t(`settings.backups.failure.${failure.reason}`)}</p>
        <p className="supporting">{lastGood}</p>
        <p className="supporting">{next}</p>
      </Notice>
    );
  if (!last)
    return (
      <Notice>
        <p className="label">{t('settings.backups.none')}</p>
        <p className="supporting">{t('settings.backups.noneText')}</p>
        <p className="supporting">{next}</p>
      </Notice>
    );
  if (last.skipped.length > 0)
    return (
      <Notice tone="warning">
        <p className="label">{t('settings.backups.skipped.title', { time: backupTime(last.createdAt) })}</p>
        <p>{t('settings.backups.skipped.text')}</p>
        <ul className="list-plain">
          {last.skipped.map(({ kind, name }, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: two may have the same name
            <li key={index}>{t(`settings.backups.skipped.${kind}`, { name })}</li>
          ))}
        </ul>
        <p className="supporting">{t('settings.backups.skipped.after')}</p>
        <p className="supporting">{next}</p>
      </Notice>
    );
  return (
    <Notice tone="success">
      <p className="label">{t('settings.backups.last', { time: backupTime(last.createdAt) })}</p>
      <p className="supporting">{t('settings.backups.lastText', { size: formatBytes(last.bytes) })}</p>
      <p className="supporting">{next}</p>
    </Notice>
  );
}

// How the last restore of a computer ended, until an admin closes it.
function Restored({ view, onClose, busy }: { view: BackupsView; onClose: () => void; busy: boolean }) {
  const { t } = useTranslation();
  const { restored } = view;
  if (!restored || view.running?.restore) return null;
  const { kind, name, state } = restored;
  const which = kind === 'home' ? 'Home' : 'Shared';
  return (
    <Notice tone={state === 'done' ? 'success' : 'error'}>
      <p className="label">
        {state === 'done'
          ? t(`settings.backups.restoreOne.done${which}`, { name, time: backupTime(restored.from) })
          : t(`settings.backups.restoreOne.failed${which}`, { name })}
      </p>
      {state === 'broken' && <p>{t('settings.backups.restoreOne.broken')}</p>}
      {state === 'failed' && (
        <>
          <p>{t(`settings.backups.restoreOne.reason.${restored.reason ?? 'failed'}`)}</p>
          <p className="supporting">{t('settings.backups.restoreOne.unchanged')}</p>
        </>
      )}
      {state !== 'failed' && restored.saved && <p className="supporting">{t('settings.backups.restoreOne.saved')}</p>}
      {state !== 'broken' && (
        <div>
          <Button onClick={onClose} busy={busy}>
            {t('settings.backups.restoreOne.close')}
          </Button>
        </div>
      )}
    </Notice>
  );
}

// Which computer or shared folder, from which backup; then what that replaces. `from`: the backup whose menu opened it.
function RestoreComputerDialog({
  view,
  from,
  onClose,
  onStarted,
}: {
  view: BackupsView;
  from: BackupView | null;
  onClose: () => void;
  onStarted: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const holds = (backup: BackupView, id: string) => backup.folders.find((folder) => folder.id === id);
  const listed = from ? [from] : view.backups;
  const choices = [
    ...new Map(listed.flatMap((backup) => backup.folders.map((folder) => [folder.id, folder] as const))).values(),
  ].sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
  const [chosen, setChosen] = useState(choices[0]?.id ?? '');
  const [backupId, setBackupId] = useState(from?.id ?? '');
  const [sure, setSure] = useState(from?.beforeRestore ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const target = choices.find((choice) => choice.id === chosen);
  const backups = view.backups.filter((backup) => holds(backup, chosen));
  // Not the state before an earlier restore, unless it is chosen. The backup of a menu is never another one.
  const usual = backups.find((each) => !each.beforeRestore) ?? backups[0];
  const backup = backups.find((each) => each.id === backupId) ?? (from ? undefined : usual);
  const gone = !target || !backup;
  useEffect(() => {
    if (gone) onClose();
  }, [gone, onClose]);
  if (gone) return null;
  const home = target.kind === 'home';
  const restore = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('POST', `${API}/${backup.id}/restore`, { kind: target.kind, id: target.id });
      await onStarted();
      onClose();
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  };
  if (sure)
    return (
      <Dialog
        open
        title={t(`settings.backups.restoreOne.confirm${home ? 'Home' : 'Shared'}`, { name: target.name })}
        onClose={onClose}
        busy={busy}
      >
        <p>{t('settings.backups.restoreOne.replaces', { time: backupTime(backup.createdAt) })}</p>
        <p>{t('settings.backups.restoreOne.saves')}</p>
        <p>
          {home
            ? t('settings.backups.restoreOne.worksHome', { name: target.name })
            : t('settings.backups.restoreOne.worksShared')}
        </p>
        <p className="supporting">{t('settings.backups.restoreOne.sudo')}</p>
        {error && <Notice tone="error">{error}</Notice>}
        <div className="row spread">
          <Button variant="quiet" onClick={from?.beforeRestore ? onClose : () => setSure(false)} disabled={busy}>
            {from?.beforeRestore ? t('common.cancel') : t('settings.backups.restoreOne.goBack')}
          </Button>
          <Button variant="danger" onClick={restore} busy={busy}>
            {t('settings.backups.restoreOne.confirm')}
          </Button>
        </div>
      </Dialog>
    );
  return (
    <Dialog open title={t('settings.backups.restoreOne.action')} onClose={onClose}>
      <Field
        label={t('settings.backups.restoreOne.which')}
        hint={
          target.assistants.length > 0 &&
          t('settings.backups.restoreOne.usedBy', { names: formatList(target.assistants) })
        }
      >
        {(props) => (
          <select {...props} className="select" value={chosen} onChange={(event) => setChosen(event.target.value)}>
            {choices.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.kind === 'home'
                  ? t('settings.backups.restoreOne.home', choice)
                  : t('settings.backups.restoreOne.shared', choice)}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label={t('settings.backups.restoreOne.from')}>
        {(props) => (
          <select
            {...props}
            className="select"
            value={backup.id}
            disabled={from !== null}
            onChange={(event) => setBackupId(event.target.value)}
          >
            {backups.map((each) => (
              <option key={each.id} value={each.id}>
                {t(
                  each.beforeRestore
                    ? 'settings.backups.restoreOne.backupBefore'
                    : 'settings.backups.restoreOne.backup',
                  {
                    time: backupTime(each.createdAt),
                    size: formatBytes(holds(each, chosen)?.bytes ?? 0),
                  },
                )}
              </option>
            ))}
          </select>
        )}
      </Field>
      <div className="row spread">
        <Button variant="quiet" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button variant="primary" onClick={() => setSure(true)}>
          {t('settings.backups.restoreOne.next')}
        </Button>
      </div>
    </Dialog>
  );
}

// The names of the days, from Sunday: 1 January 2023 was one.
const weekdays = () =>
  Array.from({ length: 7 }, (_, day) =>
    formatDate(new Date(Date.UTC(2023, 0, day + 1)), { timeZone: 'UTC', weekday: 'long' }),
  );
const HOW_OFTEN = ['off', 'day', 'week', 'month'] as const;

function ScheduleFields({
  value,
  every,
  timeZone,
  onChange,
}: {
  value: BackupSchedule;
  every: (typeof HOW_OFTEN)[number];
  timeZone: string;
  onChange: (every: (typeof HOW_OFTEN)[number], value: BackupSchedule) => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <SegmentedChoice
        label={t('settings.backups.schedule.title')}
        options={HOW_OFTEN.map((each) => ({ value: each, label: t(`settings.backups.schedule.${each}`) }))}
        value={every}
        onChange={(chosen) => onChange(chosen, value)}
      />
      {every === 'week' && (
        <Field label={t('settings.backups.schedule.weekday')}>
          {(props) => (
            <select
              {...props}
              className="select"
              value={value.weekday}
              onChange={(event) => onChange(every, { ...value, weekday: Number(event.target.value) })}
            >
              {weekdays().map((name, day) => (
                <option key={name} value={day}>
                  {name}
                </option>
              ))}
            </select>
          )}
        </Field>
      )}
      {every === 'month' && (
        <Field
          label={t('settings.backups.schedule.monthDay')}
          error={value.day >= 1 && value.day <= 28 ? null : t('settings.backups.schedule.monthDayBad')}
        >
          {(props) => (
            <input
              {...props}
              className="input narrow"
              inputMode="numeric"
              value={value.day || ''}
              onChange={(event) => onChange(every, { ...value, day: Number.parseInt(event.target.value, 10) || 0 })}
            />
          )}
        </Field>
      )}
      {every !== 'off' && (
        <Field
          label={t('settings.backups.schedule.time')}
          hint={t('settings.backups.schedule.zone', { zone: timeZone })}
          error={value.time ? null : t('settings.backups.schedule.timeBad')}
        >
          {(props) => (
            <input
              {...props}
              className="input narrow"
              type="time"
              value={value.time}
              onChange={(event) => onChange(every, { ...value, time: event.target.value })}
            />
          )}
        </Field>
      )}
    </>
  );
}

// "Every day at 3:00 AM". The time is the server's: its time zone is named when the person is in another one.
function planText({ schedule, timeZone }: BackupsView): string {
  if (!schedule) return i18n.t('settings.backups.lines.off');
  const time = formatDate(`2023-01-01T${schedule.time}Z`, { timeZone: 'UTC', timeStyle: 'short' });
  const plan = i18n.t(`settings.backups.lines.${schedule.every}`, {
    time,
    weekday: weekdays()[schedule.weekday] ?? '',
    day: schedule.day,
  });
  return timeZone === Intl.DateTimeFormat().resolvedOptions().timeZone
    ? plan
    : i18n.t('settings.backups.lines.zoned', { plan, zone: timeZone });
}

type Line = 'schedule' | 'keep' | 'computers';

// One line of the settings, changed by itself.
function LineDialog({
  line,
  view,
  onClose,
  onSaved,
}: {
  line: Line;
  view: BackupsView;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const [every, setEvery] = useState<(typeof HOW_OFTEN)[number]>(view.schedule?.every ?? 'off');
  const [planned, setPlanned] = useState(view.schedule ?? FIRST_BACKUP_SCHEDULE);
  const [keep, setKeep] = useState(String(view.keep));
  const [computers, setComputers] = useState(view.computers ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dayBad = planned.day < 1 || planned.day > 28;
  // A day that is wrong matters only while its field shows.
  const day = dayBad && every !== 'month' ? FIRST_BACKUP_SCHEDULE.day : planned.day;
  const schedule = every === 'off' ? null : { ...planned, every, day };
  const planBad = schedule !== null && (!schedule.time || (every === 'month' && dayBad));
  const count = Number(keep);
  const keepBad = !Number.isInteger(count) || count < 1 || count > BACKUPS_KEEP_MAX;
  const bad = line === 'schedule' ? planBad : line === 'keep' && keepBad;
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (bad) return;
    setBusy(true);
    setError(null);
    try {
      // Only this line changes: the server keeps the others as they are saved.
      const now = await api<BackupsView>('GET', API);
      await api('PUT', API, {
        keep: line === 'keep' ? count : now.keep,
        computers: line === 'computers' ? computers : (now.computers ?? true),
        ...(line === 'schedule' && { schedule }),
      });
      await onSaved();
      onClose();
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  };
  return (
    <Dialog open title={t(`settings.backups.lines.titles.${line}`)} onClose={onClose} busy={busy}>
      <form className="stack" onSubmit={save} noValidate>
        {line === 'schedule' && (
          <ScheduleFields
            value={planned}
            every={every}
            timeZone={view.timeZone}
            onChange={(chosen, value) => {
              setEvery(chosen);
              setPlanned(value);
            }}
          />
        )}
        {line === 'keep' && (
          <Field
            label={t('settings.backups.keep')}
            hint={t('settings.backups.keepHint')}
            error={keepBad ? t('settings.backups.keepBad', { max: BACKUPS_KEEP_MAX }) : null}
          >
            {(props) => (
              <input
                {...props}
                className="input narrow"
                inputMode="numeric"
                value={keep}
                onChange={(event) => setKeep(event.target.value)}
              />
            )}
          </Field>
        )}
        {line === 'computers' && (
          <div>
            <label className="check">
              <input type="checkbox" checked={computers} onChange={(event) => setComputers(event.target.checked)} />
              {t('settings.backups.computers')}
            </label>
            <p className="supporting">{t('settings.backups.computersHint')}</p>
          </div>
        )}
        {error && <Notice tone="error">{error}</Notice>}
        <div className="row spread">
          <Button variant="quiet" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" variant="primary" busy={busy} disabled={bad}>
            {t('common.save')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

// What is set once, after what the page is opened for: a line for each.
function SettingsSection({
  view,
  onChange,
  onShowKey,
}: {
  view: BackupsView;
  onChange: (line: Line) => void;
  onShowKey: () => void;
}) {
  const { t } = useTranslation();
  const { folder } = view;
  const id = useId();
  const [open, setOpen] = useState(false);
  const lines: { line: Line; icon: LucideIcon; text: string }[] = [
    { line: 'schedule', icon: CalendarClock, text: planText(view) },
    { line: 'keep', icon: Layers, text: t('settings.backups.lines.keep', { count: view.keep }) },
    ...(view.computers === null
      ? []
      : [
          {
            line: 'computers' as const,
            icon: Laptop,
            text: t(view.computers ? 'settings.backups.lines.withComputers' : 'settings.backups.lines.serverOnly'),
          },
        ]),
  ];
  return (
    <section className="stack-8">
      <h2>{t('settings.backups.settings')}</h2>
      <div className="card row-card">
        {lines.map(({ line, icon: Icon, text }) => (
          <button key={line} type="button" className="row-card-row" onClick={() => onChange(line)}>
            <Icon size={18} aria-hidden="true" />
            <span className="grow tight">
              <span className="supporting">{t(`settings.backups.lines.titles.${line}`)}</span>
              <span className="label">{text}</span>
            </span>
            <ChevronRight size={16} className="flip-rtl" aria-hidden="true" />
          </button>
        ))}
        <div className="backup-line">
          <Folder size={18} aria-hidden="true" />
          <div className="grow tight">
            <span className="supporting">{t('settings.backups.folder.title')}</span>
            <span className="label backup-path" dir="ltr">
              {folder.path}
            </span>
            {folder.freeBytes !== null && (
              <span className="supporting">
                {t('settings.backups.folder.free', { size: formatBytes(folder.freeBytes) })}
              </span>
            )}
            <p id={id} className="supporting" hidden={!open}>
              {t('settings.backups.folder.change')}
            </p>
          </div>
          <Button aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
            {t(open ? 'settings.backups.restore.hide' : 'settings.backups.folder.how')}
          </Button>
        </div>
        <div className="backup-line">
          <KeyRound size={18} aria-hidden="true" />
          <div className="grow tight">
            <span className="label">{t('settings.backups.key.title')}</span>
            <span className="supporting">{t('settings.backups.key.text')}</span>
          </div>
          <Button onClick={onShowKey}>{t('settings.backups.key.show')}</Button>
        </div>
      </div>
    </section>
  );
}

// The whole server is restored with a command on its machine: it must also work when Yana does not start.
function RestoreSection({
  view,
  newest,
  onRestore,
}: {
  view: BackupsView;
  newest: BackupView | undefined;
  onRestore: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const held = view.backups.some((backup) => backup.folders.length > 0);
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<boolean | null>(null);
  const path = `${view.folder.path.replace(/\/$/, '')}/${newest?.id ?? '2026-01-31-0300'}`;
  const command = `./install.sh restore ${/^[\w./-]+$/.test(path) ? path : `"${path}"`}`;
  return (
    <section className="stack-8">
      <h2>{t('settings.backups.restore.title')}</h2>
      <div className="card row-card">
        {view.computers !== null && (
          <div className="backup-line">
            <Monitor size={18} aria-hidden="true" />
            <div className="grow tight">
              <h3 className="label">{t('settings.backups.restoreOne.title')}</h3>
              <p className="supporting">{t('settings.backups.restoreOne.text')}</p>
              {!held && <p className="supporting">{t('settings.backups.restoreOne.none')}</p>}
            </div>
            {held && (
              <Button onClick={onRestore} disabled={view.running !== null}>
                {t('settings.backups.restoreOne.confirm')}
              </Button>
            )}
          </div>
        )}
        <div className="backup-line">
          <Server size={18} aria-hidden="true" />
          <div className="grow tight">
            <h3 className="label">{t('settings.backups.restore.server')}</h3>
            <p className="supporting">{t('settings.backups.restore.text')}</p>
          </div>
          <Button aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
            {t(open ? 'settings.backups.restore.hide' : 'settings.backups.restore.how')}
          </Button>
        </div>
        <div id={id} className="stack-8 backup-how" hidden={!open}>
          <p>{t('settings.backups.restore.newMachine')}</p>
          <p>{t(newest ? 'settings.backups.restore.run' : 'settings.backups.restore.runNone')}</p>
          <p className="command-box" dir="ltr">
            {command}
          </p>
          <div className="row">
            <Button onClick={async () => setCopied(await copyText(command))}>
              <Copy size={16} aria-hidden="true" />
              {t('settings.backups.restore.copy')}
            </Button>
            <span className="supporting" role="status">
              {copied === true && t('settings.backups.restore.copied')}
              {copied === false && t('settings.backups.restore.copyFailed')}
            </span>
          </div>
          <p>{t('settings.backups.restore.key')}</p>
        </div>
      </div>
    </section>
  );
}

export function BackupsPage() {
  const { t } = useTranslation();
  const [dialog, setDialog] = useState<'on' | 'key' | null>(null);
  const [deleting, setDeleting] = useState<BackupView | null>(null);
  const status = useRef<HTMLDivElement>(null);
  const [restoring, setRestoring] = useState<{ from: BackupView | null } | null>(null);
  const [line, setLine] = useState<Line | null>(null);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<'run' | 'stop' | 'delete' | 'close' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ['settings', 'backups'],
    queryFn: () => api<BackupsView>('GET', API),
    refetchInterval: (current) => (current.state.data?.running ? FOLLOW_MS : false),
  });
  const view = query.data;
  // The mark in the menus follows what this page shows.
  const client = useQueryClient();
  const attention = view?.attention;
  useEffect(() => {
    if (attention !== undefined) client.setQueryData(BACKUPS_ATTENTION, { attention });
  }, [client, attention]);
  const act = async (what: 'run' | 'stop' | 'delete' | 'close', method: string, path: string) => {
    setBusy(what);
    setError(null);
    try {
      await api(method, path);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      await query.refetch();
      setBusy(null);
    }
  };
  const page = {
    group: 'server' as const,
    groupName: t('settings.groups.server'),
    title: t('settings.pages.server.backups'),
    intro: t('settings.backups.intro'),
  };
  if (!view)
    return (
      <SettingsPage {...page}>
        {query.error ? (
          <LoadProblem
            error={query.error}
            title={t('settings.backups.loadFailed')}
            busy={query.isFetching}
            onRetry={() => void query.refetch()}
          />
        ) : (
          <Loading label={t('settings.backups.loading')} page />
        )}
      </SettingsPage>
    );
  if (!view.on)
    return (
      <SettingsPage {...page}>
        <div className="card stack">
          <div className="stack-4">
            <h2>{t('settings.backups.off')}</h2>
            <p>{t('settings.backups.offText')}</p>
          </div>
          <div>
            <Button variant="primary" onClick={() => setDialog('on')}>
              {t('settings.backups.turnOn')}
            </Button>
          </div>
        </div>
        {dialog === 'on' && <TurnOnDialog onClose={() => setDialog(null)} onDone={() => query.refetch()} />}
      </SettingsPage>
    );
  const { folder } = view;
  return (
    <SettingsPage
      {...page}
      action={
        <Button
          busy={busy === 'run' || view.running !== null}
          disabled={!folder.ready}
          onClick={() => void act('run', 'POST', `${API}/run`)}
        >
          {view.running?.restore
            ? t('settings.backups.restoreOne.button')
            : view.running
              ? t('settings.backups.running.button')
              : t('settings.backups.now')}
        </Button>
      }
    >
      <div className="stack-8" ref={status}>
        {error && <Notice tone="error">{error}</Notice>}
        <Restored view={view} busy={busy === 'close'} onClose={() => void act('close', 'DELETE', `${API}/restored`)} />
        <State view={view} stopping={busy === 'stop'} onStop={() => void act('stop', 'POST', `${API}/stop`)} />
      </div>

      <section className="stack-8">
        <h2>{t('settings.backups.list')}</h2>
        {view.backups.length === 0 ? (
          <p className="supporting">{t('settings.backups.listEmpty')}</p>
        ) : (
          <ul className="list backup-list">
            {(all ? view.backups : view.backups.slice(0, FIRST_SHOWN)).map((backup) => {
              const time = backupTime(backup.createdAt);
              return (
                <li key={backup.id}>
                  <span className="vault-icon">
                    <DatabaseBackup size={18} aria-hidden="true" />
                  </span>
                  <span className="vault-row-text">
                    <span className="label">{time}</span>
                    <span className="supporting">
                      {(backup.beforeRestore
                        ? [
                            t('settings.backups.beforeRestore'),
                            backup.folders[0]
                              ? t(`settings.backups.skipped.${backup.folders[0].kind}`, {
                                  name: backup.folders[0].name,
                                })
                              : t('settings.backups.deletedComputer'),
                            formatBytes(backup.bytes),
                          ]
                        : [
                            backup.by
                              ? t('settings.backups.madeBy', { name: backup.by })
                              : t('settings.backups.automatic'),
                            backup.computers === null
                              ? view.computers !== null && t('settings.backups.holdsServer')
                              : t('settings.backups.holds', { count: backup.computers }),
                            formatBytes(backup.bytes),
                          ]
                      )
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                  <RowMenu
                    label={t('settings.backups.more', { time })}
                    items={[
                      ...(view.computers !== null && backup.folders.length > 0 && !view.running
                        ? [
                            {
                              label: t(
                                backup.beforeRestore
                                  ? 'settings.backups.restoreOne.back'
                                  : 'settings.backups.restoreOne.fromThis',
                              ),
                              onSelect: () => setRestoring({ from: backup }),
                            },
                          ]
                        : []),
                      { label: t('settings.backups.delete.action'), danger: true, onSelect: () => setDeleting(backup) },
                    ]}
                  />
                </li>
              );
            })}
          </ul>
        )}
        {!all && view.backups.length > FIRST_SHOWN && (
          <div>
            <Button onClick={() => setAll(true)}>
              {t('settings.backups.showAll', { count: view.backups.length })}
            </Button>
          </div>
        )}
        {view.others > 0 && <p className="supporting">{t('settings.backups.others', { count: view.others })}</p>}
      </section>

      <RestoreSection
        view={view}
        newest={view.backups.find((backup) => !backup.beforeRestore)}
        onRestore={() => setRestoring({ from: null })}
      />
      <SettingsSection view={view} onChange={setLine} onShowKey={() => setDialog('key')} />
      {line && <LineDialog line={line} view={view} onClose={() => setLine(null)} onSaved={() => query.refetch()} />}
      {restoring && (
        <RestoreComputerDialog
          view={view}
          from={restoring.from}
          onClose={() => setRestoring(null)}
          onStarted={async () => {
            await query.refetch();
            // The progress is at the top, the button further down.
            status.current?.scrollIntoView({ block: 'center' });
          }}
        />
      )}

      {dialog === 'key' && <ShowKeyDialog onClose={() => setDialog(null)} />}
      <ConfirmDialog
        open={deleting !== null}
        title={t('settings.backups.delete.title')}
        body={<p>{t('settings.backups.delete.text', { time: deleting ? backupTime(deleting.createdAt) : '' })}</p>}
        confirmLabel={t('settings.backups.delete.action')}
        busy={busy === 'delete'}
        onClose={() => setDeleting(null)}
        onConfirm={async () => {
          if (deleting) await act('delete', 'DELETE', `${API}/${deleting.id}`);
          setDeleting(null);
        }}
      />
    </SettingsPage>
  );
}
