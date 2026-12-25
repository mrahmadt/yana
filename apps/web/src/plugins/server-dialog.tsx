import type { CatalogSignIn, PackageServer, PluginView, ServerPreview } from '@app/contracts';
import { useEffect, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { errorText } from '../api';
import { MoreOptions } from '../components/more-options';
import { Dialog } from '../components/overlay';
import { Button, Field, Notice } from '../components/ui';
import { OutLink } from '../i18n/links';
import { usePluginActions } from './data';
import { AddStep, AddTitle, PluginIcon, ToolSummary } from './parts';
import { SignInPanel } from './sign-in';

// Adds a remote MCP server by its address, with one header for a key when it needs one, or a sign-in when it asks for
// one. The server is read first; Add reads it again and keeps its tools as they are then. `named`: one that a package
// or the catalog names, whose address stays as it is. `how`: how the catalog says it connects.
export function ServerDialog({
  named,
  how,
  onClose,
  onAdded,
}: {
  named?: PackageServer;
  how?: CatalogSignIn;
  onClose: () => void;
  onAdded: (plugin: PluginView) => void | Promise<void>;
}) {
  const { t } = useTranslation();
  const actions = usePluginActions();
  const [address, setAddress] = useState(named?.address ?? '');
  const [headerName, setHeaderName] = useState(how?.kind === 'key' ? how.header : (named?.header ?? ''));
  const [headerValue, setHeaderValue] = useState('');
  const [preview, setPreview] = useState<ServerPreview | null>(null);
  // A finished sign-in, once the server asked for one.
  const [signIn, setSignIn] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);
  // Each try that finds the key half given opens its fields.
  const [halfKey, setHalfKey] = useState<{ key?: true }>({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  // The header a package names is no key by itself: without a value the server is asked as it is.
  const keyed =
    how?.kind === 'key' || (headerName.trim() !== '' && headerName !== named?.header) || headerValue.trim() !== '';
  const keyMissing = checked && keyed && (!headerName.trim() || !headerValue.trim());
  const changed = () => {
    setPreview(null);
    setSignIn(null);
    setFailed(null);
  };
  const needsSignIn = Boolean(preview?.signIn) && !signIn;

  // Read, and signed in to when it asks: the second step says what it brings.
  const found = preview && !preview.signIn ? preview : null;
  // Nothing was filled in on the first step.
  const only = how !== undefined && how.kind !== 'key';

  const submit = async () => {
    setChecked(true);
    setHalfKey(keyed && (!headerName.trim() || !headerValue.trim()) ? { key: true } : {});
    if (!address.trim() || (keyed && (!headerName.trim() || !headerValue.trim()))) return;
    setBusy(true);
    setFailed(null);
    const input = {
      address: address.trim(),
      ...(keyed && { header: { name: headerName.trim(), value: keyFor(how, headerValue.trim()) } }),
      ...(signIn && { signIn }),
    };
    try {
      if (!preview) setPreview(await actions.previewServer(input));
      else if (!needsSignIn) await onAdded(await actions.addServer(input));
    } catch (error) {
      setFailed(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  // With nothing to fill in, the server is read at once.
  const begun = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the dialog opens.
  useEffect(() => {
    if (!how || how.kind === 'key' || begun.current) return;
    begun.current = true;
    void submit();
  }, []);

  const keyField = (
    <Field
      label={t('plugins.server.headerValue')}
      error={keyMissing && !headerValue.trim() ? t('plugins.skill.required') : null}
    >
      {(props) => (
        <input
          {...props}
          className="input"
          dir="ltr"
          type="password"
          autoComplete="off"
          spellCheck={false}
          maxLength={4000}
          disabled={busy}
          value={headerValue}
          onChange={(event) => {
            setHeaderValue(event.target.value);
            changed();
          }}
        />
      )}
    </Field>
  );

  return (
    <Dialog
      open
      busy={busy}
      title={
        found ? (
          <AddTitle name={found.name} />
        ) : named ? (
          t('plugins.package.connectLabel', { name: named.name })
        ) : (
          t('plugins.server.title')
        )
      }
      intro={found && <bdi dir="ltr">{found.address}</bdi>}
      icon={found && <PluginIcon plugin={{ id: found.name, name: found.name }} />}
      onClose={onClose}
    >
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {!found && (
          <>
            <Field
              label={t('plugins.server.address')}
              hint={named ? undefined : t('plugins.server.addressHint')}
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
                  readOnly={named !== undefined}
                  value={address}
                  onChange={(event) => {
                    setAddress(event.target.value);
                    changed();
                  }}
                />
              )}
            </Field>
            {how?.kind === 'key' && (
              <>
                <Help url={how.url} i18nKey="plugins.catalog.keyHelp" />
                {keyField}
              </>
            )}
            {!preview?.signIn && !signIn && !how && (
              <MoreOptions
                title={t('plugins.server.needsKey')}
                what={t('plugins.server.needsKeyWhat')}
                startOpen={named?.header !== undefined || headerName.trim() !== '' || headerValue !== ''}
                problems={halfKey}
                fields={['key']}
              >
                <Field
                  label={t('plugins.server.headerName')}
                  hint={t('plugins.server.headerHint')}
                  error={keyMissing && !headerName.trim() ? t('plugins.skill.required') : null}
                >
                  {(props) => (
                    <input
                      {...props}
                      className="input"
                      dir="ltr"
                      spellCheck={false}
                      autoCapitalize="none"
                      maxLength={100}
                      disabled={busy}
                      value={headerName}
                      onChange={(event) => {
                        setHeaderName(event.target.value);
                        changed();
                      }}
                    />
                  )}
                </Field>
                {keyField}
              </MoreOptions>
            )}
            {how?.kind === 'self' && how.untried && needsSignIn && (
              <p className="supporting">{t('plugins.catalog.untried')}</p>
            )}
            {preview?.signIn && !signIn && (
              <SignInPanel
                address={preview.address}
                selfRegister={preview.signIn.selfRegister}
                guide={how?.kind === 'app' ? <AppGuide how={how} /> : undefined}
                onSignedIn={(finished) => {
                  // Its tools are read now, with the sign-in.
                  setSignIn(finished);
                  setBusy(true);
                  actions
                    .previewServer({ address: address.trim(), signIn: finished })
                    .then(setPreview, (error) => {
                      setSignIn(null);
                      setFailed(errorText(error));
                    })
                    .finally(() => setBusy(false));
                }}
              />
            )}
          </>
        )}
        {found && (
          <AddStep>
            <ToolSummary tools={found.tools} />
            {found.more && <p className="supporting">{t('plugins.server.more', { count: found.tools.length })}</p>}
            <Notice>
              <p>{t(how ? 'plugins.catalog.asks' : 'plugins.server.notReviewed')}</p>
            </Notice>
          </AddStep>
        )}
        {failed && (
          <Notice tone="error">
            <p dir="auto">{failed}</p>
          </Notice>
        )}
        <div className="row spread vault-foot">
          <Button
            variant="quiet"
            onClick={() => {
              if (!found || only) return onClose();
              setPreview(null);
              setFailed(null);
            }}
            disabled={busy}
          >
            {t(found && !only ? 'plugins.program.back' : 'common.cancel')}
          </Button>
          {!needsSignIn && (
            <Button variant="primary" type="submit" busy={busy}>
              {found ? t('plugins.tools.add', { name: found.name }) : t('plugins.github.read')}
            </Button>
          )}
        </div>
      </form>
    </Dialog>
  );
}

// The key as the server takes it: what the catalog says comes before it is added when the person left it out.
export function keyFor(how: CatalogSignIn | undefined, value: string): string {
  const prefix = how?.kind === 'key' ? (how.prefix ?? '') : '';
  return value.toLowerCase().startsWith(prefix.toLowerCase()) ? value : `${prefix}${value}`;
}

// How to make the app: the catalog's steps, or only the page that explains it.
export function AppGuide({ how }: { how: Extract<CatalogSignIn, { kind: 'app' }> }) {
  if (!how.steps?.length) return <Help url={how.url} i18nKey="plugins.catalog.appHelp" />;
  return (
    <>
      <Help url={how.url} i18nKey="plugins.catalog.appSteps" />
      <ol className="app-steps supporting">
        {how.steps.map((step, n) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the steps never change place.
          <li key={n} dir="auto">
            {step}
          </li>
        ))}
      </ol>
    </>
  );
}

// Where the person makes the key or the app that the server needs.
function Help({
  url,
  i18nKey,
}: {
  url: string;
  i18nKey: 'plugins.catalog.keyHelp' | 'plugins.catalog.appHelp' | 'plugins.catalog.appSteps';
}) {
  return (
    <p className="supporting">
      <Trans
        i18nKey={i18nKey}
        values={{ host: URL.parse(url)?.host ?? url }}
        components={{ page: <OutLink href={url} />, host: <bdi /> }}
      />
    </p>
  );
}
