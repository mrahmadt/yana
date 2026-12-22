import type { PackageServer, PluginView } from '@app/contracts';
import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { errorText } from '../api';
import { useAssistants } from '../app/data';
import { Button } from '../components/ui';
import { usePluginActions, usePlugins } from './data';
import { ServerDialog } from './server-dialog';

const hostOf = (address: string) => URL.parse(address)?.host ?? address;

// The person's own server at the address that a package names: every package that names it shares this connection.
export const connectedTo = (server: PackageServer, plugins: PluginView[]) =>
  server.address ? plugins.find((plugin) => plugin.server?.address === server.address) : undefined;

// A server's name and host, whether it is connected, or why Yana cannot use it.
export function PackageServerText({ server, connected }: { server: PackageServer; connected?: boolean }) {
  const { t } = useTranslation();
  return (
    <>
      <span className="label">
        <bdi>{server.name}</bdi>
      </span>
      <span className="supporting">
        {server.address ? (
          <bdi>{hostOf(server.address)}</bdi>
        ) : (
          t(`plugins.package.problem.${server.problem ?? 'address'}`)
        )}
        {connected && ` · ${t('plugins.package.connected')}`}
      </span>
    </>
  );
}

// The servers a package names, each to connect or already connected. A new connection goes to the assistants that use
// the package.
export function PackageServers({ plugin, base, spaceId }: { plugin: PluginView; base: string; spaceId: string }) {
  const { t } = useTranslation();
  const plugins = usePlugins().data ?? [];
  const [connecting, setConnecting] = useState<PackageServer | null>(null);
  const actions = usePluginActions();
  return (
    <section className="stack">
      <div className="stack-8">
        <h2>{t('plugins.package.title')}</h2>
        <p className="supporting">{t('plugins.package.text')}</p>
      </div>
      <ul className="list">
        {plugin.servers?.map((server) => {
          const connected = connectedTo(server, plugins);
          return (
            <li key={`${server.name} ${server.address ?? ''}`}>
              <span className="stack-4 grow">
                <PackageServerText server={server} connected={connected !== undefined} />
                {connected && <GiveToo plugin={plugin} server={connected} spaceId={spaceId} />}
              </span>
              {connected ? (
                <Link
                  className="button"
                  to={`${base}/${connected.id}`}
                  aria-label={t('plugins.package.openLabel', { name: connected.name })}
                >
                  {t('plugins.package.open')}
                </Link>
              ) : (
                server.address && (
                  <Button
                    onClick={() => setConnecting(server)}
                    aria-label={t('plugins.package.connectLabel', { name: server.name })}
                  >
                    {t('plugins.package.connect')}
                  </Button>
                )
              )}
            </li>
          );
        })}
      </ul>
      {connecting && (
        <ServerDialog
          named={connecting}
          onClose={() => setConnecting(null)}
          onAdded={async (added) => {
            // One that is refused shows on the server's line, with the button to try again.
            await Promise.allSettled(plugin.assistants.map((id) => actions.assign(added.id, id, true)));
            setConnecting(null);
          }}
        />
      )}
    </section>
  );
}

// Names the assistants that use the package but not this server, with a button to give it to them too.
function GiveToo({ plugin, server, spaceId }: { plugin: PluginView; server: PluginView; spaceId: string }) {
  const { t } = useTranslation();
  const actions = usePluginActions();
  const assistants = useAssistants(spaceId).data ?? [];
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const without = assistants.filter(
    (assistant) => plugin.assistants.includes(assistant.id) && !server.assistants.includes(assistant.id),
  );
  if (without.length === 0) return null;
  return (
    <span className="stack-8">
      <span className="supporting">
        <Trans
          i18nKey="plugins.package.without"
          values={{ names: without.map((assistant) => assistant.name).join(t('sidebar.listSeparator')) }}
          components={{ names: <bdi /> }}
        />
      </span>
      <span>
        <Button
          busy={busy}
          onClick={async () => {
            setBusy(true);
            setFailed(null);
            try {
              for (const assistant of without) await actions.assign(server.id, assistant.id, true);
            } catch (error) {
              setFailed(errorText(error));
            } finally {
              setBusy(false);
            }
          }}
        >
          {t('plugins.package.give', { count: without.length })}
        </Button>
      </span>
      {failed && (
        <span className="field-error" role="alert">
          {failed}
        </span>
      )}
    </span>
  );
}
