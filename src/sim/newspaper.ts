import { BUILDING_BY_ID } from './data/buildings';
import { NEWSPAPER_NAMES } from './data/names';
import { blockDistrictInfo } from './districts';
import { cityDisplayName } from './types';
import { buildingList, peopleList } from './entityLists';
import type {
  Building,
  ChronicleWireItem,
  ID,
  NewsItem,
  Vec2,
  WeeklyEdition,
  WorldState,
} from './types';
import { dist2, placeName } from './world';

export function publishingNewspapers(w: WorldState): Building[] {
  return buildingList(w).filter(b => BUILDING_BY_ID[b.typeId]?.special === 'newspaper' &&
    b.state === 'trading' && b.fbiClosedWeek == null && !!w.lots[b.lotId]);
}

export function closestNewspaper(w: WorldState, pos: Vec2, papers = publishingNewspapers(w)): Building | null {
  return papers.slice().sort((a, b) => dist2(w.lots[a.lotId].center, pos) -
    dist2(w.lots[b.lotId].center, pos) || a.id - b.id)[0] ?? null;
}

/** Manual p.53: the nearest owned paper takes precedence over the nearest paper. */
export function deliveredNewspaper(w: WorldState, gangId: ID): Building | null {
  const gang = w.gangs[gangId];
  if (!gang) return null;
  const office = buildingList(w).find(b => b.ownerGangId === gangId && b.isHQ);
  const pos = (office && w.lots[office.lotId]?.center) ?? w.people[gang.bossId]?.pos;
  if (!pos) return null;
  const papers = publishingNewspapers(w), owned = papers.filter(b => b.ownerGangId === gangId);
  return closestNewspaper(w, pos, owned.length ? owned : papers);
}

export function newspaperNameIndex(w: WorldState, paper: Building): number {
  const named = NEWSPAPER_NAMES.indexOf(paper.paperName ?? '');
  if (named >= 0) return named;
  // Older saves did not declare the name; retain a stable corner-based masthead.
  const block = w.blocks[paper.blockId];
  return (block.gx >= Math.floor(w.gridW / 2) ? 1 : 0) + (block.gy >= Math.floor(w.gridH / 2) ? 2 : 0);
}

/** Publish only the named legal holding, never the front's hidden business or
 * the owner's other territory. Manual p.53's purchase secrecy implies this
 * information advantage; publication at settlement is the remake's timing. */
export function publishBusinessIntelligence(w: WorldState): void {
  const readers = Object.values(w.gangs).filter(g => !g.eliminated)
    .map(g => ({ gangId: g.id, paper: deliveredNewspaper(w, g.id) })).filter(r => r.paper != null);
  for (const item of w.news) {
    if ((w.lastNewspaperMinute != null ? item.editionAt !== w.lastNewspaperMinute : item.week !== w.week) ||
      !['purchase', 'opening'].includes(item.kind ?? '') || item.buildingId == null || item.gangId == null) continue;
    const building = w.buildings[item.buildingId];
    if (!building || building.cls === 'illegal' || building.cls === 'empty' || building.ownerGangId !== item.gangId) continue;
    for (const reader of readers) {
      if (item.paperOwnerId != null && reader.paper!.ownerGangId !== item.paperOwnerId) continue;
      (building.reportedOwners ??= {})[reader.gangId] = item.gangId;
      building.knowledge[reader.gangId] = Math.max(building.knowledge[reader.gangId] ?? 0, 1);
    }
  }
}

/** The exact editorial ranking is remake policy. Election results outrank
 * major civic/gang events, which outrank the routine weekly lead. */
export function newspaperLead(items: NewsItem[]): NewsItem | null {
  let lead: NewsItem | null = null, priority = 0;
  for (const item of items) {
    const rank = item.frontPagePriority ?? (item.section === 'front' ? 1 : 0);
    if (rank > 0 && rank >= priority) { lead = item; priority = rank; }
  }
  return lead;
}

