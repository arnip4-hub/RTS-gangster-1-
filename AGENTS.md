# AGENTS.md — RTS Architecture Rules

## Single Game Identity

- This project is a **pure real-time strategy (RTS) crime syndicate game** running on a continuous **7-day × 24-hour live clock** (`continuousTime: true`, `FULL_DAY_MINUTES = 1440`, `FULL_WEEK_MINUTES = 10080`).
- Every playable entry point — **New Game** (`newCampaignOptions()`), **Scenarios** (`applyScenario()`), **Tutorials** (`applyTutorial()`), **Attract Mode** (`startAttract()`), and **loaded saves** — runs with `continuousTime: true`.
- **Never** introduce new turn-based / 5-day `planning`-phase gameplay mechanics or new `!w.options.continuousTime` feature branches.
- `defaultGameOptions()` (`src/app/newGame.ts`) remains a compact square-grid baseline fixture for deterministic simulation unit tests; do not repurpose it for playable entry points.

## Active Systems Map

- **Police & Courts:**
  - Active live systems live in `src/sim/policeCases.ts`, `src/sim/caseEvidence.ts`, and `src/sim/rtsCourts.ts`.
  - Do **not** add features to legacy weekly/turn-based `investigateCrimes`, `openCases`, or `progressCases` paths in `src/sim/systems/law.ts`.
- **FBI:**
  - Active live Bureau investigations, inquiries, warrants, and raids live in `src/sim/fbiRts.ts`.
  - Do **not** add features to legacy search/raid loops in `src/sim/systems/fbi.ts`.
- **Rival AI & Autopilot:**
  - `planIdleCrews()` in `src/sim/ai.ts` drives live continuous crew dispatch (`autopilot = true` includes the demo gang in Attract Mode).
  - `planGang(..., weeklyCrewOrders = false)` in `src/sim/ai.ts` handles periodic gang administration at weekly settlement boundaries (cashflow, building repairs, hiring/promotions, diplomacy, specialists, prisoners, equipment, and property purchases) — keep this administrative pass intact.
- **Specialist Audits:**
  - Accountant inspections are live multi-stop street tours in `src/sim/specialistJobs.ts` (`queueAuditTour`, `completeAudit`, `w.auditRecords`, `w.auditTakings`).
  - **Never** reintroduce whole-week accountant locks (`w.auditTargets` / `settleAudits`).
- **Rendering & Interface:**
  - Unified painted 3D visual style (`illustrated3d` in `src/render/visualStyle.ts`).
  - L-shaped live RTS HUD (`src/ui/WeekHud.tsx`, `src/ui/HoodsCommandBar.tsx`), live Organizer Book (`src/ui/organizer/Organizer.tsx`), full-bleed 2D `CityPlan` (`src/ui/Blueprint.tsx`), and fullscreen `BusinessOverview` (`src/ui/BusinessOverview.tsx`).

## Save Compatibility Rule

- Legacy fields or classic snapshots (`continuousTime: false`, `auditTargets`, legacy court/police/FBI markers) must be normalized and migrated **once on load** inside `Sim.restoreValidated()` (`src/sim/sim.ts`), never maintained as parallel live gameplay loops.
- Whenever `WorldState` or its nested persisted types in `src/sim/types.ts` change, regenerate `src/sim/world-schema.json` with `node scripts/build-save-schema.mjs`.

## Verification Requirement

Every change must pass all three checks with zero errors:

1. `npm run schema:check`
2. `npm test`
3. `npm run build`
