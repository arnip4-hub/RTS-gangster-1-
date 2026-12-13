import { GANG_COLORS } from '../sim/constants';
import type { Gang, Person } from '../sim/types';
import { bossPortraitUrl, portraitUrl, specialistPortraitUrl } from './art';
import type { ArtStatus } from './artRecovery';
import { useArtStatus } from './useArtStatus';

/** Bust legacy browser-cached paintings at their unchanged public paths.
 * Keep local/desktop paths untouched. Bump this revision when portrait art changes.
 */
function studioUrl(src: string | undefined): string | undefined {
  return src && import.meta.env.PROD && import.meta.env.BASE_URL.startsWith('/') &&
    import.meta.env.BASE_URL !== '/' ? `${src}?v=studio-20261213` : src;
}

export function selectStudioPortrait(custom: string | undefined, customStatus: ArtStatus,
  pool: string, poolStatus: ArtStatus): string | undefined {
  if (custom && customStatus === 'loaded') return custom;
  return poolStatus === 'loaded' ? pool : undefined;
}

/** Only shipped studio PNGs are used for faces. While loading or on failure,
 * show neutral initials, never a procedural face or a previous person's portrait.
 */
export function Portrait({ person, gang, size = 30 }: { person: Person; gang?: Gang; size?: number }) {
  const custom = studioUrl(bossPortraitUrl(person.face) ?? specialistPortraitUrl(person));
  const pool = studioUrl(portraitUrl(person))!;
  const customStatus = useArtStatus(custom);
  const poolStatus = useArtStatus(pool);
  const painting = selectStudioPortrait(custom, customStatus, pool, poolStatus);
  const initials = person.name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
  const gone = person.status === 'dead';
  return (
    <span
      className="portrait painted"
      style={{ width: size, height: size, ...(gone ? { filter: 'grayscale(1)', opacity: 0.65 } : {}) }}
      role="img"
      aria-label={person.name}
    >
      {painting ? <img src={painting} alt="" width={size} height={size} draggable={false}
        style={{ position: 'absolute', inset: 0 }} /> :
        <span className="portrait-placeholder" aria-hidden="true" style={{ fontSize: Math.max(8, size * .32) }}>{initials || '?'}</span>}
      {gang && <i className="strip" style={{ background: GANG_COLORS[gang.color].light }} />}
    </span>
  );
}
