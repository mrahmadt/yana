import type { Idea, IdeasState, SpaceFileView, SpaceView } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleOff, CloudOff, Lightbulb, type LucideIcon, Settings, ThumbsDown, Unplug } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useOutletContext } from 'react-router';
import { api, errorText } from '../api';
import { dirOf } from '../chat/direction';
import { inUse, onUse } from '../chat/in-use';
import { AssistantMark } from '../components/kite';
import { Loading, Waiting } from '../components/loading';
import { RowMenu } from '../components/overlay';
import { PageHead } from '../components/page-head';
import { LoadProblem, PageState } from '../components/page-state';
import { Notice } from '../components/ui';
import { attachState, FilePreview, type FileRef } from '../files/files';
import { isolate } from '../i18n/format';
import { useAssistants } from './data';
import { FILES } from './files-page';
import {
  aroundName,
  ideaState,
  linkAddress,
  linkPath,
  markSeen,
  newToTell,
  pictureUrl,
  refuseIdea,
  textParts,
  useIdeas,
  useIdeasSettings,
} from './ideas';
import { FirstSpace, type ShellContext } from './shell';

export function IdeasPage() {
  const { space } = useOutletContext<ShellContext>();
  return space ? <Ideas key={space.id} space={space} /> : <FirstSpace />;
}

// Why no new ideas come, in place of the list or above it.
const STOPPED: Partial<Record<IdeasState, { icon: LucideIcon; key: 'off' | 'notAllowed' | 'modelGone' | 'noAi' }>> = {
  off: { icon: CircleOff, key: 'off' },
  notAllowed: { icon: CircleOff, key: 'notAllowed' },
  modelGone: { icon: Unplug, key: 'modelGone' },
  noAi: { icon: Unplug, key: 'noAi' },
};

