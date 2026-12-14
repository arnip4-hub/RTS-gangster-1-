import { afterEach, describe, expect, it } from 'vitest';
import { useGame } from '../src/app/store';
import { closeLiveBook, openLiveBook, openWeekSection, WEEK_QUICK_LINKS, RTS_BOOK_LINKS, ACCOUNTANT_SUBTABS, closeBusinessOverview } from '../src/ui/weekQuickNavigation';

afterEach(() => useGame.setState({
  organizerTab: 'lieutenants', organizerOpen: false, businessOverviewOpen: false, organizerCollapsed: false,
  planningView: 'city', weekPlanOpen: false, jobCard: null, pickMode: null, specialistCard: null,
}));

describe('working week top-bar navigation', () => {
  it('keeps the requested Organizer shortcuts in display order', () => {
    expect(WEEK_QUICK_LINKS.map(link => link.label)).toEqual([
      'Accountant', 'Lawyer', 'Newspaper', 'Graphs', 'City maps',
    ]);
    expect(new Set(WEEK_QUICK_LINKS.map(link => link.id)).size).toBe(5);
  });

  it('keeps the six live Book controls in the fixed grid order', () => {
    expect(RTS_BOOK_LINKS.map(link => link.id)).toEqual(['lieutenants','accountant','lawyer','diplomacy','newspaper','businesses']);
    expect(new Set(RTS_BOOK_LINKS.map(link => link.id)).size).toBe(6);
  });

  it.each(['lieutenants', 'maps'] as const)(
    'opens the %s spatial page with the live 2D CityPlan enabled',
    section => {
      useGame.setState({
        organizerTab: 'lieutenants', organizerOpen: false,
        organizerCollapsed: true, planningView: 'city', weekPlanOpen: false,
      });
      openWeekSection(section);
      const state = useGame.getState();
      expect(state.organizerTab).toBe(section);
      expect(state.organizerOpen).toBe(true);
      expect(state.organizerCollapsed).toBe(false);
      expect(state.planningView).toBe('plan');
      expect(state.weekPlanOpen).toBe(true);
    },
  );

  it.each(['diplomacy', 'accountant', 'lawyer', 'newspaper', 'graphs', 'options'] as const)(
    'opens the %s non-spatial page over the live 3D street when 2D map was closed',
    section => {
      useGame.setState({
        organizerTab: 'lieutenants', organizerOpen: false,
        organizerCollapsed: true, planningView: 'city', weekPlanOpen: false,
      });
      openWeekSection(section);
      const state = useGame.getState();
      expect(state.organizerTab).toBe(section);
      expect(state.organizerOpen).toBe(true);
      expect(state.organizerCollapsed).toBe(false);
      expect(state.weekPlanOpen).toBe(false);
    },
  );

  it('opens Businesses independently and puts Graphs inside Accountant', () => {
    openWeekSection('businesses');
    expect(useGame.getState().businessOverviewOpen).toBe(true);
    expect(ACCOUNTANT_SUBTABS).toEqual(['Finances & Tax','Graphs']);
    closeBusinessOverview();
    expect(useGame.getState().businessOverviewOpen).toBe(false);
  });

  it('switches pages through the same store action as the journal tabs', () => {
    openWeekSection('graphs');
    expect(useGame.getState().organizerTab).toBe('graphs');
    openWeekSection('lawyer');
    expect(useGame.getState().organizerTab).toBe('lawyer');
    expect(useGame.getState().organizerOpen).toBe(true);
  });
});

describe('live Book navigation', () => {
  it('opens the crew journal and the live overhead map, including from another section', () => {
    useGame.setState({ organizerTab: 'lawyer', organizerOpen: false, organizerCollapsed: true, planningView: 'city', weekPlanOpen: false });
    openLiveBook();
    const s = useGame.getState();
    expect(s.organizerTab).toBe('lieutenants');
    expect(s.organizerOpen).toBe(true);
    expect(s.organizerCollapsed).toBe(false);
    expect(s.weekPlanOpen).toBe(true);
  });

  it('returns from the book to the street view', () => {
    openLiveBook();
    closeLiveBook();
    const s = useGame.getState();
    expect(s.organizerOpen).toBe(false);
    expect(s.organizerCollapsed).toBe(false);
    expect(s.weekPlanOpen).toBe(false);
  });
});
