import type {
  SpeechAccount,
  SpeechModel,
  SpeechOverview,
  SpeechPage,
  SpeechSelection,
  SpeechUsage,
} from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { Dialog } from '../components/overlay';
import { Button, Field, Notice } from '../components/ui';
import { formatDate, formatNumber, isolate } from '../i18n/format';

function Usage({ data }: { data: SpeechUsage & { minutes: number } }) {
  const { t } = useTranslation();
  return (
    <p className="supporting">
      {t('plugins.speech.usage', {
        used: formatNumber(data.usedMs / 60000, { maximumFractionDigits: 1 }),
        minutes: formatNumber(data.minutes),
      })}
      {data.uncertain > 0 && ` ${t('plugins.speech.failed', { total: formatNumber(data.uncertain) })}`}
    </p>
  );
}
const settings = '/api/ai/plugin-speech';
export function SpeechAdmin() {
  const query = useQuery({ queryKey: [settings], queryFn: () => api<SpeechOverview>('GET', settings) });
  const data = query.data;
  if (!data?.model) return null;
  return <AdminForm key={data.version} data={data} model={data.model} refresh={() => query.refetch()} />;
}
function AdminForm({
  data,
  model,
  refresh,
}: {
  data: SpeechOverview;
  model: SpeechModel;
  refresh: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (form: HTMLFormElement, enabled: boolean) => {
    const fields = new FormData(form);
    setBusy(true);
    setError('');
    try {
      await api('PUT', settings, {
        version: data.version,
        enabled,
        minutes: enabled ? Number(fields.get('minutes')) : data.minutes,
      });
      await refresh();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        void submit(e.currentTarget, true);
      }}
    >
      <h2>{t('plugins.speech.admin')}</h2>
      <p>{t('plugins.speech.model', { model: isolate(model.name), destination: isolate(model.destination) })}</p>
      <Field label={t('plugins.speech.minutes')}>
        {(props) => (
          <input
            {...props}
            className="input"
            name="minutes"
            type="number"
            required
            min={1}
            max={1000000}
            defaultValue={data.minutes}
          />
        )}
      </Field>
      <p className="supporting">{t('plugins.speech.limits')}</p>
      <Usage data={data} />
      {error && <Notice tone="error">{error}</Notice>}
      <div className="row">
        {data.enabled && (
          <Button
            disabled={busy}
            onClick={(e) => {
              if (e.currentTarget.form) void submit(e.currentTarget.form, false);
            }}
          >
            {t('plugins.speech.disable')}
          </Button>
        )}
        <Button variant="primary" type="submit" busy={busy}>
          {t(data.enabled ? 'common.save' : 'plugins.speech.enable')}
        </Button>
      </div>
    </form>
  );
}

export function AccountSpeech({
  installation,
  account,
  label,
}: {
  installation: string;
  account: string;
  label: string;
}) {
  const { t } = useTranslation();
  const path = `/api/plugins/managed/${installation}/accounts/${account}/speech`;
  const query = useQuery({ queryKey: [path], queryFn: () => api<SpeechAccount>('GET', path) });
  const [open, setOpen] = useState(false);
  const data = query.data;
  if (!data || (!data.available && !data.generation)) return null;
  return (
    <section className="stack-8">
      <h2>
        {t('plugins.speech.title')} · <bdi>{label || t('plugins.accounts.unlabelled')}</bdi>
      </h2>
      <Usage data={data} />
      {data.generation && data.mode === 'off' ? (
        <p role="status">{t('plugins.speech.pending')}</p>
      ) : (
        <div>
          <Button onClick={() => setOpen(true)}>{t(`plugins.speech.${data.mode}`)}</Button>
        </div>
      )}
      {open && (
        <Consent
          key={`${data.version}:${data.revision}:${data.generation}`}
          data={data}
          path={path}
          label={label}
          close={() => setOpen(false)}
          refresh={() => query.refetch()}
        />
      )}
    </section>
  );
}

