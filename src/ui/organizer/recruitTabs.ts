/** The Recruitment sheet's tabs, search filtering, and hire button labels. */
import { siteBuilding } from '../../sim/premises';
import { SKILLS, SKILL_LABELS, type Person, type PersonRole, type WorldState } from '../../sim/types';
import { buildingName, placeName } from '../../sim/world';

export type RecruitTabId = 'hood' | 'accountant' | 'lawyer';
export type StaffRole = Extract<PersonRole, 'accountant' | 'lawyer'>;

export const RECRUIT_TABS: readonly { id: RecruitTabId; label: string; empty: string }[] = [
  { id: 'hood', label: 'Hoods', empty: 'No hoods are offering their services. Send a hood to Recruit at a gym, pool hall, the docks or the labour exchange.' },
  { id: 'accountant', label: 'Accountants', empty: 'No accountants are offering their services. Send a hood to Recruit at an accountancy firm or the main bank.' },
  { id: 'lawyer', label: 'Lawyers', empty: 'No lawyers are offering their services. Send a hood to Recruit at a law office or the courthouse.' },
];

export const isStaffRole = (role: string): role is StaffRole => role === 'accountant' || role === 'lawyer';

export const tabForRecruitRole = (role: string): RecruitTabId => (isStaffRole(role) ? role : 'hood');

/** All the game ever asks of an accountant or a lawyer (tax, the FBI, the courts). */
export const STAFF_SKILLS = ['intelligence'] as const;

/** Anyone who is not a specialist counts as a hood, so no recruit can drop off every tab. */
export function recruitsOnTab<T extends { role: string }>(recruits: readonly T[], tab: RecruitTabId): T[] {
  return recruits.filter((p) => (isStaffRole(p.role) ? p.role === tab : tab === 'hood'));
}

export function staffHireLabel(role: StaffRole, currentName: string | undefined): string {
  return currentName ? `Replace ${currentName} as ${role}` : `Hire as ${role}`;
}

const SKILL_ALIASES: Readonly<Record<string, (typeof SKILLS)[number]>> = {
  driver: 'driving',
  wheelman: 'driving',
  shooter: 'firearms',
  gunman: 'firearms',
  marksman: 'firearms',
  brawler: 'fists',
  boxer: 'fists',
  bomber: 'explosives',
  torch: 'arson',
  sneak: 'stealth',
  brains: 'intelligence',
};

/** Readable venue label for a recruit currently inside a building, or null if outdoors/unknown. */
export function recruitVenueLabel(w: WorldState, p: Pick<Person, 'buildingId'>): string | null {
  if (p.buildingId == null) return null;
  const raw = w.buildings?.[p.buildingId];
  if (!raw) return null;
  const site = w.lots && w.blocks ? siteBuilding(w, raw) : raw;
  if (site.lotId != null && w.lots?.[site.lotId] && w.blocks?.[site.blockId]) {
    return placeName(w, site);
  }
  return buildingName(w, site.id);
}

/**
 * Pure search filter over recruits by person name, role, strong skill keyword
 * (`>= 3` stars in matching skill, falling back to `>= 1` if none reach 3),
 * or current building/venue name. Never mutates WorldState or RNG.
 */
export function filterRecruits(w: WorldState, recruits: readonly Person[], rawQuery: string): Person[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return [...recruits];

  const skillSet = new Set<(typeof SKILLS)[number]>(
    SKILLS.filter((k) => k.toLowerCase().includes(q) || SKILL_LABELS[k].toLowerCase().includes(q)),
  );
  for (const [alias, skill] of Object.entries(SKILL_ALIASES)) {
    if (alias.includes(q) || q.includes(alias)) skillSet.add(skill);
  }
  const matchingSkills = [...skillSet];

  const matchesCore = (p: Person, minSkillStars: number): boolean => {
    if (p.name.toLowerCase().includes(q)) return true;
    if (p.role.toLowerCase().includes(q)) return true;
    const venue = recruitVenueLabel(w, p);
    if (venue && venue.toLowerCase().includes(q)) return true;
    if (p.buildingId != null && w.buildings?.[p.buildingId]) {
      if (buildingName(w, p.buildingId).toLowerCase().includes(q)) return true;
    }
    if (matchingSkills.length > 0) {
      const allowed = isStaffRole(p.role) ? STAFF_SKILLS : SKILLS;
      if (matchingSkills.some((k) => (allowed as readonly string[]).includes(k) && (p.skills[k] ?? 0) >= minSkillStars)) {
        return true;
      }
    }
    return false;
  };

  const primary = recruits.filter((p) => matchesCore(p, 3));
  if (primary.length > 0 || matchingSkills.length === 0) return primary;
  return recruits.filter((p) => matchesCore(p, 1));
}
