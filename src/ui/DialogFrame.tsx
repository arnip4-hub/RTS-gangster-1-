import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

const activeDialogHosts: HTMLElement[] = [];
const originalBodyChildInert = new WeakMap<HTMLElement, boolean>();
let focusGuardActive = false;

function isElementLike(node: unknown): node is HTMLElement {
  return (
    typeof node === 'object' &&
    node !== null &&
    (typeof HTMLElement === 'undefined' || node instanceof HTMLElement || 'inert' in node)
  );
}

export function syncDialogInertState(bodyChildren?: Iterable<unknown>): void {
  const children =
    bodyChildren ??
    (typeof document !== 'undefined' && document.body ? Array.from(document.body.children) : []);
  const topHost = activeDialogHosts[activeDialogHosts.length - 1] ?? null;
  const hostSet = new Set(activeDialogHosts);
  for (const child of children) {
    if (!isElementLike(child)) continue;
    if (hostSet.has(child)) {
      child.inert = child !== topHost;
    } else if (topHost) {
      if (!originalBodyChildInert.has(child)) {
        originalBodyChildInert.set(child, Boolean(child.inert));
      }
      child.inert = true;
    } else {
      const baseline = originalBodyChildInert.get(child) ?? false;
      originalBodyChildInert.delete(child);
      child.inert = baseline;
    }
  }
}

export function registerDialogHost(host: HTMLElement, bodyChildren?: Iterable<unknown>): void {
  if (!activeDialogHosts.includes(host)) {
    activeDialogHosts.push(host);
  }
  syncDialogInertState(bodyChildren);
}

export function unregisterDialogHost(host: HTMLElement, bodyChildren?: Iterable<unknown>): void {
  const idx = activeDialogHosts.lastIndexOf(host);
  if (idx >= 0) activeDialogHosts.splice(idx, 1);
  syncDialogInertState(bodyChildren);
}

/** A real modal: isolate the desk, contain focus, and restore its opener. */
export function DialogFrame({ title, onClose, children, width, className }: {
  title: string; onClose: () => void; children: ReactNode; width?: number; className?: string;
}) {
  const [host] = useState(() => (typeof document === 'undefined' ? null : document.createElement('div')));
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose); close.current = onClose;
  useEffect(() => {
    if (!host) return;
    const previous = document.activeElement as HTMLElement | null;
    document.body.appendChild(host);
    registerDialogHost(host);

    const isTopDialog = () => activeDialogHosts[activeDialogHosts.length - 1] === host;
    const elements = () => [...(ref.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]') ?? [])].filter(el => el.getClientRects().length);
    const focus = () => (ref.current?.querySelector<HTMLElement>('[data-autofocus]') ?? elements()[0] ?? ref.current)?.focus();
    focusGuardActive = true;
    try {
      focus();
    } finally {
      focusGuardActive = false;
    }

    const keys = (e: KeyboardEvent) => {
      if (!isTopDialog() || host.inert) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close.current(); }
      else if (e.key === 'Tab') {
        const items = elements(), first = items[0], last = items.at(-1);
        if (!first) { e.preventDefault(); ref.current?.focus(); }
        else if (e.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) { e.preventDefault(); last?.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    const focusIn = (e: FocusEvent) => {
      if (focusGuardActive || !isTopDialog() || host.inert) return;
      if (e.target instanceof Node && host.contains(e.target)) return;
      focusGuardActive = true;
      try {
        focus();
      } finally {
        focusGuardActive = false;
      }
    };
    document.addEventListener('keydown', keys, true);
    document.addEventListener('focusin', focusIn);
    return () => {
      document.removeEventListener('keydown', keys, true);
      document.removeEventListener('focusin', focusIn);
      host.remove();
      unregisterDialogHost(host);
      if (previous?.isConnected && !previous.closest('[inert]')) {
        focusGuardActive = true;
        try {
          previous.focus();
        } finally {
          focusGuardActive = false;
        }
      }
    };
  }, [host]);
  const content = <div className={`modal-back${className ? ` ${className}` : ''}`} onClick={onClose}>
    <div ref={ref} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}
      className="brass modal" style={{ width: `min(${width ?? 700}px, calc(100vw - 24px))` }} onClick={e => e.stopPropagation()}>
      {children}
    </div>
  </div>;
  return host ? createPortal(content, host) : content;
}
