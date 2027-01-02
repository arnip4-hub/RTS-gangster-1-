import type { Heritage } from './heritage';
/**
 * Core data model. Everything here is plain, structured-clone-safe data so the
 * whole simulation state serialises directly into a save file.
 */

export type ID = number;

export const SKILLS = [
  'intelligence',
  'organization',
  'business',
  'firearms',
  'fists',
  'knives',
  'arson',
  'explosives',
  'intimidation',
  'driving',
  'stealth',
] as const;
export type Skill = (typeof SKILLS)[number];
export type Skills = Record<Skill, number>; // 0.5 .. 5.0 in half-star steps

export const SKILL_LABELS: Record<Skill, string> = {
  intelligence: 'Intelligence',
  organization: 'Organization',
  business: 'Business',
  firearms: 'Firearms',
  fists: 'Fists',
  knives: 'Knives',
  arson: 'Arson',
  explosives: 'Explosives',
  intimidation: 'Intimidation',
  driving: 'Driving',
  stealth: 'Stealth',
};

export type GangColorName = 'red' | 'green' | 'blue' | 'orange';

export type PersonRole =
  | 'boss'
  | 'lieutenant'
  | 'hood'
  | 'accountant'
  | 'lawyer'
  | 'citizen'
  | 'owner'
  | 'police'
  | 'firefighter'
  | 'policeChief'
  | 'fbi'
  | 'fbiHead'
  | 'judge'
  | 'da'
  | 'mayor'
  | 'reporter'
  | 'clergy'
  | 'snitch';

export type PersonStatus =
  | 'active'
  | 'arrested'
  | 'onTrial'
  | 'jailed'
  | 'kidnapped'
  | 'beaten'
  | 'dead';

export interface Vec2 {
  x: number;
  y: number;
}

/** A waypoint; `cross` marks the leg ending here as a street crossing, and is its length in metres. */
export interface PathPoint extends Vec2 {
  cross?: number;
}

export type CombatPosture = 'standing' | 'kneeling' | 'down';
export interface CloseCombatState {
  posture: CombatPosture;
  turnsLost: number;
  /** Close-combat stamina, 0..15 (goal 13 flags bits 10–13; 0x5614D0 starts it at 15). Absent = 15. */
  stamina?: number;
  /** Last blow taken: Cart attack type, reaction id and the minute it landed. */
  lastBlow?: { attack: number; reaction: number; hit: boolean; minute: number; week: number };
}

/** A remembered personal or family incident. Kept small so it stays cheap in
 * saves and can inform later witness decisions without giving witnesses new
 * knowledge they did not earn. */
export interface PersonalMemory {
  kind: 'kidnapped' | 'familyMissing' | 'familyKidnapped' | 'familyPressured' | 'familyKilled';
  atMinute: number;
  personId?: ID;
  gangId?: ID;
  intensity: number;
}

/** Lightweight career record for police, FBI and court officials. Optional so
 * older saves can acquire a record lazily without a migration rewrite. */
export interface PublicServiceRecord {
  experience: number;
  integrity: number;
  casesHandled: number;
  mistakes: number;
  bribesAccepted: number;
}

