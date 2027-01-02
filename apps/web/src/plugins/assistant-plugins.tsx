import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { SuggestionsSwitch, withAssistant } from '../app/assistant-settings';
import { SettingsPage } from '../app/settings-pages';
import { LoadProblem } from '../components/page-state';
import { useCatalog } from './catalog';
import { useManaged, usePlugins } from './data';
import { accountNeeds, brokenAccount, PluginIcon, useHolds } from './parts';
import { UseSwitch } from './plugin-page';

// An assistant's settings: which of the person's plugins this assistant uses. The same choice as on a plugin's page,
// from the assistant's side.
export const AssistantPluginsPage = withAssistant(function AssistantPlugins({ assistant }) {
  const { t } = useTranslation();
  const holds = useHolds();
  const plugins = usePlugins();
  const managed = useManaged();
  const catalog = useCatalog().data;
  const base = `/s/${assistant.spaceId}/plugins`;
  return (
    <SettingsPage
      group="assistant"
      groupName={assistant.name}
      title={t('plugins.title')}
      intro={t('plugins.ofAssistant.intro', { name: assistant.name })}
      action={
        catalog &&
        !catalog.off && (
          <Link className="button secondary" to={base}>
            {t('plugins.browse.title')}
          </Link>
        )
      }
    >
      {plugins.isError ? (
        <LoadProblem
          error={plugins.error}
          title={t('plugins.loadFailed')}
          busy={plugins.isFetching}
          onRetry={() => void plugins.refetch()}
        />
      ) : plugins.data?.length === 0 ? (
        <p className="supporting">{t('plugins.yours.none')}</p>
      ) : (
        <div className="stack">
          {plugins.data?.map((plugin) => {
            const broken = brokenAccount(plugin, assistant.id);
            return (
              <div key={`${assistant.id}:${plugin.id}`} className="plugin-choice">
                <PluginIcon plugin={plugin} small />
                <div className="grow">
                  <UseSwitch
                    plugin={plugin}
                    row={managed.data?.installations.find((row) => row.id === plugin.id)}
                    assistantId={assistant.id}
                    assistantName={assistant.name}
                    label={plugin.name}
                    description={
                      plugin.blocked
                        ? t('plugins.blocked.text')
                        : plugin.server?.program && !assistant.computerOn
                          ? t('plugins.program.needsComputer')
                          : broken
                            ? t(accountNeeds(broken))
                            : holds.plugin(plugin)
                    }
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
      <p>
        <Link to={`${base}?show=yours`}>{t('plugins.ofAssistant.open')}</Link>
      </p>
      <SuggestionsSwitch assistant={assistant} />
    </SettingsPage>
  );
});
