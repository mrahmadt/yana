import type { PluginUpdate, PluginView } from '@app/contracts';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { errorText } from '../api';
import { Disclosure } from '../components/overlay';
import { Button, Notice } from '../components/ui';
import { saidText } from '../i18n/said';
import { isOf, updateReady, useCatalog } from './catalog';
import { usePluginActions } from './data';
import { lineDiff } from './line-diff';
import { PackageServerText } from './package-servers';

// A newer version of a package: the catalog's, which Yana tells of, or GitHub's newest, which the person asks for. What
// changed is shown first; Update takes exactly that.
export function PackageUpdate({ plugin }: { plugin: PluginView }) {
  const { t } = useTranslation();
  const actions = usePluginActions();
  const catalog = useCatalog().data?.plugins;
  const ready = updateReady(plugin, catalog);
  const [update, setUpdate] = useState<PluginUpdate | null>(null);
  const [updated, setUpdated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  // The button that was pressed goes away when it is done, so the focus goes to the heading.
  const heading = useRef<HTMLHeadingElement>(null);
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setFailed(null);
    setUpdated(false);
    try {
      await work();
      heading.current?.focus();
    } catch (error) {
      setFailed(errorText(error));
    } finally {
      setBusy(false);
    }
  };
  // One that follows the catalog is asked for only when the catalog has another version.
  const current = plugin.listed && !ready && Boolean(catalog?.some((entry) => isOf(plugin, entry)));
  const none = update && update.skills.length === 0 && update.servers.length === 0;
  return (
    <section className="stack">
      <div className="stack-8" aria-live="polite">
        <h2 ref={heading} tabIndex={-1}>
          {t(ready ? 'plugins.update.ready' : 'plugins.update.title')}
        </h2>
        {!update && (
          <p className="supporting">
            {t(
              updated
                ? 'plugins.update.done'
                : ready
                  ? 'plugins.update.readyText'
                  : current
                    ? 'plugins.update.current'
                    : 'plugins.update.text',
            )}
          </p>
        )}
        {none && <p>{t(ready ? 'plugins.update.sameContent' : 'plugins.update.none')}</p>}
      </div>
      {update && !none && <Changes update={update} />}
      {failed && (
        <Notice tone="error">
          <p dir="auto">{failed}</p>
        </Notice>
      )}
      <div className="row">
        {update && (!none || ready) ? (
          <>
            <Button
              variant="primary"
              busy={busy}
              onClick={() =>
                void run(async () => {
                  await actions.updatePackage(plugin.id, { commit: update.commit, folder: update.folder });
                  setUpdate(null);
                  setUpdated(true);
                })
              }
            >
              {t('plugins.update.action')}
            </Button>
            <Button
              variant="quiet"
              disabled={busy}
              onClick={() => {
                setUpdate(null);
                setFailed(null);
                heading.current?.focus();
              }}
            >
              {t('plugins.update.later')}
            </Button>
          </>
        ) : (
          !current && (
            <Button busy={busy} onClick={() => void run(async () => setUpdate(await actions.checkPackage(plugin.id)))}>
              {t(ready ? 'plugins.update.see' : 'plugins.update.check')}
            </Button>
          )
        )}
      </div>
    </section>
  );
}

function Changes({ update }: { update: PluginUpdate }) {
  const { t } = useTranslation();
  return (
    <>
      <ul className="list">
        {update.skills.map((skill) => (
          <li key={skill.name}>
            <span className="stack-8 grow">
              <span>
                <code className="plugin-tool">{skill.name}</code>{' '}
                <span className="supporting">{t(`plugins.server.change.${skill.change}`)}</span>
              </span>
              {skill.change === 'new' && skill.after && (
                <>
                  <span className="supporting" dir="auto">
                    {skill.after.description}
                  </span>
                  <Disclosure label={t('plugins.includes.instructions')}>
                    <p className="plugin-instructions" dir="auto">
                      {skill.after.instructions}
                    </p>
                  </Disclosure>
                </>
              )}
              {skill.change === 'changed' && skill.before && skill.after && (
                <TextChange before={skill.before} after={skill.after} />
              )}
              {skill.files.length > 0 && (
                <Disclosure label={t('plugins.update.files', { count: skill.files.length })}>
                  <ul className="stack-4">
                    {skill.files.map((file) => (
                      <li key={file.path}>
                        <code className="plugin-tool">{file.path}</code>{' '}
                        <span className="supporting">{t(`plugins.server.change.${file.change}`)}</span>
                      </li>
                    ))}
                  </ul>
                </Disclosure>
              )}
            </span>
          </li>
        ))}
        {update.servers.map(({ server, change }) => (
          <li key={`${server.name} ${server.address ?? ''} ${change}`}>
            <span className="stack-4 grow">
              <PackageServerText server={server} />
              {change !== 'gone' && server.address && (
                <code className="plugin-tool" dir="ltr">
                  {server.address}
                </code>
              )}
              <span className="supporting">{t(`plugins.update.server.${change}`)}</span>
            </span>
          </li>
        ))}
      </ul>
      {update.problems.length > 0 && (
        <Notice tone="warning">
          <ul className="stack-4">
            {update.problemTexts.map((problem) => (
              <li key={problem.message} dir="auto">
                {saidText(problem)}
              </li>
            ))}
          </ul>
        </Notice>
      )}
      <Notice>
        <p>{t(update.listed ? 'plugins.update.checked' : 'plugins.update.notReviewed')}</p>
      </Notice>
    </>
  );
}

type SkillText = NonNullable<PluginUpdate['skills'][number]['before']>;

function TextChange({ before, after }: { before: SkillText; after: SkillText }) {
  const { t } = useTranslation();
  const whole = (text: SkillText) => `${text.description}\n\n${text.instructions}`;
  if (whole(before) === whole(after)) return null;
  return (
    <Disclosure label={t('plugins.update.textChange')} startOpen>
      <div className="plugin-diff">
        {lineDiff(whole(before), whole(after)).map((line, n) => {
          const key = `${n} ${line.kind}`;
          if (line.kind === 'skipped')
            return (
              <p key={key} className="supporting">
                {t('plugins.update.skipped', { count: line.count })}
              </p>
            );
          if (line.kind === 'same')
            return (
              <p key={key} dir="auto">
                {line.text}
              </p>
            );
          const Mark = line.kind === 'new' ? 'ins' : 'del';
          return (
            <p key={key} className={`plugin-diff-${line.kind}`} dir="auto">
              <span className="visually-hidden">{t(`plugins.update.line.${line.kind}`)}</span>
              <Mark>{line.text}</Mark>
            </p>
          );
        })}
      </div>
    </Disclosure>
  );
}