export interface Person {
  id: ID;
  name: string;
  female: boolean;
  portrait: number;
  /** A gang boss's painted portrait under portraits/nationality/ (heritage.ts); the pool portrait stands in. */
  face?: string;
  role: PersonRole;
  skills: Skills;
  /** Owning gang, or null for civilians / officials / unaffiliated hoods. */
  gangId: ID | null;
  teamId: ID | null;
  /** Building this person is the manager/owner/resident of, if any. */
  buildingId: ID | null;
  /** Stable home used by the continuous-time city schedule. Optional for old saves. */
  homeBuildingId?: ID;
  /** A public family tie; the resident is a spouse or adult sibling of an official or owner. */
  familyOfId?: ID;
  familyRelation?: 'spouse' | 'sibling';
  /** Last personal and family incidents this person knows about (RTS only). */
  personalMemories?: PersonalMemory[];
  /** Career record for public officials; created when their work first matters. */
  publicService?: PublicServiceRecord;
  /** Household funds available for a ransom; absent in old saves. */
  householdCash?: number;
  familyPressure?: Record<ID, {victimId: ID; untilMinute: number}>;
  /** Stable leisure preference and today's planned visit (RTS schedule). */
  leisureProfile?: 'social' | 'culture' | 'games' | 'vice' | 'quiet';
  leisureVisit?: { day: number; venueId: ID; startMinute: number; endMinute: number };
  /** A gang saw this official enter one of its vice venues; expires after a week. */
  leverage?: Record<ID, { venueId: ID; untilMinute: number }>;
  pay: number;
  payDemand: number;
  /** 0..100. Falls with unpaid wages, refused raises, deaths at HQ. */
  loyalty: number;
  /** Per-gang opinion, -100 (hates) .. +100 (loves). Officials & civilians use this. */
  opinion: Record<ID, number>;
  /** The original's attitude bytes per gang (0..255), written only once they
   * change; unset entries hold the Constants.xtx creation roll (attitudes.ts). */
  hostility?: Record<ID, number>;
  fear?: Record<ID, number>;
  /** Last time this person was identified as reporting this gang to the police. */
  squealedOn?: Record<ID, number>;
  status: PersonStatus;
  /** The part of the coming minute already shown when a command was given (movement.ts). */
  commandFraction?: number;
  /** FBI "Most Wanted" heat for this individual. */
  wanted: number;
  pos: Vec2;
  /** Live movement target while walking the city. */
  dest: Vec2 | null;
  path: PathPoint[];
  /** Standing at a kerb waiting for a gap in the traffic. */
  halted?: boolean;
  /** Player-toggled RTS run stance on foot. */
  runMode?: boolean;
  /** Temporary sprint flag for a non-streetOrder foot leg (e.g. returnToBase sprint), cleared on arrival or boarding. */
  sprintLeg?: boolean;
  inVehicle: boolean;
  /** Saved reservation/seat in an actual fleet vehicle; absent in legacy saves. */
  vehicleKey?: string;
  /** Set while carrying out an order in the working week. */
  orderId: ID | null;
  /** Weeks remaining before an arrested/jailed person returns. */
  jailWeeks: number;
  /** Virtual prison placement, shared only with inmates at the same facility. */
  prisonId?: 0 | 1;
  prisonSince?: number;
  prisonProtectedUntil?: number;
  prisonOperation?: { kind: 'contact' | 'attack'; dueAt: number; targetId?: ID };
  /** Weekly prison commissary / family stipend enabled to preserve Omertà under DA pressure. */
  commissaryEnabled?: boolean;
  /** Cumulative DA interrogation pressure [0, 100] accumulated while serving a sentence without support. */
  daPressure?: number;
  /** True once a wavering State's Witness warning has been issued during the current prison term. */
  waveringAlerted?: boolean;
  /** Week index when the gang's Lawyer counselled/visited this jailed member. */
  lawyerVisitedWeek?: number;
  /** Former gang ID after flipping State's Witness into protective custody. */
  statesWitnessForGangId?: ID;
  /** Bribe/retainer bookkeeping. */
  bribedBy: ID | null;
  employedBy: ID | null;
  weeklyRetainer: number;
  /** Original city: this week's retainer was cut to half (0x75DA90 flag); a
   * later full payment takes back the hostility the cut added. */
  retainerShort?: boolean;
  /** Original city: the gangs whose payroll he quit in the weekly pass
   * (0x75DA90). He keeps their payroll bit (+0x90), so he still counts as
   * their man and none of them can hire him again (payrollMark.ts). */
  quitPayrollOf?: ID[];
  /** Uncovered tax this accountant can disclose, retained after leaving a gang. */
  taxRecords?: Record<ID, number>;
  /** Original city: the accountant's last sixteen weeks of levy kept back
   * (+0xB0 ring, written by 0x4BF180); 0x4BF160 counts the weeks above 0. */
  taxEvasionWeeks?: number[];
  /** Original city: wanted by the FBI (+0x84 bit 0x40, 0x4F5AE0): an
   * accountant by its check, any member by the member pass. */
  fbiWarrant?: boolean;
  /** Continuous RTS: a detention is tied to one actual police file. */
  custody?: PoliceCustody;
  /** Saved physical interview, observation or warrant-serving assignment. */
  policeTask?: PoliceTask;
  /** Original city: this man's own FBI suspicion (+0x7C, 16-bit), raised by
   * the heavy crimes he and his team file (0x4DB700), a tenth off each week
   * (0x460300); a boss's is `Gang.fbiTotal` instead. */
  crimeSuspicion?: number;
  /** Original city: an FBI agent's own zeal (+0x70, 128..255, 0x4FBDC0),
   * which decides whether his investigation is solved (0x580360). */
  fbiAgentZeal?: number;
  /** Saved Bureau journey and on-site work; an unavailable agent cannot complete it. */
  fbiAssignment?: FbiAssignment;
  /** Snitch: which gangs' rosters they currently know about. */
  snitchKnows: ID[];
  hp: number;
  /** Close combat in progress (Cart.txt exchange): posture, turns still to
   * lose, and the last blow for presentation. Optional for older saves. */
  closeCombat?: CloseCombatState;
  /** The week they died, for the newspaper's death notices. */
  diedWeek: number;
  /** Absolute RTS minute of death for the next morning's obituary. */
  diedAt?: number;
  /** Street death scene. A responding officer covers the body; the coroner's
   *  vehicle follows a saved road route before taking it away. */
  bodyRecovery?: {
    coveredAt?: number;
    hearseStartAt?: number;
    hearseArriveAt?: number;
    collectedAt?: number;
    hearseRoute?: Vec2[];
  } | null;
  /** Saved doorway escape and corpse pose; the clock also drives its animation. */
  burningEscape?: BurningEscape;
  emergencyResponse?: EmergencyResponse;
  shockReaction?: {week:number;startMinute:number;untilMinute:number;victimId:ID;from:Vec2;to:Vec2;resume:Vec2|null};
  /** Set for kidnapped prisoners: how much they will still divulge. */
  interrogationValue: number;
  capturedBy: ID | null;
  captivity?: {
    /** The victim remains with the moving crew until delivered to this office. */
    stage: 'transport' | 'held';
    crimeId?: ID;
    officeId: ID;
    startedAt: number;
    /** Only a discovered address permits a police or rival rescue. */
    reported: boolean;
    discovered: boolean;
    searchProgress: number;
    rivalDiscovered?: boolean;
    rivalSearchProgress?: number;
    lastDemandAt?: number;
    demandCount?: number;
    pressured?: boolean;
    rescuerId?: ID;
    nextRescueAt?: number;
    policeDispatched?: boolean;
    nextPoliceAt?: number;
    nextEscapeAt: number;
    /** Set only when the victim's gang witnessed the abduction or received a ransom demand. */
    knownCaptorGangId?: ID;
    /** Whether a besieged-safe-house rescue raid alert has already fired for the current raid order. */
    rescueAlertOrderId?: ID;
  };
  /** Live order given directly on the street during the working week. */
  streetOrder: {
    type: 'kill' | 'assault' | 'tail' | 'goTo' | 'guard' | 'patrol' | 'enterBuilding' | 'hideOut' | 'boardVehicle' | 'pickUp';
    targetPersonId: ID | null;
    /** Go-to destination, or the last target position used to route a pursuit. */
    pos: Vec2 | null;
    /** Owned premises to enter and remain inside until another direct order. */
    buildingId?: ID | null;
    /** Target fleet vehicle key (`team:` / `cache:`) for `boardVehicle` or `pickUp`. */
    targetVehicleKey?: string | null;
    /** First damaging hit already caused the Bureau response; survives save/load. */
    bureauResponseApplied?: boolean;
    /** Crime file for the first injury in this attack. */
    bureauInjuryCrimeId?: ID;
    /** First position in a two-point live street patrol. */
    patrolOrigin?: Vec2;
    /** Whether the patrol is returning to its starting point. */
    patrolReturning?: boolean;
    /** Sprint on foot for this direct street order. */
    running?: boolean;
    /** Optional week-relative minute when an automated street order expires. */
    untilMinute?: number;
    /** Hit tactics for `kill` / `assault`: storm the building or stake out, tail and strike clear of police. */
    hitApproach?: 'breach' | 'stakeoutTail';
    /** Minutes left inside the target's building during a breach. */
    indoorBreachLeft?: number;
    /** Following the target at a distance, weapons concealed, until the street is clear of police. */
    shadowing?: boolean;
    /** Live status line shown on the actor (`Tailing X - waiting until clear of police`). */
    hitStatus?: string;
  } | null;
  /** Concealed indoors ("going to the mattresses") inside `buildingId` against street patrols and unscouted hit squads. */
  layingLow?: boolean;
  /** Boss ID this bodyguard is actively escorting step-by-step on the street or into a hideout. */
  escortOfId?: ID;
  /** Explicit per-hood weapon preference (`null`/`undefined` = `'auto'`). */
  preferredWeapon?: WeaponId | 'unarmed' | null;
  /** Owned building ID this dedicated guard-roster hood (`gang.guardPoolIds`) is stationed at. */
  assignedGuardBuildingId?: ID | null;
  /** Absolute minute until which he counts as under fire (shot at, hit or not). */
  underFireUntil?: number;
  /** Absolute minute at which a beaten man gets back on his feet. */
  beatenUntil?: number;
  /** The planned order a street order took him off; he goes back to it. */
  resumeOrderId?: ID;
  /** Original city: walking to a street tram that stands for him, or riding
   * it (tramRiding.ts: 0x5DCDF0, 0x6220E0, goal 10 of 0x5D2740). */
  tram?: TramRide;
  /** Planned long-distance trip on the city's scheduled tram service. */
  tramTrip?: TramTrip;
}

export interface TramTrip {
  line: number;
  boardLoop: number;
  dropLoop: number;
  outbound: boolean;
  boardPos: Vec2;
  alightPos: Vec2;
  finalDest: Vec2;
  phase: 'approaching' | 'waiting' | 'riding';
  since: number;
  waitSince?: number;
  tram?: number;
  lastLoop?: number;
  remaining?: number;
}

/** A walker's tram ride (tramRiding.ts). */
export interface TramRide {
  /** The tram, by its place in `tramsAt`. */
  tram: number;
  /** Walking to it while it stands, or aboard (0x5D2740 goal 10: getting in, travelling). */
  phase: 'boarding' | 'riding';
  /** Where he gets off, in metres along the line (0x622410 keeps the cell). */
  drop: number;
  /** The line of his footway across the tram line (y of an east-west line,
   * x of a north-south one): he crosses back to it when set down. */
  kerb: number;
  /** Where he was walking: he walks on there once set down. */
  dest: Vec2;
  /** Campaign minute he set off for the tram. */
  since: number;
}

export interface BurningEscape {
  week:number; buildingId:ID; startMinute:number; fatal:boolean;
  /** Clock rate when the escape began; older saves use the classic rate. */
  minutesPerSecond?: number;
  door:Vec2; pavement:Vec2; end:Vec2;
  gangId:ID|null; perpetratorId:ID|null;
}

export interface FbiAssignment {
  buildingId: ID;
  /** 'arrest': original city, the squad sent to a boss's office (0x4F6ED0). */
  kind: 'search' | 'raid' | 'arrest';
  assignedWeek: number;
  phase: 'travelling' | 'working';
  searchPoint: number;
  workLeft: number;
}
export interface EmergencyResponse {
  week:number; buildingId:ID|null; startMinute:number; untilMinute:number;
  kind:'police'|'fire'|'reporter'; stage:'approaching'|'working'|'returning';
  target:Vec2; lookAt:Vec2; home:Vec2; arrivedMinute?:number;
  /** A live witness call or municipal rig uses the normal road/traffic movement model. */
  vehicle?: boolean;
  /** Municipal responder vehicle kind (e.g. 'fireEngine'). */
  vehicleKind?: MunicipalVehicleId;
  /** Persistent police fleet vehicle assigned to this response. */
  squadCarKey?: string;
  /** Lead driver ID when a crew shares one responder rig; co-riders travel with the lead driver. */
  leadResponderId?: ID;
  /** Curbside road spot where the responder rig parks outside the incident site. */
  curbSpot?: Vec2;
  /** Road spot outside the station bay for outbound launch and return entry. */
  stationRoad?: Vec2;
  /** Facing angle (`atan2(dx, dy)`) of the parked rig along the street frontage. */
  parkedFacing?: number;
  /** The officer's or firefighter's home/station to re-enter after the call. */
  homeBuildingId?: ID;
  crimeId?: ID;
  rescueCaptiveId?: ID;
}

