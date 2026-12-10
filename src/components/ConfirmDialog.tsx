import { useState, type ReactNode } from 'react';
import { useAuth } from '../auth';
import { confirmationMatches, confirmationPhrase, type AdminAction } from '../lib/env';

export interface PendingAction {
  action: AdminAction;
  packKey: string;
  title: string;
  body?: ReactNode;
  run: () => Promise<void>;
}

/**
 * Confirms an admin action. In PROD every write needs the pack key typed; in
 * UAT only delete does (others are a plain confirm click).
 */
export function ConfirmDialog({ pending, onClose }: { pending: PendingAction | null; onClose: () => void }) {
  const { env } = useAuth();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!pending) return null;
  const phrase = confirmationPhrase(env.name, pending.action, pending.packKey);
  const ok = confirmationMatches(phrase, typed);
  const close = () => {
    setTyped('');
    setError(null);
    onClose();
  };
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      await pending.run();
      close();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="modal-backdrop" onClick={busy ? undefined : close}>
      <div className={`modal ${env.name === 'prod' ? 'modal-prod' : ''}`} onClick={(e) => e.stopPropagation()} role="dialog" aria-modal>
        <h2>{pending.title}</h2>
        {env.name === 'prod' && <p className="prod-warning">This changes PRODUCTION. Real players are affected immediately.</p>}
        {pending.body}
        {phrase && (
          <label className="field">
            Type <code>{phrase}</code> to confirm
            <input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={phrase} />
          </label>
        )}
        {error && <p className="issue error">{error}</p>}
        <div className="row end">
          <button onClick={close} disabled={busy}>
            Cancel
          </button>
          <button className={pending.action === 'delete' || env.name === 'prod' ? 'danger' : 'primary'} disabled={!ok || busy} onClick={go}>
            {busy ? 'Working...' : 'Confirm'}
          </button>
        </div>
      </div>
    </div>
  );
}
