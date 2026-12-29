import type { PluginAccountGrants, PluginView } from '@app/contracts';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { errorText } from '../api';
import { Dialog, Disclosure } from '../components/overlay';
import { Button, Notice } from '../components/ui';
import { isolate } from '../i18n/format';
import { usePluginActions } from './data';
import { ManagedSkills } from './managed-skills';

export const needsAccountChoice = (plugin: PluginView) =>
  !!plugin.installation || (plugin.server?.accounts.length ?? 0) > 1;

export function AccountAccess({
  plugin,
  assistantId,
  name,
  onClose,
  onSaved,
}: {
  plugin: PluginView;
  assistantId: string;
  name: string;
  onClose: () => void;
  onSaved?: () => void | Promise<void>;
}) {
  const { t } = useTranslation();
  const actions = usePluginActions();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [image] = useState(plugin.installation?.image);
  const [available] = useState(plugin.installation?.available);
  const save = async (accounts: PluginAccountGrants, skills: string[]) => {
    setBusy(true);
    setFailed(null);
    try {
      await actions.assign(plugin.id, assistantId, accounts, image ? { image, skills } : undefined);
      onClose();
    } catch (error) {
      setFailed(errorText(error));
      setBusy(false);
      return;
    }
    await onSaved?.();
  };
  return (
    <Dialog open title={t('plugins.access.title', { name: isolate(name) })} busy={busy} onClose={onClose}>
      {image !== plugin.installation?.image || available !== plugin.installation?.available ? (
        <Notice tone="warning">{t('plugins.managed.changed')}</Notice>
      ) : (
        <AccountChoices
          plugin={plugin}
          assistantId={assistantId}
          initial={plugin.accountGrants?.[assistantId] ?? {}}
          busy={busy}
          failed={failed}
          onSave={save}
          onClose={onClose}
        />
      )}
    </Dialog>
  );
}

export function AccountChoices({
  plugin,
  assistantId,
  initial,
  busy,
  failed,
  onSave,
  onClose,
}: {
  plugin: PluginView;
  assistantId?: string;
  initial: PluginAccountGrants;
  busy: boolean;
  failed?: string | null;
  onSave: (accounts: PluginAccountGrants, skills: string[]) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const installation = plugin.installation;
  const offline = installation?.available === false;
  const assigned = !!assistantId && plugin.assistants.includes(assistantId);
  const [skills, setSkills] = useState(() => {
    if (!assistantId || !installation) return [];
    const roles = installation.policy.companion?.skills;
    return (installation.selections[assistantId] ?? []).filter(
      (name) => roles?.[name] === 'optional' || roles?.[name] === 'recommended',
    );
  });
  const targets = installation ? [installation.target] : (plugin.server?.accounts.map(({ id }) => id) ?? []);
  const several = targets.length > 1;
  // Keep edits when a box is unchecked and checked again, but send only checked accounts.
  const [selected, setSelected] = useState(() => Object.keys(initial));
  const [rules, setRules] = useState(initial);
  const chosen = targets.filter((id) => installation || selected.includes(id));
  return (
    <div className="stack">
      {several && <p className="supporting">{t('plugins.access.hint')}</p>}
      {installation && <p>{t('plugins.managed.assign', { name: isolate(plugin.name) })}</p>}
      {offline && <p className="supporting">{t('plugins.managed.offline')}</p>}
      {installation?.keyState === 'missing' && <p className="supporting">{t('plugins.managed.needsKey')}</p>}
      {installation?.keyState === 'rejected' && <Notice tone="warning">{t('plugins.managed.rejected')}</Notice>}
      {installation && (
        <ManagedSkills
          policy={installation.policy}
          skills={plugin.skills}
          choice={{
            assigned,
            allowed: offline ? (installation.selections[assistantId ?? ''] ?? []) : undefined,
            selected: skills,
            busy,
            change: setSkills,
          }}
        />
      )}
      {targets.map((id) => {
        const checked = chosen.includes(id);
        const name = plugin.server?.accounts.find((item) => item.id === id)?.label || t('plugins.accounts.unlabelled');
        return (
          <div key={id} className="stack-8">
            {several && (
              <label className="choice">
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={busy}
                  onChange={() => setSelected(checked ? selected.filter((key) => key !== id) : [...selected, id])}
                />
                <bdi className="label">{name}</bdi>
              </label>
            )}
            {checked && !!plugin.tools?.length && (
              <Disclosure
                startOpen={!several}
                label={
                  installation ? t('plugins.managed.permissions') : t('plugins.access.rules', { name: isolate(name) })
                }
              >
                {plugin.tools.map((tool) => {
                  const toolId = tool.id;
                  if (!toolId) return null;
                  const owner = tool.rules?.[id] ?? 'ask';
                  const value = rules[id]?.[toolId];
                  const limit = offline ? initial[id]?.[toolId] : undefined;
                  return (
                    <label key={toolId} className="stack-4">
                      <code className="plugin-tool">{tool.name}</code>
                      <select
                        className="input"
                        disabled={busy || owner === 'block'}
                        value={owner === 'block' ? '' : (value ?? '')}
                        onChange={(event) => {
                          const next = { ...rules[id] };
                          const rule = event.target.value;
                          if (rule === 'ask' || rule === 'block') next[toolId] = rule;
                          else delete next[toolId];
                          setRules({ ...rules, [id]: next });
                        }}
                      >
                        <option value="" disabled={!!limit}>
                          {t('plugins.access.default', { rule: t(`plugins.server.rule.${owner}`) })}
                        </option>
                        {owner !== 'block' && (
                          <option value="ask" disabled={limit === 'block'}>
                            {t('plugins.access.ask')}
                          </option>
                        )}
                        {owner !== 'block' && <option value="block">{t('plugins.server.rule.block')}</option>}
                      </select>
                    </label>
                  );
                })}
              </Disclosure>
            )}
          </div>
        );
      })}
      {failed && <Notice tone="error">{failed}</Notice>}
      <div className="row spread">
        <Button variant="quiet" disabled={busy} onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button
          variant="primary"
          busy={busy}
          disabled={!chosen.length || (offline && !assigned)}
          onClick={() => void onSave(Object.fromEntries(chosen.map((id) => [id, rules[id] ?? {}])), skills)}
        >
          {t(installation ? 'plugins.managed.saveAccess' : 'common.save')}
        </Button>
      </div>
    </div>
  );
}
