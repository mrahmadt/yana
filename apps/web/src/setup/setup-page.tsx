import { type OptionalStep, SETUP_STEPS, type SetupProgress, type SetupStep, TRACKED_STEPS } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { api, setupToken } from '../api';
import { Loading } from '../components/loading';
import { AppLoading, Logo, Notice } from '../components/ui';
import { useSession, useSetupStatus } from '../hooks';
import { AiStep } from './step-ai';
import { AssistantStep } from './step-assistant';
import { AccountStep, ChecksStep, ServerStep, TwoStepStep, WelcomeStep } from './step-basics';
import { MemoryStep } from './step-memory';
import { RemoteStep } from './step-remote';
import { ReviewStep } from './step-review';
import { SearchStep } from './step-search';

export const STEP_NAMES: Record<SetupStep, string> = {
  welcome: 'Welcome',
  checks: 'System check',
  account: 'Your account',
  server: 'Your server',
  ai: 'Connect your AI',
  memory: 'Assistant memory',
  search: 'Web search',
  remote: 'Access from anywhere',
  assistant: 'Meet your assistant',
  review: 'Review and finish',
};

type Screen = SetupStep | 'security';

// Where a signed-in admin picks up: the first step that is not done or left for later.
function resume(progress: SetupProgress): SetupStep {
  return TRACKED_STEPS.find((step) => progress.steps[step] === 'pending') ?? 'review';
}

export function SetupPage() {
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

  const requested = params.get('step') as Screen | null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: focus moves to the heading when the step changes.
  useEffect(() => {
    heading.current?.focus();
  }, [requested]);

  if (linkToken || status.isPending || session.pending) return <AppLoading />;
  if (status.error) return <Frame>{<Notice tone="error">{status.error.message}</Notice>}</Frame>;
  const state = status.data?.state;
  if (state === 'finished') return <Navigate to="/" replace />;

  let screen: Screen;
  if (state === 'needs-admin') {
    if (!setupToken.get()) return <Navigate to="/" replace />;
    screen = requested === 'checks' || requested === 'account' ? requested : 'welcome';
  } else {
    if (!session.user) return <Navigate to="/sign-in?next=/setup" replace />;
    if (!admin)
      return (
        <Frame>
          <Notice>Only the admin can set up this server. You’re signed in as {session.user.email}.</Notice>
        </Frame>
      );
    if (!progress.data)
      return progress.error ? (
        <Notice tone="error">{progress.error.message}</Notice>
      ) : (
        <Loading label="Loading setup…" page />
      );
    const allowed: Screen[] = [
      'security',
      ...SETUP_STEPS.filter((step) => !['welcome', 'checks', 'account'].includes(step)),
    ];
    screen = requested && allowed.includes(requested) ? requested : resume(progress.data);
  }

  const go = (next: Screen) => setParams({ step: next });
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['setup'] });
  };
  const later = (step: OptionalStep, next: Screen) => async () => {
    await api('POST', '/api/setup/later', { step });
    await refresh();
    go(next);
  };
  const after = (next: Screen) => async () => {
    await refresh();
    go(next);
  };

  const railStep: SetupStep = screen === 'security' ? 'account' : screen;
  const index = SETUP_STEPS.indexOf(railStep);

  let content: React.ReactNode;
  switch (screen) {
    case 'welcome':
      content = <WelcomeStep onNext={() => go('checks')} />;
      break;
    case 'checks':
      content = <ChecksStep onBack={() => go('welcome')} onNext={() => go('account')} />;
      break;
    case 'account':
      content = (
        <AccountStep
          onBack={() => go('checks')}
          onNext={async () => {
            setupToken.clear();
            await session.refetch();
            await refresh();
            go('security');
          }}
        />
      );
      break;
    case 'security':
      content = <TwoStepStep onNext={() => go('server')} />;
      break;
    case 'server':
      content = progress.data && <ServerStep progress={progress.data} onNext={after('ai')} />;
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
          onOpen={(step) => go(step)}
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

  return (
    <div className="setup">
      <nav className="setup-rail stack" aria-label="Setup progress">
        <Logo />
        <p className="supporting step-of">
          Step {index + 1} of {SETUP_STEPS.length}: {STEP_NAMES[railStep]}
        </p>
        <ol>
          {SETUP_STEPS.map((step) => (
            <li key={step} aria-current={step === railStep ? 'step' : undefined}>
              {finished(step) ? (
                <Check size={16} className="rail-icon done" aria-label="Done" />
              ) : (
                <span className="rail-icon" aria-hidden="true" />
              )}
              {STEP_NAMES[step]}
            </li>
          ))}
        </ol>
      </nav>
      <main className="setup-main stack-24">
        <h1 ref={heading} tabIndex={-1}>
          {screen === 'welcome'
            ? `Welcome to ${status.data?.serverName ?? 'Yana'}`
            : screen === 'security'
              ? 'Protect your account'
              : STEP_NAMES[screen]}
        </h1>
        {content}
      </main>
    </div>
  );
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <main className="auth-frame">
      <Logo />
      {children}
    </main>
  );
}
