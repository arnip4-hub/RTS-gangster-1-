import type { Block, DistrictKind, Lot } from './types';
import { rint } from './hash';

export type ModuleRect = { x: number; y: number; w: number; h: number };
type Use = 'homes' | 'shops' | 'business' | 'works';
export type ModulePlot = ModuleRect & { index: number; facing: NonNullable<Lot['facing']>; use: Use; vacant?: boolean;
  setback?: number; buildingTypes?: readonly string[] };
export interface BlockModule {
  id: string; name: string; width: number; depth: number;
  districts?: readonly DistrictKind[];
  plots: ModulePlot[];
  grounds: (ModuleRect & { surface: 'lawn' | 'gravel' | 'cinder' })[];
  walls: { ax: number; ay: number; bx: number; by: number }[];
  trees: { x: number; y: number }[];
}

export const DOUBLE_LOT_SHOP_TYPES = [
  'restaurant', 'poolHall', 'autoShop', 'jazzClub', 'movieTheater', 'theater', 'hotelSmall',
] as const;

export const DOUBLE_LOT_BUSINESS_TYPES = [
  'restaurant', 'hotelSmall', 'bankSmall', 'movieTheater', 'theater', 'jazzClub',
] as const;

/** Three large works parcels round the preserved centre site. Setbacks cut
 * working aprons inside each parcel without changing saved parcel topology. */
function worksPrecinct(id: string, name: string, harbor: boolean): BlockModule {
  const harborTypes = ['warehouse', 'garageDepot', 'haulageCompany', 'cannery', 'mill'] as const;
  const heavyTypes = ['foundry', 'mill', 'slaughterhouse', 'cannery', 'powerPlant', 'waterPlant', 'warehouse'] as const;
  const types = harbor ? harborTypes : heavyTypes;
  return {
    id, name, width: 34, depth: 34, districts: ['industrial'],
    plots: [
      { index: 0, x: 0, y: 0, w: 14, h: 34, facing: 'west', use: 'works', setback: harbor ? 2.2 : 1.8, buildingTypes: types },
      { index: 1, x: 14, y: 0, w: 20, h: 14, facing: 'north', use: 'works', setback: harbor ? 1.8 : 1.6, buildingTypes: types },
      { index: 2, x: 14, y: 20, w: 20, h: 14, facing: 'south', use: 'works', setback: harbor ? 1.5 : 1.8, buildingTypes: types },
      { index: 4, x: 14, y: 14, w: 6, h: 6, facing: 'south', use: 'works', setback: 1.2 },
    ],
    grounds: [{ x: 0, y: 0, w: 34, h: 34, surface: harbor ? 'gravel' : 'cinder' }],
    // The open six-metre service throat is edged by low dock/factory walls;
    // its split leaves a broad truck gate.
    walls: harbor ? [
      { ax: 21, ay: 14.3, bx: 25, by: 14.3 }, { ax: 30, ay: 14.3, bx: 33.5, by: 14.3 },
      { ax: 21, ay: 19.7, bx: 25, by: 19.7 }, { ax: 30, ay: 19.7, bx: 33.5, by: 19.7 },
    ] : [
      { ax: 21, ay: 14.4, bx: 26, by: 14.4 }, { ax: 29, ay: 14.4, bx: 33.5, by: 14.4 },
      { ax: 21, ay: 19.6, bx: 26, by: 19.6 }, { ax: 29, ay: 19.6, bx: 33.5, by: 19.6 },
    ],
    trees: [],
  };
}

/** Authored in metres on a 2 m planning grid. IDs are versioned: saved cities
 * retain their parcels and a later catalogue must not silently redesign them. */