export type BuildingClass =
  | 'commercial'
  | 'industrial'
  | 'tenement'
  | 'municipal'
  | 'charity'
  | 'illegal'
  | 'empty'
  /** Plain houses in the original city's row-house strips; not a business. */
  | 'residential';

export type GoodsKind = 'liquor' | 'stolen' | 'counterfeit';
export type FreightKind = GoodsKind | 'meat' | 'ice';
export type FreightPolicy = 'fast' | 'cheap' | 'quiet';

export interface BuildingType {
  id: string;
  name: string;
  cls: BuildingClass;
  /** Purchase cost basis, scaled by land value. */
  cost: number;
  /** Base weekly profit before market, economy and manager modifiers. */
  profit: number;
  /** Weight for procedural placement, per district. */
  weight: Partial<Record<DistrictKind, number>>;
  /** Which goods this site can hold. */
  stores?: GoodsKind[];
  /** Illegal businesses only: legal types that make a convincing front. */
  fronts?: string[];
  /** Illegal businesses only: what it produces each week. */
  produces?: { kind: GoodsKind; amount: number };
  /** Legal sites that hoods can be recruited from. */
  recruit?: 'hood' | 'accountant' | 'lawyer';
  /** Municipal special role. */
  special?:
    | 'cityHall'
    | 'courthouse'
    | 'policeHQ'
    | 'policeStation'
    | 'hospital'
    | 'newspaper'
    | 'church'
    | 'orphanage'
    | 'docks'
    | 'railroad'
    | 'bank'
    | 'union'
    | 'radio';
  /** Height hint for the renderer, in storeys. */
  storeys: number;
}

export type DistrictKind = 'downtown' | 'commercial' | 'industrial' | 'residential' | 'civic';

export interface Lot {
  id: ID;
  blockId: ID;
  /** Index 4 is the centre lot (illegal businesses only). */
  index: number;
  center: Vec2;
  buildingId: ID;
  bounds?: { x: number; y: number; w: number; h: number };
  /** Authored module building envelope, in world X/Z metres. */
  footprint?: { w: number; h: number };
  facing?: 'north' | 'south' | 'east' | 'west';
}

export interface Block {
  id: ID;
  gx: number;
  gy: number;
  district: DistrictKind;
  center: Vec2;
  lotIds: ID[];
  landValue: number; // 0..100
  squalor: number; // 0..100
  crimeHeat: number; // decays weekly
  policePresence: number; // 0..10 weekly security estimate, not a live officer count
  /** Logical cells can join into one physical city block. Absorbed cells own no lots. */
  /** Original 40 × 32 city: the generator's content id and 0..255 land value. */
  original?: { content: number; landValue: number };
  layout?: {
    spanX: number; spanY: number;
    /** Plaza, avenue and water blocks exist only in the original 40 × 32 city. */
    use: 'urban' | 'park' | 'civic' | 'plaza' | 'avenue' | 'water';
    /** The original's elevated railway crosses this block. */
    rail?: boolean;
    mergedInto?: ID;
    landmark?: string;
    name?: string;
    /** Extra road clearance, saved per cell; absent in older cities. */
    streetInset?: number;
    /** Versioned, authored block kit. Absent in older generated cities. */
    module?: { id: string; turn: number };
  };
}

export interface Protection {
  gangId: ID;
  weekly: number;
  base: number;
  refusing: boolean;
  /** Weeks the owner has been unhappy; drives squealing. */
  grievance: number;
  /** The week this racket last paid (one collection a week). */
  collectedWeek?: number;
  /** The week the owner last refused a collection call (original cell flag 8, 0x4CD730). */
  refusedWeek?: number;
}

export interface Building {
  id: ID;
  lotId: ID;
  blockId: ID;
  typeId: string;
  cls: BuildingClass;
  /** Original 40 × 32 city: the economics record this business was seeded as. */
  originalKind?: number;
  ownerGangId: ID | null;
  /** Hood managing it for a gang, or the civilian owner. */
  managerId: ID | null;
  /** Purchase and fit-out cost, retained until the property is sold. */
  acquisitionCost?: number;
  /** The week the manager was recalled to base: that week's takings are lost. */
  managerRecalledWeek?: number;
  /** Daily production already booked, so a saved/restored day cannot repeat it. */
  goodsProduction?: { week: number; day: number; remainder: number };
  ownerPersonId: ID | null;
  /** Stable newspaper identity, independent of the current owner or week. */
  paperName?: string;
  state: 'trading' | 'ceased' | 'damaged' | 'destroyed' | 'empty';
  ceasedWeek?: number;
  resumeTradingWeek?: number;
  protection: Protection | null;
  /** Consecutive Sunday settlements this protection racket went uncollected. */
  uncollectedWeeks?: number;
  /** For an illegal business: the legal building fronting it. */
  frontId: ID | null;
  /** For a legal building: the illegal business it fronts. */
  hidesId: ID | null;
  stock: Record<GoodsKind, number>;
  /** Legal freight is tracked separately from contraband for old saves. */
  legalStock?: { meat: number; ice: number };
  legalProduction?: { week: number; day: number };
  /** Extra service trucks beyond the one included with a trading depot. */
  freightTrucks?: number;
  freightPolicy?: FreightPolicy;
  lastProfit: number;
  /** Business receipts already paid during the current RTS week. */
  interimIncome?: number;
  /** Completed leisure visits since the last weekly settlement. */
  leisureVisits?: number;
  repairCost: number;
  /** Saved fire damage: smoke lasts through this week, scorch persists until repaired. */
  fireWeek?: number;
  /** Paid fire repairs finish at the start of this week. */
  repairCompleteWeek?: number;
  /** How well hidden from the FBI: 0 (obvious) .. 1 (perfect front). */
  cover: number;
  /** FBI progress toward discovering this illegal site. */
  fbiSuspicion: number;
  discovered: boolean;
  fbiDiscoveredWeek?: number;
  fbiRaidWeek?: number;
  fbiClosedWeek?: number;
  fbiSearchedWeek?: number;
  /** Last week illicit goods were passed through this legal business. */
  launderingWeek?: number;
  /** Per-gang knowledge: 0 none, 1 type only, 2 extorted, 3 explored, 4 owned. */
  knowledge: Record<ID, number>;
  /** Gangs whose extortion the owner turned down; Intimidate can still bring him round. */
  extortRefusedBy?: ID[];
  /** Ownership named in a published report, without revealing protection or hidden premises. */
  reportedOwners?: Record<ID, ID>;
  guardIds: ID[];
  isHQ: boolean;
  /** Gross daily advances, before the manager's skim; interimIncome is the net amount paid. */
  interimGross?: number;
  /** Monotonic `campaignMinute(w)` until which Tommy-gun drive-by terror suppresses gross revenue (-42%). */
  driveBySuppressedUntil?: number;
  /** Trade union only: rival gang whose dock/rail contraband exports face a 35% pier tariff. */
  embargoGangId?: ID | null;
  /** Trade union only: monotonic `campaignMinute(w)` until which calling a Wildcat Strike is on cooldown. */
  unionCooldownUntil?: number;
  /** Industrial / fronted plant: monotonic `campaignMinute(w)` until which a 48h Wildcat Strike halts work. */
  strikeUntil?: number;
  /** Gang whose controlled union hall called the active Wildcat Strike on this premises. */
  strikeByGangId?: ID | null;
  /** Per-building weapon policy for dedicated roster guards (`default 'auto'`). */
  guardWeaponPolicy?: WeaponId | 'auto' | 'unarmed';
  /** Automatically dispatch a replacement guard from `gang.guardPoolIds` when a stationed guard falls or is arrested. */
  autoReplaceGuards?: boolean;
  /** Target number of dedicated roster guards (`0..4`) maintained when `autoReplaceGuards` is enabled. */
  desiredGuardCount?: number;
}

export type OrderGroup = 'business' | 'personnel' | 'minor' | 'violent';

