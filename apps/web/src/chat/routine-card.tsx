import type { RoutineProposal, WorkPlan } from '@app/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { Bot, CalendarPlus, Eye, Puzzle, Webhook } from 'lucide-react';
import { useContext, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { api, errorText } from '../api';
import { PlaceStartText } from '../app/at-place';
import { assistantTab } from '../app/data';
import { modelName, useModelChoices } from '../app/model-names';
import { RepeatDescription } from '../app/repeat-fields';
import { PageStartText, PluginAsks, PluginStartText } from '../app/watched-page';
import { Button } from '../components/ui';
import { formatDate } from '../i18n/format';
import { Approvals } from './approval-card';
import { AskEnd, AskFacts, AskShell } from './ask-shell';

// The routine as its row on the Routines page, then what it does and when it writes.
function Plan({
  plan,
  timeZone,
  model,
  old,
}: {
  plan: WorkPlan;
  timeZone: string;
  model?: string | null;
  // As it was before a change.
  old?: boolean;
}) {
  const { t } = useTranslation();
  const { schedule, webhook, place, watch, check } = plan;
  const next = schedule?.next[0];
  const checks = !old && !plan.done && !plan.paused;
  // A time of day leads, as on the page; an interval has none of its own.
  const timed = !plan.done && schedule && schedule.repeat?.kind !== 'interval';
  const Icon = webhook ? Webhook : watch ? Eye : check ? Puzzle : Bot;
  return (
    <>
      <div className="ask-routine">
        {timed && (
          <time className="routine-time" dateTime={schedule.time}>
            {formatDate(`2000-01-01T${schedule.time}Z`, { timeZone: 'UTC', timeStyle: 'short' })}
          </time>
        )}
        <span className="routine-type task">
          <Icon size={18} aria-hidden="true" />
        </span>
        <div className="approval-text">
          {plan.name && <strong dir="auto">{plan.name}</strong>}
          <span className="supporting">
            {plan.done ? (
              t('routines.ended')
            ) : schedule ? (
              schedule.repeat ? (
                <RepeatDescription repeat={schedule.repeat} time={schedule.time} bare />
              ) : (
                t('routines.often.once')
              )
            ) : place ? (
              <PlaceStartText {...place} />
            ) : watch ? (
              <PageStartText watch={watch} />
            ) : check ? (
              <PluginStartText check={check} />
            ) : (
              t(webhook ? 'routines.proposal.webhook' : 'routines.proposal.manual')
            )}
          </span>
          {!plan.done && plan.paused && (
            <span className="supporting">{t(webhook ? 'routines.webhook.paused' : 'routines.proposal.paused')}</span>
          )}
          {/* A card read after that time has no next one to show. */}
          {!plan.done && next && Date.parse(next) > Date.now() && (
            <span className="supporting">
              {t(plan.paused ? 'routines.proposal.nextIfResumed' : 'routines.proposal.next', {
                when: formatDate(next, { timeZone, dateStyle: 'medium', timeStyle: 'short' }),
              })}
            </span>
          )}
        </div>
      </div>
      <AskFacts
        facts={[
          ...(watch
            ? [
                {
                  name: t('routines.page.page'),
                  value: (
                    <span className="tight">
                      {watch.title && <bdi>{watch.title}</bdi>}
                      <bdi className="reminder-text" dir="ltr">
                        {watch.url}
                      </bdi>
                      {watch.says && <span className="supporting">{t('routines.page.saysNow')}</span>}
                      {checks && !watch.phrase && <span className="supporting">{t('routines.steps.pageHint')}</span>}
                    </span>
                  ),
                },
              ]
            : []),
          ...(check
            ? [
                {
                  name: t(check.delivery ? 'routines.plugin.event' : 'routines.plugin.asks'),
                  value: (
                    <span className="tight">
                      <PluginAsks check={check} />
                      {check.found !== undefined && (
                        <span className="supporting">{t('routines.plugin.found', { count: check.found })}</span>
                      )}
                      {check.delivery && !old ? (
                        <span className="supporting">{t('routines.plugin.eventHint')}</span>
                      ) : (
                        checks && <span className="supporting">{t('routines.steps.pluginHint')}</span>
                      )}
                    </span>
                  ),
                },
              ]
            : []),
          {
            name: t('routines.proposal.task'),
            value: (
              <span className="reminder-text" dir="auto">
                {plan.message}
              </span>
            ),
          },
          {
            name: t('routines.proposal.messages'),
            value: t(
              plan.endAfterReport
                ? 'routines.proposal.end'
                : plan.onlyWhenNeeded
                  ? 'routines.proposal.conditional'
                  : 'routines.proposal.every',
            ),
          },
          ...(model ? [{ name: t('routines.proposal.model'), value: model }] : []),
        ]}
      />
    </>
  );
}

export function RoutineCard({
  proposal,
  name,
  replyId,
  active,
}: {
  proposal: RoutineProposal;
  // The assistant's that proposes it.
  name: string;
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
      await api('POST', `/api/assistants/${assistantId}/routines/proposals/${replyId}/${id}`, {
        decision: choice === 'save' && after.check?.delivery ? 'approveEvent' : choice,
      });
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
      <AskShell
        id={titleId}
        icon={CalendarPlus}
        title={t(before ? 'routines.proposal.change' : 'routines.proposal.create')}
      >
        {before && (
          <div className="stack-8">
            <span className="label">{t('routines.proposal.before')}</span>
            <Plan plan={before} timeZone={timeZone} old />
          </div>
        )}
        <div className="stack-8">
          {before && <span className="label">{t('routines.proposal.after')}</span>}
          <Plan plan={after} timeZone={timeZone} model={proposal.model && modelName(models.data, proposal.model)} />
        </div>
        <AskEnd
          error={error}
          notes={[
            t('routines.proposal.hint', { name }),
            t('routines.zone', { zone: timeZone }),
            t('routines.proposal.expires'),
          ]}
        >
          <Button variant="primary" busy={busy === 'save'} disabled={!!busy} onClick={() => void decide('save')}>
            {t(after.check?.delivery ? 'routines.plugin.approve' : 'routines.saveWork')}
          </Button>
          <Button disabled={!!busy} busy={busy === 'dismiss'} onClick={() => void decide('dismiss')}>
            {t('routines.proposal.dismiss')}
          </Button>
        </AskEnd>
      </AskShell>
    </li>
  );
}
