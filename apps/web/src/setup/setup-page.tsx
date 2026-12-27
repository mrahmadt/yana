import {
  type OptionalStep,
  SETUP_STEPS,
  type SetupProgress,
  type SetupStep,
  TRACKED_STEPS,
  type TrackedStep,
} from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Circle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { api, setupToken } from '../api';
import { AuthFrame } from '../components/auth-frame';
import { Kite } from '../components/kite';
import { Loading } from '../components/loading';
import { AppLoading, Logo, Notice } from '../components/ui';
import { useSession, useSetupStatus } from '../hooks';
import { AiStep } from './step-ai';
import { AssistantStep, useFirstAssistant } from './step-assistant';
import { AccountStep, ServerStep, TwoStepStep, WelcomeKites, WelcomeStep } from './step-basics';
import { MemoryStep } from './step-memory';
import { RemoteStep } from './step-remote';
import { canChat, ReviewStep } from './step-review';
import { SearchStep } from './step-search';

// What the person sees of the steps: three parts. The welcome comes before them.
const PARTS = [
  { id: 'server', steps: ['account', 'security', 'server'] },
  { id: 'ai', steps: ['ai', 'memory', 'search'] },
  { id: 'assistant', steps: ['remote', 'assistant', 'review'] },
] as const satisfies { id: TrackedStep; steps: SetupStep[] }[];

// Where a signed-in admin picks up: the first step that is not done or left for later.
function resume(progress: SetupProgress): SetupStep {
  return TRACKED_STEPS.find((step) => progress.steps[step] === 'pending') ?? 'review';
}

