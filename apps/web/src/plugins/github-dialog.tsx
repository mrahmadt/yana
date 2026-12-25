import type { GitHubAddressInput, GitHubList, GitHubPreview, PackageServer, PluginView } from '@app/contracts';
import { useEffect, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { errorText } from '../api';
import { Dialog } from '../components/overlay';
import { Button, Field, Notice } from '../components/ui';
import { commaList } from '../i18n/format';
import { saidText } from '../i18n/said';
import { usePluginActions } from './data';
import { PackageServerText, serverKey } from './package-servers';
import { AddStep, AddTitle, PluginIcon } from './parts';

// How many plugins of a repository's list are drawn; the search finds the rest.
const SHOWN = 30;

// Adds a package from a GitHub repository or folder, its skills and the servers it names: the address is read first, and
// Add takes the commit that was shown. A repository that lists many plugins shows them first, to pick one. A package that is one server and nothing else goes on as that server (`onServer`).
// `start`: a plugin that the catalog names, read at once.
export function GitHubDialog({
  start,
  onClose,
  onAdded,
  onServer,
}: {
  start?: GitHubAddressInput;
  onClose: () => void;
  onAdded: (plugin: PluginView) => void;
  onServer?: (server: PackageServer) => void;
}) {
  const { t } = useTranslation();
  const actions = usePluginActions();
  const [address, setAddress] = useState(start?.address ?? '');
  const [list, setList] = useState<GitHubList | null>(null);
  const [search, setSearch] = useState('');
  // The plugin of the list that is read or shown.
  const [picked, setPicked] = useState<GitHubAddressInput | null>(start ?? null);
  const [preview, setPreview] = useState<GitHubPreview | null>(null);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  const only =
    onServer && preview?.skills.length === 0 && preview.servers.length === 1 ? preview.servers[0] : undefined;

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setFailed(null);
    try {
      await work();
    } catch (error) {
      setFailed(errorText(error));
    } finally {
      setBusy(false);
    }
  };
  const read = (input: GitHubAddressInput) =>
    run(async () => {
      const found = await actions.previewGitHub(input);
      if ('plugins' in found) setList(found);
      else setPreview(found);
    });
  const submit = () => {
    setChecked(true);
    if (!address.trim()) return;
    if (only) return onServer?.(only);
    if (preview)
      return run(async () =>
        onAdded(
          await actions.addGitHub({
            address: preview.source,
            commit: preview.commit,
            folder: preview.folder,
            name: picked?.name,
            only: picked?.only,
          }),
        ),
      );
    if (!list) return read(start ?? { address: address.trim() });
  };
  const begun = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the dialog opens.
  useEffect(() => {
    if (!start || begun.current) return;
    begun.current = true;
    void read(start);
  }, []);

  return (
    <Dialog
      open
      busy={busy}
      title={
        preview ? (
          only ? (
            t('plugins.package.connectLabel', { name: preview.name })
          ) : (
            <AddTitle name={preview.name} />
          )
        ) : (
          (start?.name ?? t('plugins.github.title'))
        )
      }
      intro={
        preview && (
          <Trans
            i18nKey="plugins.github.at"
            values={{ publisher: preview.publisher, commit: preview.commit.slice(0, 7) }}
            components={{ name: <bdi />, commit: <code /> }}
          />
        )
      }
      icon={preview && <PluginIcon plugin={{ id: preview.name, name: preview.name }} />}
      onClose={onClose}
    >
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {!preview && (
          <Field
            label={t('plugins.github.address')}
            hint={start ? undefined : t('plugins.github.addressHint')}
            error={checked && !address.trim() ? t('plugins.skill.required') : null}
          >
            {(props) => (
              <input
                {...props}
                className="input"
                dir="ltr"
                inputMode="url"
                spellCheck={false}
                autoCapitalize="none"
                maxLength={500}
                disabled={busy}
                readOnly={start !== undefined}
                value={address}
                onChange={(event) => {
                  setAddress(event.target.value);
                  setPreview(null);
                  setList(null);
                  setPicked(null);
                  setSearch('');
                  setFailed(null);
                }}
              />
            )}
          </Field>
        )}
        {preview && <Preview preview={preview} only={only !== undefined} listed={start !== undefined} />}
        {failed && !(list && !preview) && (
          <Notice tone="error">
            <p dir="auto">{failed}</p>
          </Notice>
        )}
        {list && !preview && (
          <PluginList
            list={list}
            search={search}
            onSearch={setSearch}
            busy={busy}
            picked={picked}
            failed={failed}
            onPick={(pick) => {
              setPicked(pick);
              void read(pick);
            }}
          />
        )}
        <div className="row spread vault-foot">
          {preview && !start ? (
            <Button
              variant="quiet"
              disabled={busy}
              onClick={() => {
                setPreview(null);
                setPicked(null);
                setFailed(null);
              }}
            >
              {t(list ? 'plugins.list.back' : 'plugins.program.back')}
            </Button>
          ) : (
            <Button variant="quiet" onClick={onClose} disabled={busy}>
              {t('common.cancel')}
            </Button>
          )}
          {(!list || preview) && (
            <Button variant="primary" type="submit" busy={busy}>
              {only
                ? t('plugins.package.connect')
                : preview
                  ? t('plugins.tools.add', { name: preview.name })
                  : t('plugins.github.read')}
            </Button>
          )}
        </div>
      </form>
    </Dialog>
  );
}

