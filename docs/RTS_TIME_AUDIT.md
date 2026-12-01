# RTS time audit

The simulation runs exclusively on a continuous **7-day × 24-hour RTS clock**
that advances one game minute per real second at normal speed. A full day takes
24 real minutes (1,440 game minutes); a full week takes 168 real minutes
(10,080 game minutes). All campaigns, scenarios, tutorials, and main-menu
Attract Mode run on this clock, and legacy 5-day classic saves automatically
migrate onto the 10,080-minute RTS clock when loaded.

| System | Time basis and response |
| --- | --- |
| Clock, light, weekends and leisure | Seven 1,440-minute days. Saturday and Sunday have different pedestrian, police and official routines. Shopkeepers travel to trading premises for weekday shifts from 08:00 to 18:00, then use the home, leisure and faster-tram routines. |
| People, crew cars, trams and service trucks | Positions advance in game minutes. Movement is scaled for a readable normal-speed street pace, and transport does not reset at a week boundary. |
| Order estimates, crew budget and Organizer percentages | Crew order budgets and standing-order duty use the unified 10,080-minute week (`FULL_WEEK_MINUTES`). |
| Rival planning | Free crews are reconsidered every 30 game minutes. A six-hour goal prevents constant strategic switching, while in-flight jobs keep running. |
| Goods production | Five workday batches per week, including meat and ice goods. Output does not multiply with overnight and weekend minutes. Delivery scans occur every ten game minutes. |
| Business money | Profitable businesses bank a conservative advance at each midnight. The weekly result subtracts these advances so they are not paid twice. Weekly wages, upkeep, taxes and financial reports settle after Sunday. |
| Crime, police, FBI and courts | Reported crimes are reviewed hourly after the response window; on-call police and FBI agents travel and work in game minutes. Uncharged custody reviews carry a 24-game-hour deadline, court hearings take place 1–2 game days after charges, and filed appeals are reviewed 1 game day later. |
| Specialist jobs & Accountant audits | Lawyer courthouse file reviews take 30 game minutes on site after travel, official bribes and police payroll tours run in game minutes across week boundaries, and Accountant Audit Tours inspect premises managers and crew lieutenants across multi-stop routes (~30 game minutes on site per stop, or 20 minutes for high-skill accountants) with immediate skimming reports and no whole-week lock. |
| Week boundary and saves | Settlement runs after Sunday without closing the street view: active people, vehicles, orders, specialist tours, emergencies, cargo and route positions continue seamlessly. Legacy classic saves normalize onto the RTS clock and specialist/law state on load. |

Family links are intentionally sparse: officials have a named adult relative,
and owners gain one after refusing extortion. A bounded personal history records
known kidnappings, family pressure and attributed killings. Recent attributed
trauma raises witness reporting willingness; fear can still suppress it. Older
saves load without history and acquire entries as new incidents happen.

The 10,080-minute week means weekly wages and final tax reconciliation occur at
168-minute intervals at normal speed, while speed controls can accelerate quiet
stretches and daily midnight advances keep ordinary business purchases fluid
before Sunday settlement. Weekly political cycles and financial reconciliation
remain areas for further RTS iteration.
