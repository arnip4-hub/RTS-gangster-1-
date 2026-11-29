import { useState } from 'react';
import { createPortal } from 'react-dom';
import { act, useGame } from '../app/store';
import { cancelAuditTour, demote, orderAuditTour, payCrewBonus, recallManager, sackManager, sackPerson, type ApiResult } from '../sim/api';
import { businessCarryingCost } from '../sim/businessState';
import { goodsDeliverySummary } from '../sim/goodsDelivery';
import { BUILDING_BY_ID } from '../sim/data/buildings';
import { VEHICLES } from '../sim/constants';
import { auditJobKey, auditWorkMinutes, specialistJobActive, specialistTargetEligible, visitDestination } from '../sim/specialistJobs';
import type { Sim } from '../sim/sim';
import type { AuditRecord, Building, Person, Team } from '../sim/types';
import { dayIndex, dist, money, placeName } from '../sim/world';
import { streetLocation } from '../sim/cityLayout';
import { Avatar } from './common';
import { closeBusinessOverview, closeLiveBook, openWeekSection } from './weekQuickNavigation';
import { WEEK_DAYS, weekTime24 } from './WeekClock';

const FILTERS = ['All Auditable', 'Owned Premises', 'Lieutenants (Crews & Protection)', 'Protected Rackets', 'Illegal Rackets', 'Needs Audit / Flagged'] as const;
type Filter = typeof FILTERS[number];
interface LedgerRow {
  key: string; name: string; location: string; category: string; status: string;
  responsible: string; stock: string; cash: number; auditable: boolean;
  building?: Building; person?: Person; team?: Team; record?: AuditRecord; lowStock?: boolean;
}
function finding(record?: AuditRecord) {
  if (!record) return 'Unaudited';
  if (record.withheld > 0) return 'Skimming ' + Math.round(record.skimRate * 100) + '%!';
  if (record.estimated) return 'Risk ~' + Math.round(record.skimRate * 100) + '%';
  return 'Clean';
}
export function BusinessOverview() {
  const sim = useGame(s => s.sim);
  useGame(s => s.version);
  const [filter, setFilter] = useState<Filter>('All Auditable');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [focus, setFocus] = useState('');
  const [notice,setNotice] = useState('');
  if (!sim) return null;
  const w = sim.world, gang = sim.playerGang, accountant = gang.accountantId == null ? undefined : w.people[gang.accountantId];
  const owned = Object.values(w.buildings).filter(b => b.ownerGangId === gang.id && b.cls !== 'empty' && !b.isHQ);
  const protectedSites = Object.values(w.buildings).filter(b => b.protection?.gangId === gang.id);
  const teams = gang.teamIds.map(id => w.teams[id]).filter(Boolean);
  const teamFor = (b: Building) => teams.find(t => t.allocatedBlockIds.includes(b.blockId));
  const protectedFor = (team: Team) => protectedSites.filter(b => teamFor(b)?.id === team.id);
  const reportFor = (key: string) => { const r = w.auditRecords?.[key]; return r?.gangId === gang.id ? r : undefined; };
  const rows: LedgerRow[] = [...owned, ...protectedSites.filter(b => b.ownerGangId !== gang.id)].map(b => {
    const mine = b.ownerGangId === gang.id, p = mine && b.managerId != null ? w.people[b.managerId] : undefined;
    const team = teamFor(b), key = 'building:' + b.id;
    const liquor = b.stock.liquor, meat = b.legalStock?.meat ?? 0, goods = b.stock.stolen + b.stock.counterfeit;
    return {key, building:b, person:p, team, name: BUILDING_BY_ID[b.typeId]?.name ?? b.typeId,
      location:placeName(w,b)+' · Block '+b.blockId, category:mine ? b.cls === 'illegal' ? 'Illegal' : 'Legal' : 'Protected',
      status:b.state, responsible:mine ? p ? p.name+' · Business '+p.skills.business+' · Loyalty '+p.loyalty : 'Unmanaged' : team ? w.people[team.lieutenantId]?.name ?? team.name : 'Unassigned territory',
      lowStock:mine && ((b.typeId==='speakeasy'&&liquor<40)||(b.typeId==='jazzClub'&&liquor<20)||(b.typeId==='butchers'&&meat<25)||(b.typeId==='restaurant'&&meat<15)),
      stock:mine ? 'L '+liquor+' · M '+meat+' · G '+goods : b.protection?.refusing ? 'Refusing tribute' : 'Protection',
      cash:mine ? b.lastProfit : b.protection?.weekly ?? 0, auditable:!!p && specialistTargetEligible(w,gang.id,'audit',p), record:reportFor(key)?.targetPersonId===p?.id ? reportFor(key) : undefined};
  });
  for (const team of teams) {
    const p = w.people[team.lieutenantId]; if (!p) continue;
    const sites = protectedFor(team), key = 'person:'+p.id;
    const ledger = w.auditTakings?.[key];
    rows.push({key, person:p, team, name:p.name, location:team.name+' · '+(p.buildingId != null && w.buildings[p.buildingId] ? placeName(w,w.buildings[p.buildingId]) : streetLocation(w,p.pos)),
      category:'Lieutenant Crew', status:(p.status==='active'?(p.buildingId!=null&&w.buildings[p.buildingId]?.isHQ?'At HQ':p.buildingId==null?'On Street':'Active'):p.status)+' · Loyalty '+p.loyalty, responsible:team.memberIds.length+' hoods · '+money(ledger?.week === w.week ? ledger.declared : 0)+' collected',
      stock:sites.length+' protected shops', cash:sites.reduce((n,b)=>n+(b.protection?.weekly??0),0), auditable:specialistTargetEligible(w,gang.id,'audit',p), record:reportFor(key)});
  }
  const jobs = Object.values(w.specialistJobs ?? {}).filter(j => j.gangId === gang.id && j.type === 'audit' && specialistJobActive(j));
  const active = jobs.find(j => j.state !== 'queued');
  const queued = jobs.filter(j => j.state === 'queued');
  // Display the same nearest-next order as the simulator, recalculated from current position.
  const route = [...queued]; const ordered = active ? [active] : [];
  let origin = accountant?.pos;
  const point = (j: typeof jobs[number]) => { const p=j.targetPersonId==null?undefined:w.people[j.targetPersonId]; return p?visitDestination(w,j,p):undefined; };
  if (active) origin = point(active) ?? origin;
  while (route.length) {
    route.sort((a,b)=>{ const pa=point(a),pb=point(b); return origin&&pa&&pb ? dist(origin,pa)-dist(origin,pb)||a.id-b.id : a.id-b.id; });
    const j=route.shift()!; ordered.push(j); origin=point(j)??origin;
  }
  const pending = new Set(jobs.map(auditJobKey));
  const eligible = rows.filter(r => r.auditable && !pending.has(r.key));
  const selectedRows = eligible.filter(r => selected.includes(r.key));
  const shown = rows.filter(r => {
    if (filter==='All Auditable'&&!r.auditable) return false;
    if (filter==='Owned Premises'&&r.building?.ownerGangId!==gang.id) return false;
    if (filter==='Lieutenants (Crews & Protection)'&&r.category!=='Lieutenant Crew') return false;
    if (filter==='Protected Rackets'&&r.building?.protection?.gangId!==gang.id) return false;
    if (filter==='Illegal Rackets'&&r.category!=='Illegal') return false;
    if (filter==='Needs Audit / Flagged'&&(!r.auditable||r.record?.week===w.week&&!r.record.withheld&&!r.record.estimated)) return false;
    return (r.name+' '+r.location+' '+r.responsible+' '+r.category).toLowerCase().includes(search.toLowerCase());
  });
  const current = rows.find(r=>r.key===focus) ?? shown[0];
  const run = (list: LedgerRow[]) => {
    const result=act(s=>orderAuditTour(s.world,gang.id,{buildingIds:list.flatMap(r=>r.building?[r.building.id]:[]),personIds:list.flatMap(r=>!r.building&&r.person?[r.person.id]:[])}));
    if(result){useGame.getState().notify(result);setNotice(result.ok?result.message??'Tour scheduled.':result.error);if(result.ok)setSelected([]);}
  };
  const mutate = (fn: (s: Sim) => ApiResult) => { const result=act(fn); if(result){useGame.getState().notify(result);setNotice(result.ok?result.message??'Done.':result.error);} };
  const locate = (r:LedgerRow) => {
    closeBusinessOverview(); closeLiveBook(); const s=useGame.getState(); s.setPlanningView('city');
    if(r.building){s.selectBuilding(r.building.id);s.requestCamera(w.lots[r.building.lotId].center);}
    else if(r.person){s.selectPerson(r.person.id);s.centreOnPerson(r.person.id);}
  };
  const assign = (b:Building) => {
    const teamId=gang.teamIds[0]; if(teamId==null){useGame.getState().notify('Promote a lieutenant first.');return;}
    openWeekSection('lieutenants'); const s=useGame.getState();s.selectTeam(teamId);s.beginOrder('runBusiness',teamId);s.updateJobCard({buildingIds:[b.id]});
  };
  const stamp = (r:AuditRecord) => 'W'+r.week+' '+WEEK_DAYS[dayIndex(r.minute,!!w.options.continuousTime)]+' '+weekTime24(r.minute,!!w.options.continuousTime);
  const badge = (r:LedgerRow) => {const j=jobs.find(j=>auditJobKey(j)===r.key);return j ? j.state==='queued'?'Queued (#'+(ordered.indexOf(j)+1)+')':j.state==='working'?'Auditing…':'Travelling…':finding(r.record);};
  const activeName=active?rows.find(r=>r.key===auditJobKey(active))?.name??w.people[active.targetPersonId??-1]?.name:undefined;
  const tourId=jobs[0]?.auditTourId;
  const completed = Object.values(w.specialistJobs??{}).filter(j=>j.type==='audit'&&j.gangId===gang.id&&j.state==='done'&&(tourId!=null?j.auditTourId===tourId:!jobs.length&&j.week===w.week)).length;
  const progress=active?.state==='working'&&accountant?Math.max(0,1-active.workLeft/auditWorkMinutes(accountant)):0;
  const b=current?.building,p=current?.person,t=current?.team;
  const net=owned.reduce((n,b)=>n+b.lastProfit-(b.state==='ceased'?businessCarryingCost(b):0),0)+protectedSites.reduce((n,b)=>n+(b.protection?.refusing?0:b.protection?.weekly??0),0)-Object.values(w.people).filter(p=>p.gangId===gang.id&&p.status!=='dead'&&p.role!=='boss').reduce((n,p)=>n+p.pay,0);
  const canAudit=!!accountant&&accountant.status==='active';
  return createPortal(<section className="business-overview" aria-label="Business Overview">
    <header className="business-header"><div><h1>Business Overview</h1><div>{owned.length} Owned · {protectedSites.length} Protected · {teams.length} Lieutenants · Est. net/wk {money(net)}</div></div>
      <div className="business-tour"><strong>{accountant?.name??'No accountant'} · {active?'Auditing stop '+(completed+1)+'/'+(completed+jobs.length)+': '+activeName:jobs.length?jobs.length+' stops queued':'Idle'}</strong><small>{gang.staffVehicles?.accountant?'🚘 '+VEHICLES[gang.staffVehicles.accountant].name:'On foot'} · {completed} completed {jobs.length?'on tour':'this week'}</small><progress value={progress} max={1}/><button disabled={!jobs.length} onClick={()=>mutate(s=>cancelAuditTour(s.world,gang.id))}>Cancel Tour</button></div>
      <button className="business-back" onClick={()=>{closeLiveBook();useGame.getState().setPlanningView('city');}}>BACK TO THE CITY [ESC]</button></header>
    {notice&&<div className="business-notice" role="status">{notice}<button onClick={()=>setNotice('')} aria-label="Dismiss message">×</button></div>}
    <div className="business-body"><main className="business-master"><nav className="business-filters">{FILTERS.map(f=><button key={f} aria-pressed={filter===f} onClick={()=>setFilter(f)}>{f}</button>)}<input aria-label="Search ledger" placeholder="Search…" value={search} onChange={e=>setSearch(e.target.value)}/></nav>
      <div className="business-bulk"><button onClick={()=>setSelected(eligible.filter(r=>r.record?.week!==w.week).map(r=>r.key))}>Select All Unaudited</button><button onClick={()=>setSelected(eligible.filter(r=>r.category==='Lieutenant Crew').map(r=>r.key))}>Select Lieutenants</button><button onClick={()=>setSelected([])}>Clear</button><button className="business-primary" disabled={!canAudit||!selectedRows.length} onClick={()=>run(selectedRows)}>Audit Selected ({selectedRows.length})</button></div>
      <div className="business-table-scroll"><table><thead><tr>{['','Name & Location','Category','Status','Responsible Person','Stock / Racket','Cashflow/wk','Last Audit'].map((h,i)=><th key={i}>{h}</th>)}</tr></thead><tbody>{shown.map(r=><tr key={r.key} className={current?.key===r.key?'selected':''} onClick={()=>setFocus(r.key)}>
        <td><input type="checkbox" aria-label={'Select '+r.name} disabled={!r.auditable||pending.has(r.key)} checked={selected.includes(r.key)&&!pending.has(r.key)} onClick={e=>e.stopPropagation()} onChange={e=>setSelected(old=>e.target.checked?[...new Set([...old,r.key])]:old.filter(k=>k!==r.key))}/></td>
        <td><button className="business-row-name" onClick={()=>setFocus(r.key)}>{r.category==='Lieutenant Crew'&&r.person&&<Avatar person={r.person} gang={gang} size={30}/>}<span><b>{r.name}</b><small>{r.location}</small></span></button></td><td>{r.category}</td><td>{r.status}</td><td>{r.responsible}</td><td>{r.stock}{r.lowStock&&<small className="business-low-stock">LOW STOCK</small>}</td><td>{money(r.cash)}</td><td><span className={'business-finding '+(pending.has(r.key)?'pending':r.record?.withheld||r.record?.estimated?'flagged':r.record?'clean':'')}>{badge(r)}</span>{r.record&&<small>{stamp(r.record)}</small>}</td>
      </tr>)}</tbody></table>{!shown.length&&<p>No matching ledger entries.</p>}</div></main>
    <aside className="business-inspector">{current?<><h2>{current.name}</h2><p>{current.location}</p><p><b>{current.category}</b> · {current.status}</p>
      {b&&b.ownerGangId===gang.id?<><h3>Premise accounts</h3><dl><dt>Last net profit</dt><dd>{money(b.lastProfit)}</dd><dt>Carrying cost if closed</dt><dd>{money(businessCarryingCost(b))}/wk</dd><dt>Current receipts</dt><dd>{money(b.interimIncome??0)}</dd><dt>Manager</dt><dd>{p?.name??'Unassigned'}</dd></dl>
      {p&&<p>Loyalty {p.loyalty} · Business {p.skills.business} · Organization {p.skills.organization}</p>}
      <h3>Stock & supply</h3><p>{goodsDeliverySummary(w,b)??'No active supply deliveries.'}</p>{([['Liquor',b.stock.liquor,b.typeId==='speakeasy'?40:b.typeId==='jazzClub'?20:0],['Meat',b.legalStock?.meat??0,b.typeId==='butchers'?25:b.typeId==='restaurant'?15:0],['Goods',b.stock.stolen+b.stock.counterfeit,0]] as const).map(([name,amount,usage])=><div key={name}><b>{name}: {amount}</b>{usage>0&&<small> · {usage}/wk {amount<usage?' · LOW STOCK':''}</small>}<progress max={Math.max(1,usage,amount)} value={amount}/></div>)}
      <button onClick={()=>assign(b)} disabled={!gang.teamIds.length}>Assign / Change Manager</button>{p&&<><button onClick={()=>mutate(s=>recallManager(s.world,gang.id,b.id))}>Recall / Demote to pool</button>{current.record?.withheld? <button className="business-danger" onClick={()=>{if(window.confirm('Sack '+p.name+'?'))mutate(s=>sackManager(s.world,gang.id,b.id));}}>Sack manager</button>:null}</>}
      </>:!b&&p&&t?<><Avatar person={p} gang={gang} size={72}/><h3>Crew accounts</h3><dl><dt>Loyalty</dt><dd>{p.loyalty}</dd><dt>Weekly pay</dt><dd>{money(p.pay)}</dd><dt>Crew headcount</dt><dd>{t.memberIds.length+1}</dd><dt>Scheduled tribute</dt><dd>{money(current.cash)}</dd></dl>
      <h3>Protection streams</h3>{protectedFor(t).map(site=><button key={site.id} className="business-stream" onClick={()=>setFocus('building:'+site.id)}>{placeName(w,site)} · {money(site.protection?.weekly??0)}</button>)}
      <button onClick={()=>mutate(s=>payCrewBonus(s.world,gang.id,p.id))}>Pay Bonus ($100)</button><button onClick={()=>{if(window.confirm('Disband '+t.name+' and demote '+p.name+'?'))mutate(s=>demote(s.world,gang.id,t.id));}}>Demote</button><button className="business-danger" onClick={()=>{if(window.confirm('Sack '+p.name+'?'))mutate(s=>sackPerson(s.world,gang.id,p.id));}}>Sack</button><button onClick={()=>{openWeekSection('lieutenants');useGame.getState().selectTeam(t.id);}}>Open in Crew Book</button>
      </>:b?<><h3>Protection account</h3><dl><dt>Weekly tribute</dt><dd>{money(b.protection?.weekly??0)}</dd><dt>Owner response</dt><dd>{b.protection?.refusing?'Refusing':'Paying'}</dd><dt>Grievance</dt><dd>{b.protection?.grievance??0}</dd><dt>Police presence</dt><dd>{w.blocks[b.blockId]?.policePresence??0}</dd></dl>{t&&<button onClick={()=>setFocus('person:'+t.lieutenantId)}>Collecting territory lieutenant</button>}</>:null}
      {current.auditable&&<><h3>Latest inspection</h3><b>{finding(current.record)}</b>{current.record&&<><p>{stamp(current.record)}</p><dl><dt>Gross booked</dt><dd>{money(current.record.gross)}</dd><dt>Declared</dt><dd>{money(current.record.declared)}</dd><dt>Withheld</dt><dd>{money(current.record.withheld)}</dd></dl>{current.record.estimated&&<p>Estimated risk based on current handling; no withheld receipts confirmed.</p>}</>}
      <button className="business-primary" disabled={!canAudit||pending.has(current.key)} onClick={()=>run([current])}>{b?'Audit Premise':'Audit Lieutenant'}</button></>}
      <button onClick={()=>locate(current)}>Locate {b?'Premise':'Lieutenant'} on 3D Street</button>
      </>:<p>Select a premise or lieutenant to inspect its ledger.</p>}</aside></div>
    </section>,document.body);
}