export function openingNewspaper(w: WorldState, week: number, editionAt?: number): NewsItem {
  const city = cityDisplayName(w);
  return {
    week, section: 'front', headline: `WELCOME TO ${city.toUpperCase()}`,
    body: `A new week begins in ${city}. Business owners open their doors as the city takes to the streets.`,
    gangId: null,
    ...(editionAt == null ? {} : { eventAt: editionAt, editionAt }),
  };
}

/** Editions contain only published reports, never unfinished orders or private logs. */
export function newspaperEdition(w: WorldState, gangId: ID): { paper: Building | null; week: number; editionAt?: number; items: NewsItem[] } {
  const paper = deliveredNewspaper(w, gangId), week = Math.max(0, w.week - 1);
  const editionAt = w.lastNewspaperMinute;
  const items = paper ? w.news.filter(n => (editionAt==null ? n.week === week : n.editionAt===editionAt) &&
    (n.paperOwnerId == null || paper.ownerGangId === n.paperOwnerId)) : [];
  if (paper && week === 0 && !items.some(n => n.section === 'front')) items.unshift(openingNewspaper(w, week));
  return { paper, week, editionAt, items };
}

// ---------------------------------------------------------------------------
// THE CITY CHRONICLE — Living 1930s Sunday Broadsheet (Pure Prohibition Era)
// ---------------------------------------------------------------------------

const MONTHS_1930S = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

/** Deterministic Sunday broadsheet date starting Sunday, Oct 5, 1930. */
export function chronicleDateLabel(week: number): string {
  let year = 1930;
  let month = 9; // October (0-based)
  let day = 5 + Math.max(0, week - 1) * 7;
  while (true) {
    const febDays = month === 1 && year % 4 === 0 ? 29 : DAYS_IN_MONTH[month]!;
    if (day <= febDays) break;
    day -= febDays;
    month++;
    if (month >= 12) {
      month = 0;
      year++;
    }
  }
  return `Sunday, ${MONTHS_1930S[month]} ${day}, ${year}`;
}

function nearestBlockId(w: WorldState, pos: Vec2): ID | null {
  let bestId: ID | null = null;
  let bestD = Infinity;
  for (const blk of w.blocks) {
    if (blk.layout?.mergedInto != null) continue;
    const d = dist2(blk.center, pos);
    if (d < bestD) {
      bestD = d;
      bestId = blk.id;
    }
  }
  return bestId;
}

function districtLabel(w: WorldState, blockId: ID | null | undefined): string {
  if (blockId == null || !w.blocks[blockId]) return 'Downtown';
  if (w.options.cityName?.trim()) return blockDistrictInfo(w, blockId).name;
  const blk = w.blocks[w.blocks[blockId]?.layout?.mergedInto ?? blockId] ?? w.blocks[blockId];
  if (blk.layout?.name) return blk.layout.name;
  switch (blk.district) {
    case 'downtown':
      return 'Downtown';
    case 'industrial':
      return 'the Industrial Docks';
    case 'commercial':
      return 'the Commercial District';
    case 'residential':
      return blk.squalor >= 55 ? 'the Tenement Ward' : 'the Residential Heights';
    case 'civic':
      return 'Civic Square';
    default:
      return cityDisplayName(w);
  }
}

/**
 * Honest public venue label: never exposes a secret undiscovered illicit
 * centre-lot operation (uses its public street front or generic ward label instead).
 */
function honestPublicSiteLabel(w: WorldState, site: Building | undefined): string {
  if (!site) return 'city streets';
  if (site.cls === 'illegal' && !site.discovered) {
    if (site.frontId != null && w.buildings[site.frontId]) {
      return placeName(w, w.buildings[site.frontId]);
    }
    return `premises in ${districtLabel(w, site.blockId)}`;
  }
  return placeName(w, site);
}

