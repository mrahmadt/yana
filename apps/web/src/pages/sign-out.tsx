import { useEffect } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { authClient } from '../auth';
import { Loading } from '../components/loading';
import { lastLanguage } from '../i18n';
import { showLook } from '../look';

// Signing out is a page of its own, so that a form with unsaved changes asks before the session ends. Only the account
// menu opens it: a link to it signs nobody out.
export function SignOutPage() {
  const navigate = useNavigate();
  const asked = useLocation().state?.signOut === true;
  useEffect(() => {
    if (!asked) return;
    const leave = async () => {
      // An older app does not know the question.
      const goes = await window.yanaPhone?.call('leave').catch(() => true);
      if (goes === false) return navigate(-1);
      await authClient.signOut().catch(() => {});
      lastLanguage.clear();
      showLook();
      navigate('/sign-in', { replace: true });
      window.location.reload();
    };
    void leave();
  }, [asked, navigate]);
  return asked ? <Loading page /> : <Navigate to="/" replace />;
}