export type OrderType =
  // Business
  | 'buyPremises'
  | 'setUpBusiness'
  | 'runBusiness'
  | 'collectProtection'
  | 'adjustProtection'
  | 'export'
  | 'donate'
  // Personnel
  | 'guardBusiness'
  | 'patrol'
  | 'explore'
  | 'recruit'
  | 'goTo'
  // Minor crimes
  | 'bribe'
  | 'intimidate'
  | 'pressureWitness'
  | 'extort'
  | 'raid'
  | 'kidnap'
  // Violent crimes
  | 'smashUp'
  | 'driveBy'
  | 'assault'
  | 'torch'
  | 'bomb'
  | 'kill'
  | 'hijack'
  | 'ambush';

export type SpecialistOrderType =
  | 'audit'
  | 'bribeOfficials'
  | 'employPolice'
  | 'goStraight'
  | 'runForOffice';

export interface SpecialistJob {
  id: ID;
  gangId: ID;
  actorId: ID;
  week: number;
  type: 'audit' | 'bribeOfficials' | 'employPolice' | 'investigateCrime' | 'bribeClerkJury' | 'employCourtClerk';
  /** A lawyer's courthouse inquiry into one reported crime. */
  crimeId?: ID;
  /** Active court case whose sealed jury roll the lawyer is buying from the courthouse clerk. */
  caseId?: ID;
  /** Cumulative investigation work recorded across weekly boundaries. */
  progressMinutes?: number;
  targetPersonId: ID | null;
  blockIds: ID[];
  state: 'queued' | 'travelling' | 'working' | 'done' | 'failed' | 'cancelled';
  quotedPrice: number;
  workLeft: number;
  visitedPersonIds: ID[];
  completed: number;
  patrolIndex: number;
  /** Last position used to route a moving-target visit. */
  targetPos: Vec2 | null;
  result: string;
  paused?: boolean;
  auditBuildingId?: ID;
  auditTourId?: ID;
}

export interface OrderOptions {
  repeat: boolean;
  isPublic: boolean;
  priority: boolean;
  manpower: number;
  wait: boolean;
  preferredHoodId: ID | null;
  /** adjustProtection: multiplier of base, 0 .. 2. */
  protectionLevel?: number;
  /** setUpBusiness: which type to establish, and the front to hide behind. */
  businessTypeId?: string;
  frontBuildingId?: ID;
  /** donate / bribe: money committed. */
  amount?: number;
  /** recruit: only the haunts of this kind of recruit. Absent (older saves,
   * the computer's gangs) takes whoever each place has. */
  recruitKind?: 'hood' | 'accountant' | 'lawyer';
  /** kill / assault / pressureWitness: how the crew reaches the target. */
  hitApproach?: 'breach' | 'stakeoutTail';
}

export type OrderState =
  | 'queued'
  | 'travelling'
  | 'waiting'
  | 'executing'
  | 'done'
  | 'failed'
  | 'cancelled';

export interface Order {
  id: ID;
  gangId: ID;
  teamId: ID;
  type: OrderType;
  /** Target buildings/blocks for area or site orders. */
  targetBuildingIds: ID[];
  targetBlockIds: ID[];
  targetPersonId: ID | null;
  targetPos: Vec2 | null;
  opts: OrderOptions;
  assignedIds: ID[];
  state: OrderState;
  /** Index into targetBuildingIds currently being worked. */
  cursor: number;
  /** Minutes left on the current target. */
  workLeft: number;
  /** Live line for a hit in its stakeout / tail phases. */
  hitStatus?: string;
  /** Minute a drive-by first held fire for police (it fires anyway after 45 minutes). */
  holdFireSince?: number;
  estimatedMinutes: number;
  results: string[];
  /** The report lines that are an owner's refusal, and the premises each came from. */
  refusals?: { line: number; buildingId: ID }[];
  failReason: string | null;
  /** Street orders are transient and re-entrant. */
  isStreetOrder: boolean;
  completedTargets: number;
  /** A rival's temporary defensive assignment ends after this absolute game minute. */
  aiGuardUntil?: number;
  /** Continue releases this week's initial Wait without changing the planning option. */
  waitReleased?: boolean;
  /** Resume the same phase and remaining work after a live pause. */
  waitResumeState?: 'travelling' | 'executing';
  /** Holding (state `waiting`) until proprietors open: the crew waits at base, never fails. */
  businessHold?: { untilMinute: number; label: string };
  /** Queued until the complete party or required vehicle is available; persisted to avoid repeat alerts. */
  dispatchWaitReason?: string;
  /** Last reported active party size, so casualties/interruption report once. */
  reportedCrewSize?: number;
  /** Actual time performing a standing order; absent in historical saves. */
  workedMinutes?: number;
  /** Rival currently engaged by the crew within its selected Ambush area. */
  ambushTargetId?: ID;
  /** Stock already removed from the warehouse, paid only after terminal delivery. */
  exportDelivery?: {
    warehouseId: ID;
    terminalId: ID;
    goods: Record<GoodsKind, number>;
    rate: number;
    /** Keys of the actual loaded trucks; absent only in older saves. */
    vehicleKeys?: string[];
  };
  /** A successful raid is delivering its goods before proceeding to the next site. */
  raidDelivery?: { warehouseId: ID };
  kidnapDelivery?: { officeId: ID; victimId: ID };
  /** Unloaded part of the stock accepted for this Export; later deposits wait for another order. */
  exportPending?: {warehouseId: ID; goods: Record<GoodsKind,number>};
  /** Hunting: the target's whereabouts are unknown, so the crew asks around at these places first. */
  hunting?: boolean;
  huntStopIds?: ID[];
  /** Minutes still to spend asking at the current stop of a hunt. */
  huntAsking?: number;
  /** Where an informant said the hunted man was seen; the crew is on its way there. */
  huntTip?: Vec2;
  /** Original city: the pool hall or gym the hunt is heading for, to ask there (0x4E2130). */
  huntHallId?: ID;
  /** Original city: what `huntTip` is, his position when told ('told'), the push on past it ('press') or his position within 15 cells ('near'). */
  huntLeg?: 'told' | 'press' | 'near';
  /** Original city: the pool halls and gyms this hunt has been sent to (0x60B950's visited set). */
  huntVisitedIds?: ID[];
  /** Counted done when it paid (a raid's haul, an export's first load), before its delivery leg. */
  targetPaid?: boolean;
  /** The last attempt that came to nothing (its reason, if the whole job did). */
  lastMiss?: string;
  /** Its crew walked away from a loaded truck (the load was lost with it). */
  cargoLeft?: boolean;
  /** Monotonic campaign minute deadline while a street drive-by car lurks waiting for an indoor target to step out. */
  driveByLurkUntil?: number;
  /** True once a hit squad checked a known rival HQ and found the target hiding elsewhere, forcing an honest street hunt. */
  checkedHqForTarget?: boolean;
  /** True after planting/throwing a bomb or torch while the crew sprints back to a parked getaway vehicle. */
  getawayToVehicle?: boolean;
  /** True when a lit bomb fuse or thrown firebomb at the target door will detonate upon reaching the getaway car. */
  fusePlanted?: boolean;
}

export interface Team {
  id: ID;
  gangId: ID;
  lieutenantId: ID;
  name: string;
  memberIds: ID[];
  weapons: Record<WeaponId, number>;
  vehicles: Record<VehicleId, number>;
  allocatedBlockIds: ID[];
  orderIds: ID[];
  timeUsed: number;
}

export type WeaponId = 'pistol' | 'shotgun' | 'rifle' | 'tommy' | 'twinPistols' | 'explosives';
export type VehicleId =
  | 'coupe'
  | 'panelVan'
  | 'touringSedan'
  | 'truck'
  | 'speedster'
  | 'armoredLimo';
export type MunicipalVehicleId = 'hearse' | 'fireEngine' | 'policeCruiser' | 'paddyWagon';
export type VehicleTypeId = VehicleId | MunicipalVehicleId;

