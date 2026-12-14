import { useGame, type OrganizerTab } from '../app/store';

/** Compact quick access along the live city's oxblood title bar. The existing
 * Organizer remains the single source of truth for pages and their controls. */
export const WEEK_QUICK_LINKS = [
  { id: 'accountant', label: 'Accountant' },
  { id: 'lawyer', label: 'Lawyer' },
  { id: 'newspaper', label: 'Newspaper' },
  { id: 'graphs', label: 'Graphs' },
  { id: 'maps', label: 'City maps' },
] as const satisfies ReadonlyArray<{ id: OrganizerTab; label: string }>;

/** The live HUD's fixed two-row, three-column Book grid. */
export const RTS_BOOK_LINKS = [
  { id: 'lieutenants', label: 'Book [O]' },
  { id: 'accountant', label: 'Accountant' },
  { id: 'lawyer', label: 'Lawyer' },
  { id: 'diplomacy', label: 'Diplomacy' },
  { id: 'newspaper', label: 'Newspaper' },
  { id: 'businesses', label: 'Businesses [B]' },
] as const satisfies ReadonlyArray<{ id: OrganizerTab | 'businesses'; label: string }>;

export type WeekQuickSection = OrganizerTab | 'businesses';
export const ACCOUNTANT_SUBTABS = ['Finances & Tax', 'Graphs'] as const;
export function closeBusinessOverview(): void { useGame.setState({ businessOverviewOpen: false }); }

const NON_MAP_BOOK_SECTIONS: ReadonlySet<OrganizerTab> = new Set<OrganizerTab>([
  'accountant',
  'lawyer',
  'diplomacy',
  'newspaper',
  'graphs',
  'options',
]);

/** Open a top-bar section without creating a second screen or interrupting the
 * live simulation. Non-spatial ledger/reading tabs keep the live 3D street
 * visible behind the Organizer unless the 2D CityPlan or map-picking is active. */
export function openWeekSection(section: WeekQuickSection): void {
  const state = useGame.getState();
  if (section === 'businesses') { useGame.setState({ businessOverviewOpen: true }); return; }
  closeBusinessOverview();
  const needs2dPlan =
    !NON_MAP_BOOK_SECTIONS.has(section) ||
    state.weekPlanOpen ||
    state.jobCard != null ||
    state.specialistCard != null ||
    state.pickMode?.kind === 'lieutenantArea' ||
    state.pickMode?.kind === 'policeArea';
  state.setTab(section);
  state.setOrganizerOpen(true);
  state.setOrganizerCollapsed(false);
  if (needs2dPlan) {
    state.setPlanningView('plan');
    state.setWeekPlanOpen(true);
  }
}

/** The Book is a live crew journal with the real overhead city plan. */
export function openLiveBook(): void {
  openWeekSection('lieutenants');
}

/** Return to the 3D street, rather than leaving the overhead plan open. */
export function closeLiveBook(): void {
  const state = useGame.getState();
  closeBusinessOverview();
  state.setOrganizerOpen(false);
  state.setOrganizerCollapsed(false);
  state.setWeekPlanOpen(false);
  state.setSheet(null);
}