export function SetupPage() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const status = useSetupStatus();
  const session = useSession();
  const heading = useRef<HTMLHeadingElement>(null);

  // The link's token moves out of the address into this tab's storage.
  const linkToken = params.get('token');
  useEffect(() => {
    if (linkToken) {
      setupToken.set(linkToken);
      setParams({ step: 'welcome' }, { replace: true });
    }
  }, [linkToken, setParams]);

  const admin = session.user?.role === 'admin';
  const progress = useQuery({
    queryKey: ['setup', 'progress'],
    queryFn: () => api<SetupProgress>('GET', '/api/setup/progress'),
    enabled: admin,
  });

  const assistant = useFirstAssistant(admin).data?.assistant ?? null;

  const requested = params.get('step') as SetupStep | null;
  // Only the enabled button on welcome opens the form. Reloads and old links run checks again.
  const [checked, setChecked] = useState(false);
  const [finishingSignup, setFinishingSignup] = useState(false);
  useEffect(() => {
    if (requested !== 'account') setChecked(false);
  }, [requested]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: focus moves to the heading when the step changes.
  useEffect(() => {
    heading.current?.focus();
  }, [requested, checked]);

  if (linkToken || finishingSignup || status.isPending || session.pending) return <AppLoading />;
  if (status.error)
    return (
      <AuthFrame>
        <Notice tone="error">{status.error.message}</Notice>
      </AuthFrame>
    );
  const state = status.data?.state;
  if (state === 'finished') return <Navigate to="/" replace />;

  let screen: SetupStep;
  if (state === 'needs-admin') {
    if (!setupToken.get()) return <Navigate to="/" replace />;
    screen = checked && requested === 'account' ? 'account' : 'welcome';
  } else {
    if (!session.user) return <Navigate to="/sign-in?next=/setup" replace />;
    if (!admin)
      return (
        <AuthFrame>
          <Notice>{t('setup.page.onlyAdmin', { email: session.user.email })}</Notice>
        </AuthFrame>
      );
    if (!progress.data)
      return progress.error ? (
        <Notice tone="error">{progress.error.message}</Notice>
      ) : (
        <Loading label={t('setup.page.loading')} page />
      );
    const allowed = SETUP_STEPS.filter((step) => step !== 'welcome' && step !== 'account');
    screen = allowed.find((step) => step === requested) ?? resume(progress.data);
  }

  // A step opened from the last page goes back to it, whichever way it is left.
  const fromReview = state === 'in-progress' && params.get('from') === 'review';
  const go = (next: SetupStep) => setParams({ step: fromReview ? 'review' : next });
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['setup'] });
  };
  const later = (step: OptionalStep, next: SetupStep) => async () => {
    await api('POST', '/api/setup/later', { step });
    await refresh();
    go(next);
  };
  const after = (next: SetupStep) => async () => {
    await refresh();
    go(next);
  };

  const index = SETUP_STEPS.indexOf(screen);

  let content: React.ReactNode;
  switch (screen) {
    case 'welcome':
      content = (
        <WelcomeStep
          onNext={() => {
            setChecked(true);
            go('account');
          }}
        />
      );
      break;
    case 'account':
      content = (
        <AccountStep
          onBack={() => go('welcome')}
          onNext={async () => {
            // The token is consumed, but status can still say needs-admin until both requests finish.
            setFinishingSignup(true);
            setupToken.clear();
            try {
              await session.refetch();
              await refresh();
              go('security');
            } finally {
              setFinishingSignup(false);
            }
          }}
        />
      );
      break;
    case 'security':
      content = <TwoStepStep onNext={() => go('server')} />;
      break;
    case 'server':
      content = progress.data && (
        <ServerStep
          progress={progress.data}
          onNext={after('ai')}
          onBack={fromReview ? () => go('review') : undefined}
        />
      );
      break;
    case 'ai':
      content = <AiStep onBack={() => go('server')} onNext={after('memory')} onLater={later('ai', 'memory')} />;
      break;
    case 'memory':
      content = <MemoryStep onBack={() => go('ai')} onNext={after('search')} onLater={later('memory', 'search')} />;
      break;
    case 'search':
      content = <SearchStep onBack={() => go('memory')} onNext={after('remote')} onLater={later('search', 'remote')} />;
      break;
    case 'remote':
      content = (
        <RemoteStep onBack={() => go('search')} onNext={after('assistant')} onLater={later('remote', 'assistant')} />
      );
      break;
    case 'assistant':
      content = (
        <AssistantStep onBack={() => go('remote')} onNext={after('review')} onLater={later('assistant', 'review')} />
      );
      break;
    case 'review':
      content = progress.data && (
        <ReviewStep
          progress={progress.data}
          onBack={() => go('assistant')}
          onOpen={(step) => setParams({ step, from: 'review' })}
          onNext={async () => {
            await refresh();
            navigate('/', { replace: true });
          }}
        />
      );
      break;
  }

  const finished = (step: SetupStep) => {
    if (SETUP_STEPS.indexOf(step) >= index) return false;
    const tracked = progress.data?.steps[step as (typeof TRACKED_STEPS)[number]];
    return tracked === undefined || tracked === 'done';
  };

  if (screen === 'welcome')
    return (
      <main className="setup-welcome stack-24">
        <WelcomeKites />
        <h1 ref={heading} tabIndex={-1}>
          {t('setup.page.welcome', { name: status.data?.serverName ?? 'Yana' })}
        </h1>
        {content}
      </main>
    );

  const part = PARTS.findIndex((one) => (one.steps as readonly SetupStep[]).includes(screen));
  const ready = screen === 'review' && progress.data && canChat(progress.data) && assistant;

  return (
    <div className="setup">
      <nav className="setup-rail stack" aria-label={t('setup.page.progress')}>
        <Logo />
        <p className="supporting step-of">
          {t('setup.page.partOf', {
            part: part + 1,
            total: PARTS.length,
            name: t(`setup.page.parts.${PARTS[part]?.id ?? 'server'}`),
          })}
        </p>
        <ol>
          {PARTS.map((one, at) => {
            const passed = (at < part || screen === 'review' || fromReview) && progress.data?.steps[one.id] === 'done';
            return (
              <li
                key={one.id}
                className={at === part ? 'open' : undefined}
                aria-current={at === part && screen === 'review' ? 'step' : undefined}
              >
                <span className="setup-part">
                  {passed ? (
                    <Check size={16} className="rail-icon done" aria-label={t('setup.page.done')} />
                  ) : (
                    <Circle size={16} className="rail-icon" aria-hidden="true" />
                  )}
                  {t(`setup.page.parts.${one.id}`)}
                </span>
                {at === part && screen !== 'review' && (
                  <ul>
                    {one.steps
                      .filter((step) => step !== 'review')
                      .map((step) => (
                        <li key={step} aria-current={step === screen ? 'step' : undefined}>
                          {t(`setup.page.steps.${step}`)}
                          {finished(step) && <Check size={16} className="done" aria-label={t('setup.page.done')} />}
                        </li>
                      ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ol>
      </nav>
      <main className="setup-main stack-24">
        <div className="setup-head">
          {ready &&
            (assistant.photo ? (
              <img className="assistant-photo setup-photo" src={assistant.photo} alt="" />
            ) : (
              <Kite kite={assistant.kite} id={assistant.id} size="large" />
            ))}
          <h1 ref={heading} tabIndex={-1}>
            {screen !== 'review'
              ? t(`setup.page.steps.${screen}`)
              : ready
                ? t('setup.review.ready', { name: assistant.name })
                : t('setup.review.serverReady', { name: progress.data?.serverName ?? 'Yana' })}
          </h1>
        </div>
        {content}
      </main>
    </div>
  );
}