/** Lazily materialized from the team's inventory; one entry is one car. */
export interface GoodsDelivery {
  sourceId: ID;
  gangId: ID;
  kind: FreightKind;
  /** Zero is the original service truck; additional slots are purchased. */
  slot?: number;
  /** Cases on a legitimate manifest accompanying this contraband load. */
  manifestCases?: number;
  manifestKind?: 'meat' | 'ice';
  amount: number;
  targetId: ID | null;
  returning: boolean;
  pos: Vec2;
  path: Vec2[];
  heading: number;
  halted: boolean;
  /** Minutes left parked at the shop while the driver carries the cases in. */
  unloadLeft?: number;
}

export interface FleetVehicle {
  kind: VehicleId;
  gangId: ID;
  teamId: ID | null;
  staffId: ID | null;
  slot: number;
  pos: Vec2;
  driverId: ID | null;
  occupantIds: ID[];
  orderId: ID | null;
  destination: Vec2 | null;
  boarding: boolean;
  returning: boolean;
  /** When it was left standing out on the streets (transport.ts fetches it after a while). */
  idleSince?: number;
  cargo?: {
    goods: Record<GoodsKind, number>;
    sourceId: ID;
    orderId: ID | null;
    purpose: 'export' | 'raid' | 'return';
    destinationId: ID | null;
  };
  /** Parked at a warehouse while the crew carry returned goods in, until this
   * absolute minute (week × current week duration + minute). */
  unloading?: { buildingId: ID; until: number };
  /** Absolute minute before which nobody gets back in (a man out for a throw). */
  boardAfter?: number;
}

export type DiplomacyLevel = 'alliance' | 'peace' | 'ceasefire' | 'aggression' | 'war';
export const DIPLOMACY_ORDER: DiplomacyLevel[] = [
  'alliance',
  'peace',
  'ceasefire',
  'aggression',
  'war',
];

export type AiDoctrine = 'syndicate' | 'enforcer' | 'bootlegger';

export type VendettaReason = 'killedLieutenant' | 'killedMember' | 'kidnappedMember' | 'brokenTruce';

export interface Vendetta {
  targetGangId: ID;
  targetPersonId?: ID;
  victimName?: string;
  reason: VendettaReason;
  createdAt: number;
  expiresAt: number;
}

export interface DiplomacyOffer {
  id: ID;
  fromGangId: ID;
  toGangId: ID;
  kind: 'ultimatum' | 'truceOffer' | 'ransomDemand' | 'sitDown';
  /** Tribute/ransom demanded from `toGangId`, or payout offered by `fromGangId` (`truceOffer`). */
  cashDemand: number;
  contestedBlockId?: ID;
  /** Kidnapped gang member held for ransom (`kind === 'ransomDemand'`). */
  captivePersonId?: ID;
  /** Neutral public restaurant/cafe venue hosting a scheduled Sit-Down (`kind === 'sitDown'`). */
  venueBuildingId?: ID;
  /** Monotonic `campaignMinute(w)` when envoys meet at `venueBuildingId` (`kind === 'sitDown'`). */
  sitDownAt?: number;
  /** Representative envoy from `fromGangId` (`kind === 'sitDown'`). */
  fromEnvoyId?: ID;
  /** Representative envoy from `toGangId` (`kind === 'sitDown'`). */
  toEnvoyId?: ID;
  /** True once envoys have been physically dispatched toward the neutral venue. */
  envoysDispatched?: boolean;
  /** Gang IDs that have covertly armed this Sit-Down into a double-cross ambush. */
  ambushByGangIds?: ID[];
  createdAt: number;
  expiresAt: number;
  status: 'pending' | 'scheduled' | 'accepted' | 'refused' | 'expired';
}

export type GangVentureStage = 'acquireFront' | 'acquireCentreLot' | 'setupIllicit' | 'acquireDepot';

export interface GangVenture {
  targetTypeId: string;
  stage: GangVentureStage;
  blockId?: ID;
  frontBuildingId?: ID;
  centreBuildingId?: ID;
  targetCash: number;
  startedAt: number;
}

export interface RivalMemoryEntry {
  /** Bilateral trustworthiness [-100, 100]: drops on betrayals, rises on honoured truces/ransoms. */
  trust: number;
  /** Perceived willingness of that rival to appease ultimatums [0, 100]. */
  submissiveness: number;
  /** Perceived retaliatory pain of provoking that rival [0, 100]. */
  deterrence: number;
  /** Monotonic campaign minute until which an unpaid/refused ultimatum amplifies retaliatory deterrence. */
  refusedUltimatumUntil?: number;
  /** Monotonic campaign minute when ransom was last paid to this rival (used to detect post-ransom betrayal). */
  lastRansomPaidAt?: number;
  /** Count of direct diplomatic or attributed hostile interactions with that rival [0, 1000]. */
  interactions?: number;
  /** Count of illicit freight deliveries or hijack encounters observed involving that rival [0, 1000]. */
  observedDeliveries?: number;
  /** True once this gang purchased a Snitch dossier covering that rival. */
  snitchIntelUnlocked?: boolean;
}

export interface GangTacticalMo {
  trucksHijacked: number;
  premisesAttacked: number;
  kidnappings: number;
  lastHijackerGangId?: ID;
  /** Monotonic campaign minute until which Boss/FBI trauma shifts the gang into defensive consolidation. */
  traumaUntil?: number;
}