// The plugins a repository lists, each with a button that reads it.
function PluginList({
  list,
  search,
  onSearch,
  busy,
  picked,
  failed,
  onPick,
}: {
  list: GitHubList;
  search: string;
  onSearch: (text: string) => void;
  busy: boolean;
  picked: GitHubAddressInput | null;
  // Why the picked one could not be read.
  failed: string | null;
  onPick: (pick: GitHubAddressInput) => void;
}) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const found = list.plugins.filter((plugin) => {
    const text = `${plugin.name} ${plugin.description} ${plugin.from}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  return (
    <section className="stack-8">
      <h3>{t('plugins.list.title', { count: list.plugins.length })}</h3>
      <Field label={t('plugins.list.search')}>
        {(props) => (
          <input
            {...props}
            ref={input}
            className="input"
            type="search"
            value={search}
            onChange={(event) => onSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.preventDefault();
            }}
          />
        )}
      </Field>
      <ul className="list">
        {found.slice(0, SHOWN).map((plugin) => {
          const { pick } = plugin;
          return (
            <li key={list.plugins.indexOf(plugin)}>
              <span className="stack-4 grow">
                <span className="label">
                  <bdi>{plugin.name}</bdi>
                </span>
                {plugin.description && (
                  <span className="supporting" dir="auto">
                    {plugin.description}
                  </span>
                )}
                {plugin.from && (
                  <span className="supporting">
                    <Trans i18nKey="plugins.list.from" values={{ from: plugin.from }} components={{ name: <bdi /> }} />
                  </span>
                )}
                {!pick && <span className="supporting">{t('plugins.list.elsewhere')}</span>}
                {failed && pick && picked === pick && (
                  <span className="field-error" role="alert">
                    {failed}
                  </span>
                )}
              </span>
              {pick && (
                <Button
                  busy={busy && picked === pick}
                  disabled={busy}
                  aria-label={t('plugins.list.viewLabel', { name: plugin.name })}
                  onClick={() => onPick(pick)}
                >
                  {t('plugins.list.view')}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      <p className="supporting" role="status">
        {found.length === 0
          ? t('plugins.list.none')
          : found.length > SHOWN && t('plugins.list.shown', { shown: SHOWN, count: found.length })}
      </p>
      {list.more && <p className="supporting">{t('plugins.list.more', { count: list.plugins.length })}</p>}
    </section>
  );
}

// What the package brings: its skills and the servers it names.
function Preview({ preview, only, listed }: { preview: GitHubPreview; only: boolean; listed: boolean }) {
  const { t } = useTranslation();
  return (
    <AddStep>
      {preview.servers.length > 0 && preview.skills.length > 0 && (
        <h3 className="label">{t('plugins.skillCount', { count: preview.skills.length })}</h3>
      )}
      <ul className="card list package-list" hidden={preview.skills.length === 0}>
        {preview.skills.map((skill) => (
          <li key={skill.name}>
            <span className="stack-4 grow">
              <code className="plugin-tool">{skill.name}</code>
              <span className="supporting" dir="auto">
                {skill.description}
              </span>
              {skill.files.length > 0 && (
                <span className="supporting">{t('plugins.github.files', { count: skill.files.length })}</span>
              )}
            </span>
          </li>
        ))}
      </ul>
      {preview.servers.length > 0 && (
        <>
          <h3 className="label">{t('plugins.serverCount', { count: preview.servers.length })}</h3>
          <ul className="card list package-list">
            {preview.servers.map((server) => (
              <li key={serverKey(server)}>
                <span className="stack-4 grow">
                  <PackageServerText server={server} />
                </span>
              </li>
            ))}
          </ul>
          {!only && <p className="supporting">{t('plugins.package.later')}</p>}
        </>
      )}
      {preview.unused.length > 0 && (
        <p className="supporting">
          {t('plugins.includes.unused', {
            parts: commaList(preview.unused.map((part) => t(`plugins.parts.${part as 'commands'}`))),
          })}
        </p>
      )}
      {preview.problems.length > 0 && (
        <Notice tone="warning">
          <ul className="stack-4">
            {preview.problemTexts.map((problem) => (
              <li key={problem.message} dir="auto">
                {saidText(problem)}
              </li>
            ))}
          </ul>
        </Notice>
      )}
      {preview.skills.length > 0 && (
        <Notice>
          <p>{t(listed ? 'plugins.catalog.read' : 'plugins.github.notReviewed')}</p>
        </Notice>
      )}
    </AddStep>
  );
}