/**
 * Count ONLY publicly observable legal storefronts and active protection rackets
 * per gang — never secret undiscovered centre-lot businesses!
 */
function countPublicGangHoldings(w: WorldState): Record<ID, { storefronts: number; rackets: number }> {
  const out: Record<ID, { storefronts: number; rackets: number }> = {};
  for (const g of Object.values(w.gangs)) {
    if (!g.eliminated) out[g.id] = { storefronts: 0, rackets: 0 };
  }
  for (const b of buildingList(w)) {
    if (b.state === 'destroyed' || b.cls === 'empty' || b.cls === 'municipal' || b.isHQ) continue;
    if (b.cls !== 'illegal' && b.ownerGangId != null && out[b.ownerGangId]) {
      out[b.ownerGangId]!.storefronts++;
    }
    if (b.protection && !b.protection.refusing && out[b.protection.gangId]) {
      out[b.protection.gangId]!.rackets++;
    }
  }
  return out;
}

/**
 * Honest Police Blotter ranking ("Public Enemy No. 1"):
 * Weighs ONLY public courtroom indictments (`CourtCase`), active police/FBI warrants
 * (`wanted` / `charged`), FBI-shuttered rackets, and public `underworldInfamy` —
 * never peeking at uncharged culprits of unsolved night crimes!
 */
function computePublicEnemy(
  w: WorldState,
  completedWeek: number,
): WeeklyEdition['publicEnemy'] {
  let topScore = 0;
  let topEntry: WeeklyEdition['publicEnemy'] = null;

  for (const g of Object.values(w.gangs)) {
    if (g.eliminated) continue;
    const boss = w.people[g.bossId];
    if (!boss || boss.status === 'dead') continue;

    const openCases = Object.values(w.cases).filter(
      (c) => c.gangId === g.id && ['awaiting', 'onTrial'].includes(c.status),
    );
    const statesWitnessCases = openCases.filter((c) => c.statesWitnessId != null).length;

    const activeWarrants = w.crimes.filter((c) => {
      const st = c.police?.stage;
      if (st !== 'wanted' && st !== 'charged') return false;
      const suspect = c.police?.suspectId != null ? w.people[c.police.suspectId] : undefined;
      return suspect?.gangId === g.id;
    }).length;

    const fbiShutters = buildingList(w).filter(
      (b) => b.ownerGangId === g.id && b.fbiClosedWeek === completedWeek,
    ).length;

    const infamy = Math.round(g.underworldInfamy ?? 0);
    const score =
      openCases.length * 28 +
      statesWitnessCases * 35 +
      activeWarrants * 22 +
      fbiShutters * 30 +
      Math.floor(infamy * 0.65);

    if (score > topScore && score >= 15) {
      topScore = score;
      const reasons: string[] = [];
      if (statesWitnessCases > 0) {
        reasons.push(`${statesWitnessCases} State's Witness felony indictment${statesWitnessCases === 1 ? '' : 's'}`);
      } else if (openCases.length > 0) {
        reasons.push(`${openCases.length} pending court indictment${openCases.length === 1 ? '' : 's'}`);
      }
      if (activeWarrants > 0) {
        reasons.push(`${activeWarrants} active arrest warrant${activeWarrants === 1 ? '' : 's'}`);
      }
      if (fbiShutters > 0) {
        reasons.push(`${fbiShutters} federal Volstead padlock${fbiShutters === 1 ? '' : 's'}`);
      }
      if (g.sitDownBetrayer) {
        reasons.push('notorious Sit-Down truce-breaker');
      } else if (infamy >= 25) {
        reasons.push('notorious underworld infamy');
      }
      topEntry = {
        bossName: boss.name,
        gangName: g.name,
        heatSummary: reasons.length
          ? `Cited on the precinct docket for ${reasons.join(', ')}.`
          : `Under heightened precinct watch across ${cityDisplayName(w)}.`,
      };
    }
  }

  return topEntry;
}