function Consent({
  data,
  path,
  label,
  close,
  refresh,
}: {
  data: SpeechAccount;
  path: string;
  label: string;
  close: () => void;
  refresh: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<SpeechSelection['mode']>('off');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [page, setPage] = useState<SpeechPage>();
  const [rooms, setRooms] = useState<string[]>([]);
  const [note, setNote] = useState<SpeechPage['items'][number]>();
  const load = async () => {
    setBusy(true);
    setError('');
    try {
      const next = await api<SpeechPage>('POST', `${path}/choices`, {
        kind: mode === 'manual' ? 'notes' : 'rooms',
        cursor: page?.cursor,
      });
      const items = page?.items ?? [];
      setPage({ ...next, items: [...items, ...next.items.filter((n) => !items.some((i) => i.id === n.id))] });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    setBusy(true);
    const selection =
      mode === 'manual'
        ? { mode, sourceId: note?.id, revision: note?.revision, durationMs: note?.durationMs }
        : mode === 'selected'
          ? { mode, rooms }
          : { mode };
    try {
      await api('PUT', path, {
        generation: data.generation,
        version: data.version,
        revision: data.revision,
        selection,
      });
      await refresh();
      close();
    } catch (e) {
      setError(errorText(e));
      await refresh();
    } finally {
      setBusy(false);
    }
  };
  const describe = (item: SpeechPage['items'][number]) =>
    t('plugins.speech.note', {
      name: isolate(item.label),
      time: formatDate(new Date(item.sentAt ?? 0), { dateStyle: 'medium', timeStyle: 'short' }),
      seconds: formatNumber((item.durationMs ?? 0) / 1000),
    });
  const model = data.model;
  return (
    <Dialog open title={t('plugins.speech.title')} busy={busy} onClose={close}>
      <div className="stack">
        <bdi>{label || t('plugins.accounts.unlabelled')}</bdi>
        {!data.generation &&
          (['off', 'manual', 'selected', 'all'] as const).map((m) => (
            <label key={m} className="choice">
              <input
                type="radio"
                name="speech"
                checked={mode === m}
                disabled={busy}
                onChange={() => {
                  setMode(m);
                  setPage(undefined);
                  setNote(undefined);
                  setRooms([]);
                }}
              />
              {t(`plugins.speech.${m}`)}
            </label>
          ))}
        {(mode === 'selected' || mode === 'manual') && (
          <>
            <p className="supporting">{t('plugins.speech.metadata')}</p>
            {page?.items.map((item) =>
              mode === 'manual' ? (
                <label key={item.id} className="choice">
                  <input
                    type="radio"
                    name="note"
                    checked={note === item}
                    disabled={busy}
                    onChange={() => setNote(item)}
                  />
                  {describe(item)}
                </label>
              ) : (
                <label className="choice" key={item.id}>
                  <input
                    type="checkbox"
                    checked={rooms.includes(item.id)}
                    disabled={busy || (!rooms.includes(item.id) && rooms.length >= 100)}
                    onChange={(e) =>
                      setRooms(e.target.checked ? [...rooms, item.id] : rooms.filter((r) => r !== item.id))
                    }
                  />
                  <bdi>{item.label}</bdi>
                </label>
              ),
            )}
            {page && !page.items.length && <p>{t('plugins.speech.empty')}</p>}
            {(!page || page.cursor) && (
              <Button disabled={busy} onClick={() => void load()}>
                {t(page ? 'plugins.speech.more' : mode === 'manual' ? 'plugins.speech.notes' : 'plugins.speech.choose')}
              </Button>
            )}
          </>
        )}
        {mode === 'selected' && rooms.length > 0 && (
          <p>
            {t('plugins.speech.chats', { total: formatNumber(rooms.length) })}{' '}
            {page?.items
              .filter((item) => rooms.includes(item.id))
              .map((item) => (
                <bdi key={item.id}> · {item.label}</bdi>
              ))}
          </p>
        )}
        {(mode === 'all' || mode === 'selected') && <p>{t('plugins.speech.automatic')}</p>}
        {mode !== 'off' && (
          <p className="supporting">{t('plugins.speech.budget', { minutes: formatNumber(data.minutes) })}</p>
        )}
        {note && <strong>{describe(note)}</strong>}
        {model && (
          <p className="supporting">
            {t('plugins.speech.destination', { model: isolate(model.name), destination: isolate(model.destination) })}
          </p>
        )}
        {error && <Notice tone="error">{error}</Notice>}
        <div className="row spread">
          <Button variant="quiet" disabled={busy} onClick={close}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            busy={busy}
            disabled={
              mode === 'off' ? !data.generation : mode === 'manual' ? !note : mode === 'selected' && !rooms.length
            }
            onClick={() => void save()}
          >
            {t(
              mode === 'off'
                ? 'plugins.speech.disable'
                : mode === 'manual'
                  ? 'plugins.speech.once'
                  : 'plugins.speech.allow',
            )}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
