# AGENTS.md — RTS Architecture Rules

## Single Game Identity

- This project is a **pure real-time strategy (RTS) crime syndicate game** running exclusively on a continuous **7-day × 24-hour live clock** (`continuousTime: true`, `FULL_DAY_MINUTES = 1440`, `FULL_WEEK_MINUTES = 10080`, `RTS_MINUTES_PER_SECOND = 1`).
- Every entry point and default option — `defaultGameOptions()`, `newCampaignOptions()`, `applyScenario()`, `applyTutorial()`, `startAttract()`, `createWorld()`, and loaded saves — runs with `continuousTime: true`.
- **Direct Street Launch ("Hit the Streets"):** `useGame.getState().startGame(...)` and `loadFromSlot(...)` (`src/app/store.ts`) drop immediately into live `'week'` street play (`phase = 'week'`, `organizerOpen = false`, `planningView = 'city'`) centered on the player's HQ. Never pause new games or loaded saves on a pre-game Book/planning screen.
- Legacy 5-day turn-based clock/law/FBI/week-reset branches have been **removed**. **Never** reintroduce `!w.options.continuousTime` simulation branches, Friday 17:00 order cancellations, or automatic returns to `phase = 'planning'` at weekly settlement.

## Active Systems Map

- **Police & Courts:**
  - Active live systems live in `src/sim/policeCases.ts`, `src/sim/caseEvidence.ts`, and `src/sim/rtsCourts.ts`, driven by `tickLaw()` and `weeklyLaw()` in `src/sim/systems/law.ts`.
  - Classic weekly arrest/trial loops (`investigateCrimes`, `openCases`, `progressCases`) have been removed; never reintroduce turn-based arrest or court loops.
- **FBI:**
  - Active live Bureau investigations, surveillance, warrants, and searches live in `src/sim/fbiRts.ts`, called via `dispatchFbi`, `tickFbi`, and `weeklyFbi` in `src/sim/systems/fbi.ts`.
  - Classic `fbiAssignment` search/raid state machines and desk-warrant passes have been removed; never reintroduce them.
- **Rival AI & Autopilot:**
  - `planIdleCrews(w, gang, autopilot)` in `src/sim/ai.ts` is the sole crew-order dispatcher (`autopilot = true` includes the demo gang in Attract Mode).
  - `planGang(w, rng, gang, autopilot)` in `src/sim/ai.ts` handles periodic gang-level administration only (cashflow, building repairs, hiring/promotions, diplomacy, specialists, prisoners, equipment, and property purchases/setups) — keep this administrative pass intact without batch crew-order queues.
- **Specialist Audits:**
  - Accountant inspections are live multi-stop street tours in `src/sim/specialistJobs.ts` (`queueAuditTour`, `completeAudit`, `w.auditRecords`, `w.auditTakings`).
  - **Never** reintroduce whole-week accountant locks (`w.auditTargets` / `settleAudits`).
- **Rendering & Interface:**
  - Unified painted 3D visual style (`illustrated3d` in `src/render/visualStyle.ts`); dead 2D billboard world renderers and vehicle sprite atlases have been removed — never reintroduce 2D billboard person/vehicle renderers.
  - L-shaped live RTS HUD (`src/ui/WeekHud.tsx`, `src/ui/HoodsCommandBar.tsx`), live Organizer Book (`src/ui/organizer/Organizer.tsx`), full-bleed 2D `CityPlan` (`src/ui/Blueprint.tsx`), and fullscreen `BusinessOverview` (`src/ui/BusinessOverview.tsx`).

## Modular Domain Boundaries

Keep the three public barrels/orchestrators concise and delegate domain logic to their submodules:

- **Simulation Command API (`src/sim/api.ts`, thin barrel `< 150` lines):**
  - Domain modules in `src/sim/api/`: `types.ts`, `ordersApi.ts`, `personnelApi.ts`, `resourcesApi.ts`, `buildingsApi.ts`, `specialistsApi.ts`, `prisonersDiplomacyApi.ts`, `streetOrdersApi.ts`.
- **Order Execution & Crew Lifecycle (`src/sim/execution.ts`, thin barrel `< 150` lines):**
  - Domain modules in `src/sim/execution/`: `sitePricing.ts`, `teamLifecycle.ts`, `orderPlanning.ts`, `orderTick.ts`.
- **3D City Renderer (`src/render/scene.ts`, `CityRenderer` orchestrator `< 2,000` lines):**
  - Subsystem modules in `src/render/scene/`: `sceneTypes.ts`, `sceneOverlays.ts`, `scenePicking.ts`, `sceneCamera.ts`, `sceneActors.ts`, `sceneVehicles.ts`, `sceneBuildings.ts`.
- **Packaged Audio:** Preserve all required MP3 tracks enforced by `scripts/verify-packaged-audio.mjs` (`music-menu.mp3`, `music-planning.mp3`, `music-week.mp3`, `bed-street.mp3`, `bed-street-sidewalk.mp3`, `bed-street-sidewalk-alt.mp3`).

## Save Compatibility Rule

- Legacy fields or classic snapshots (`continuousTime: false`, `auditTargets`, `fbiAssignment`, `fbiRaidWeek`, legacy court/police markers) must be normalized and migrated **once on load** inside `Sim.restoreValidated()` (`src/sim/sim.ts`), never maintained as parallel live gameplay loops.
- Whenever `WorldState` or its nested persisted types in `src/sim/types.ts` change, regenerate `src/sim/world-schema.json` with `node scripts/build-save-schema.mjs`.

## Verification Requirement

Every change must pass schema validation, typechecking, targeted simulation/architecture tests, and production build with zero errors:

1. `npm run schema:check`
2. `npx tsc --noEmit`
3. Targeted Vitest suites (or `npm test` when running full CI)
4. `npm run build`
