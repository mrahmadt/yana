import type { WatchChoice, WatchSettings } from '@app/contracts';
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { errorText } from '../api';
import { Loading } from '../components/loading';
import { ConfirmDialog, Dialog, Disclosure, RowMenu } from '../components/overlay';
import { Button, Notice, Switch } from '../components/ui';
import { isolate } from '../i18n/format';
import type { PhoneBridge } from './bridge';
import { connectWatch, disconnectWatch, readWatch, saveWatchButtons, watchButtons } from './watch';

type Change = 'connect' | { disconnect: string } | { buttons: WatchChoice[] };

export function WatchSettingsSection({ phone, userId }: { phone: PhoneBridge; userId: string }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const key = ['phone-watch', userId];
  const current = useRef(true);
  const [removing, setRemoving] = useState<string | null>(null);
  // A new page must not read a provisional link while the previous one still waits for acknowledgement.
  const busy = useIsMutating({ mutationKey: key }) > 0;
  const watch = useQuery({
    queryKey: key,
    queryFn: () => readWatch(phone),
    enabled: !busy,
    refetchOnWindowFocus: true,
    gcTime: 0,
  });
  useEffect(() => {
    current.current = true;
    const refresh = () => void client.invalidateQueries({ queryKey: ['phone-watch', userId] });
    window.addEventListener('yana-watch', refresh);
    return () => {
      current.current = false;
      window.removeEventListener('yana-watch', refresh);
    };
  }, [client, userId]);
  const change = useMutation({
    mutationKey: key,
    networkMode: 'always',
    onMutate: () => client.cancelQueries({ queryKey: key }),
    mutationFn: async (action: Change) => {
      if (action === 'connect') return { link: await connectWatch(phone, userId, () => current.current) };
      if ('buttons' in action) return saveWatchButtons(action.buttons);
      await disconnectWatch(phone, action.disconnect);
      return { link: null };
    },
    onSuccess: (saved) => {
      client.setQueryData<typeof watch.data>(key, (old) => old && { ...old, ...saved });
    },
    onError: () => void client.invalidateQueries({ queryKey: key }),
  });
  const apply = (action: Change) => {
    if (!client.isMutating({ mutationKey: key })) change.mutate(action);
  };

  const { data } = watch;
  if (data === null || (data?.status === 'unsupported' && !data.link)) return null;
  if (!data && !watch.error) return <Loading shape="rows" label={t('settings.watch.title')} />;
  const link = data?.link;
  return (
    <section className="stack" aria-labelledby="apple-watch">
      <div className="row spread">
        <h2 id="apple-watch">{t('settings.watch.title')}</h2>
        {link && <span className="status passed">{t('settings.watch.enabled')}</span>}
      </div>
      {watch.error && (
        <Notice tone="error">
          <p>{errorText(watch.error)}</p>
          <div>
            <Button busy={watch.isFetching} disabled={busy} onClick={() => void watch.refetch()}>
              {t('pageState.tryAgain')}
            </Button>
          </div>
        </Notice>
      )}
      {change.error && <Notice tone="error">{errorText(change.error)}</Notice>}
      {data?.status === 'insecure' && <p className="supporting">{t('settings.watch.insecure')}</p>}
      {data && (link || data.status === 'available') && (
        <>
          {link ? (
            <>
              <RoutineButtons settings={data} busy={busy} onChange={(buttons) => apply({ buttons })} />
              <Disclosure label={t('settings.watch.details')}>
                <p>{t('settings.watch.access')}</p>
                <p>{t('settings.watch.recovery')}</p>
              </Disclosure>
            </>
          ) : (
            <div className="stack-8">
              <p className="supporting">{t('settings.watch.access')}</p>
              <p>{t('settings.watch.setup')}</p>
            </div>
          )}
          <div>
            <Button
              variant={link ? 'danger-outline' : 'primary'}
              busy={change.isPending && (change.variables === 'connect' || 'disconnect' in change.variables)}
              disabled={busy}
              onClick={() => (link ? setRemoving(link) : apply('connect'))}
            >
              {t(link ? 'settings.watch.disconnect' : 'settings.watch.connect')}
            </Button>
          </div>
        </>
      )}
      <ConfirmDialog
        open={!!removing && removing === link}
        title={t('settings.watch.disconnectTitle')}
        body={<p>{t('settings.watch.disconnectText')}</p>}
        confirmLabel={t('settings.watch.disconnect')}
        onClose={() => setRemoving(null)}
        onConfirm={() => {
          if (removing) apply({ disconnect: removing });
          setRemoving(null);
        }}
      />
    </section>
  );
}

