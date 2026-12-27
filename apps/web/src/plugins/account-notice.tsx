import type { RoutineMessage } from '@app/contracts';
import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Button, Notice } from '../components/ui';
import { KeyDialog } from './accounts';
import { usePlugins } from './data';
import { SignInAgain } from './sign-in';

// In the chat: an account of a plugin stopped working, with what fixes it. It says so once the account works again.
export function AccountNotice({ notice }: { notice: Extract<RoutineMessage, { kind: 'account' }> }) {
  const { t } = useTranslation();
  const plugins = usePlugins();
  const [open, setOpen] = useState(false);
  const plugin = plugins.data?.find((each) => each.id === notice.pluginId);
  const account = plugin?.server?.accounts.find((each) => each.id === notice.accountId);
  const fixed = account?.needsSignIn === false;
  const removed = plugins.data !== undefined && !account;
  const close = () => setOpen(false);
  return (
    <Notice tone={fixed ? 'success' : removed ? undefined : 'warning'}>
      <div className="stack-8">
        <strong className="reminder-text">
          <Trans
            i18nKey={
              fixed
                ? 'plugins.accounts.notice.fixed'
                : notice.needs === 'signIn'
                  ? 'plugins.accounts.notice.signIn'
                  : 'plugins.accounts.notice.key'
            }
            values={{ name: notice.name }}
            components={{ name: <bdi /> }}
          />
        </strong>
        {removed ? (
          <p>{t('plugins.accounts.notice.removed')}</p>
        ) : (
          !fixed && (
            <p>
              {t(notice.needs === 'signIn' ? 'plugins.accounts.notice.signInText' : 'plugins.accounts.notice.keyText')}
            </p>
          )
        )}
        {account && !fixed && (
          <div className="row">
            <Button onClick={() => setOpen(true)}>
              {t(account.signIn ? 'plugins.accounts.signInAgain' : 'plugins.accounts.changeKey')}
            </Button>
          </div>
        )}
      </div>
      {open &&
        plugin &&
        account &&
        (account.signIn ? (
          <SignInAgain plugin={plugin} accountId={account.id} onClose={close} />
        ) : (
          <KeyDialog plugin={plugin} account={account} onClose={close} />
        ))}
    </Notice>
  );
}
