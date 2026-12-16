import { Logo } from '../components/ui';

// Nobody has an account yet: the admin opens the private setup link.
export function NeedsSetupLink() {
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
