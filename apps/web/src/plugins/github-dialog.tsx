import type { GitHubPreview, PluginView } from '@app/contracts';
import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { errorText } from '../api';
import { Dialog } from '../components/overlay';
import { Button, Field, Notice } from '../components/ui';
import { usePluginActions } from './data';

// Adds skills from a GitHub repository or folder: the address is read first, and Add takes the commit that was shown.
export function GitHubDialog({ onClose, onAdded }: { onClose: () => void; onAdded: (plugin: PluginView) => void }) {
  const { t } = useTranslation();
  const actions = usePluginActions();
  const [address, setAddress] = useState('');
  const [preview, setPreview] = useState<GitHubPreview | null>(null);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  const submit = async () => {
    setChecked(true);
    if (!address.trim()) return;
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
        {preview && <Preview preview={preview} />}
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
            {t(preview ? 'plugins.github.add' : 'plugins.github.read')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function Preview({ preview }: { preview: GitHubPreview }) {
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
      <ul className="list">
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
      <Notice>
        <p>{t('plugins.github.notReviewed')}</p>
      </Notice>
    </section>
  );
}
