import type { Home } from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import { LogOut } from 'lucide-react';
import { Navigate, useNavigate } from 'react-router';
import { api } from '../api';
import { authClient } from '../auth';
import { Button, Loading, Logo, Notice } from '../components/ui';
import { useSession, useSetupStatus } from '../hooks';

const PERSONALITY: Record<string, string> = {
  warm: 'Warm',
  calm: 'Calm',
  playful: 'Playful',
  direct: 'Direct',
  thoughtful: 'Thoughtful',
};

export function HomePage() {
  const status = useSetupStatus();
  const session = useSession();
  const navigate = useNavigate();
  const signedIn = Boolean(session.user);
  const home = useQuery({ queryKey: ['home'], queryFn: () => api<Home>('GET', '/api/home'), enabled: signedIn });

  if (status.isPending || session.pending) return <Loading />;
  if (status.data?.state === 'needs-admin') return <NeedsSetupLink />;
  if (!session.user) return <Navigate to="/sign-in" replace />;
  if (status.data?.state === 'in-progress' && session.user.role === 'admin') return <Navigate to="/setup" replace />;

  const signOut = async () => {
    await authClient.signOut();
    await session.refetch();
    navigate('/sign-in', { replace: true });
  };

  return (
    <>
      <a className="skip-link button" href="#main">
        Skip to content
      </a>
      <header className="app-header">
        <Logo />
        <Button variant="tonal" onClick={signOut}>
          <LogOut size={16} aria-hidden="true" />
          Sign out
        </Button>
      </header>
      <main id="main" className="page stack-24">
        {home.isPending && <Loading />}
        {home.error && <Notice tone="error">{home.error.message}</Notice>}
        {home.data && (
          <>
            <div className="stack-8">
              <h1>{home.data.serverName}</h1>
              <p className="supporting">Signed in as {home.data.user.email}</p>
            </div>
            {home.data.spaces.length === 0 ? (
              <Notice>You have no spaces yet.</Notice>
            ) : (
              home.data.spaces.map((space) => (
                <section key={space.id} className="card stack-8" aria-labelledby={`space-${space.id}`}>
                  <h2 id={`space-${space.id}`}>{space.name}</h2>
                  {space.mainAssistant ? (
                    <p>
                      Main assistant: <strong>{space.mainAssistant.name}</strong>
                      {space.mainAssistant.personality && ` · ${PERSONALITY[space.mainAssistant.personality]}`}
                    </p>
                  ) : (
                    <p className="supporting">No assistant yet.</p>
                  )}
                  <p className="supporting">Chatting with your assistants comes in the next version.</p>
                </section>
              ))
            )}
          </>
        )}
      </main>
    </>
  );
}

function NeedsSetupLink() {
  return (
    <main className="auth-frame">
      <Logo />
      <div className="stack">
        <h1>Set up Yana</h1>
        <p>This server has no admin account yet. Open the private setup link that the installer printed.</p>
        <p className="supporting">To get a new link, run this in the Yana folder on the server:</p>
        <pre className="card code">docker compose exec server yana setup-link</pre>
      </div>
    </main>
  );
}
