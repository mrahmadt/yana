import type { SetupStatus } from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { authClient } from './auth';

export type SessionUser = { id: string; name: string; email: string; role?: string; twoFactorEnabled?: boolean | null };

export function useSetupStatus() {
  return useQuery({ queryKey: ['setup', 'status'], queryFn: () => api<SetupStatus>('GET', '/api/setup/status') });
}

export function useSession() {
  const session = authClient.useSession();
  return {
    user: (session.data?.user ?? null) as SessionUser | null,
    pending: session.isPending,
    refetch: session.refetch,
  };
}
