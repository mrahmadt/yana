import type { PluginAccountGrants, PluginView } from '@app/contracts';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { errorText } from '../api';
import { Dialog, Disclosure } from '../components/overlay';
import { Button, Notice } from '../components/ui';
import { isolate } from '../i18n/format';
import { usePluginActions } from './data';

export const needsAccountChoice = (plugin: PluginView) => (plugin.server?.accounts.length ?? 0) > 1;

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
  const save = async (accounts: PluginAccountGrants) => {
    setBusy(true);
    setFailed(null);
    try {
      await actions.assign(plugin.id, assistantId, accounts);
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
      <AccountChoices
        plugin={plugin}
        initial={plugin.accountGrants?.[assistantId] ?? {}}
        busy={busy}
        failed={failed}
        onSave={save}
        onClose={onClose}
      />
    </Dialog>
  );
}

export function AccountChoices({
  plugin,
  initial,
  busy,
  failed,
  onSave,
  onClose,
}: {
  plugin: PluginView;
  initial: PluginAccountGrants;
  busy: boolean;
  failed?: string | null;
  onSave: (accounts: PluginAccountGrants) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const accounts = plugin.server?.accounts ?? [];
  const several = accounts.length > 1;
  // Keep edits when a box is unchecked and checked again, but send only checked accounts.
  const [selected, setSelected] = useState(() => Object.keys(initial));
  const [rules, setRules] = useState(initial);
  const chosen = accounts.filter(({ id }) => selected.includes(id));
  return (
    <div className="stack">
      {several && <p className="supporting">{t('plugins.access.hint')}</p>}
      {accounts.map(({ id, label }) => {
        const checked = selected.includes(id);
        const name = label || t('plugins.accounts.unlabelled');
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
              <Disclosure startOpen={!several} label={t('plugins.access.rules', { name: isolate(name) })}>
                {plugin.tools.map((tool) => {
                  const toolId = tool.id;
                  if (!toolId) return null;
                  const owner = tool.rules?.[id] ?? 'ask';
                  const value = rules[id]?.[toolId];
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
                        <option value="">
                          {t('plugins.access.default', { rule: t(`plugins.server.rule.${owner}`) })}
                        </option>
                        {owner !== 'block' && <option value="ask">{t('plugins.access.ask')}</option>}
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
          disabled={!chosen.length}
          onClick={() => void onSave(Object.fromEntries(chosen.map(({ id }) => [id, rules[id] ?? {}])))}
        >
          {t('common.save')}
        </Button>
      </div>
    </div>
  );
}