function court(id: string, name: string, use: Use, garden: boolean, vacant: boolean): BlockModule {
  const plot = (index: number, x: number, y: number, w: number, h: number,
    facing: ModulePlot['facing'], kind = use): ModulePlot => ({ index, x, y, w, h, facing, use: kind });
  return { id, name, width: 34, depth: 34,
    plots: [plot(0, 0, 0, 10, 10, 'north'), plot(1, 10, 0, 14, 10, 'north'), plot(2, 24, 0, 10, 10, 'north'),
      { ...plot(3, 0, 10, 10, 14, 'west'), vacant }, plot(5, 24, 10, 10, 14, 'east'),
      plot(6, 0, 24, 12, 10, 'south'), plot(7, 12, 24, 10, 10, 'south'), plot(8, 22, 24, 12, 10, 'south'),
      plot(4, 14, 14, 6, 6, 'south', 'works')],
    grounds: [{ x: 10, y: 10, w: 14, h: 14, surface: 'gravel' },
      ...(vacant ? [{ x: .6, y: 10.6, w: 8.8, h: 12.8, surface: garden ? 'lawn' as const : 'gravel' as const }] : []),
      ...[ [10, 10], [20, 10], [10, 20], [20, 20] ].map(([x, y]) => ({ x, y, w: 4, h: 4,
        surface: garden ? 'lawn' as const : 'gravel' as const }))],
    // Low rear-yard edges, clear of the centre business and its access paths.
    walls: garden ? [{ ax: 10.3, ay: 14, bx: 13, by: 14 }, { ax: 21, ay: 14, bx: 23.7, by: 14 },
      { ax: 10.3, ay: 20, bx: 13, by: 20 }, { ax: 21, ay: 20, bx: 23.7, by: 20 }] : [],
    trees: garden ? [{ x: 12, y: 12 }, { x: 22, y: 22 }] : [],
  };
}

function row(id: string, name: string, use: Use, garden: boolean, closeEnds = false): BlockModule {
  const plots: ModulePlot[] = [];
  const widths = [12, 14, 12, 12, 14, 12, 12];
  let index = 0;
  for (const [y, facing] of [[0, 'north'], [24, 'south']] as const) {
    let x = 0;
    for (const w of widths) {
      if (index === 4) index++;
      plots.push({ index: index++, x, y, w, h: 10, facing, use }); x += w;
    }
  }
  const endH = closeEnds ? 14 : 10;
  plots.push({ index: index++, x: 0, y: 10, w: 10, h: endH, facing: 'west', use },
    { index, x: 78, y: 10, w: 10, h: endH, facing: 'east', use },
    // The rear business is attached to a particular frontage's yard instead
    // of being stranded at the centre of an otherwise empty concrete field.
    { index: 4, x: 38, y: 10, w: 10, h: 10, facing: 'south', use: 'works' });
  const yards = [[12, 12], [26, 10], [50, 12], [64, 12]];
  return { id, name, width: 88, depth: 34, plots,
    grounds: [{ x: 0, y: 10, w: 88, h: 14, surface: 'gravel' },
      ...yards.map(([x, w]) => ({ x, y: 10, w, h: 10, surface: garden ? 'lawn' as const : 'gravel' as const }))],
    walls: yards.flatMap(([x, w]) => [
      { ax: x, ay: 11, bx: x, by: 20 }, { ax: x + w, ay: 11, bx: x + w, by: 20 },
      { ax: x, ay: 20, bx: x + w / 2 - 1.2, by: 20 }, { ax: x + w / 2 + 1.2, ay: 20, bx: x + w, by: 20 }]),
    trees: garden ? [{ x: 18, y: 15 }, { x: 70, y: 15 }] : [],
  };
}

/** Flush party-wall perimeter (setback = 0 on all street-facing plots, 1.2 on centre plot 4). */
function flushPerimeter(module: BlockModule): BlockModule {
  return {
    ...module,
    plots: module.plots.map(p => ({ ...p, vacant: false, setback: p.index === 4 ? 1.2 : 0 })),
  };
}

/** Shop/work blocks have deep premises and a small concealed back-lot site,
 * not the residential lawn court. The long kit leaves a narrow rear passage. */
function compact(module: BlockModule): BlockModule {
  const long = module.width > 34;
  return { ...module, plots: module.plots.map(p => {
    if (p.index === 4) return { ...p, x: long ? 38 : 14, y: 14, w: long ? 10 : 6, h: 6 };
    if (p.facing === 'north') return { ...p, h: 14, vacant: false };
    if (p.facing === 'south') return { ...p, y: 20, h: 14, vacant: false };
    return { ...p, x: p.facing === 'west' ? 0 : module.width - (long ? 10 : 14),
      y: 14, w: long ? 10 : 14, h: long ? 4 : 6, vacant: false };
  }), grounds: [{ x: long ? 0 : 14, y: 14, w: long ? 88 : 6, h: 6, surface: 'gravel' }], walls: [], trees: [] };
}

/** Solid shop blocks share party/rear walls. Only the reserved hidden-business
 * parcel remains inside; there is no continuous courtyard or service strip. */
