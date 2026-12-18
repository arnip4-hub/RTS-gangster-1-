import { cityDisplayName, PORT_CALUMET } from './types';
import { cityBlockAt } from './cityLayout';
import type { Block, ID, WorldState } from './types';

interface DistrictInfo {
  name: string;
  tag: string;
  hint: string;
}

const HARBOR = { name: 'Lakehaven Docks & Harbor', tag: 'Harbor', hint: 'Warehouses, import and export, and waterfront unions.' };
const FOUNDRY = { name: 'Foundry Row & Rail Yards', tag: 'Industrial', hint: 'Factories, breweries, and Trade Union leverage.' };
const CIVIC = { name: 'The Civic Loop', tag: 'Civic', hint: 'High-traffic commerce, banks, courts, and City Hall.' };
const GILDED = { name: 'Lakeshore Gilded Mile', tag: 'Upscale', hint: 'Prime clientele for Casinos, Jazz Clubs, and Speakeasies.' };
const NARROWS = { name: 'The Narrows', tag: 'Working class', hint: 'Turf for Loan Sharks, Numbers Rackets, and Soup Kitchens.' };
const SOUTHSIDE = { ...NARROWS, name: 'Southside Tenements' };
const EAST_END = { ...NARROWS, name: 'East End Flats' };
const PARKSIDE = { name: 'Parkside Commons', tag: 'Parkside', hint: 'Residential streets, churches, and neighborhood shops.' };
const MARKET = { name: 'Midtown Market', tag: 'Commercial', hint: 'Steady retail storefronts for protection and cover fronts.' };

const cache = new WeakMap<WorldState, Map<ID, DistrictInfo>>();
const RAIL_SITES = new Set(['railroad', 'powerPlant', 'waterPlant', 'tradeUnion']);
const CIVIC_SITES = new Set(['cityHall', 'courthouse', 'policeHQ', 'bankLarge', 'departmentStore']);
const UPSCALE_SITES = new Set(['hotelLarge', 'theatre', 'tenementRich']);

function classify(w: WorldState, block: Block): DistrictInfo {
  const { gx, gy, district, landValue, squalor } = block;
  const terrain = w.cityLayout?.original;
  const docks = terrain?.docks;
  let dockside = block.layout?.use === 'water' || !!docks && Math.abs(docks.x - gx) + Math.abs(docks.y - gy) <= 2;
  let riverfront = false;
  let rail = !!terrain?.station && Math.abs(terrain.station.x - gx) + Math.abs(terrain.station.y - gy) <= 2;
  let civic = block.layout?.use === 'civic';
  let civicLandmark = false;
  let parkside = false;
  let upscale = landValue >= 72;
  let tenements = 0;
  let factories = 0;
  const nearby = new Set<ID>();
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      const distance = Math.abs(dx) + Math.abs(dy);
      if (distance > 2) continue;
      const neighbor = cityBlockAt(w, gx + dx, gy + dy);
      if (!neighbor) continue;
      if (distance <= 1 && neighbor.layout?.use === 'water') riverfront = true;
      if (distance <= 1 && neighbor.layout?.use === 'park') parkside = true;
      if (distance <= 1 && neighbor.layout?.rail && (district === 'industrial' || neighbor.district === 'industrial')) rail = true;
      if (nearby.has(neighbor.id)) continue;
      nearby.add(neighbor.id);
      for (const lotId of neighbor.lotIds) {
        const site = w.buildings[w.lots[lotId]?.buildingId];
        if (!site) continue;
        // Ward labels describe public geography and never consult ownership or gang intel.
        dockside ||= site.typeId === 'docks';
        rail ||= distance <= 1 && RAIL_SITES.has(site.typeId);
        if (CIVIC_SITES.has(site.typeId)) {
          civic ||= distance <= 1;
          civicLandmark ||= distance === 0;
        }
        parkside ||= distance <= 1 && site.typeId === 'church';
        upscale ||= distance === 0 && landValue >= 60 && UPSCALE_SITES.has(site.typeId);
        if (distance === 0 && site.typeId === 'tenementPoor') tenements++;
        if (distance <= 1 && site.cls === 'industrial') factories++;
      }
    }
  }
  const central = Math.abs(gx + 0.5 - w.gridW / 2) <= w.gridW / 4 &&
    Math.abs(gy + 0.5 - w.gridH / 2) <= w.gridH / 4;
  const avenue = !!terrain && (terrain.avenues.cols.some((x) => Math.abs(x - gx) <= 1) ||
    terrain.avenues.rows.some((y) => Math.abs(y - gy) <= 1));
  if (w.options.metropolisLayout === 'harbor' || cityDisplayName(w) === PORT_CALUMET) {
    if (riverfront && landValue >= 68 && gx >= 26) return {
      name: 'Seaside Esplanade', tag: 'Upscale', hint: 'Oceanfront hotels and boardwalk, with prime clientele for Casinos, Jazz Clubs, and Speakeasies.',
    };
    if (dockside || riverfront && gx <= 25) return {
      name: 'Calumet Harbor & Piers', tag: 'Harbor', hint: 'Deep-water slips, warehouses, import and export, and waterfront unions.',
    };
    if (upscale) return { ...GILDED, name: 'Gilded Mile' };
  }
  if (dockside || riverfront && (district === 'commercial' || district === 'industrial')) return HARBOR;
  if (civicLandmark) return CIVIC;
  if (rail || factories >= 4 || block.layout?.rail && district === 'industrial') return FOUNDRY;
  if (civic || central && avenue && (district === 'civic' || district === 'downtown')) return CIVIC;
  if (upscale || block.layout?.use === 'plaza' && landValue >= 60) return GILDED;
  if (squalor >= 62 || tenements >= 2 || squalor >= 52 && district === 'residential') {
    if (gy >= w.gridH * 0.65) return SOUTHSIDE;
    if (gx >= w.gridW * 0.65) return EAST_END;
    return NARROWS;
  }
  return parkside ? PARKSIDE : MARKET;
}

/** Memoized per city and canonical block. No random draws or save data. */
export function blockDistrictInfo(w: WorldState, blockId: ID): DistrictInfo {
  const cell = w.blocks[blockId];
  const block = cell?.layout?.mergedInto == null ? cell : w.blocks[cell.layout.mergedInto];
  if (!block) return MARKET;
  let districts = cache.get(w);
  if (!districts) {
    districts = new Map();
    cache.set(w, districts);
  }
  let info = districts.get(block.id);
  if (!info) {
    info = classify(w, block);
    districts.set(block.id, info);
  }
  return info;
}
