import { useState } from 'react';
import { act, useGame } from '../../app/store';
import { financeNet } from '../../sim/finances';
import {
  assignStaffVehicle,
  CLERK_PAYROLL_WEEKLY_COST,
  dismissCourtClerk,
  dismissPoliceOfficer,
  hireRecruit,
  sackPerson,
  setPay,
  toggleEvadeTax,
} from '../../sim/api';
import { VEHICLES, VEHICLE_ORDER } from '../../sim/constants';
import { gangHoldings, money, placeName } from '../../sim/world';
import { specialistTargetEligible, specialistJobActive } from '../../sim/specialistJobs';
import { GraphsTab } from './GraphsTab';
import { ACCOUNTANT_SUBTABS, openWeekSection } from '../weekQuickNavigation';
import { Avatar, ConfirmDialog, Empty, Hint, Meter, Panel, Pill, Stars } from '../common';
import { SpecialistJobList } from '../SpecialistJobCard';
import { peopleList } from '../../sim/entityLists';
import { taxNotCoveredUp } from '../../sim/systems/taxes';
import { specialistAskingWage } from '../../sim/originalWages';

export function AccountantTab({ initialGraphs = false }: { initialGraphs?: boolean } = {}) {
  const sim = useGame((s) => s.sim)!;
  const notify = useGame((s) => s.notify);
  const bureauGauges = useGame((s) => s.bureauGauges);
  useGame((s) => s.version);

  const w = sim.world;
  const gang = sim.playerGang;
  const acct = gang.accountantId != null ? w.people[gang.accountantId] : null;
  const audit = w.auditResults[gang.id];
  const [subtab,setSubtab] = useState<typeof ACCOUNTANT_SUBTABS[number]>(initialGraphs ? 'Graphs' : 'Finances & Tax');
  const [period, setPeriod] = useState<'current' | 'last'>('last');
  const [sacking, setSacking] = useState(false);
  const report = (period === 'last' ? gang.lastFinanceReport : null) ?? gang.finances!;
  const income = report.income;
  const costs = report.costs;
  const net = financeNet(report);
  const holdings = gangHoldings(w, gang);

  const auditable = peopleList(w).filter(p => specialistTargetEligible(w, gang.id, 'audit', p));
  const pending = Object.values(w.specialistJobs??{}).filter(j=>j.gangId===gang.id&&j.type==='audit'&&specialistJobActive(j));

  const freeAccountants = peopleList(w).filter(
    (p) => p.role === 'accountant' && p.gangId == null && p.employedBy == null && p.status === 'active',
  ).sort((a, b) => Number(gang.recruitIds.includes(b.id)) - Number(gang.recruitIds.includes(a.id)) || a.name.localeCompare(b.name));

  const subnav = <div className="row wrap" role="tablist" aria-label="Accountant sections">{ACCOUNTANT_SUBTABS.map(t=><button key={t} role="tab" aria-selected={subtab===t} className="btn" onClick={()=>setSubtab(t)}>{t}</button>)}<button className="btn" onClick={()=>openWeekSection('businesses')}>Businesses [B]</button></div>;
  if(subtab==='Graphs') return <div>{subnav}<GraphsTab/></div>;
  return (
    <div>{subnav}
      <Panel title="The Accountant">
        {acct ? (
          <>
            <div className="row" style={{ gap: 10 }}>
              <Avatar person={acct} gang={gang} />
              <div style={{ flex: 1 }}>
                <div className="row between">
                  <b style={{ color: acct.pay < acct.payDemand ? 'var(--blood)' : undefined }}>{acct.name}</b>
                  <Stars value={acct.skills.intelligence} />
                </div>
                <div className="muted tiny">
                  Pay {money(acct.pay)} · wants {money(acct.payDemand)}
                </div>
              </div>
            </div>
            <div className="row wrap" style={{ gap: 4, marginTop: 8 }}>
              <button
                className={`btn sm${gang.evadingTax ? ' on' : ''}`}
                onClick={() => notify(act((s) => toggleEvadeTax(s.world, gang.id))!)}
              >
                {gang.evadingTax ? 'Evading Tax' : 'Evade Tax'}
              </button>
              <button
                className="btn sm"
                onClick={() => notify(act((s) => setPay(s.world, acct.id, acct.payDemand))!)}
              >
                Meet Pay
              </button>
              <button
                className="btn sm danger"
                onClick={() => setSacking(true)}
              >
                Sack
              </button>
            </div>
            {sacking && (
              <ConfirmDialog
                text={`Sack ${acct.name}? He leaves bearing a grudge, and you will need a new accountant.`}
                onYes={() => { setSacking(false); notify(act((s) => sackPerson(s.world, gang.id, acct.id))!); }}
                onNo={() => setSacking(false)}
              />
            )}
            <div className="row wrap" style={{ gap: 4, marginTop: 6 }}>
              <span className="tiny muted">Car: {gang.staffVehicles?.accountant ? VEHICLES[gang.staffVehicles.accountant].name : 'none'}</span>
              {VEHICLE_ORDER.filter((v) => (gang.vehicles[v] ?? 0) > 0 && gang.staffVehicles?.accountant !== v).map((v) => (
                <button key={v} className="btn sm" onClick={() => notify(act((s) => assignStaffVehicle(s.world, gang.id, 'accountant', v))!)}>
                  Give {VEHICLES[v].name}
                </button>
              ))}
              {gang.staffVehicles?.accountant && (
                <button className="btn sm" onClick={() => notify(act((s) => assignStaffVehicle(s.world, gang.id, 'accountant', null))!)}>
                  Take the car back
                </button>
              )}
            </div>
          </>
        ) : (
          <>
            <Empty>
              You have no accountant. Without one, almost nothing you earn illegally can be
              explained away.
            </Empty>
            {freeAccountants.length > 0 && (
              <div style={{ marginTop: 6 }}>
                <div className="muted tiny" style={{ marginBottom: 4 }}>
                  {freeAccountants.length} free accountants in the city · {freeAccountants.filter((p) => gang.recruitIds.includes(p.id)).length} willing to join. Recruit at accountancy firms, finance companies or the main bank to find more.
                </div>
                <div style={{ maxHeight: 190, overflowY: 'auto', paddingRight: 4 }}>
                  {freeAccountants.map((p) => (
                    <div key={p.id} className="row between" style={{ padding: '3px 0', gap: 8 }}>
                      <span className="tiny" style={{ minWidth: 0 }}>
                        {p.name}<br />
                        <span className="muted">{p.buildingId != null && w.buildings[p.buildingId] ? placeName(w, w.buildings[p.buildingId]) : 'Location unknown'}</span>
                      </span>
                      <div className="row" style={{ gap: 5, flexShrink: 0 }}>
                        <span className="muted tiny">{gang.recruitIds.includes(p.id) ? 'Willing' : 'Not on your list'}</span>
                        <Stars value={p.skills.intelligence} />
                        <span className="muted tiny mono">{money(specialistAskingWage(w, p, gang.id))}</span>
                        {gang.recruitIds.includes(p.id) && (
                          <button
                            className="btn sm"
                            onClick={() => notify(act((s) => hireRecruit(s.world, gang.id, p.id, 'pool'))!)}
                          >
                            Hire
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </Panel>

      <Panel title={`Finances — Week ${report.week}`}>
        <div className="row" style={{ gap: 6, marginBottom: 8 }}>
          <button className="btn sm" aria-pressed={report === gang.finances} onClick={() => setPeriod('current')}>This week</button>
          <button className="btn sm" disabled={!gang.lastFinanceReport} aria-pressed={report === gang.lastFinanceReport} onClick={() => setPeriod('last')}>Last week</button>
        </div>
        <Hint>{report.partial ? 'Partial report: some details from this older save are unavailable.' : w.options.continuousTime
          ? 'Includes purchases and income through Sunday night settlement.'
          : 'Includes Monday planning purchases through Friday settlement.'}</Hint>
        <div className="kv"><span>Opening cash</span><b>{money(report.openingCash)}</b></div>
        <div className="kv">
          <span>Legal income</span>
          <b>{money(income.legal)}</b>
        </div>
        <div className="kv">
          <span>Illegal income</span>
          <b>{money(income.illegal)}</b>
        </div>
        <div className="kv">
          <span>Protection</span>
          <b>{money(income.protection)}</b>
        </div>
        <div className="kv">
          <span>Other</span>
          <b>{money(income.other)}</b>
        </div>
        <div className="kv">
          <span>Wages</span>
          <b style={{ color: 'var(--blood)' }}>{money(-costs.wages)}</b>
        </div>
        {(gang.guardPoolIds?.length ?? 0) > 0 && (() => {
          const liveGuards = (gang.guardPoolIds ?? [])
            .map((id) => w.people[id])
            .filter((p): p is NonNullable<typeof p> => !!p && p.status !== 'dead');
          if (!liveGuards.length) return null;
          const guardWageTotal = liveGuards.reduce((sum, p) => sum + p.pay, 0);
          return (
            <div className="kv tiny muted">
              <span>↳ Building Guard Roster ({liveGuards.length} guard{liveGuards.length === 1 ? '' : 's'})</span>
              <span>{money(guardWageTotal)}/wk scheduled</span>
            </div>
          );
        })()}
        <div className="kv">
          <span>Upkeep &amp; retainers</span>
          <b style={{ color: 'var(--blood)' }}>{money(-costs.upkeep)}</b>
        </div>
        {(report.closedSiteUpkeep ?? 0)>0 && <Hint>Includes {money(report.closedSiteUpkeep!)} paid for ceased sites. Their managers' pay is included in Wages.</Hint>}
        {(report.campaignCost ?? 0)>0 && <Hint>Includes {money(report.campaignCost!)} paid for the election campaign.</Hint>}
        {(report.courtClerkCost ?? 0)>0 && <Hint>Includes {money(report.courtClerkCost!)} paid to the Courthouse Clerk (${CLERK_PAYROLL_WEEKLY_COST}/wk jury-roll retainer).</Hint>}
        {report === gang.finances && gang.courtClerkPayroll && !(report.courtClerkCost ?? 0) && (
          <Hint>Active payroll commitment: Courthouse Clerk ({money(CLERK_PAYROLL_WEEKLY_COST)}/wk settled on Sunday).</Hint>
        )}
        <div className="kv">
          <span>Purchases &amp; bribes</span>
          <b style={{ color: 'var(--blood)' }}>{money(-costs.purchases)}</b>
        </div>
        {report.taxableProfit != null && <div className="kv"><span>Profit before tax</span><b>{money(report.taxableProfit)}</b></div>}
        <Hint>Tax covers profit after operating costs. Asset sales count only the gain or loss on their cost.</Hint>
        <div className="kv">
          <span>Tax paid</span>
          <b style={{ color: 'var(--blood)' }}>{money(-costs.tax)}</b>
        </div>
        <div className="kv" style={{ borderTop: '2px solid #bdb094', marginTop: 4, paddingTop: 6 }}>
          <span>
            <b>Net</b>
          </span>
          <b style={{ color: net >= 0 ? 'var(--green)' : 'var(--blood)' }}>{money(net)}</b>
        </div>
        <div className="kv">
          <span>{report === gang.lastFinanceReport ? 'Closing cash' : 'Cash so far'}</span>
          <b>{money(report.closingCash)}</b>
        </div>
      </Panel>

      <Panel title="Current holdings">
        <div className="kv"><span>Cash</span><b>{money(holdings.cash)}</b></div>
        <div className="kv"><span>Assets</span><b>{money(holdings.assets)}</b></div>
        <div className="kv"><span>Total wealth</span><b>{money(holdings.wealth)}</b></div>
        <details><summary>Asset breakdown</summary>
          <div className="kv"><span>Property</span><b>{money(holdings.property)}</b></div>
          <div className="kv"><span>Weapons</span><b>{money(holdings.weapons)}</b></div>
          <div className="kv"><span>Vehicles</span><b>{money(holdings.vehicles)}</b></div>
        </details>
        <Hint>Cash is separate from property and equipment. Equipment uses its half-price resale value; property estimates reflect location and damage. Goods count when sold.</Hint>
      </Panel>

      <Panel title="Risk">
        <div className="row between tiny" style={{ marginBottom: 3 }}>
          <span>Risky money at last settlement</span>
          <b className="mono">{money(gang.riskyMoney)}</b>
        </div>
        <Meter value={Math.min(100, gang.riskyMoney / 200)} />
        {bureauGauges ? <>
          <div className="row between tiny" style={{ margin: '9px 0 3px' }}>
            <span>FBI suspicion</span>
            <b className="mono">{Math.round(gang.suspicion)}%</b>
          </div>
          <Meter value={gang.suspicion} />
          <div className="row between tiny" style={{ margin: '9px 0 3px' }}>
            <span>Evidence against you</span>
            <b className="mono">{Math.round(gang.evidence)}%</b>
          </div>
          <Meter value={gang.evidence} />
        </> : <div className="muted tiny" style={{ margin: '9px 0 3px' }}>
          How closely the Bureau is watching is for you to judge from your books (Game Options → View shows the gauges).
        </div>}
        <Hint>
          Illegal income you cannot explain is what brings the Bureau. Buy legal businesses to soak
          it up, or stop trading for a week to let the heat fall.
        </Hint>
      </Panel>

      <Panel title="Tax Evasion — Last 8 Weeks">
        <Hint>{w.cityLayout?.original
          ? 'Held-back tax waits until your accountant launders it against business takings. Above $2,000 it draws the FBI to your premises.'
          : 'Your accountant uses the previous week\'s legal income to hide tax and cover earlier shortfalls. Uncovered amounts remain a risk if the accountant is arrested, even after dismissal.'}</Hint>
        {gang.taxEvaded.length === 0 ? (
          <Empty>Nothing has been held back.</Empty>
        ) : (
          <>
            <div className="row wrap" style={{ gap: 6 }}>
              {gang.taxEvaded.map((v, i) => (
                <span key={i} className="pill">
                  {money(v)}
                </span>
              ))}
            </div>
            <div className="row between tiny" style={{ marginTop: 7 }}>
              <span>Not yet covered up</span>
              <b style={{ color: 'var(--blood)' }}>{money(taxNotCoveredUp(w, gang))}</b>
            </div>
          </>
        )}
      </Panel>

      {acct && (
        <Panel title="Audit">
          <Hint>Inspect individual premise and crew ledgers. Findings arrive as soon as each inspection finishes.</Hint>
          <div className="row between tiny" style={{ marginBottom: 4 }}>
            <span>Pending stops</span><b>{pending.length}</b>
          </div>
          <button className="btn" onClick={()=>openWeekSection('businesses')}>Plan mixed audit tour</button>
          {audit && (
            <div className="panel" style={{ background: 'rgba(200,149,47,0.16)' }}>
              <b className="tiny">{w.people[audit.personId]?.name}</b>
              <div className="kv">
                <span>Took in</span>
                <b>{money(audit.brought)}</b>
              </div>
              <div className="kv">
                <span>Turned over</span>
                <b>{money(audit.declared)}</b>
              </div>
              <div className="kv">
                <span>Skimmed</span>
                <b style={{ color: audit.brought - audit.declared > 0 ? 'var(--blood)' : 'var(--green)' }}>
                  {money(audit.brought - audit.declared)}
                </b>
              </div>
            </div>
          )}
          {auditable.length === 0 ? (
            <Empty>Nobody handles your money yet.</Empty>
          ) : (
            auditable.map((p) => (
              <button
                key={p.id}
                className="list-row"
                onClick={() => useGame.getState().beginSpecialistOrder('audit', p.id)}
              >
                <span className="name tiny">{p.name}</span>
                {pending.some(j=>j.targetPersonId===p.id) && <Pill kind="warn">scheduled</Pill>}
              </button>
            ))
          )}
        </Panel>
      )}

      <SpecialistJobList role="accountant" />
      <Panel title="Bribed People">
        {peopleList(w).filter((p) => p.bribedBy === gang.id).length === 0 ? (
          <Empty>Nobody is on your hook.</Empty>
        ) : (
          Object.values(w.people)
            .filter((p) => p.bribedBy === gang.id)
            .slice(0, 20)
            .map((p) => (
              <div key={p.id} className="row between tiny" style={{ padding: '2px 0' }}>
                <span>{p.name}</span>
                <Pill>{p.role}</Pill>
              </div>
            ))
        )}
      </Panel>

      <Panel title="Employed Police">
        {gang.courtClerkPayroll && (
          <div className="row between" style={{ padding: '3px 0', borderBottom: gang.employedPoliceIds.length ? '1px dotted #bdb094' : undefined }}>
            <span className="tiny"><b>Courthouse Clerk</b> (jury-roll mole)</span>
            <div className="row" style={{ gap: 5 }}>
              <span className="muted tiny mono">{money(CLERK_PAYROLL_WEEKLY_COST)}/wk</span>
              <button
                className="btn sm danger"
                onClick={() => notify(act((s) => dismissCourtClerk(s.world, gang.id))!)}
              >
                Dismiss
              </button>
            </div>
          </div>
        )}
        {gang.employedPoliceIds.length === 0 && !gang.courtClerkPayroll ? (
          <Empty>No officers or court clerks on the payroll.</Empty>
        ) : (
          gang.employedPoliceIds
            .map((id) => w.people[id])
            .filter(Boolean)
            .map((p) => (
              <div key={p.id} className="row between" style={{ padding: '3px 0' }}>
                <span className="tiny">{p.name}</span>
                <div className="row" style={{ gap: 5 }}>
                  <span className="muted tiny mono">{money(p.weeklyRetainer)}/wk</span>
                  <button
                    className="btn sm danger"
                    onClick={() => notify(act((s) => dismissPoliceOfficer(s.world, gang.id, p.id))!)}
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            ))
        )}
      </Panel>
    </div>
  );
}