function commercial(id: string, name: string, use: Use, long = false, mergedDoubles: 0 | 1 | 2 = 0): BlockModule {
  const doubleTypes = use === 'business' ? DOUBLE_LOT_BUSINESS_TYPES : DOUBLE_LOT_SHOP_TYPES;
  const module = compact(court(id, name, use, false, false));
  if (long) {
    const widths = mergedDoubles > 0 ? [10, 28, 10, 14, 16, 10] : [10, 14, 14, 10, 14, 16, 10];
    const plots: ModulePlot[] = [];
    let index = 0;
    for (const facing of ['north', 'south'] as const) {
      let x = 0;
      for (const w of widths) {
        if (index === 4) index++;
        const bay = x === 0 || x === 38 || x === 78;
        const y = facing === 'north' ? 0 : bay ? 20 : 18;
        const h = facing === 'north' ? bay ? 14 : 18 : 34 - y;
        plots.push({
          index: index++,
          x,
          y,
          w,
          h,
          facing,
          use,
          ...(w >= 20 ? { buildingTypes: doubleTypes } : {}),
        });
        x += w;
      }
    }
    plots.push({ index: index++, x: 0, y: 14, w: 10, h: 6, facing: 'west', use },
      { index, x: 78, y: 14, w: 10, h: 6, facing: 'east', use },
      { index: 4, x: 38, y: 14, w: 10, h: 6, facing: 'south', use: 'works' });
    module.width = 88; module.plots = plots;
    module.grounds = [{ x: 38, y: 14, w: 10, h: 6, surface: 'gravel' }];
  } else if (mergedDoubles === 1) {
    // 6 single-lot shops + 1 double-lot merged frontage (0+1 merged on north = 24x14).
    module.plots = [
      { index: 0, x: 0, y: 0, w: 24, h: 14, facing: 'north', use, buildingTypes: doubleTypes },
      { index: 2, x: 24, y: 0, w: 10, h: 14, facing: 'north', use },
      { index: 3, x: 0, y: 14, w: 14, h: 6, facing: 'west', use },
      { index: 5, x: 20, y: 14, w: 14, h: 6, facing: 'east', use },
      { index: 6, x: 0, y: 20, w: 12, h: 14, facing: 'south', use },
      { index: 7, x: 12, y: 20, w: 10, h: 14, facing: 'south', use },
      { index: 8, x: 22, y: 20, w: 12, h: 14, facing: 'south', use },
      { index: 4, x: 14, y: 14, w: 6, h: 6, facing: 'south', use: 'works' },
    ];
  } else if (mergedDoubles === 2) {
    // 4 single-lot shops + 2 double-lot merged frontages on opposite faces (0+1 on north, 7+8 on south).
    module.plots = [
      { index: 0, x: 0, y: 0, w: 24, h: 14, facing: 'north', use, buildingTypes: doubleTypes },
      { index: 2, x: 24, y: 0, w: 10, h: 14, facing: 'north', use },
      { index: 3, x: 0, y: 14, w: 14, h: 6, facing: 'west', use },
      { index: 5, x: 20, y: 14, w: 14, h: 6, facing: 'east', use },
      { index: 6, x: 0, y: 20, w: 12, h: 14, facing: 'south', use },
      { index: 7, x: 12, y: 20, w: 22, h: 14, facing: 'south', use, buildingTypes: doubleTypes },
      { index: 4, x: 14, y: 14, w: 6, h: 6, facing: 'south', use: 'works' },
    ];
  }
  module.plots = module.plots.map(p => ({ ...p, setback: p.index === 4 ? 1.2 : 0 }));
  return module;
}

export function moduleSetback(plot: ModulePlot): number {
  return plot.setback ?? (plot.index === 4 ? 1.2 : .4);
}

// Preserve old saved parcels exactly; only new cities choose the revised kits.
export const LEGACY_BLOCK_MODULES: readonly BlockModule[] = [
  compact(court('corner-shops-v1', 'Compact corner shops (legacy)', 'shops', false, false)),
  compact(court('mercantile-court-v1', 'Compact mercantile block (legacy)', 'business', false, false)),
  compact(row('shopping-row-v1', 'Shopping terrace and service passage (legacy)', 'shops', false)),
];