function RoutineButtons({
  settings: { buttons, routines },
  busy,
  onChange,
}: {
  settings: WatchSettings;
  busy: boolean;
  onChange: (buttons: WatchChoice[]) => void;
}) {
  const { t } = useTranslation();
  const [choosing, setChoosing] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  // Saving disables the opener. The last addition or a removal can also remove it.
  useEffect(() => {
    const target = returnTo.current;
    if (busy || !target) return;
    returnTo.current = null;
    if (document.activeElement === document.body) (target.isConnected ? target : heading.current)?.focus();
  }, [busy]);
  const available = routines.filter((routine) => !buttons.some((button) => button.id === routine.id));
  return (
    <div className="stack-8" aria-busy={busy || undefined}>
      <div className="row spread">
        <h3 className="label" ref={heading} tabIndex={-1}>
          {t('settings.watch.buttons')}
        </h3>
        {available.length > 0 && (
          <Button ref={add} variant="tonal" disabled={busy} onClick={() => setChoosing(true)} aria-haspopup="dialog">
            <Plus aria-hidden="true" />
            {t('settings.watch.add')}
          </Button>
        )}
      </div>
      {!buttons.length && (
        <p className="supporting">{t(routines.length ? 'settings.watch.noneChosen' : 'settings.watch.empty')}</p>
      )}
      {buttons.length > 0 && (
        <ol className="card list" style={{ paddingInline: 'var(--space-16)' }}>
          {buttons.map(({ id, confirm }, index) => {
            const routine = routines.find((row) => row.id === id);
            if (!routine) return null;
            const edit = (change: 'up' | 'down' | 'remove' | boolean) => {
              returnTo.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
              onChange(watchButtons(buttons, id, change));
            };
            return (
              <li key={id}>
                <fieldset className="plain-fieldset grow stack-4" aria-labelledby={`watch-routine-${id}`}>
                  <div className="row nowrap">
                    <div className="grow" id={`watch-routine-${id}`} style={{ overflowWrap: 'anywhere' }}>
                      <p className="label" dir="auto">
                        {routine.name}
                      </p>
                      <p className="supporting">
                        <bdi>{routine.assistant}</bdi>
                      </p>
                    </div>
                    <RowMenu
                      label={t('routines.moreActions', { name: isolate(routine.name) })}
                      disabled={busy}
                      items={[
                        ...(index > 0 ? [{ label: t('settings.watch.up'), onSelect: () => edit('up') }] : []),
                        ...(index < buttons.length - 1
                          ? [{ label: t('settings.watch.down'), onSelect: () => edit('down') }]
                          : []),
                        {
                          label: t('settings.watch.remove'),
                          danger: true,
                          atOnce: true,
                          onSelect: () => edit('remove'),
                        },
                      ]}
                    />
                  </div>
                  <Switch label={t('settings.watch.confirm')} checked={confirm} disabled={busy} onChange={edit} />
                </fieldset>
              </li>
            );
          })}
        </ol>
      )}
      {choosing && (
        <Dialog open title={t('settings.watch.choose')} onClose={() => setChoosing(false)} className="sheet">
          <ul className="card row-card">
            {available.map(({ id, name, assistant }) => (
              <li key={id}>
                <button
                  type="button"
                  className="row-card-row"
                  disabled={busy}
                  onClick={() => {
                    returnTo.current = add.current;
                    setChoosing(false);
                    onChange(watchButtons(buttons, id, 'add'));
                  }}
                >
                  <span className="grow stack-4" style={{ overflowWrap: 'anywhere' }}>
                    <bdi className="label">{name}</bdi>
                    <bdi className="supporting">{assistant}</bdi>
                  </span>
                  <Plus aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </Dialog>
      )}
    </div>
  );
}
