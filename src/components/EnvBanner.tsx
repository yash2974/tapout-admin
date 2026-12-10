import type { EnvConfig } from '../lib/env';

/** Always visible, sticky. UAT is calm teal; PROD is loud red. */
export function EnvBanner({ env }: { env: EnvConfig }) {
  const prod = env.name === 'prod';
  return (
    <div className={`env-banner ${prod ? 'env-prod' : 'env-uat'}`} role="status">
      {prod ? (
        <>
          PRODUCTION &middot; {env.projectRef ?? env.supabaseUrl} &middot; changes reach real players
        </>
      ) : (
        <>UAT &middot; local Supabase {env.supabaseUrl} &middot; safe to experiment</>
      )}
    </div>
  );
}