export function buildWeeklyChronicleEdition(
  w: WorldState,
  completedWeek: number,
  editionWeek: number,
  mutateSnapshot = false,
): WeeklyEdition {
  const weekCrimes = w.crimes.filter(
    (c) => c.week === completedWeek && c.reported && !c.charge && !c.leadOnly,
  );
  const weekNews = w.news.filter((n) => n.week === completedWeek || n.week === editionWeek);
  const weekDead = peopleList(w).filter((p) => p.status === 'dead' && p.diedWeek === completedWeek);

  const currentHoldings = countPublicGangHoldings(w);
  const prevHoldings = w.turfSnapshot ?? currentHoldings;
  const turfNotes: string[] = [];
  let topTurfGang: { name: string; bossName: string; total: number } | null = null;

  for (const g of Object.values(w.gangs)) {
    if (g.eliminated) continue;
    const cur = currentHoldings[g.id] ?? { storefronts: 0, rackets: 0 };
    const prev = prevHoldings[g.id] ?? cur;
    const curTotal = cur.storefronts + cur.rackets;
    const prevTotal = prev.storefronts + prev.rackets;
    const delta = curTotal - prevTotal;
    const bossName = w.people[g.bossId]?.name ?? g.name;
    if (!topTurfGang || curTotal > topTurfGang.total) {
      topTurfGang = { name: g.name, bossName, total: curTotal };
    }
    if (delta > 0) {
      turfNotes.push(
        `${g.name} (${bossName}) added +${delta} public commercial holding${delta === 1 ? '' : 's'} (${cur.storefronts} storefronts, ${cur.rackets} protected shops).`,
      );
    } else if (delta < 0) {
      turfNotes.push(
        `${g.name} ceded ${Math.abs(delta)} public storefront/protection holding${Math.abs(delta) === 1 ? '' : 's'} (now ${curTotal}).`,
      );
    }
  }
  if (!turfNotes.length && topTurfGang && topTurfGang.total > 0) {
    turfNotes.push(
      `${topTurfGang.name} (${topTurfGang.bossName}) leads public street commerce with ${topTurfGang.total} storefronts and protection accounts.`,
    );
  }
  if (mutateSnapshot) {
    w.turfSnapshot = currentHoldings;
  }

  const city = cityDisplayName(w);
  const fbiPadlocksThisWeek = buildingList(w).filter((b) => b.fbiClosedWeek === completedWeek);
  const prohibitionNote =
    fbiPadlocksThisWeek.length > 0
      ? `Volstead Enforcement: Federal agents padlocked ${fbiPadlocksThisWeek.length} illicit operation${fbiPadlocksThisWeek.length === 1 ? '' : 's'} this week as Prohibition crackdowns intensified.`
      : `Volstead Enforcement: Prohibition remains strictly in force across ${city}; federal agents and precinct squads patrol commercial avenues.`;

  // ---- Priority Lead Story Selection ----
  let bannerHeadline = `VOLSTEAD AGENTS & SYNDICATES VIE FOR ${city.toUpperCase()} STREETS`;
  let leadDeck = 'Police Chief orders tighter beat patrols as rival outfits court merchant blocks.';
  let leadBody =
    `Precinct captains and federal Volstead agents maintained steady watch along ${city} commercial wards this week as rival organisations expanded storefronts and neighbourhood protection routes.`;
  let leadPhotoSection: WeeklyEdition['leadPhotoSection'] = 'front';

  const sitDownMassacre = weekNews.find((n) => n.headline.includes('BLOODBATH AT RESTAURANT SIT-DOWN'));
  const slainLeader = weekDead.find((p) => p.role === 'boss' || p.role === 'lieutenant');
  const statesWitnessCase = Object.values(w.cases).find(
    (c) => c.statesWitnessId != null && ['awaiting', 'onTrial'].includes(c.status),
  );
  const heavyWave = weekCrimes.filter((c) => ['bomb', 'torch', 'driveBy'].includes(c.kind));

  if (sitDownMassacre) {
    bannerHeadline = 'MACHINE-GUN AMBUSH SHATTERS RESTAURANT SIT-DOWN!';
    leadDeck = 'Peace parley turns into gangland bloodbath; underworld brands perpetrators traitors.';
    leadBody = sitDownMassacre.body;
    leadPhotoSection = 'crime';
  } else if (slainLeader) {
    const killerCrime = weekCrimes.find((c) => c.victimId === slainLeader.id);
    const blkId =
      killerCrime?.buildingId != null
        ? w.buildings[killerCrime.buildingId]?.blockId
        : nearestBlockId(w, slainLeader.pos);
    const distName = districtLabel(w, blkId);
    const gangLabel =
      slainLeader.gangId != null && w.gangs[slainLeader.gangId]
        ? w.gangs[slainLeader.gangId]!.name
        : 'underworld circles';
    const byDriveBy = killerCrime?.kind === 'driveBy';
    bannerHeadline = byDriveBy
      ? `DRIVE-BY VOLLEY MOWS DOWN ${slainLeader.role.toUpperCase()} ${slainLeader.name.toUpperCase()}!`
      : `${slainLeader.role.toUpperCase()} ${slainLeader.name.toUpperCase()} GUNNED DOWN IN ${distName.toUpperCase()}!`;
    leadDeck = `Homicide detectives cordon ${distName} after prominent ${gangLabel} leader falls in the street.`;
    leadBody = byDriveBy
      ? `Gangland warfare escalated dramatically in ${distName} when a speeding motor car pulled alongside ${slainLeader.name}, known ${slainLeader.role} of ${gangLabel}, and raked the sidewalk with gunfire before vanishing into traffic.`
      : `Underworld feuding claimed a high-ranking figure in ${distName} this week when ${slainLeader.name}, known ${slainLeader.role} associated with ${gangLabel}, was fatally shot down. Police warn of retaliatory strikes across rival turf.`;
    leadPhotoSection = 'deaths';
  } else if (statesWitnessCase) {
    const informant = w.people[statesWitnessCase.statesWitnessId!];
    const defendant = w.people[statesWitnessCase.defendantId];
    const targetGang = w.gangs[statesWitnessCase.gangId];
    bannerHeadline = `${(informant?.name ?? 'INSIDER').toUpperCase()} TURNS STATE'S WITNESS AGAINST ${(targetGang?.name ?? 'SYNDICATE').toUpperCase()}!`;
    leadDeck = `Broken Omertà rocks Courthouse as DA files felony indictment naming ${defendant?.name ?? 'syndicate leadership'}.`;
    leadBody = `Under heavy armed guard at the Courthouse, former ${targetGang?.name ?? 'syndicate'} insider ${informant?.name ?? 'an informant'} shattered the underworld code of silence to sign sworn testimony for District Attorney ${w.people[statesWitnessCase.daId]?.name ?? 'prosecutors'} against ${defendant?.name ?? 'his former boss'}.`;
    leadPhotoSection = 'law';
  } else if (heavyWave.length > 0) {
    const featured = heavyWave[heavyWave.length - 1]!;
    const site = featured.buildingId != null ? w.buildings[featured.buildingId] : undefined;
    const victim = featured.victimId != null ? w.people[featured.victimId] : undefined;
    const refPos = site
      ? w.lots[site.lotId]?.center ?? { x: 0, y: 0 }
      : victim?.pos ?? w.people[featured.perpetratorId]?.pos ?? { x: 0, y: 0 };
    const distName = districtLabel(w, site?.blockId ?? nearestBlockId(w, refPos));
    if (featured.kind === 'driveBy' && victim) {
      bannerHeadline = `TOMMY-GUN CAR SPRAYS ${distName.toUpperCase()} SIDEWALK!`;
      leadDeck = `${victim.name} targeted from speeding sedan amid ${heavyWave.length} major street attack${heavyWave.length === 1 ? '' : 's'} this week.`;
      leadBody = `Pedestrians dove for cover in ${distName} as gunmen in a fast motor car unleashed a burst of gunfire at ${victim.name} without ever stepping onto the kerb. Detectives logged ${heavyWave.length} brazen drive-by, bombing, or arson strike${heavyWave.length === 1 ? '' : 's'} across the city.`;
    } else {
      const siteLabel = honestPublicSiteLabel(w, site);
      const kindWord =
        featured.kind === 'driveBy'
          ? 'TOMMY-GUN DRIVE-BY'
          : featured.kind === 'bomb'
            ? 'DYNAMITE BLAST'
            : 'TORCH ARSON';
      bannerHeadline = `${kindWord} ROCKS ${distName.toUpperCase()}!`;
      leadDeck = `${heavyWave.length} major street attack${heavyWave.length === 1 ? '' : 's'} reported as ${siteLabel} comes under fire.`;
      leadBody = `Sirens echoed across ${distName} after ${siteLabel} was struck in a brazen ${featured.kind === 'driveBy' ? 'moving-car drive-by shooting' : featured.kind === 'bomb' ? 'dynamite bombing' : 'arson attack'}. Precinct detectives logged ${heavyWave.length} heavy racketeering strike${heavyWave.length === 1 ? '' : 's'} across ${city} this week.`;
    }
    leadPhotoSection = 'crime';
  } else if (fbiPadlocksThisWeek.length > 0) {
    const raided = fbiPadlocksThisWeek[0]!;
    const raidedDist = districtLabel(w, raided.blockId);
    bannerHeadline = `FEDERAL AGENTS PADLOCK SPEAKEASIES IN ${raidedDist.toUpperCase()}!`;
    leadDeck = `Bureau raiders smash contraband stock across ${fbiPadlocksThisWeek.length} Volstead raid${fbiPadlocksThisWeek.length === 1 ? '' : 's'}.`;
    leadBody = `Swinging axes and carrying federal warrants, Prohibition Bureau agents raided ${placeName(w, raided)} in ${raidedDist}, seizing contraband liquor and padlocking the doors under the Volstead Act.`;
    leadPhotoSection = 'law';
  } else if (topTurfGang && topTurfGang.total >= 4) {
    bannerHeadline = `${topTurfGang.name.toUpperCase()} EXPANDS GRIP ON CITY STOREFRONTS`;
    leadDeck = `${topTurfGang.bossName}'s organisation now tied to ${topTurfGang.total} public businesses and protection routes.`;
    leadBody = `Civic merchants voiced growing concern at City Hall as ${topTurfGang.name}, associated with ${topTurfGang.bossName}, extended its visible commercial reach to ${topTurfGang.total} storefronts and neighbourhood protection accounts.`;
    leadPhotoSection = 'business';
  }

  // ---- Crime Beat & Court Wire (strictly public facts, zero hidden culprit leaks) ----
  const crimeBeat: ChronicleWireItem[] = [];
  for (const c of weekCrimes.slice(-12).reverse()) {
    if (crimeBeat.length >= 4) break;
    const site = c.buildingId != null ? w.buildings[c.buildingId] : undefined;
    const victim = c.victimId != null ? w.people[c.victimId] : undefined;
    const loc = site
      ? `${honestPublicSiteLabel(w, site)} (${districtLabel(w, site.blockId)})`
      : victim
        ? districtLabel(w, nearestBlockId(w, victim.pos))
        : 'city streets';

    if (c.kind === 'driveBy' && victim) {
      crimeBeat.push({
        category: 'crime',
        headline: `Motor-Car Volley Targets ${victim.name}`,
        body: `Gunmen fired from a speeding automobile in ${loc}, striking at ${victim.name} before roaring off.`,
      });
    } else if (c.kind === 'driveBy') {
      crimeBeat.push({
        category: 'crime',
        headline: 'Speeding Sedan Rakes Storefront',
        body: `Automatic fire shattered windows at ${loc}, sending patrons scrambling for cover.`,
      });
    } else if (c.kind === 'hijack') {
      crimeBeat.push({
        category: 'crime',
        headline: 'Contraband Lorry Hijacked at Gunpoint',
        body: `Armed highwaymen commandeered a freight truck near ${loc} and vanished with its load.`,
      });
    } else if (c.kind === 'kidnap' && victim) {
      crimeBeat.push({
        category: 'crime',
        headline: `${victim.name} Abducted on Street`,
        body: `Witnesses reported ${victim.name} forced into a waiting car; police opened a kidnapping file.`,
      });
    } else if (c.kind === 'bomb' || c.kind === 'torch') {
      crimeBeat.push({
        category: 'crime',
        headline: `${c.kind === 'bomb' ? 'Bomb Blast' : 'Arson Fire'} Strikes ${honestPublicSiteLabel(w, site)}`,
        body: `Fire companies battled flames at ${loc} following a suspected gangland ${c.kind === 'bomb' ? 'bombing' : 'arson'} attack.`,
      });
    } else if (['kill', 'streetKill', 'shootout'].includes(c.kind) && victim?.status === 'dead') {
      crimeBeat.push({
        category: 'crime',
        headline: `Fatal Shooting Claims ${victim.name}`,
        body: `Coroner's officers recovered ${victim.name} after gunfire erupted near ${loc}.`,
      });
    }
  }

  for (const n of weekNews) {
    if (crimeBeat.length >= 5) break;
    if (
      n.headline === 'GUILTY VERDICT RETURNED' ||
      n.headline === 'CONVICTION OVERTURNED' ||
      n.headline === 'PROSECUTION CASE COLLAPSES' ||
      n.headline.includes('WAVERING IN')
    ) {
      crimeBeat.push({
        category: 'court',
        headline: n.headline
          .toLowerCase()
          .replace(/\b\w/g, (ch) => ch.toUpperCase()),
        body: n.body,
      });
    }
  }

  if (!crimeBeat.length) {
    crimeBeat.push({
      category: 'civic',
      headline: 'Nightly Beat Patrols Walk Commercial Wards',
      body: 'Precinct sergeants reported routine speakeasy watches and storefront rounds with no major shootouts logged.',
    });
  }

  const obituaries = weekDead.slice(0, 8).map((p) => {
    const affiliation =
      p.gangId != null && w.gangs[p.gangId] ? `, linked to ${w.gangs[p.gangId]!.name}` : '';
    return `${p.name} (${p.role}${affiliation})`;
  });

  return {
    week: editionWeek,
    editionNumber: Math.max(1, editionWeek),
    dateLabel: chronicleDateLabel(editionWeek),
    bannerHeadline,
    leadDeck,
    leadBody,
    leadPhotoSection,
    crimeBeat,
    obituaries,
    publicEnemy: computePublicEnemy(w, completedWeek),
    marketDesk: {
      prohibitionNote,
      turfNotes,
    },
  };
}

export function publishWeeklyChronicleEdition(
  w: WorldState,
  completedWeek: number,
  editionWeek: number,
): WeeklyEdition {
  const edition = buildWeeklyChronicleEdition(w, completedWeek, editionWeek, true);
  const list = (w.weeklyEditions ??= []).filter((e) => e.week !== editionWeek);
  list.push(edition);
  if (list.length > 8) list.splice(0, list.length - 8);
  w.weeklyEditions = list;
  return edition;
}

export function getChronicleEditions(w: WorldState): WeeklyEdition[] {
  if (w.weeklyEditions?.length) return w.weeklyEditions;
  return [buildWeeklyChronicleEdition(w, Math.max(1, w.week), Math.max(1, w.week), false)];
}