export interface Gang {
  id: ID;
  /** Strategic AI doctrine shaping legal, courtroom, audit, and street tactics. */
  doctrine?: AiDoctrine;
  /** Newspaper milestones already printed for this gang (pressStories.ts). */
  pressMilestones?: string[];
  /** Original city, AI only: the 7-byte personality profile (aiStance.ts). */
  aiProfile?: number[];
  /** Original city, AI only: hostility toward each rival (0..255) and last week's value. */
  aiHostility?: Record<ID, number>;
  aiHostilitySnapshot?: Record<ID, number>;
  name: string;
  color: GangColorName;
  bossId: ID;
  /** Street-facing commercial restaurant headquarters building ID (null only if destroyed and not yet relocated). */
  hqBuildingId?: ID | null;
  isPlayer: boolean;
  personality: 'passive' | 'normal' | 'aggressive';
  /** Current plan for continuous play; a goal lasts several game hours. */
  aiGoal?: {
    kind: 'income' | 'expand' | 'defend' | 'retaliate' | 'layLow';
    chosenAt: number;
    until: number;
    targetBuildingId?: ID;
    targetGangId?: ID;
    acted?: boolean;
  };
  /** Last attack on our property the planner has considered. */
  aiLastThreatId?: ID;
  /** Campaign minute of the last immediate emergency crew reaction (`notifyAiIncident`). */
  aiLastReactionAt?: number;
  /** Campaign day index of the last daily administrative pass (`planGang`). */
  aiLastAdminDay?: number;
  /** Campaign minute of the last nocturnal hostile strike dispatched by `planIdleCrews`. */
  aiLastNightAttackAt?: number;
  /** Campaign minute of the last courthouse crime-file inquiry queued by the AI lawyer. */
  aiLastInquiryAt?: number;
  /** Monotonic `campaignMinute(w)` earliest time before this AI gang may schedule another kidnap order. */
  aiNextKidnapAt?: number;
  /** Active multi-step empire-building venture managed by VenturePlanner + SyndicateCFO. */
  activeVenture?: GangVenture;
  /** Ratcheting venture capital escrow locked toward the active venture's next step (`>= 0`). */
  ventureEscrow?: number;
  /** Cumulative non-capital discretionary purchases spent during the current week (`>= 0`, reset Sundays). */
  weeklyDiscretionarySpent?: number;
  /** Consecutive Sunday settlements with 0 active crews, <= 0 business profit, and no liquidatable non-HQ assets. */
  insolventWeeks?: number;
  cash: number;
  teamIds: ID[];
  poolIds: ID[];
  /** Dedicated premise-defense guard roster (separate from `poolIds` and `Team` slots). */
  guardPoolIds?: ID[];
  accountantId: ID | null;
  lawyerId: ID | null;
  weapons: Record<WeaponId, number>;
  vehicles: Record<VehicleId, number>;
  /** A car each for the accountant and the lawyer, out of the cache. */
  staffVehicles?: { accountant: VehicleId | null; lawyer: VehicleId | null };
  /** Stance we are offering to each rival. */
  offered: Record<ID, DiplomacyLevel>;
  /** Stance we believe they hold — updates one week late. */
  known: Record<ID, DiplomacyLevel>;
  /** Monotonic `campaignMinute(w)` expiration of active non-aggression truces per rival gang. */
  truceUntil?: Record<ID, number>;
  /** Monotonic `campaignMinute(w)` cooldown before issuing another turf ultimatum to a rival gang. */
  ultimatumCooldownUntil?: Record<ID, number>;
  /** Active attributed blood grudges against rival gangs / known perpetrators. */
  vendettas?: Vendetta[];
  /** Rolling 7-day counter of attributed rank-and-file member deaths caused by each rival gang. */
  attributedKillWindow?: Record<ID, { count: number; since: number }>;
  /** Event-driven long-term diplomatic & tactical memory per rival gang. */
  rivalMemory?: Record<ID, RivalMemoryEntry>;
  /** Public underworld notoriety for breaking truces or betraying paid ransoms [0, 100]. */
  underworldInfamy?: number;
  /** Permanent campaign mark set if this gang betrays a neutral-ground Sit-Down summit. */
  sitDownBetrayer?: boolean;
  /** Recent hostile modus-operandi counters & defensive trauma timer (decayed weekly). */
  tacticalMo?: GangTacticalMo;
  evadingTax: boolean;
  taxEvaded: number[]; // last 8 weeks
  uncoveredTax: number;
  /** Original city: the accountant's laundering pool (gang+0x830); optional for older saves. */
  launderPool?: number;
  /** Outstanding tax already disclosed to the authorities; prevents duplicate evidence. */
  exposedTax?: number;
  riskyMoney: number;
  suspicion: number; // 0..100 FBI interest
  /** Original city: the boss's FBI suspicion word (+0x7C, 0..255); `suspicion`
   * shows it as a percentage. Optional for older saves. */
  fbiTotal?: number;
  /** Original city: the week the FBI raids the boss's office, once a case is open. */
  fbiRaidWeek?: number;
  /** Original city: the last weekly rise of `fbiTotal` (0..255, FBI+0x190 + gang×4),
   * which the FBI weighs when it decides to look into a racket. */
  fbiWeekRise?: number;
  evidence: number; // 0..100 courtroom case against the boss
  goingStraight: boolean;
  runningForOffice: boolean;
  /** Legacy arbitrary budget retained in saves only; never used for billing or votes. */
  campaignSpend: number;
  popularity: number; // -100..100 with the electorate
  /** Standing earned by charity and quiet streets; decays, and adds to popularity. */
  goodwill: number;
  eliminated: boolean;
  snitchUsedWeek: number;
  employedPoliceIds: ID[];
  /** True while the courthouse clerk is on weekly retainer ($175/wk) leaking sealed jury rolls on indictment. */
  courtClerkPayroll?: boolean;
  /** People who have agreed to join and are awaiting a hiring decision. */
  recruitIds: ID[];
  /** Kidnapped rivals held at the office. */
  prisonerIds: ID[];
  /** Rival gang members this gang has identified. */
  knownPeople: ID[];
  /** Limited information carried out of prison by this gang's own inmates. */
  prisonIntel?: Record<ID, { prisonId: 0 | 1; learnedAt: number; sourceId: ID }>;
  /** Player-curated dossiers; no AI knowledge or automatic orders. */
  watchPersonIds?: ID[];
  hitPersonIds?: ID[];
  history: GangWeekStat[];
  /** Campaign highs used by the final score; independent of rolling graph history. */
  scorePeaks?: ScoreMeasures;
  lastWeekIncome: { legal: number; illegal: number; protection: number; other: number };
  lastWeekCosts: { wages: number; purchases: number; upkeep: number };
  /** Weekly accounts; optional for older saves. */
  finances?: FinanceReport;
  lastFinanceReport?: FinanceReport;
}

export interface FinanceReport {
  week: number;
  openingCash: number;
  closingCash: number;
  income: { legal: number; illegal: number; protection: number; other: number };
  costs: { wages: number; purchases: number; upkeep: number; tax: number };
  /** Older saves cannot reconstruct transactions made before this ledger existed. */
  partial: boolean;
  /** Operating profit plus realized asset gains/losses, before tax. Older saves omit it. */
  taxableProfit?: number;
  /** This week's illicit receipts before accountant cover, never carried into a new week. */
  riskyIncome?: number;
  /** Paid costs of ceased sites, already included in costs.upkeep. Older reports omit this breakdown. */
  closedSiteUpkeep?: number;
  /** Paid campaign bill, already included in costs.upkeep. Absent in older reports. */
  campaignCost?: number;
  /** Paid courthouse clerk retainer, already included in costs.upkeep. Absent in older reports. */
  courtClerkCost?: number;
}

export interface GangWeekStat {
  week: number;
  power: number;
  assets: number;
  /** Present on new entries: assets excludes cash. Legacy entries combined them
   * without retaining the split, so cannot supply a separate asset graph. */
  cash?: number;
  territory: number;
  manpower: number;
  loyalty: number;
  crimes: number;
  suspicion: number;
}

export interface ScoreMeasures {
  cash: number;
  territory: number;
  manpower: number;
}

/** What a witness actually observed, separate from the simulation's culprit. */
export interface WitnessStatement {
  witnessId: ID;
  observation: 'sound' | 'description' | 'face' | 'vehicle' | 'direct';
  confidence: number;
  reliability: number;
  observedAt: number;
  /** Scheduled report time; future reports are not yet police knowledge. */
  reportedAt?: number;
  interviewedAt?: number;
  suspectId?: ID;
  vehicleKey?: string;
  /** Plate noted by a witness; present only when enough of it was visible. */
  plate?: string;
  description?: string;
  withdrawn?: boolean;
}

export interface PoliceEvidence {
  kind: 'statement' | 'scene' | 'surveillance' | 'financial' | 'rescue' | 'direct' | 'informant' | 'plate' | 'interrogation';
  strength: number;
  collectedAt: number;
  /** Only populate when this evidence identifies this person. */
  personId?: ID;
  witnessId?: ID;
  buildingId?: ID;
  vehicleKey?: string;
  plate?: string;
  note: string;
}

export interface PoliceFile {
  agency: 'police' | 'fbi';
  stage: 'reported' | 'investigating' | 'cold' | 'identified' | 'wanted' | 'arrested' | 'charged' | 'closed';
  openedAt: number;
  pos: Vec2;
  statements: WitnessStatement[];
  evidence: PoliceEvidence[];
  identityConfidence: number;
  suspectId?: ID;
  nextReviewAt: number;
  lastLeadAt: number;
  lastKnownPos?: Vec2;
  lastKnownBuildingId?: ID;
  lastSeenAt?: number;
  warrantAt?: number;
  warrantExpiresAt?: number;
  /** One finite delay from a corrupt lead officer, retained across reviews. */
  obstructionUntil?: number;
  coldAt?: number;
  arrestAttemptAfter?: number;
  prosecutorId?: ID;
  prosecutorDecision?: 'pending' | 'investigate' | 'charge' | 'decline';
  chargingReviewedAt?: number;
  prosecutionReviewedAt?: number;
  reviewDueAt?: number;
  chargedAt?: number;
  /** The lawyer or a paid lead investigator has disclosed the file. */
  disclosureKnown?: boolean;
  siteObservationCount?: number;
  raidDueAt?: number;
  sceneExaminedAt?: number;
  /** A recorded early investigative error and its later independent review. */
  proceduralError?: { officerId: ID; at: number; dueAt: number; correctedAt?: number; correctedBy?: ID };
  /** One finite delay from a mayor or police chief leaning on the department. */
  politicalPressure?: { sourceId: ID; appliedAt: number; until: number };
  /** A detention interview is saved once and does not reveal hidden crime truth. */
  interrogation?: { interviewerId: ID; at: number; outcome: 'no-comment' | 'inconsistent' | 'new-lead'; reliability: number };
  /** Why the file is where it is: shown to the player, never a hidden culprit. */
  statusNote?: string;
}

