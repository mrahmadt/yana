import type { GitHubPreview, PackageServer, PluginView } from '@app/contracts';
import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { errorText } from '../api';
import { Dialog } from '../components/overlay';
import { Button, Field, Notice } from '../components/ui';
import { usePluginActions } from './data';
import { PackageServerText } from './package-servers';

// Adds a package from a GitHub repository or folder, its skills and the servers it names: the address is read first, and
// Add takes the commit that was shown. A package that is one server and nothing else goes on as that server (`onServer`).
export function GitHubDialog({
  onClose,
  onAdded,
  onServer,
}: {
  onClose: () => void;
  onAdded: (plugin: PluginView) => void;
  onServer: (server: PackageServer) => void;
}) {
  const { t } = useTranslation();
  const actions = usePluginActions();
  const [address, setAddress] = useState('');
  const [preview, setPreview] = useState<GitHubPreview | null>(null);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  const only = preview?.skills.length === 0 && preview.servers.length === 1 ? preview.servers[0] : undefined;

  const submit = async () => {
    setChecked(true);
    if (!address.trim()) return;
    if (only) return onServer(only);
    setBusy(true);
    setFailed(null);
    try {
      if (!preview) setPreview(await actions.previewGitHub(address.trim()));
      else
        onAdded(await actions.addGitHub({ address: preview.source, commit: preview.commit, folder: preview.folder }));
    } catch (error) {
      setFailed(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open busy={busy} title={t('plugins.github.title')} onClose={onClose}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Field
          label={t('plugins.github.address')}
          hint={t('plugins.github.addressHint')}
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
              value={address}
              onChange={(event) => {
                setAddress(event.target.value);
                setPreview(null);
              }}
            />
          )}
        </Field>
        {preview && <Preview preview={preview} only={only !== undefined} />}
        {failed && (
          <Notice tone="error">
            <p>{failed}</p>
          </Notice>
        )}
        <div className="row spread">
          <Button variant="quiet" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" type="submit" busy={busy}>
            {t(only ? 'plugins.package.connect' : preview ? 'plugins.github.add' : 'plugins.github.read')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function Preview({ preview, only }: { preview: GitHubPreview; only: boolean }) {
  const { t } = useTranslation();
  return (
    <section className="stack-8" aria-live="polite">
      <h3>
        <bdi>{preview.name}</bdi>
      </h3>
      <p className="supporting">
        <Trans
          i18nKey="plugins.github.at"
          values={{ publisher: preview.publisher, commit: preview.commit.slice(0, 7) }}
          components={{ name: <bdi />, commit: <code /> }}
        />
      </p>
      {preview.servers.length > 0 && preview.skills.length > 0 && (
        <h4 className="label">{t('plugins.skillCount', { count: preview.skills.length })}</h4>
      )}
      <ul className="list" hidden={preview.skills.length === 0}>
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
          <h4 className="label">{t('plugins.serverCount', { count: preview.servers.length })}</h4>
          <ul className="list">
            {preview.servers.map((server) => (
              <li key={`${server.name} ${server.address ?? ''}`}>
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
            parts: preview.unused
              .map((part) => t(`plugins.parts.${part as 'commands'}`))
              .join(t('sidebar.listSeparator')),
          })}
        </p>
      )}
      {preview.problems.length > 0 && (
        <Notice tone="warning">
          <ul className="stack-4">
            {preview.problems.map((problem) => (
              <li key={problem} dir="auto">
                {problem}
              </li>
            ))}
          </ul>
        </Notice>
      )}
      {preview.skills.length > 0 && (
        <Notice>
          <p>{t('plugins.github.notReviewed')}</p>
        </Notice>
      )}
    </section>
  );
}
