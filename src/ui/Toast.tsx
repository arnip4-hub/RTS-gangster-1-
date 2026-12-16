import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useGame } from '../app/store';

/** Save failures and modal action feedback remain visible above all dialogs. */
export function Toast() {
  const toast = useGame(s => s.toast);
  const clearToast = useGame(s => s.clearToast);
  useEffect(() => {
    if (!toast || toast.bad) return;
    const timer = setTimeout(clearToast, 3600);
    return () => clearTimeout(timer);
  }, [toast, clearToast]);
  if (!toast) return null;
  const node = (
    <div className="toast-layer">
      <div className={`paper toast${toast.bad ? ' bad' : ''}`} role={toast.bad ? 'alert' : 'status'}>
        {toast.text}
        {toast.bad && <button className="btn sm" onClick={clearToast} aria-label="Dismiss message">×</button>}
      </div>
    </div>
  );
  return typeof document !== 'undefined' && document.body ? createPortal(node, document.body) : node;
}
