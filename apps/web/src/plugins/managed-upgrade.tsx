import type { ManagedInstallation, PluginView } from '@app/contracts';
import { useTranslation } from 'react-i18next';
import { Notice } from '../components/ui';
import { commaList, isolate } from '../i18n/format';
import { type ManagedPreview, sameCredentialBinding, skillChanges } from './managed';

export function ManagedUpgrade({
  plugin,
  row,
  preview,
}: {
  plugin?: PluginView;
  row: ManagedInstallation;
  preview: ManagedPreview;
}) {
  const { t } = useTranslation();
  const previous = plugin?.installation?.policy ?? row.policy;
  if (!previous) return null;
  const beforeTools = Object.values(previous.settings ?? {})[0]?.tools ?? [];
  const afterTools = Object.values(preview.policy.settings ?? {})[0]?.tools ?? [];
  const added = afterTools.filter((name) => !beforeTools.includes(name));
  const removed = beforeTools.filter((name) => !afterTools.includes(name));
  const changes = plugin ? skillChanges(plugin, preview) : [];
  const losesAccess = changes.some(({ before, after }) => before === 'required' || after === 'required');
  const choices = Object.values(plugin?.installation?.selections ?? {}).flat();
  return (
    <>
      {changes.map(({ name, before, after, instructions }) => {
        const skill = isolate(name);
        return (
          <div className="stack-4" key={name}>
            {!before && after && (
              <p>{t('plugins.managed.addedSkill', { name: skill, role: t(`plugins.managed.${after}`) })}</p>
            )}
            {before && !after && (
              <p>{t('plugins.managed.removedSkill', { name: skill, role: t(`plugins.managed.${before}`) })}</p>
            )}
            {before && after && before !== after && (
              <p>
                {t('plugins.managed.changedRole', {
                  name: skill,
                  before: t(`plugins.managed.${before}`),
                  after: t(`plugins.managed.${after}`),
                })}
              </p>
            )}
            {instructions && <p>{t('plugins.managed.changedInstructions', { name: skill })}</p>}
          </div>
        );
      })}
      {!!plugin?.assistants.length && losesAccess && (
        <Notice tone="warning">{t('plugins.managed.loseAssignments')}</Notice>
      )}
      {!losesAccess && changes.some(({ name }) => choices.includes(name)) && (
        <Notice tone="warning">{t('plugins.managed.loseChoices')}</Notice>
      )}
      {!!removed.length && <p>{t('plugins.managed.keyToolsBefore', { tools: commaList(removed) })}</p>}
      {!!added.length && <p>{t('plugins.managed.keyToolsAfter', { tools: commaList(added) })}</p>}
      {row.keyState && row.keyState !== 'missing' && !sameCredentialBinding(previous, preview.policy) && (
        <Notice tone="warning">{t('plugins.managed.loseKey')}</Notice>
      )}
    </>
  );
}
