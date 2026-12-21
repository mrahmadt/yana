import type { AssistantView } from '@app/contracts';
import { useEffect, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Dialog } from '../components/overlay';
import { Button, Field } from '../components/ui';
import { OutLink } from '../i18n/links';
import type { CatalogPlugin, Server, SignInWay } from './catalog';
import { addAccount, type Installed, labelProblem, saveApp } from './library';
import type { Update } from './parts';

// The code a service would give for a device sign-in. A sample.
const SAMPLE_CODE = 'WDJB-MJHT';

const wayKey = (way: SignInWay) => (way.kind === 'oauth' ? way.client : way.kind);

// Adds one account of a server: the label the person types, then what the server's way of signing in needs. The
// sign-in itself is simulated in the preview.
export function AccountDialog({
  plugin,
  server,
  installed,
  apps,
  assistants,
  update,
  onClose,
}: {
  plugin: CatalogPlugin;
  server: Server;
  installed: Installed;
  // The person's own apps at services that need one: the app's name and its client ID.
  apps: Record<string, string>;
  // The assistants that use the plugin.
  assistants: AssistantView[];
  update: Update;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [label, setLabel] = useState('');
  const [chosen, setChosen] = useState(0);
  const [values, setValues] = useState<Record<string, string>>({});
  const [uses, setUses] = useState(() => new Set(assistants.map((assistant) => assistant.id)));
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [newApp, setNewApp] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const way = server.signIn[chosen] ?? server.signIn[0];
  if (!way) return null;
  const problem = labelProblem(installed, server.id, label);
  const savedApp = way.kind === 'oauth' && way.client === 'own' ? apps[way.app] : undefined;
  const askApp = way.kind === 'oauth' && way.client === 'own' && (!savedApp || newApp);
  const wanted =
    way.kind === 'key' ? way.fields.map((field) => field.name) : askApp ? ['clientId', 'clientSecret'] : [];
  const missing = wanted.filter((name) => !values[name]?.trim());
  const set = (name: string, value: string) => setValues((now) => ({ ...now, [name]: value }));
  const fieldError = (name: string) => (checked && missing.includes(name) ? t('plugins.account.required') : null);

  const submit = () => {
    setChecked(true);
    if (problem || missing.length > 0) return;
    setBusy(true);
    // A real sign-in takes a moment; the preview only waits.
    timer.current = setTimeout(() => {
      const fails = server.previewFails && !installed.accounts.some((account) => account.server === server.id);
      update((library) => {
        const withApp =
          way.kind === 'oauth' && way.client === 'own' && askApp
            ? saveApp(library, way.app, values.clientId?.trim() ?? '')
            : library;
        return addAccount(withApp, plugin.id, {
          server: server.id,
          label,
          assistants: [...uses],
          ...(fails ? { error: server.previewFails, at: new Date().toISOString() } : {}),
        });
      });
      onClose();
    }, 700);
  };

  return (
    <Dialog open busy={busy} title={t('plugins.account.title', { name: server.name })} onClose={onClose}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Field
          label={t('plugins.account.label')}
          hint={t('plugins.account.labelHint')}
          error={checked && problem ? t(`plugins.account.label_${problem}`) : null}
        >
          {(props) => (
            <input
              {...props}
              className="input"
              dir="auto"
              maxLength={40}
              value={label}
              onChange={(event) => setLabel(event.target.value)}
            />
          )}
        </Field>

        {server.signIn.length > 1 && (
          <fieldset className="plain-fieldset stack-8">
            <legend className="label">{t('plugins.account.how')}</legend>
            {server.signIn.map((option, index) => (
              <label key={wayKey(option)} className="choice">
                <input type="radio" name="way" checked={index === chosen} onChange={() => setChosen(index)} />
                <span className="stack-4">
                  <span className="label">{t(`plugins.account.ways.${wayKey(option)}.title`)}</span>
                  <span className="supporting">{t(`plugins.account.ways.${wayKey(option)}.text`)}</span>
                </span>
              </label>
            ))}
          </fieldset>
        )}

        {way.kind === 'oauth' && way.client === 'self' && (
          <p className="supporting">{t('plugins.account.self', { name: server.name })}</p>
        )}

        {way.kind === 'oauth' && way.client === 'own' && !askApp && (
          <div className="stack-8">
            <p className="supporting">{t('plugins.account.savedApp', { app: way.app, clientId: savedApp ?? '' })}</p>
            <div>
              <Button variant="tonal" onClick={() => setNewApp(true)}>
                {t('plugins.account.otherApp')}
              </Button>
            </div>
          </div>
        )}

        {way.kind === 'oauth' && way.client === 'own' && askApp && (
          <div className="stack">
            <p className="supporting">
              <Trans
                i18nKey="plugins.account.ownApp"
                values={{ app: way.app }}
                components={{ page: <OutLink href={way.consoleUrl} /> }}
              />
            </p>
            <Field label={t('plugins.account.returnAddress')} hint={t('plugins.account.returnAddressHint')}>
              {(props) => (
                <input
                  {...props}
                  className="input"
                  dir="ltr"
                  readOnly
                  value={`${window.location.origin}/plugins/sign-in-return`}
                  onFocus={(event) => event.target.select()}
                />
              )}
            </Field>
            <Field label={t('plugins.account.clientId')} error={fieldError('clientId')}>
              {(props) => (
                <input
                  {...props}
                  className="input"
                  dir="ltr"
                  autoComplete="off"
                  spellCheck={false}
                  value={values.clientId ?? ''}
                  onChange={(event) => set('clientId', event.target.value)}
                />
              )}
            </Field>
            <Field label={t('plugins.account.clientSecret')} error={fieldError('clientSecret')}>
              {(props) => (
                <input
                  {...props}
                  className="input"
                  dir="ltr"
                  type="password"
                  autoComplete="off"
                  value={values.clientSecret ?? ''}
                  onChange={(event) => set('clientSecret', event.target.value)}
                />
              )}
            </Field>
          </div>
        )}

        {way.kind === 'device' && (
          <div className="stack-8">
            <p className="supporting">
              <Trans
                i18nKey="plugins.account.device"
                values={{ address: way.verifyUrl.replace(/^https:\/\//, '') }}
                components={{ page: <OutLink href={way.verifyUrl} /> }}
              />
            </p>
            <p>
              <code className="plugin-code">{SAMPLE_CODE}</code>
            </p>
          </div>
        )}

        {way.kind === 'key' && (
          <div className="stack">
            {way.fields.map((field) => (
              <Field key={field.name} label={field.label} error={fieldError(field.name)}>
                {(props) => (
                  <input
                    {...props}
                    className="input"
                    dir="ltr"
                    type={field.secret ? 'password' : 'text'}
                    autoComplete="off"
                    spellCheck={false}
                    value={values[field.name] ?? ''}
                    onChange={(event) => set(field.name, event.target.value)}
                  />
                )}
              </Field>
            ))}
            {way.helpUrl && (
              <p className="supporting">
                <Trans i18nKey="plugins.account.keyHelp" components={{ page: <OutLink href={way.helpUrl} /> }} />
              </p>
            )}
          </div>
        )}

        {assistants.length > 0 && (
          <fieldset className="plain-fieldset stack-8">
            <legend className="label">{t('plugins.account.assistants')}</legend>
            {assistants.map((assistant) => (
              <label key={assistant.id} className="check">
                <input
                  type="checkbox"
                  checked={uses.has(assistant.id)}
                  onChange={(event) => {
                    const next = new Set(uses);
                    if (event.target.checked) next.add(assistant.id);
                    else next.delete(assistant.id);
                    setUses(next);
                  }}
                />
                <bdi>{assistant.name}</bdi>
              </label>
            ))}
          </fieldset>
        )}

        <p className="supporting">{t('plugins.account.simulated')}</p>
        <div className="row spread">
          <Button variant="quiet" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" type="submit" busy={busy}>
            {way.kind === 'oauth'
              ? t('plugins.account.signIn', { name: server.name })
              : way.kind === 'device'
                ? t('plugins.account.codeEntered')
                : t('plugins.account.connect')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