function Ideas({ space }: { space: SpaceView }) {
  const { t } = useTranslation();
  const { me } = useOutletContext<ShellContext>();
  const navigate = useNavigate();
  const client = useQueryClient();
  const scope = { userId: me.user.id, spaceId: space.id };
  const page = useIdeas(scope);
  // A round that was started with Get ideas now: its ideas come onto this page when it ends.
  const { view: settings, running, ended } = useIdeasSettings(space.id);
  const [failed, setFailed] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState<{ file: FileRef; assistantId: string } | null>(null);
  const shown = page.data?.ideas;
  const state = page.data?.state;

  const assistants = useAssistants(space.id);
  const list = useRef<HTMLUListElement>(null);

  // Opening the page is told to the server once the server gave the page to this opening, with the ideas that were
  // new: the number on the side menu goes, and the next ideas wait for this. Again only for ideas that were not told
  // yet; one that was not heard is told with the next reading. Not while nobody is at the screen.
  const [opened] = useState(() => Date.now());
  const told = useRef<Set<string> | null>(null);
  const read = page.data && page.data.readAt >= opened ? page.data.readAt : 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each reading of the page.
  useEffect(() => {
    if (!read || !shown || state === 'off' || state === 'notAllowed') return;
    const tell = () => {
      if (!inUse()) return;
      const before = told.current;
      const fresh = newToTell(shown, before);
      if (!fresh) return;
      told.current = new Set([...(before ?? []), ...fresh.map((idea) => idea.id)]);
      markSeen(client, scope, fresh).catch(() => {
        told.current = before;
      });
    };
    tell();
    return onUse(tell);
  }, [read]);

  // A file opens here, as a preview. Its name and kind come from the list of the space's files.
  const files = useQuery({
    queryKey: [...FILES, 'space', space.id],
    queryFn: () => api<SpaceFileView[]>('GET', `/api/spaces/${space.id}/files`),
    enabled: shown?.some((idea) => idea.linked?.link.kind === 'file') ?? false,
  });

  if (page.isPending) return <Loading shape="rows" label={t('ideas.loading')} page />;
  if (!page.data || !shown || !state)
    return (
      <LoadProblem
        error={page.error}
        title={t('ideas.loadFailed')}
        whole
        busy={page.isFetching}
        onRetry={() => void page.refetch()}
      />
    );

  const refuse = (idea: Idea) => {
    setFailed(null);
    const at = shown.indexOf(idea);
    refuseIdea(client, scope, idea.id).catch((error: unknown) => setFailed(errorText(error)));
    // The card goes, and the focus with it: to the menu of the card that takes its place, else of the one before.
    setTimeout(() => {
      const menus = list.current?.querySelectorAll<HTMLElement>('.idea .menu-wrapper > button');
      (menus?.[at] ?? menus?.[at - 1] ?? document.getElementById('main'))?.focus();
    }, 50);
  };
  const stopped = STOPPED[state];
  const SETTINGS = `/settings/space/${space.id}/ideas`;
  const admin = me.user.role === 'admin';

  return (
    <div className="page stack-24">
      <PageHead
        title={t('ideas.title')}
        intro={t('ideas.intro')}
        action={
          state !== 'notAllowed' && (
            <Link to={SETTINGS} className="icon-button" aria-label={t('ideas.settings')} title={t('ideas.settings')}>
              <Settings size={18} aria-hidden="true" />
            </Link>
          )
        }
      />
      {running && <Waiting label={t('settings.ideas.now.running')} />}
      {ended === 'none' && <Notice>{t('settings.ideas.now.none')}</Notice>}
      {/* A round that failed is told by the page's state; one that was broken off only here. */}
      {ended === 'failed' && settings.data?.round.outcome === null && (
        <Notice tone="warning">{t('settings.ideas.now.failed')}</Notice>
      )}
      {failed && <Notice tone="error">{failed}</Notice>}
      {stopped && shown.length > 0 && (
        <Notice tone="warning">
          {t(`ideas.${stopped.key}.text`)}
          {stopped.key === 'modelGone' && <Link to={SETTINGS}>{t('ideas.modelGone.action')}</Link>}
        </Notice>
      )}
      {state === 'failed' && shown.length > 0 && <Notice tone="warning">{t('ideas.failed.text')}</Notice>}
      {shown.length > 0 ? (
        <ul ref={list} className="list-plain ideas">
          {shown.map((idea) => {
            const parts = textParts(idea);
            // The assistant's mark stands before its name, once.
            const assistant = assistants.data?.find((each) => each.id === idea.assistantId);
            const early = assistant && aroundName(parts.before, assistant.name);
            const late = assistant && !early ? aroundName(parts.after, assistant.name) : null;
            const named = (around: ReturnType<typeof aroundName> | undefined, text: string) =>
              assistant && around ? (
                <>
                  {around.before}
                  <span className="idea-assistant">
                    <AssistantMark assistant={assistant} size="small" />
                    {around.word}
                  </span>
                  {around.after}
                </>
              ) : (
                text
              );
            const link = idea.linked?.link;
            const file = link?.kind === 'file' ? files.data?.find((each) => each.id === link.fileId) : undefined;
            const address = link ? linkAddress(link) : null;
            const path = link ? linkPath(space.id, link) : null;
            return (
              <li key={idea.id} className="card idea">
                <div className="idea-head">
                  <img className="idea-picture" src={pictureUrl(idea.picture)} alt="" />
                  <h2 className="idea-title" dir={dirOf(idea.title)}>
                    {idea.title}
                  </h2>
                  <RowMenu
                    label={t('ideas.more', { title: isolate(idea.title) })}
                    items={[
                      {
                        label: t('ideas.refuse'),
                        icon: <ThumbsDown size={16} aria-hidden="true" />,
                        onSelect: () => refuse(idea),
                      },
                    ]}
                  />
                </div>
                <p className="idea-text" dir={dirOf(idea.text)}>
                  {named(early, parts.before)}
                  {link &&
                    (file ? (
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => setPreviewing({ file, assistantId: file.assistantId ?? idea.assistantId })}
                      >
                        {parts.linked}
                      </button>
                    ) : address ? (
                      <a href={address} target="_blank" rel="noopener noreferrer">
                        {parts.linked}
                      </a>
                    ) : path ? (
                      <Link to={path}>{parts.linked}</Link>
                    ) : (
                      parts.linked
                    ))}
                  {named(late, parts.after)}
                </p>
                <button
                  type="button"
                  className="button full"
                  dir={dirOf(idea.action)}
                  onClick={() => navigate(`/s/${space.id}/a/${idea.assistantId}`, { state: ideaState(idea) })}
                >
                  {idea.action}
                </button>
              </li>
            );
          })}
        </ul>
      ) : stopped ? (
        <PageState icon={stopped.icon} title={t(`ideas.${stopped.key}.title`)} text={t(`ideas.${stopped.key}.text`)}>
          {(stopped.key === 'off' || stopped.key === 'modelGone') && (
            <Link className="button primary" to={SETTINGS}>
              {t(`ideas.${stopped.key}.action`)}
            </Link>
          )}
          {stopped.key === 'noAi' && admin && (
            <Link className="button primary" to="/settings/server/ai">
              {t('ideas.noAi.action')}
            </Link>
          )}
        </PageState>
      ) : state === 'failed' ? (
        <PageState icon={CloudOff} tone="warning" title={t('ideas.failed.title')} text={t('ideas.failed.text')} />
      ) : (
        <PageState icon={Lightbulb} title={t('ideas.empty.title')} text={t('ideas.empty.text')} />
      )}
      <FilePreview
        file={previewing?.file ?? null}
        onClose={() => setPreviewing(null)}
        onUse={(file) =>
          previewing &&
          navigate(`/s/${space.id}/a/${previewing.assistantId}`, { state: attachState(previewing.assistantId, file) })
        }
        computer={assistants.data?.find((each) => each.id === previewing?.assistantId)?.computerOn === true}
      />
    </div>
  );
}
