import type { RoutineProposal, WorkPlan } from '@app/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { CalendarPlus } from 'lucide-react';
import { useContext, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { api, errorText } from '../api';
import { assistantTab } from '../app/data';
import { modelName, useModelChoices } from '../app/model-names';
import { NextTimes, RepeatDescription } from '../app/repeat-fields';
import { Button } from '../components/ui';
import { Approvals } from './approval-card';

function Plan({ plan, timeZone }: { plan: WorkPlan; timeZone: string }) {
  const { t } = useTranslation();
  const { schedule } = plan;
  return (
    <div className="approval-text">
      {plan.name && <strong dir="auto">{plan.name}</strong>}
      <p className="reminder-text" dir="auto">
        {plan.message}
      </p>
      {plan.done ? (
        <span>{t('routines.ended')}</span>
      ) : schedule ? (
        <>
          {schedule.repeat && (
            <span className="label">
              <RepeatDescription repeat={schedule.repeat} time={schedule.time} paused={plan.paused} />
            </span>
          )}
          {plan.paused && <span className="supporting">{t('routines.proposal.ifResumed')}</span>}
          <NextTimes times={schedule.next} timeZone={timeZone} />
        </>
      ) : (
        <>
          {plan.webhook && plan.paused && <span className="label">{t('routines.webhook.paused')}</span>}
          <span className="supporting">
            {t(plan.webhook ? 'routines.proposal.webhook' : 'routines.proposal.manual')}
          </span>
        </>
      )}
      <span className="supporting">
        {t(
          plan.endAfterReport
            ? 'routines.proposal.end'
            : plan.onlyWhenNeeded
              ? 'routines.proposal.conditional'
              : 'routines.proposal.every',
        )}
      </span>
    </div>
  );
}

export function RoutineCard({
  proposal,
  replyId,
  active,
}: {
  proposal: RoutineProposal;
  replyId: string;
  active: boolean;
}) {
  const { t } = useTranslation();
  const { spaceId } = useParams();
  const chat = useContext(Approvals);
  const client = useQueryClient();
  const titleId = useId();
  const [busy, setBusy] = useState<'save' | 'dismiss' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { id, assistantId, decision, routineId, before, after, timeZone } = proposal;
  const models = useModelChoices(!!proposal.model && !decision && active && !!chat);
  if (decision || !active || !chat)
    return (
      <li className="tool-line">
        <span className="row" role="status">
          {t(decision === 'saved' ? 'routines.proposal.saved' : 'routines.proposal.dismissed')}
          {routineId && (
            <Link to={`${assistantTab(spaceId, assistantId, 'routines')}#${routineId}`}>
              {after.name || t('settings.pages.assistant.routines')}
            </Link>
          )}
        </span>
      </li>
    );

  const decide = async (choice: 'save' | 'dismiss') => {
    if (busy) return;
    setBusy(choice);
    setError(null);
    try {
      await api('POST', `/api/assistants/${assistantId}/routines/proposals/${replyId}/${id}`, { decision: choice });
      if (choice === 'save') {
        void client.invalidateQueries({ queryKey: ['routines'] });
        void client.invalidateQueries({ queryKey: ['assistant-counts', assistantId] });
      }
    } catch (cause) {
      setError(errorText(cause));
      setBusy(null);
    }
    chat.reload();
  };
  return (
    <li className="tool-line approval">
      <section className="approval-card" aria-labelledby={titleId}>
        <div className="approval-head">
          <CalendarPlus size={18} className="approval-icon" aria-hidden="true" />
          <div className="approval-text">
            <p className="approval-title" id={titleId}>
              {t(before ? 'routines.proposal.change' : 'routines.proposal.create')}
            </p>
            <span className="supporting">{t('routines.zone', { zone: timeZone })}</span>
          </div>
        </div>
        {before && (
          <div className="tight">
            <span className="label">{t('routines.proposal.before')}</span>
            <Plan plan={before} timeZone={timeZone} />
          </div>
        )}
        <div className="tight">
          {before && <span className="label">{t('routines.proposal.after')}</span>}
          <Plan plan={after} timeZone={timeZone} />
          {proposal.model && (
            <span className="supporting">
              {t('routines.model.row', { name: modelName(models.data, proposal.model) })}
            </span>
          )}
        </div>
        <div className="tight supporting">
          <p>{t('routines.proposal.hint', { name: chat.name })}</p>
          <p>{t('routines.proposal.expires')}</p>
        </div>
        {error && (
          <p role="alert" className="field-error">
            {error}
          </p>
        )}
        <div className="approval-actions">
          <Button variant="primary" busy={busy === 'save'} disabled={!!busy} onClick={() => void decide('save')}>
            {t('routines.saveWork')}
          </Button>
          <Button disabled={!!busy} busy={busy === 'dismiss'} onClick={() => void decide('dismiss')}>
            {t('routines.proposal.dismiss')}
          </Button>
        </div>
      </section>
    </li>
  );
}
