import { FILE_MAX_BYTES, type SpaceView } from '@app/contracts';
import { UsersRound } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate, useOutletContext } from 'react-router';
import { AssistantMark } from '../components/kite';
import { Loading } from '../components/loading';
import { PageHead } from '../components/page-head';
import { Button, Notice } from '../components/ui';
import { isolate } from '../i18n/format';
import { type SharedItem, usePhone } from '../phone/bridge';
import { giveShared, readShared, sharedText } from '../phone/shared';
import { lastChat } from '../phone/start';
import { useAssistants, useGroups } from './data';
import { FirstSpace, type ShellContext } from './shell';

// The phone app opens this page when another app shares something to Yana: the person chooses the assistant or group,
// and it waits in the message box there.
export function SharePage() {
  const { t } = useTranslation();
  const { me } = useOutletContext<ShellContext>();
  const phone = usePhone();
  const navigate = useNavigate();
  const location = useLocation();
  const [items, setItems] = useState<SharedItem[] | null>(null);
  const [problem, setProblem] = useState(false);
  const [giving, setGiving] = useState(false);

  // Also when something else is shared while the page is open: the app then opens it again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `location` is what says so.
  useEffect(() => {
    if (!phone) {
      navigate('/', { replace: true });
      return;
    }
    setProblem(false);
    phone.call('shared').then(setItems, () => setProblem(true));
  }, [phone, location]);
  // Chosen or not, it is over once the person leaves.
  useEffect(() => () => void phone?.call('shared-done').catch(() => {}), [phone]);

  if (me.spaces.length === 0) return <FirstSpace />;
  if (!items && !problem) return <Loading shape="rows" label={t('shareTo.loading')} page />;

  const files = (items ?? []).flatMap((item, index) => ('file' in item ? [{ ...item.file, index }] : []));
  const fitting = files.filter((file) => file.size <= FILE_MAX_BYTES);
  const large = files.filter((file) => file.size > FILE_MAX_BYTES);
  const text = sharedText(items ?? []);

  const give = async (ownerId: string, to: string) => {
    if (!phone || giving) return;
    setGiving(true);
    try {
      const read: File[] = [];
      for (const file of fitting) read.push(await readShared(file, await phone.call('shared-file', file.index)));
      giveShared(ownerId, { text, files: read });
      navigate(to, { replace: true });
    } catch {
      setProblem(true);
      setGiving(false);
    }
  };

  return (
    <div className="files-page">
      <div className="files-content stack-24">
        <PageHead
          title={t('shareTo.title')}
          intro={t('shareTo.intro')}
          action={
            <Button onClick={() => navigate(lastChat.path() ?? '/', { replace: true })}>{t('common.cancel')}</Button>
          }
        />
        {(problem || items?.length === 0) && (
          <Notice tone="warning">
            <p>{t('shareTo.failed')}</p>
          </Notice>
        )}
        {large.map((file) => (
          <Notice key={file.index} tone="warning">
            <p>{t('shareTo.tooLarge', { name: isolate(file.name) })}</p>
          </Notice>
        ))}
        {(text || fitting.length > 0) && (
          <>
            <div className="share-items">
              {text && <p dir="auto">{text}</p>}
              {fitting.map((file) => (
                <p key={file.index}>
                  <bdi>{file.name}</bdi>
                </p>
              ))}
            </div>
            {me.spaces.map((space) => (
              <ShareSpace key={space.id} space={space} named={me.spaces.length > 1} busy={giving} onChoose={give} />
            ))}
          </>
        )}
      </div>
    </div>
  );
}

function ShareSpace({
  space,
  named,
  busy,
  onChoose,
}: {
  space: SpaceView;
  named: boolean;
  busy: boolean;
  onChoose: (ownerId: string, to: string) => void;
}) {
  const { t } = useTranslation();
  const assistants = useAssistants(space.id);
  const groups = useGroups(space.id);
  const row = (id: string, name: string, mark: ReactNode, to: string) => (
    <button key={id} type="button" className="nav-row chat-row" disabled={busy} onClick={() => onChoose(id, to)}>
      {mark}
      <span className="nav-name chat-row-name">{name}</span>
    </button>
  );
  return (
    <section className="chat-rows" aria-label={space.name}>
      {named && <h2>{space.name}</h2>}
      {assistants.isPending && <Loading shape="rows" label={t('sidebar.loadingAssistants')} />}
      {assistants.data?.map((assistant) =>
        row(
          assistant.id,
          assistant.name,
          <AssistantMark assistant={{ ...assistant, newest: null }} size="small" />,
          `/s/${space.id}/a/${assistant.id}`,
        ),
      )}
      {groups.data?.map((group) =>
        row(
          group.id,
          group.name,
          <span className="group-mark" aria-hidden="true">
            <UsersRound size={16} />
          </span>,
          `/s/${space.id}/g/${group.id}`,
        ),
      )}
    </section>
  );
}
