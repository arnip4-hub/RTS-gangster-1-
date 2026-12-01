import { describe, expect, it } from 'vitest';
import {
  filterRecruits,
  RECRUIT_TABS,
  recruitsOnTab,
  recruitVenueLabel,
  staffHireLabel,
} from '../src/ui/organizer/recruitTabs';
import type { Person, WorldState } from '../src/sim/types';

const people = [{ role: 'hood' }, { role: 'lawyer' }, { role: 'hood' }, { role: 'accountant' }] as const;
const tab = (id: string) => RECRUIT_TABS.find((t) => t.id === id)!;

describe('recruitment tabs', () => {
  it('offers hoods, accountants and lawyers separately, in that order', () => {
    expect(RECRUIT_TABS.map((t) => t.id)).toEqual(['hood', 'accountant', 'lawyer']);
  });

  it('keeps each kind of recruit to its own tab', () => {
    expect(recruitsOnTab(people, 'hood').map((p) => p.role)).toEqual(['hood', 'hood']);
    expect(recruitsOnTab(people, 'accountant').map((p) => p.role)).toEqual(['accountant']);
    expect(recruitsOnTab(people, 'lawyer').map((p) => p.role)).toEqual(['lawyer']);
  });

  it('never strands a recruit of an unexpected role off every tab', () => {
    expect(recruitsOnTab([{ role: 'citizen' }], 'hood')).toHaveLength(1);
  });

  it('tells the player where to find each kind of recruit', () => {
    expect(tab('hood').empty).toMatch(/gym.*pool hall.*docks.*labour exchange/);
    expect(tab('accountant').empty).toMatch(/accountancy firm.*bank/);
    expect(tab('lawyer').empty).toMatch(/law office.*courthouse/);
  });
});

describe('staff hire button', () => {
  it('names the post when it is empty', () => {
    expect(staffHireLabel('lawyer', undefined)).toBe('Hire as lawyer');
    expect(staffHireLabel('accountant', undefined)).toBe('Hire as accountant');
  });

  it('names who gets replaced when the post is filled', () => {
    expect(staffHireLabel('lawyer', 'Joe Kane')).toBe('Replace Joe Kane as lawyer');
    expect(staffHireLabel('accountant', 'Ada Bell')).toBe('Replace Ada Bell as accountant');
  });
});

describe('recruit search and venue label', () => {
  const world = {
    buildings: {
      10: { id: 10, typeId: 'poolHall', name: 'Cue Palace', lotId: 1, blockId: 0 },
      11: { id: 11, typeId: 'gym', name: 'Iron Ring Gym', lotId: 2, blockId: 0 },
      12: { id: 12, typeId: 'lawOffice', name: 'Bell & Associates', lotId: 3, blockId: 0 },
    },
    lots: {},
    blocks: [],
  } as unknown as WorldState;

  const sampleRecruits: Person[] = [
    {
      id: 1,
      name: 'Frankie Malone',
      role: 'hood',
      buildingId: 10,
      skills: { firearms: 4, stealth: 1, combat: 2, driving: 1, charisma: 1, intelligence: 2 },
    } as unknown as Person,
    {
      id: 2,
      name: 'Rocco Vane',
      role: 'hood',
      buildingId: 11,
      skills: { firearms: 1, stealth: 2, combat: 4, driving: 4, charisma: 1, intelligence: 2 },
    } as unknown as Person,
    {
      id: 3,
      name: 'Clara Sterling',
      role: 'lawyer',
      buildingId: 12,
      skills: { firearms: 0, stealth: 1, combat: 0, driving: 1, charisma: 4, intelligence: 5 },
    } as unknown as Person,
  ];

  it('resolves the venue label when a recruit is inside a known building', () => {
    expect(recruitVenueLabel(world, sampleRecruits[0])).toBe('Pool Hall');
    expect(recruitVenueLabel(world, sampleRecruits[1])).toBe('Gymnasium');
    expect(recruitVenueLabel(world, { ...sampleRecruits[0], buildingId: null })).toBeNull();
  });

  it('filters recruits by name, venue name, role, and skill keywords', () => {
    expect(filterRecruits(world, sampleRecruits, 'frankie').map((p) => p.id)).toEqual([1]);
    expect(filterRecruits(world, sampleRecruits, 'pool hall').map((p) => p.id)).toEqual([1]);
    expect(filterRecruits(world, sampleRecruits, 'gym').map((p) => p.id)).toEqual([2]);
    expect(filterRecruits(world, sampleRecruits, 'lawyer').map((p) => p.id)).toEqual([3]);
    expect(filterRecruits(world, sampleRecruits, 'driving').map((p) => p.id)).toEqual([2]);
    expect(filterRecruits(world, sampleRecruits, 'firearms').map((p) => p.id)).toEqual([1]);
    expect(filterRecruits(world, sampleRecruits, 'wheelman').map((p) => p.id)).toEqual([2]);
    expect(filterRecruits(world, sampleRecruits, '   ').map((p) => p.id)).toEqual([1, 2, 3]);
  });
});