export const BLOCK_MODULES: readonly BlockModule[] = [
  flushPerimeter(court('terrace-court-v1', 'Residential court', 'homes', true, false)),
  flushPerimeter(compact(court('residential-row-v1', 'Compact residential block', 'homes', false, false))),
  commercial('corner-shops-v2', 'Back-to-back corner shops', 'shops', false, 0),
  commercial('corner-shops-double-v1', 'Corner shops with double frontage', 'shops', false, 1),
  commercial('corner-shops-dual-v1', 'Corner shops with twin double frontages', 'shops', false, 2),
  commercial('mercantile-court-v2', 'Back-to-back mercantile block', 'business', false, 0),
  commercial('mercantile-double-v1', 'Mercantile block with double frontage', 'business', false, 1),
  commercial('mercantile-dual-v1', 'Mercantile block with twin double frontages', 'business', false, 2),
  compact(court('works-court-v1', 'Compact workshops', 'works', false, false)),
  flushPerimeter(row('terrace-row-v1', 'Long residential terrace', 'homes', true, true)),
  commercial('shopping-row-v2', 'Back-to-back shopping terrace', 'shops', true, 0),
  commercial('shopping-row-double-v1', 'Shopping terrace with double frontages', 'shops', true, 1),
  compact(row('works-row-v1', 'Workshops and service passage', 'works', false)),
  worksPrecinct('harbor-wharf-v1', 'Harbor wharf and cargo aprons', true),
  worksPrecinct('heavy-foundry-v1', 'Heavy foundry precinct', false),
];
export const BLOCK_MODULE_BY_ID = Object.fromEntries([...LEGACY_BLOCK_MODULES, ...BLOCK_MODULES].map(m => [m.id, m]));

/** Single-lot building families chosen per module; double-frontage commercial
 * types sit on merged 2-lot plots, and department stores claim a full block. */
export const MODULE_BUILDING_TYPES: Record<Use, readonly string[]> = {
  homes: ['tenementPoor', 'tenementMid', 'tenementMid', 'tenementRich'],
  shops: ['grocers', 'bakers', 'butchers', 'convenienceStore', 'shoeStore', 'tailors', 'bookStore', 'pawnbroker',
    'jewellers', 'furrier', 'drugStore', 'plumbers', 'cafe', 'milkBar', 'breakfastBar', 'gym',
    'healthCenter', 'massageParlor', 'danceStudio', 'barbers', 'laundry', 'hardwareStore'],
  business: ['bankLarge', 'financeCompany', 'hotelLarge', 'accountancy',
    'lawFirm', 'school', 'library', 'firehouse', 'labourExchange'],
  works: ['warehouse', 'garageDepot', 'printers', 'foundry', 'mill', 'cannery', 'tradeUnion'],
};

export function chooseBlockModule(block: Block, seed: number,
  zone: { harbor?: boolean; heavy?: boolean } = {}): { id: string; turn: number } {
  const long = Math.max(block.layout?.spanX ?? 1, block.layout?.spanY ?? 1) > 1;
  const d = block.district;
  const roll = rint(block.id, seed + 833, 10);
  const shopId = roll < 4 ? 'corner-shops-v2' : roll < 8 ? 'corner-shops-double-v1' : 'corner-shops-dual-v1';
  const mercId = roll < 4 ? 'mercantile-court-v2' : roll < 8 ? 'mercantile-double-v1' : 'mercantile-dual-v1';
  const longShopId = roll < 5 ? 'shopping-row-v2' : 'shopping-row-double-v1';
  const id = !long && zone.harbor ? 'harbor-wharf-v1' : !long && zone.heavy ? 'heavy-foundry-v1'
    : long ? d === 'industrial' ? 'works-row-v1' : d === 'residential' ? 'terrace-row-v1' : longShopId
    : d === 'industrial' ? 'works-court-v1' : d === 'downtown' || d === 'civic' ? mercId
      : d === 'residential' ? rint(block.id, seed + 832, 4) === 0 ? 'terrace-court-v1' : 'residential-row-v1' : shopId;
  return { id, turn: (long && block.layout!.spanY > block.layout!.spanX ? 1 : 0) + 2 * rint(block.id, seed + 831, 2) };
}

export function modulePoint(m: BlockModule, turn: number, x: number, y: number): { x: number; y: number } {
  if (turn === 1) return { x: m.depth - y, y: x };
  if (turn === 2) return { x: m.width - x, y: m.depth - y };
  if (turn === 3) return { x: y, y: m.width - x };
  return { x, y };
}
export function moduleRect(m: BlockModule, turn: number, r: ModuleRect): ModuleRect {
  const a = modulePoint(m, turn, r.x, r.y), b = modulePoint(m, turn, r.x + r.w, r.y + r.h);
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
}
export function moduleFacing(facing: ModulePlot['facing'], turn: number): ModulePlot['facing'] {
  const sides = ['north', 'east', 'south', 'west'] as const;
  return sides[(sides.indexOf(facing) + turn) % 4];
}
