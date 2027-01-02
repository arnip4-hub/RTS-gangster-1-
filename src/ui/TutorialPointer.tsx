import { useEffect, useState } from 'react';

/**
 * A pulsing brass ring around the first visible control whose label or title
 * contains `target` (case-insensitive). Nothing shows when it is not on screen.
 */
export function TutorialPointer({ target }: { target: string | undefined }) {
  const [rect, setRect] = useState<DOMRect | null>(null);

  useEffect(() => {
    if (!target) { setRect(null); return; }
    const needle = target.toLowerCase();
    const find = () => {
      const nodes = document.querySelectorAll<HTMLElement>('button, [role="button"], [role="tab"], a');
      for (const el of nodes) {
        if (el.closest('.tutorial-card, .underboss-desk')) continue;
        const label = `${el.getAttribute('aria-label') ?? ''} ${el.title ?? ''} ${el.textContent ?? ''}`.toLowerCase();
        if (!label.includes(needle)) continue;
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight) return r;
      }
      return null;
    };
    let last = '';
    const tick = () => {
      const r = find();
      const key = r ? `${r.x},${r.y},${r.width},${r.height}` : '';
      if (key !== last) { last = key; setRect(r); }
    };
    tick();
    const id = window.setInterval(tick, 400);
    return () => window.clearInterval(id);
  }, [target]);

  if (!rect) return null;
  const pad = 5;
  return (
    <div className="tutorial-pointer" aria-hidden="true"
      style={{ left: rect.left - pad, top: rect.top - pad, width: rect.width + pad * 2, height: rect.height + pad * 2 }} />
  );
}
