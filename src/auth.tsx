import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Session, SupabaseClient } from '@supabase/supabase-js';
import { createAdminClient, isAdmin } from './lib/api';
import type { EnvConfig } from './lib/env';

interface AuthState {
  env: EnvConfig;
  client: SupabaseClient;
  session: Session | null;
  /** null while checking. */
  admin: boolean | null;
  loading: boolean;
  error: string | null;
  signOut: () => Promise<void>;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ env, children }: { env: EnvConfig; children: ReactNode }) {
  const client = useMemo(() => createAdminClient(env, 'dashboard'), [env]);
  const [session, setSession] = useState<Session | null>(null);
  const [admin, setAdmin] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    client.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setLoading(false);
    });
    const { data } = client.auth.onAuthStateChange((_event, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, [client]);

  const userId = session?.user.id;
  useEffect(() => {
    let cancelled = false;
    if (!userId) return;
    isAdmin(client)
      .then((a) => !cancelled && (setAdmin(a), setError(null)))
      .catch((e: Error) => !cancelled && (setAdmin(false), setError(e.message)));
    return () => {
      cancelled = true;
      setAdmin(null);
    };
  }, [client, userId]);

  const value: AuthState = {
    env,
    client,
    session,
    admin: userId ? admin : null,
    loading,
    error,
    signOut: async () => {
      await client.auth.signOut();
    },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth(): AuthState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth outside AuthProvider');
  return v;
}
