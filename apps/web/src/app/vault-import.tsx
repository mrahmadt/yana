import { type ImportPlan, type ImportSkip, planImport, type VaultImportResult, type VaultItem } from '@app/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { FileUp } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { Dialog } from '../components/overlay';
import { Button, Notice } from '../components/ui';

// Import logins from a CSV file: read in the browser, previewed, then sent as logins. The file itself never leaves.

const MAX_BYTES = 5 * 1024 * 1024;
const REASONS: ImportSkip[] = ['duplicate', 'notHttps', 'insideNetwork', 'noPassword', 'noAddress', 'notLogin'];

type Step =
  | { at: 'pick'; problem: string | null }
  | { at: 'preview'; file: string; plan: ImportPlan }
  | { at: 'done'; file: string; result: VaultImportResult };

const hostOf = (address: string) => URL.parse(address)?.host ?? address;

export function ImportDialog({
  path,
  spaceId,
  spaceName,
  items,
  limit,
  onClose,
}: {
  path: string;
  spaceId: string;
  spaceName: string;
  items: VaultItem[];
  limit: number;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const picker = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<Step>({ at: 'pick', problem: null });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const room = Math.max(0, limit - items.length);

  const read = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_BYTES) return setStep({ at: 'pick', problem: t('vault.import.tooBig') });
    const text = await file.text().catch(() => null);
    if (text === null) return setStep({ at: 'pick', problem: t('vault.import.unreadable') });
    const have = items.flatMap((item) =>
      item.kind === 'login' ? [{ address: item.address, username: item.username }] : [],
    );
    const plan = planImport(text, have);
    if (!plan.readable) return setStep({ at: 'pick', problem: t('vault.import.notLogins') });
    setFailed(null);
    setStep({ at: 'preview', file: file.name, plan });
  };

  const run = async (file: string, plan: ImportPlan) => {
    setBusy(true);
    setFailed(null);
    try {
      const result = await api<VaultImportResult>('POST', `${path}/import`, {
        logins: plan.logins.map((row) => row.login),
      });
      await queryClient.invalidateQueries({ queryKey: ['vault', spaceId] });
      setStep({ at: 'done', file, result });
    } catch (cause) {
      setFailed(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open busy={busy} title={t('vault.import.title')} onClose={onClose}>
      {step.at === 'pick' && (
        <div className="stack">
          <p>{t('vault.import.intro')}</p>
          {step.problem && (
            <Notice tone="error">
              <p>{step.problem}</p>
            </Notice>
          )}
          <div>
            <Button variant="primary" onClick={() => picker.current?.click()}>
              <FileUp size={16} aria-hidden="true" />
              {t('vault.import.choose')}
            </Button>
            <input
              ref={picker}
              type="file"
              accept=".csv,text/csv"
              hidden
              onChange={(event) => {
                void read(event.target.files?.[0]);
                event.target.value = '';
              }}
            />
          </div>
          <p className="supporting">{t('vault.import.private')}</p>
        </div>
      )}
      {step.at === 'preview' && (
        <Preview
          file={step.file}
          plan={step.plan}
          room={room}
          spaceName={spaceName}
          busy={busy}
          failed={failed}
          onBack={() => setStep({ at: 'pick', problem: null })}
          onImport={() => void run(step.file, step.plan)}
        />
      )}
      {step.at === 'done' && (
        <div className="stack">
          <Notice tone="success">
            <p>{t('vault.import.added', { count: step.result.added, space: spaceName })}</p>
          </Notice>
          {step.result.duplicates + step.result.failed > 0 && (
            <p>{t('vault.import.notAdded', { count: step.result.duplicates + step.result.failed })}</p>
          )}
          <p>
            <strong>{t('vault.import.deleteFile', { file: step.file })}</strong>
          </p>
          <div className="row spread">
            <span />
            <Button variant="primary" onClick={onClose}>
              {t('vault.import.done')}
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}

function Preview({
  file,
  plan,
  room,
  spaceName,
  busy,
  failed,
  onBack,
  onImport,
}: {
  file: string;
  plan: ImportPlan;
  room: number;
  spaceName: string;
  busy: boolean;
  failed: string | null;
  onBack: () => void;
  onImport: () => void;
}) {
  const { t } = useTranslation();
  const count = plan.logins.length;
  const fits = count <= room;
  const skipped = REASONS.map((reason) => ({
    reason,
    rows: plan.skipped.filter((one) => one.reason === reason),
  })).filter((group) => group.rows.length);
  return (
    <div className="stack">
      <p>
        <strong>
          <bdi>{file}</bdi>
        </strong>
        {': '}
        {t('vault.import.found', { count: count + plan.skipped.length })}
      </p>
      {failed && (
        <Notice tone="error">
          <p>{failed}</p>
        </Notice>
      )}
      {!fits && (
        <Notice tone="warning">
          <p>{t('vault.import.noRoom', { count: room })}</p>
        </Notice>
      )}
      {count > 0 && (
        <section className="stack-8">
          <h3 className="label">{t('vault.import.toImport', { count })}</h3>
          <ul className="list vault-import-list">
            {plan.logins.map((row) => (
              <li key={row.line}>
                <span className="tight">
                  <span className="label">
                    <bdi>{row.login.title}</bdi>
                  </span>
                  <span className="supporting">
                    <bdi>
                      {row.login.username
                        ? t('vault.loginDetail', { user: row.login.username, address: hostOf(row.login.address) })
                        : hostOf(row.login.address)}
                    </bdi>
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {skipped.length > 0 && (
        <section className="stack-8">
          <h3 className="label">{t('vault.import.skipped', { count: plan.skipped.length })}</h3>
          <ul className="stack-8 vault-import-skips">
            {skipped.map((group) => (
              <li key={group.reason}>
                {t(`vault.import.reasons.${group.reason}`, { count: group.rows.length })}{' '}
                <span className="supporting">
                  <bdi>
                    {group.rows
                      .slice(0, 3)
                      .map((one) => one.title || t('vault.import.line', { line: one.line }))
                      .join(', ')}
                    {group.rows.length > 3 ? '…' : ''}
                  </bdi>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {plan.badKeys > 0 && (
        <Notice tone="warning">
          <p>{t('vault.import.badKeys', { count: plan.badKeys })}</p>
        </Notice>
      )}
      {count > 0 && <p className="supporting">{t('vault.import.who', { space: spaceName })}</p>}
      <div className="row spread vault-foot">
        <button type="button" className="button quiet" onClick={onBack} disabled={busy}>
          {t('vault.import.back')}
        </button>
        <Button variant="primary" busy={busy} disabled={!count || !fits} onClick={onImport}>
          {t('vault.import.run', { count })}
        </Button>
      </div>
    </div>
  );
}
