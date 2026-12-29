import type { SpaceFileView } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FolderOpen, Search, UsersRound, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { api } from '../api';
import { listenToChats } from '../chat/events';
import { FilterChips } from '../components/filter-chips';
import { Loading } from '../components/loading';
import { PageHead } from '../components/page-head';
import { LoadProblem, PageState } from '../components/page-state';
import { Button } from '../components/ui';
import { useAssistants, useGroups } from './data';
import { FILES, FileTiles, foldersOf, type WhoseFile, withComputer } from './files-page';
import { matchingFiles, ownerId } from './space-files';

// As many tiles as are shown at first, and with each press on Show more.
const STEP = 60;

// What the person looked for in each space, so that it is still there when they come back from a chat. A reload or
// signing out forgets it.
const looked = new Map<string, { search: string; chosen: string | null; limit: number }>();

// The files of all the assistants and groups of a space, to find one without knowing whose it is.
export function SpaceFilesPage() {
  const { spaceId = '' } = useParams();
  // Another space starts anew: its own search, choice and length.
  return <SpaceFiles key={spaceId} spaceId={spaceId} />;
}

function SpaceFiles({ spaceId }: { spaceId: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const assistants = useAssistants(spaceId);
  const groups = useGroups(spaceId);
  const listKey = [...FILES, 'space', spaceId];
  const files = useQuery({
    queryKey: listKey,
    queryFn: () => api<SpaceFileView[]>('GET', `/api/spaces/${spaceId}/files`),
  });
  useEffect(
    () =>
      listenToChats({
        onOpen: () => {},
        onEvent: (event) => {
          if ((event.type === 'notices' && event.files) || event.type === 'group-files')
            void queryClient.invalidateQueries({ queryKey: FILES });
        },
      }),
    [queryClient],
  );
  const before = looked.get(spaceId);
  const [search, setSearch] = useState(before?.search ?? '');
  const [chosen, setChosen] = useState(before?.chosen ?? null);
  const [limit, setLimit] = useState(before?.limit ?? STEP);
  useEffect(() => {
    looked.set(spaceId, { search, chosen, limit });
  }, [spaceId, search, chosen, limit]);
  const input = useRef<HTMLInputElement>(null);

  if (files.isPending || assistants.isPending || groups.isPending)
    return <Loading shape="rows" label={t('files.loading')} page />;
  if (!files.data || !assistants.data || !groups.data)
    return (
      <LoadProblem
        error={files.error ?? assistants.error ?? groups.error}
        title={t('files.loadFailed')}
        gone={t('files.spaceGone')}
        whole
        busy={files.isFetching || assistants.isFetching || groups.isFetching}
        onRetry={() => void Promise.all([files.refetch(), assistants.refetch(), groups.refetch()])}
      />
    );

  const owners = new Map<string, WhoseFile>([
    ...assistants.data.map(
      ({ id, name, computerOn }) =>
        [id, { id, name, group: false, computer: computerOn === true, chat: `/s/${spaceId}/a/${id}` }] as const,
    ),
    ...groups.data.map(
      (group) =>
        [
          group.id,
          {
            id: group.id,
            name: group.name,
            group: true,
            computer: withComputer(group, assistants.data),
            chat: `/s/${spaceId}/g/${group.id}`,
          },
        ] as const,
    ),
  ]);
  // One made elsewhere since those lists were read has no name here yet: its files wait for the next reading.
  const all = files.data.filter((file) => owners.has(ownerId(file)));
  const ownerOf = (file: SpaceFileView) => owners.get(ownerId(file)) as WhoseFile;
  const counts = new Map<string, number>();
  for (const file of all) counts.set(ownerId(file), (counts.get(ownerId(file)) ?? 0) + 1);
  // An owner whose files are gone is no longer a choice.
  const owner = chosen !== null && counts.has(chosen) ? chosen : null;
  const found = matchingFiles(all, owner, search, (file) => ownerOf(file).name);
  const chip = (id: string | null, label: string, count: number, group = false) => ({
    id,
    label,
    count,
    countWords: t('files.folderCount', { count }),
    icon: group && <UsersRound size={16} className="filter-chip-icon" aria-hidden="true" />,
  });
  const more = Math.min(STEP, found.length - limit);

  return (
    <div className="files-page">
      <div className="files-content stack-24">
        <PageHead title={t('files.spaceTitle')} intro={t('files.spaceIntro')} />
        {all.length === 0 ? (
          <PageState icon={FolderOpen} title={t('files.empty')} text={t('files.spaceEmptyText')} />
        ) : (
          <>
            <div className="saved-search">
              <Search className="saved-search-icon" size={18} aria-hidden="true" />
              <input
                ref={input}
                type="search"
                className="input"
                aria-label={t('files.search')}
                placeholder={t('files.searchHint')}
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setLimit(STEP);
                }}
              />
              {search && (
                <button
                  type="button"
                  className="icon-button"
                  aria-label={t('files.clearSearch')}
                  title={t('files.clearSearch')}
                  onClick={() => {
                    setSearch('');
                    input.current?.focus();
                  }}
                >
                  <X size={18} aria-hidden="true" />
                </button>
              )}
            </div>
            {counts.size > 1 && (
              <FilterChips
                label={t('files.owners')}
                chips={[
                  chip(null, t('files.allFiles'), all.length),
                  ...[...owners.values()].flatMap(({ id, name, group }) => {
                    const count = counts.get(id);
                    return count ? [chip(id, name, count, group)] : [];
                  }),
                ]}
                chosen={owner}
                onChoose={(id) => {
                  setChosen(id);
                  setLimit(STEP);
                }}
              />
            )}
            <p className="visually-hidden" role="status">
              {(search.trim() || owner) && t('files.folderCount', { count: found.length })}
            </p>
            {found.length === 0 && (
              <PageState icon={Search} title={t('files.noMatches')} text={t('files.noMatchesHint')} />
            )}
            <FileTiles
              files={found.slice(0, limit)}
              listKey={listKey}
              ownerOf={ownerOf}
              foldersOf={(file) => foldersOf(all.filter((each) => ownerId(each) === ownerId(file)))}
              named
            />
            {more > 0 && (
              <div>
                <Button onClick={() => setLimit(limit + STEP)}>{t('files.showMore', { count: more })}</Button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