export interface PoliceTask {
  crimeId: ID;
  kind: 'interview' | 'surveillance' | 'arrest';
  phase: 'travelling' | 'working' | 'searching' | 'returning' | 'securing' | 'delivering';
  target: Vec2;
  until: number;
  workLeft: number;
  suspectId?: ID;
  witnessId?: ID;
  observedAt?: number;
  /** Bounded local search around the last reported position. */
  searchPoint?: number;
  /** Kerbside road position where the officer's squad car stands while working on foot. */
  parkedCarPos?: Vec2;
  /** Facing angle of the parked squad car along its lane. */
  parkedCarFacing?: number;
  /** Persistent municipal squad car used for this task, when available. */
  squadCarKey?: string;
  /** The officer is walking to the saved car before beginning the next leg. */
  boardingCar?: boolean;
}

export interface PoliceSquadCar {
  key: string;
  homeStationId: ID;
  slot: number;
  stationSlotPos: Vec2;
  stationSlotFacing: number;
  pos: Vec2;
  state: 'parkedStation' | 'boardingStation' | 'patrolling' | 'responding' | 'parkedScene' | 'boardingScene' | 'returning';
  driverId: ID | null;
  partnerId: ID | null;
  crewIds: ID[];
  /** Absolute campaign minute when the current attempt to board began. */
  boardingSince?: number;
  /** Earliest campaign minute when routine patrol can retry after a timeout. */
  patrolRetryAt?: number;
  /** Station dispatches and police tasks keep their road destination across saves. */
  destination?: Vec2;
  crimeId?: ID;
  taskTarget?: Vec2;
}

export interface VipMotorcar {
  key: string;
  ownerId: ID;
  kind: 'coupe' | 'speedster' | 'touringSedan' | 'armoredLimo';
  paintHex: number;
  workBuildingId: ID;
  homeBuildingId: ID;
  workSlotPos: Vec2;
  workSlotFacing: number;
  homeSlotPos: Vec2;
  homeSlotFacing: number;
  pos: Vec2;
  facing: number;
  state: 'parkedWork' | 'parkedHome' | 'parkedVenue' | 'boarding' | 'driving';
  targetBuildingId?: ID | null;
  targetSlotPos?: Vec2 | null;
  targetSlotFacing?: number;
}

export interface PoliceCustody {
  crimeId: ID;
  officerId: ID;
  arrestedAt: number;
  reviewAt: number;
  releaseAt: number;
  /** The street arrest, escorted transfer, police vehicle, or station custody. */
  transport?: 'scene' | 'escorted' | 'vehicle' | 'station';
}

export interface CrimeRecord {
  id: ID;
  week: number;
  /** Absolute game minute when the report was filed; older saves omit it. */
  reportedAt?: number;
  /** A live police investigation gets one roll; weekly settlement must not repeat it. */
  investigatedAt?: number;
  /** The officer handling this report, including when no car was dispatched. */
  investigatorId?: ID;
  /** The accused gang has obtained the officer's identity from its lawyer. */
  investigatorKnown?: boolean;
  gangId: ID;
  perpetratorId: ID;
  kind: string;
  buildingId: ID | null;
  victimId: ID | null;
  witnesses: ID[];
  /** 0..1 chance the police can build a case. */
  arrestRisk: number;
  reported: boolean;
  police?: PoliceFile;
  /** A financial/site inquiry is not a second occurrence of a world crime. */
  leadOnly?: boolean;
  /** The charge laid at an arrest, not a fresh crime: weekly passes that
   * count the week's crimes (suspicion, the newspaper, opinion, history) skip it. */
  charge?: true;
  /** Shots absorbed into this gunfight file. Absent means a single incident. */
  shots?: number;
  /** Last shot absorbed into this gunfight, for the moving merge window. */
  lastShotAt?: number;
}

export interface CourtCase {
  id: ID;
  defendantId: ID;
  gangId: ID;
  crime: string;
  sourceCrimeId?: ID;
  /** Other homicide files naming the same suspect, charged with this case. */
  companionCrimeIds?: ID[];
  investigatorId?: ID;
  investigatorKnown?: boolean;
  judgeId: ID;
  daId: ID;
  witnessIds: ID[];
  jurorIds: ID[];
  /** Case-specific interference; a bribe only counts for the trial it reached. */
  bribedWitnessIds?: ID[];
  silencedWitnessIds?: ID[];
  bribedJurorIds?: ID[];
  /** Weeks until the verdict. */
  weeksToTrial: number;
  status: 'awaiting' | 'onTrial' | 'appealing' | 'dismissed' | 'acquitted' | 'convicted';
  /** True once the gang has bribed the DA for the lists. */
  knowsWitnesses: boolean;
  knowsJurors: boolean;
  /** True when the current jury roll was leaked via the courthouse clerk (one-off bribe or payroll mole). */
  leakedByClerk?: boolean;
  judgeBribed: boolean;
  strength: number; // prosecution strength 0..100
  /** Flipped former gang member testifying as State's Witness against the defendant. */
  statesWitnessId?: ID;
  /** Continuous RTS deadlines in absolute campaign minutes. */
  openedAt?: number;
  trialAt?: number;
  reviewAt?: number;
  appealFiledAt?: number;
  appealDueAt?: number;
  appealCount?: number;
  appealDecision?: 'pending' | 'overturned' | 'upheld';
}

export interface Election {
  active: boolean;
  weeksLeft: number;
  candidates: { id: ID; kind: 'mayor' | 'judge' | 'gang'; gangId: ID | null; votes: number }[];
  lastResultWeek: number;
  /** Optional for saves predating the recovered mayor-counter implementation. */
  mayorTerm?: { personId: ID; weeks: number };
  /** Set when an election begins mid-week (the mayor's death): the begin
   * routine's initial guard, cleared by the next weekly call without counting. */
  beganInWeek?: boolean;
  /** The last poll's final tally; 0x4BD310 keeps the result for one more
   * weekly call before resetting the record. */
  lastResult?: { week: number; winnerId: ID; candidates: { id: ID; kind: 'mayor' | 'judge' | 'gang'; gangId: ID | null; votes: number }[] };
}

export interface NewsItem {
  week: number;
  /** An RTS event awaits the next morning edition until editionAt is set. */
  eventAt?: number;
  editionAt?: number;
  /** An owned paper keeps its master's purchases out of other newspapers. */
  paperOwnerId?: ID;
  /** Structured provenance for reports generated by completed transactions. */
  kind?: 'purchase' | 'sale' | 'opening' | 'donation' | 'charityAppeal';
  buildingId?: ID;
  amount?: number;
  /** Editorial ranking: routine lead, major event, election result. */
  frontPagePriority?: 1 | 2 | 3;
  section:
    | 'front'
    | 'business'
    | 'law'
    | 'crime'
    | 'charity'
    | 'deaths'
    | 'politics'
    /** Period colour, after the original's era headlines (pressStories.ts). */
    | 'city';
  headline: string;
  body: string;
  gangId: ID | null;
}

export type MessageCategory = 'combat' | 'police' | 'failed' | 'waiting';

export type LiveAlertKind =
  | 'gunfight'
  | 'buildingAttack'
  | 'hijack'
  | 'lawRaid'
  | 'kidnap'
  | 'skimming'
  | 'diplomacy';

export interface SimMessage {
  /** Explicit firearm cue; other combat events must not sound like gunfire. */
  sound?: 'gunshot';
  id: ID;
  minute: number;
  category: MessageCategory;
  text: string;
  pos: Vec2 | null;
  personId: ID | null;
  /** Optional site associated with the report so View event opens its building dossier. */
  buildingId?: ID | null;
  /** Optional block associated with the report when no exact point/building is given. */
  blockId?: ID | null;
  /** High-priority live alert kind surfaced in the HUD alert strip and `[Space]` jump queue. */
  alertKind?: LiveAlertKind;
}

export const PORT_CALUMET = 'Port Calumet';
export const KINGSBOROUGH = 'Kingsborough' as const;
export type MetropolisLayout = 'river' | 'harbor' | 'kingsborough';

export const LAKEHAVEN = 'Lakehaven';

export function cityDisplayName(w?: Pick<WorldState, 'options'> | null): string {
  return w?.options?.cityName?.trim() || 'New Temperance';
}

