# RTS Gangster 1

## [▶ PLAY NOW — launch the game in your browser](https://arnip4-hub.github.io/RTS-gangster-1-/)

**No download or installation required.**

[GitHub Repository](https://github.com/arnip4-hub/RTS-gangster-1-) · [Active branch: `rts-development`](https://github.com/arnip4-hub/RTS-gangster-1-/tree/rts-development) · [Releases & Downloads](https://github.com/arnip4-hub/RTS-gangster-1-/releases)

A standalone real-time strategy crime syndicate game based on the MIT-licensed
[Original Gangster](https://github.com/daleeb/original-gangster-release),
the independent fan reimagining of *Gangsters: Organized Crime* (1998). Run your
gang directly from the live 1920s city: move crews, sprint on foot, ride streetcars,
and issue street and crew orders while time passes, opening the Organizer or
Business Overview whenever you need them.

The game runs exclusively on a single continuous **7-day × 24-hour RTS simulation**
across Campaigns, Scenarios, Tutorials, and main-menu Attract Mode; legacy 5-day
classic saves automatically migrate to RTS state when loaded. Financial reports,
wages, and tax filings close at weekly Sunday settlement, while investigations,
court hearings, specialist tours, crews, vehicles, deliveries, and street orders
run continuously on live clocks.

## What's new in v1.2.0

- **New and expanded cities:** Port Calumet, distinct Lakehaven wards and an opening campaign brief.
- **More depth:** expanded neighborhood and labor economics, HQ Armory and Garage, preferred weapons, guard rosters and persistent VIP cars.
- **Refined RTS HUD:** improved tactical minimap, crew rosters, shared management panels, hotkeys, protection collection and live order feedback.
- **Period fleet overhaul:** 23 optimized GLB vehicle models, expanded road and tram fleet, improved traffic, parking and occupants.
- **Performance and stability:** optimized 3D rendering, minimap, HUD and simulation ticks, with numerous gameplay, save, traffic and law fixes.

Read the [v1.2.0 release notes](docs/releases/v1.2.0.md) for the details.

## Windows downloads

Get the installer or portable Windows executable from the [latest GitHub release](https://github.com/arnip4-hub/RTS-gangster-1-/releases/latest). The release workflow publishes both after its verification checks pass.

- [All Windows releases and downloads](https://github.com/arnip4-hub/RTS-gangster-1-/releases)
- [Previous v1.1.0 release](https://github.com/arnip4-hub/RTS-gangster-1-/releases/tag/v1.1.0)

The desktop app retains its existing save location and legacy-save migration.

## Play in your browser

**[Launch RTS Gangster 1 now](https://arnip4-hub.github.io/RTS-gangster-1-/)**

No installation is required. GitHub Pages automatically publishes the active development branch.

## Where the project stands

Work happens on the [`rts-development`](https://github.com/arnip4-hub/RTS-gangster-1-/tree/rts-development)
branch. It is the sole active development branch; legacy prototypes are preserved through Git history and archived refs.

- **1930s city and precincts:** The 3D city uses dense three-to-six-storey
  masonry buildings with flat roofs, dark parapets and cornices. Compressed
  25-metre avenues, clean right-angle river bends, and a continuous riverfront
  warehouse and industrial belt shape the map; inner yards provide vacant lots
  for illegal businesses, and warehouses remain clickable on the City Plan.
  The police network has one central Police Headquarters plus four district
  Police Stations (one in every quadrant), with indoor reserves and neighborhood
  foot beats. A save-persistent municipal squad-car fleet is separate from gang
  vehicles: the original city keeps four cars at HQ and two at each district
  station, scaling down in compact cities. Two-officer crews board, patrol,
  respond to calls, and return to their station; cars appear in both 3D and City
  Plan. City Plan emblems distinguish FBI HQ, Police HQ, Police Stations, City
  Hall, and the Courthouse.
- **24-hour city life and operating hours:** The live clock runs continuously
  through the full week. Shopkeepers and residents live within their local
  neighborhoods; pedestrian and freight traffic quiets overnight, and indoor
  people are hidden from the street renderer. Extortion, protection collection
  and adjustment, and premises purchases wait for open business hours instead
  of failing at night. Night hours favor lower-witness property crimes.
- **Flush-and-ambush and tactical hits:** Torch and Bomb commands prioritize
  valuable occupants and officials inside a struck building; armed crews outside
  can ambush survivors as they flee. A hit on a disclosed witness, complaining
  proprietor, or other target can use **Go Inside**, **Stakeout & Tail**, or
  **Drive-By**. Stakeouts wait outside fortified law buildings, tail discreetly,
  and strike only after the target is clear of police.
- **City, HUD, and direct launch:** choosing **Hit the Streets** from New Game,
  Scenarios, or Tutorials launches directly into Monday morning on the live 3D
  street outside your headquarters without stopping at a pre-week planning desk.
  The live view uses an L-shaped RTS HUD: a bottom crew command bar
  (`HoodsCommandBar`) for direct 3D street selection and crew orders, top-left
  People/Orders rosters (with **Move crew**) and Watch/Hit **Lists**, and a
  top-right minimap with quick-access buttons (`Book [O]`, `Businesses [B]`,
  `Accountant`, `Lawyer`, `Diplomacy`, `Newspaper`). Opening the Organizer
  (`Book [O]`) pairs the binder alongside the live overhead 2D **City Plan**,
  automatically surfacing the map when picking order or specialist targets;
  **Rooftop** and **Street** return to the 3D city at that location, and you can
  pan with `W/A/S/D` or the arrow keys or click the minimap to jump across town.
  High-priority incidents affecting your syndicate surface in a compact **Live
  Event Alerts** strip on the 3D HUD (up to three self-fading cards with
  individual dismiss controls): click any alert card or press **`Space`** to
  jump the 3D street camera straight to gunfights, premise raids, arson or
  bombings, truck hijackings, police arrests or FBI searches, kidnappings, and
  skimming audits, pressing **`Space`** again to cycle through recent incidents.
  The painted 1920s/1930s 3D city features compound building silhouettes and
  derived harbor and heavy-industrial districts across all 24 hours of Monday
  through Sunday, with city lighting and street activity shifting at night. Most
  residents go home after dark; a small nightlife crowd heads for cafes, pool
  halls, hotels, clubs and gambling rooms, while officials and most police go
  home. Police no longer wander aimlessly: reserve officers wait inside their
  assigned precincts, neighborhood foot beats cover the city, and a small
  overnight squad-car shift expands during the day. A witnessed, reported crime
  dispatches an actual two-officer car that parks at the scene and returns to
  its station. Mayors, police chiefs, judges, DAs and the FBI head use a
  lightweight service car for long evening commutes without adding a permanent
  fleet to the save. Weekly finances still
  settle after Sunday, but the city never closes: people, cars and unfinished
  orders keep their positions and continue into the next week. Options provides
  a **Light graphics** switch (lowering drawing resolution, disabling real-time
  shadows, and limiting detailed street characters to eight without changing the
  simulated population) and a **Standard textures** option to reduce graphics
  memory use when the city next loads. Rival gangs check for idle crews every
  30 game minutes, guided by a six-hour goal and **day/night tactical shifts**:
  daytime hours (`07:00–19:00`) favour scouting unknown blocks, extortion,
  protection collection, recruiting, site guarding, and business expansion, while
  nighttime hours (`20:00–05:00`) shift crews sharply toward covert arson,
  bombings, smash-ups, raids, quiet night freight hijackings, kidnappings, and
  targeted hits where darkness suppresses witness identification. When a rival's
  owned or protected premises, freight trucks, or street members come under
  attack, **immediate emergency crew dispatch** sends an available armed crew (by
  fleet car when faster, subject to a short per-gang reaction cooldown) to
  defend the site or retaliate against a witnessed attacker without waiting for
  the next 30-minute pass. Scouting reveals sites before the live planner targets
  them; there is no separate district ownership system.
- **Time and city life:** the continuous clock takes 24 real minutes for a full
  day (1,440 game minutes) and 168 real minutes for a full week (10,080 game
  minutes) at normal speed, with speed controls to accelerate play while keeping
  people, cars and delivery trucks at a readable street pace. The city includes a
  haulage company, jazz club, movie theater, theater, ice house, bookmaker and
  larger illegal brewery, and the brothel is labelled **Brothel**.
  Haulage companies and ice houses hold stock and send goods by truck; jazz
  clubs buy liquor. Residents, shopkeepers, officials and off-duty police take
  individual leisure trips, especially at weekends. Shopkeepers work 8 a.m. to
  6 p.m. on weekdays, travel to their business, and go home or visit a leisure
  venue after hours; they use a tram when its schedule makes the trip faster.
  A rotating police shift remains on
  call, while new routine FBI investigations pause over the weekend. Actual
  visitors affect weekly venue income. An official seen inside a gang-owned
  brothel or casino gives that gang a one-week discount on a lawyer-arranged
  bribe; the leverage is used up when the bribe is paid. On long trips, people
  on foot can walk to a tram stop, ride a scheduled tram, and walk from the
  stop to their destination when that is faster than walking the whole way.
  This also works for a player crew member given a long **Move** order on foot,
  and selected crews can toggle **Run Mode (`[R]`)** or use `Shift + Right-Click` /
  `Double-Right-Click` on the street to sprint at `1.65×` walking pace.
- **Business Overview, audits, and freight:** **`Businesses [B]`** opens the
  fullscreen **Business Overview** ledger covering owned premises, protection
  rackets, stock levels, and crew Lieutenants in one place, while **Graphs** now
  lives inside the **Accountant** section alongside **Finances & Tax** controls.
  Accountant inspections run as multi-stop real-time **Audit Tours** (~30 game
  minutes on site per stop, or 20 minutes for high-skill accountants), letting
  one route inspect both premises managers and crew lieutenants with immediate
  on-site skimming reports and no whole-week lock on the accountant. A
  slaughterhouse produces meat and the ice house produces ice on workdays.
  Service trucks carry these physical loads to owned butchers, restaurants and
  other eligible shops. Haulage companies and other depots include one service
  truck; you can buy up to four more for $3,000 each, with $150 weekly upkeep
  per extra truck. Freight trucks belong directly to their depot business and
  route automatically under its **`fast`**, **`cheap`**, or **`quiet`** dispatch
  policy: cheap waits for fuller loads, and quiet schedules night trips. A
  contraband truck can carry a legitimate load and manifest too, reducing but
  never eliminating the gang's exposure. Existing saves get the included truck
  and empty legal stock. Profitable businesses bank a conservative daily advance
  at midnight, and Sunday's weekly settlement reconciles those advances, wages,
  upkeep, and taxes cleanly while live street activity continues uninterrupted.
- **Kidnapping and rescue:** crews can kidnap ordinary civilians, business
  owners and rival gang members. Each mayor, police chief, FBI chief, judge and
  district attorney has a named adult civilian relative in the city. Relatives
  appear in the Organizer, but the crew must locate them before acting. A
  business owner who refuses your extortion or a protection collection also
  gains a named adult relative. That relative appears under **Refusing owners’
  families**. Holding them at an office lets you try **Pressure owner**: the
  owner may start or resume protection payments, or refuse and alert police.
  This is one attempt per captive and adds investigative risk. A
  successful crew escorts its captive to an owned office; only then does the
  captive appear under **Prisoners**. There you can demand a ransom, press an
  official through a held relative, or release the captive. Demands may be
  refused and draw attention; pressure can fail and the leverage expires.
  Relatives report a disappearance sooner than an unlinked household would.
  Kidnappings, family pressure and attributed killings leave bounded personal
  memories, visible in the character profile. They change fear and hostility;
  recent, known family violence can also make a witness more willing to report,
  while fear can still keep that witness quiet.
  Captives can escape, especially from an unguarded office. Reported crimes,
  missing people and ransom demands advance investigations. Police dispatch a
  car after tracing the office; a rival whose member is held must discover the
  address separately before trying a rescue. A player can also raid a known
  rival safe house to recover a captured gang member. Losing the office frees
  its captives.
- **People, profiles, and lists:** click a person in the live city to open a
  camera window, then use **Person profile** to see their age, spouse, children
  and household size. Spouses without a named city character and children are
  background household records. A profile can add someone to a persistent
  **Watch list** or **Hit list**; open **Lists** in the city toolbar to revisit
  or remove names. The hit list can open a **Kill** order card for a name; the
  player must still confirm the order. Lists do not reveal hidden rival
  locations. A planned **Kill** or live street **Kill** order can target any
  available person, including civilians and officials; held captives can be
  **Executed** from the Prisoners panel. Unwitnessed kidnappings lead to a
  missing-person report after a delay. Police must trace the safe house before
  dispatching an officer, and a visit there can supply evidence for a live
  arrest review. The family of the FBI chief draws extra Bureau attention.
- **Police files and court interference:** a reported crime has a lead officer.
  Open the police message's **Investigations** button to reach the lawyer's
  panel. Send the lawyer to the courthouse to identify that officer; an officer
  already on your payroll can identify his own file. Bribing the assigned
  officer can buy a finite investigation delay or weaken a trial, while killing
  him leads to reassignment. The prosecutor can be bribed to reveal witnesses
  and jurors, or targeted like other people. Once named, witnesses and jurors
  can be bribed or marked for a planned hit. Bribed witnesses withdraw from that
  trial; bribed jurors help the defence. A dead witness cannot testify; a dead
  juror is replaced and the trial is delayed. Every hit remains an ordinary
  risky crime. The **Squealers** panel shows actual police informants rather
  than everyone hostile to the gang, with actions to add them to the hit list or
  prepare a Kill order.
- **Prison, witnesses, and hijackings:** County Jail, the State Penitentiary,
  and city courthouses operate as named municipal facilities driving live lawyer
  visits, scheduled hearings, and morning roll-call inmate actions. Convicted
  gang members are assigned to County Jail or the State Penitentiary, where an
  inmate can ask around for a limited name, buy protection, or arrange an attack
  on a known rival in the same prison. Each action waits for morning roll call;
  an attack can fail, extend a sentence and raise police evidence. Rival inmates
  have the same limited chance to learn names and attack. A crew can **Pressure
  Witness** after learning a witness's name; refusal strengthens the case and
  alerts police. **Hijack Truck** holds a roadside point until a rival freight
  truck passes. A successful crew diverts that actual truck and manifest to
  storage it owns; a failed attempt is reported to police.
- **Daily paper:** a new edition appears at 6 a.m. each day in the Organizer. It
  carries the previous day's reported crimes, deaths, business moves, politics,
  charity appeals and period stories. Events after printing wait for the next
  morning, including Sunday news across the weekly accounts.

The [RTS time audit](docs/RTS_TIME_AUDIT.md) records which systems use game
minutes, daily boundaries and the weekly settlement.
The [police and FBI guide](docs/RTS_LAW.md) explains statements, warrants, physical
arrests and live prosecution. The [crime and prison guide](docs/CRIME_AND_PRISON.md)
records implemented prison contacts and proposed further additions.

Choosing **Hit the Streets** launches directly into Monday morning on the live
3D street outside your headquarters. The original GOG installation is separate
from this remake fork.

To run the newest source code locally, clone the repository and run the
commands below. Browser saves stay in that browser; the desktop app saves to disk.
The desktop save folder keeps its existing `Original Gangster` path so earlier
test saves remain accessible after the application is renamed.

## Requirements

- [Node.js](https://nodejs.org/) 20.19+, 22.12+ or 24+ (`.node-version` pins 24.19.0)
- npm 11

## Getting started

The unified painted 3D 1930s style (`illustrated3d`, with 3D period wardrobe and
enamel-painted vehicles) is the single active renderer. For lower-spec hardware,
Game Options provides **Light graphics** (applied immediately) and **Standard
textures** (applied when the city next loads).

```bash
git clone https://github.com/arnip4-hub/RTS-gangster-1-.git
cd RTS-gangster-1-
npm install
npm run dev
```

Then open the URL Vite prints (port 5180 by default).

For desktop mode, run `npm run desktop`. To build the Windows installer and
portable executable, run `npm run package:win`.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the Vite dev server |
| `npm run build` | Check the save schema, typecheck and build to `dist/` |
| `npm run preview` | Serve the production build |
| `npm run typecheck` | Run the TypeScript compiler without emitting |
| `npm test` | Run the everyday test suite, excluding long playthrough, integrity, and `*.heavy.test.ts` stress tests |
| `npm run test:acceptance` | Run the focused acceptance and modern architecture regression suites |
| `npm run test:long` | Run the long playthrough and integrity tests |
| `npm run test:heavy` | Run long playthrough, integrity, and multi-seed stress tests |
| `npm run test:all` | Run every test, including heavy stress suites |
| `npm run desktop` | Build and launch the Electron desktop app |
| `npm run desktop:dev` | Run the desktop app against the dev server |
| `npm run package` | Build desktop installers for the current platform |
| `npm run package:win` | Build the Windows installer and portable exe |
| `npm run package:linux` | Build a Linux `.tar.gz` |
| `npm run package:mac` | Build macOS `.dmg` files for Apple Silicon and Intel (macOS only) |

macOS builds can only be made on a Mac. Without one, run the **Mac build**
workflow from the repository's Actions tab: it builds both `.dmg` files on
GitHub's macOS runners and can attach them to a release.

Packaged builds go to `release/`. A checkout inside OneDrive packages to
`%LOCALAPPDATA%\OriginalGangster-release` instead, because OneDrive locks the
folders electron-builder renames; set `OG_RELEASE_DIR` to override.

## Project layout

```
AGENTS.md         architecture rules and domain boundaries
src/
  app/            game state, saves, scenarios and tutorials
  sim/            the simulation: economy, combat, AI gangs, elections, police, FBI, courts
    api/          modular command APIs (orders, street orders, personnel, buildings, specialists, diplomacy)
    execution/    crew lifecycle, site pricing, order planning and live order execution
  render/         the Three.js city, painted 3D characters, vehicles and effects
    scene/        CityRenderer subsystems (actors, vehicles, buildings, camera, overlays, picking)
  ui/             React interface: L-shaped RTS HUD, Organizer Book, Business Overview, City Plan
  audio/          music and street sound
electron/         desktop shell and on-disk save store
public/           art, models and audio
scripts/          build, packaging and asset tools
tests/            Vitest suites
```

## Credits

This fork builds on [Original Gangster by daleeb](https://github.com/daleeb/original-gangster-release),
licensed under [MIT](LICENSE). The remake supplies the original code and its own
art, models, music and sound. No files from the 1998 GOG game are included here.

*Gangsters: Organized Crime* was designed by Martin Capel, developed by Hothouse
Creations and published by Eidos Interactive in 1998.

Built with Three.js, React, Vite, Zustand, Electron and Vitest. Fonts are Barlow,
Barlow Condensed, Special Elite and Cinzel from Google Fonts (SIL Open Font License).

This fan project is not affiliated with or endorsed by Hothouse Creations, Eidos
Interactive or the rights holders of the 1998 game.

## License

[MIT](LICENSE)
