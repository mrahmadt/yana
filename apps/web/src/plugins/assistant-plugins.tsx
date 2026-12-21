import { useTranslation } from 'react-i18next';
import { Link, useOutletContext } from 'react-router';
import { withAssistant } from '../app/assistant-settings';
import { SettingsPage } from '../app/settings-pages';
import type { ShellContext } from '../app/shell';
import { Switch } from '../components/ui';
import { allPlugins, assign, needsComputer, stateOf } from './library';
import { AccountUses, PluginIcon, PreviewNotice, useLibrary } from './parts';

// An assistant's settings: which of the person's installed plugins this assistant uses, and with which accounts.
// The same choice as on a plugin's page, from the assistant's side.
export const AssistantPluginsPage = withAssistant(function AssistantPlugins({ assistant }) {
  const { t } = useTranslation();
  const { me } = useOutletContext<ShellContext>();
  const [library, update] = useLibrary(me.user.id);
  const base = `/s/${assistant.spaceId}/plugins`;
  const plugins = allPlugins(library).filter((plugin) => library.installed[plugin.id]);
  return (
    <SettingsPage
      group="assistant"
      groupName={assistant.name}
      title={t('plugins.title')}
      intro={t('plugins.ofAssistant.intro', { name: assistant.name })}
    >
      <PreviewNotice />
      {plugins.length === 0 ? (
        <p className="supporting">{t('plugins.ofAssistant.none')}</p>
      ) : (
        <div className="stack">
          {plugins.map((plugin) => {
            const installed = library.installed[plugin.id];
            if (!installed) return null;
            const on = Boolean(installed.assistants[assistant.id]);
            const state = stateOf(plugin, installed);
            return (
              <div key={plugin.id} className="plugin-choice">
                <PluginIcon plugin={plugin} small />
                <div className="stack-8 grow">
                  <Switch
                    label={plugin.name}
                    description={plugin.summary}
                    checked={on}
                    onChange={(next) => update((now) => assign(now, plugin.id, assistant.id, next))}
                  />
                  {on && needsComputer(plugin) && !assistant.computer && (
                    <p className="status warning">{t('plugins.ofAssistant.noComputer', { name: assistant.name })}</p>
                  )}
                  {on && (state === 'needs-sign-in' || state === 'problem') && (
                    <p className="supporting">
                      {t(`plugins.stateText.${state}`)}{' '}
                      <Link to={`${base}/${plugin.id}`}>{t('plugins.ofAssistant.open')}</Link>
                    </p>
                  )}
                  <AccountUses
                    plugin={plugin}
                    installed={installed}
                    assistantId={assistant.id}
                    legend={t('plugins.assistants.accounts', { name: assistant.name })}
                    update={update}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
      <p>
        <Link to={base}>{t('plugins.ofAssistant.browse')}</Link>
      </p>
    </SettingsPage>
  );
});
