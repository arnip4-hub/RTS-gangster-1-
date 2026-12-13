import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { Sim } from '../src/sim/sim';
import { profileFor, storefrontStyle, type StorefrontStyle } from '../src/render/profile';
import { BUILDING_BY_ID } from '../src/sim/data/buildings';
import { FACADE_PALETTES } from '../src/render/textures';

describe('building variety', () => {
  it('maps all 13 storefront styles to intended types', () => {
    const expected: [string, StorefrontStyle][] = [
      ['grocers', 'provisionMarket'], ['financeCompany', 'financialStone'],
      ['firehouse', 'fireEngineBay'], ['pawnbroker', 'pawnSecured'],
      ['drugStore', 'apothecarySoda'], ['tailors', 'luxuryBoutique'],
      ['poolHall', 'poolParlor'], ['hotelLarge', 'hotelCanopy'],
      ['bookStore', 'classicDisplay'], ['departmentStore', 'artDecoGlazed'],
      ['cafe', 'cafeBistro'], ['movieTheater', 'nightlifeLobby'],
      ['autoShop', 'serviceBay'],
    ];
    for (const [typeId, style] of expected) {
      expect(storefrontStyle(typeId, 1)).toBe(style);
    }
  });

  it('keeps illegal sites without a shop base', () => {
    const w = new Sim({ ...defaultGameOptions(), citySize: 8, seed: 1 }).world;
    const illegal = Object.values(w.buildings).filter(b => b.cls === 'illegal');
    for (const b of illegal) {
      expect(profileFor(b, BUILDING_BY_ID[b.typeId]).base).toBe('none');
    }
  });

  it('keeps street faces flush, with the school set back behind its forecourt', () => {
    const w = new Sim({ ...defaultGameOptions(), citySize: 12, seed: 404 }).world;
    const profiles = Object.values(w.buildings).map(b => ({ building: b, profile: profileFor(b, BUILDING_BY_ID[b.typeId]) }));
    for (const { building, profile: p } of profiles.filter(x => !x.profile.ruin && x.profile.masses.length > 1 && x.building.typeId !== 'school')) {
      const streetFace = Math.max(...p.masses.map(m => m.dz + m.d / 2));
      expect(streetFace, building.typeId).toBeCloseTo(p.depth / 2, 1);
    }
    const school = profiles.find(x => x.building.typeId === 'school')?.profile;
    expect(school).toBeDefined();
    expect(school!.masses[0].dz + school!.masses[0].d / 2).toBeLessThan(school!.depth / 2);
    expect(Math.max(...school!.masses.map(m => m.dz + m.d / 2))).toBeGreaterThan(school!.depth * 0.45);
    expect(FACADE_PALETTES.length).toBe(20);
  });
});