export interface GameOptions {
  cityName?: string;
  metropolisLayout?: MetropolisLayout;
  seed: number;
  /** RTS calendar: seven full days and live settlement without a street reset. */
  continuousTime?: boolean;
  playerName: string;
  /** The original's third name field: the boss is known as First "Nick" Last. */
  playerNickname?: string;
  /** The original's nationality and face traits: the boss's portrait set and sitter (heritage.ts). */
  playerHeritage?: Heritage;
  /** Which of the heritage's sitters (twelve men, six women; heritage.ts). */
  playerSitter?: number;
  playerFemale: boolean;
  playerPortrait: number;
  playerColor: GangColorName;
  mode: 'normal' | 'power' | 'wealth' | 'territory';
  economy: 'weak' | 'normal' | 'strong';
  opponents: 'passive' | 'normal' | 'aggressive' | 'random';
  startMoney: number;
  startHoods: number;
  startBusinesses: number;
  /** Short-game targets. */
  powerWeeks: number;
  wealthTarget: number;
  territoryTarget: number;
  /** Blocks across. */
  citySize: number;
  /** Blocks down. Absent in square compact cities, including every save made
   * before the original 40 × 32 grid was restored. */
  cityHeight?: number;
  cityLayout?: 'classic' | 'varied' | 'kingsborough';
  /** A hand-crafted scenario, or one of the four lessons, if the game is one. */
  scenarioId?: string;
  tutorialId?: number;
  /** The underboss's guidance: lessons + events, events only, or silent. 'ask' = he asks at the start; unset = silent (tools, tests). */
  underbossGuidance?: 'ask' | 'full' | 'events' | 'off';
}

export interface UnderbossFamily {
  spouse: string;
  children: { name: string; female: boolean }[];
}

export interface UnderbossState {
  family?: UnderbossFamily;
  /** The dilemma awaiting the boss's answer, raised at an absolute campaign minute. */
  pending?: { id: string; raisedAt: number; rivalGangId?: ID };
  /** Answered dilemmas, newest last. */
  history?: { id: string; choice: number; at: number }[];
  /** Campaign minute before which no new dilemma is raised. */
  nextAt?: number;
}

export interface WorldState {
  schemaVersion?: number;
  sequences: { message: number; crime: number; court: number };
  tutorialProgress?: { lessonId: number; completed: number[] };
  options: GameOptions;
  /** The player's underboss: the boss's family and the decisions he brings (dilemmas.ts). */
  underboss?: UnderbossState;
  /** Player actions recorded during lessons; optional for older saves. */
  tutorialActions?: {
    weaponBought?: boolean;
    rivalExplorationOrdered?: boolean;
    lieutenantsViewed?: boolean;
    reportsViewed?: boolean;
  };
  rngState: number;
  week: number;
  minute: number; // 0 .. current week duration
  /** How many of the coming minute's ambient walking slices have already run
   * (sim.ts AMBIENT_SLICES), so a save part way through a minute steps nobody twice. */
  ambientSlicesDone?: number;
  /** People charged only part of the coming minute's walk for a command given part way through it (movement.ts). */
  commandFractionIds?: ID[];
  /** Resumable weekly settlement, also retained by a mid-settlement save. */
  settlementStage?: number;
  phase: 'planning' | 'week' | 'gameOver';
  /** First completed event to reach a short-game target; persists even if the
   * holding is subsequently lost. Old saves can only resolve current holdings. */
  targetRace?: {
    mode: 'wealth' | 'territory'; gangId: ID; value: number; target: number;
    week: number; minute: number;
    basis: 'event' | 'initial' | 'legacy' | 'boundary';
    tiedGangIds: ID[];
  };
  outcome: null | {
    won: boolean;
    reason: string;
    score: number;
  };
  blocks: Block[];
  cityLayout?: {
    version: 1;
    tramLines: { name: string; color: string; points: Vec2[]; stops: { name: string; pos: Vec2 }[] }[];
    /** The original generator's terrain, in block coordinates. */
    original?: {
      layout: 1 | 2 | 3;
      metropolisLayout?: MetropolisLayout;
      railColumn: number | null; station: { x: number; y: number } | null;
      avenues: { cols: number[]; rows: number[] };
      docks: { x: number; y: number } | null;
      notes: string[];
    };
  };
  lots: Record<ID, Lot>;
  buildings: Record<ID, Building>;
  people: Record<ID, Person>;
  gangs: Record<ID, Gang>;
  teams: Record<ID, Team>;
  orders: Record<ID, Order>;
  /** Snapshots of the previous week's orders, for the Last Week's Results report. */
  lastWeekOrders: Order[];
  crimes: CrimeRecord[];
  cases: Record<ID, CourtCase>;
  election: Election;
  /** Set for one week when a gang leader wins the mayoralty. */
  electionWinnerGangId: ID | null;
  news: NewsItem[];
  /** Absolute minute of the latest RTS morning edition. */
  lastNewspaperMinute?: number;
  messages: SimMessage[];
  /** How far behind their timetable the cars have fallen, stopping for crossings. */
  traffic?: import('./traffic').TrafficState;
  /** Original city: how far behind their timetable the street trams have
   * fallen, standing for boarders (trams.ts); absent until one first stands. */
  trams?: import('./trams').TramState;
  /** Denormalised lookups rebuilt on load. */
  mayorId: ID;
  policeChiefId: ID;
  fbiHeadId: ID;
  /** Original city: the FBI's zeal (FBI+4), 128 + rand%80, rolled once a game. */
  fbiZeal?: number;
  /** Original city: the payroll crackdown falls due at the next FBI turn (FBI+0x16C). */
  fbiCrackdownDue?: boolean;
  judgeIds: ID[];
  daIds: ID[];
  snitchIds: ID[];
  policeIds: ID[];
  fbiIds: ID[];
  gridW: number;
  gridH: number;
  nextId: ID;
  /** Whose books the accountant will inspect this week, per gang. */
  auditTargets: Record<ID, ID>;
  /** Saved specialist visits, retained for the current/previous week's reports. */
  specialistJobs?: Record<ID, SpecialistJob>;
  vehicleFleet?: Record<string, FleetVehicle>;
  /** Persistent municipal police cars, separate from gang-owned vehicles. */
  policeFleet?: Record<string, PoliceSquadCar>;
  /** Persistent personal motorcars for civic officials and elite bank/hotel proprietors. */
  vipFleet?: Record<string, VipMotorcar>;
  /** Automatic business haulage; employees, not the boss's allocated hood cars. */
  goodsDeliveries?: Record<ID, GoodsDelivery>;
  /** Actual gross and handed-over money for audits; never inferred from loyalty later. */
  personTakings?: Record<ID, { week: number; gross: number; declared: number }>;
  /** Results of the last audit, per gang. */
  auditResults: Record<ID, { personId: ID; brought: number; declared: number } | null>;
  /** Per-week accumulators the UI reads. */
  weekLog: string[];
  auditTakings?: Record<string, { week: number; gross: number; declared: number; targetPersonId: ID }>;
  prevAuditTakings?: Record<string, { week: number; gross: number; declared: number; targetPersonId: ID }>;
  auditRecords?: Record<string, AuditRecord>;
  /** Live 24-hour turf ultimatums and negotiated truce offers between gangs. */
  diplomacyOffers?: DiplomacyOffer[];
  /** Bounded archive (max 8) of weekly Sunday broadsheet editions of The City Chronicle. */
  weeklyEditions?: WeeklyEdition[];
  /** Previous Sunday's public storefront + protection counts per gang for Chronicle turf tracking. */
  turfSnapshot?: Record<ID, { storefronts: number; rackets: number }>;
}

export interface ChronicleWireItem {
  category: 'crime' | 'court' | 'civic';
  headline: string;
  body: string;
}

export interface WeeklyEdition {
  week: number;
  editionNumber: number;
  dateLabel: string;
  bannerHeadline: string;
  leadDeck: string;
  leadBody: string;
  leadPhotoSection: NewsItem['section'];
  crimeBeat: ChronicleWireItem[];
  obituaries: string[];
  publicEnemy: {
    bossName: string;
    gangName: string;
    heatSummary: string;
  } | null;
  marketDesk: {
    prohibitionNote: string;
    turfNotes: string[];
  };
}

export interface AuditRecord {
  gangId: ID;
  week: number;
  minute: number;
  targetPersonId: ID;
  buildingId?: ID;
  scope: 'premise' | 'lieutenant';
  gross: number;
  declared: number;
  withheld: number;
  skimRate: number;
  estimated: boolean;
}
