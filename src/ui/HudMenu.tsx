import { useEffect, useRef, useState, type ReactNode } from 'react';

/** Small, non-modal trays. Escape belongs to the tray before the city. */
export function HudMenu({ label, children, className = '', persistent = false }: {
  label: ReactNode;
  children: ReactNode;
  className?: string;
  persistent?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape, true);
    };
  }, [open]);
  return <div className={`hud-menu ${className}`} ref={root}>
    <button ref={trigger} type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
      {label} <span aria-hidden="true">▾</span>
    </button>
    {open && <div className="hud-tray" onClick={e => {
      if (!persistent && (e.target as HTMLElement).closest('button')) setOpen(false);
    }}>{children}</div>}
  </div>;
}
