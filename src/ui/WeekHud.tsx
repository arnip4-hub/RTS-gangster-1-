import { MoneyRoll } from './MoneyRoll';
import { useEffect, useRef, useState } from 'react';
import {
  LIVE_ALERT_MAX_VISIBLE,
  LIVE_ALERT_TTL_MS,
  act,
  liveSpatialAlerts,
  useGame,
} from '../app/store';
import { streetRoster } from '../app/streetRoster';

/** The HUD redraws five times a second; the roster walks the whole city, so
 * one result serves for 400 ms (a new street order shows within that). */
let rosterCache: { w: WorldState; gangId: number; at: number; roster: ReturnType<typeof streetRoster> } | null = null;
function rosterFor(w: WorldState, gang: Gang): ReturnType<typeof streetRoster> {
  const now = performance.now();
  if (rosterCache && rosterCache.w === w && rosterCache.gangId === gang.id && now - rosterCache.at < 400) return rosterCache.roster;
  rosterCache = { w, gangId: gang.id, at: now, roster: streetRoster(w, gang) };
  return rosterCache.roster;
}
let loadoutCache: { w: WorldState; gangId: number; week: number; minute: number; sig: string; loadout: ReturnType<typeof allocateGangWeapons> } | null = null;
function gangLoadoutFor(w: WorldState, gang: Gang): ReturnType<typeof allocateGangWeapons> {
  const prefSig = Object.values(w.people).filter(p => p.gangId === gang.id && p.preferredWeapon != null).map(p => `${p.id}:${p.preferredWeapon}`).join(',');
  const sig = `${Object.values(gang.weapons).join(',')}|${gang.teamIds.map(id => Object.values(w.teams[id]?.weapons ?? {}).join(',')).join(';')}|${prefSig}`;
  if (loadoutCache && loadoutCache.w === w && loadoutCache.gangId === gang.id && loadoutCache.week === w.week && loadoutCache.minute === w.minute && loadoutCache.sig === sig) {
    return loadoutCache.loadout;
  }
  const loadout = allocateGangWeapons(w, gang.id);
  loadoutCache = { w, gangId: gang.id, week: w.week, minute: w.minute, sig, loadout };
  return loadout;
}
import { audio } from '../audio/audio';
import { ORDERS, WEAPONS } from '../sim/constants';
import { cargoActivity } from '../sim/cargo';
import { restingStatus } from '../sim/transport';
import type { Gang, LiveAlertKind, MessageCategory, Person, SimMessage, WorldState } from '../sim/types';
import type { OverlayKind } from '../render/scene';
import { allocateGangWeapons } from '../sim/weapons';
import { streetLocation } from '../sim/cityLayout';
import { dayIndex } from '../sim/world';
import { VIEW_ZOOM, viewForZoom, type CityViewMode } from '../render/viewModes';
import { cameraApi } from './CityView';
import { Icon } from './common';
import { InterfaceButton, WindowHeading } from './InterfaceControls';
import { MapAccess } from './MapAccess';
import { closeLiveBook, openWeekSection, RTS_BOOK_LINKS } from './weekQuickNavigation';
import { RightSheet } from './organizer/RightSheet';
import { HoodsCommandBar } from './HoodsCommandBar';
import { BusinessOverview } from './BusinessOverview';
import { Minimap } from './Minimap';
import { TaggedWindow } from './TaggedWindow';
import { TutorialPanel } from './TutorialPanel';
import { WeekClock, weekTime, weekTime24, WEEK_DAYS } from './WeekClock';
import './interface.css';
import './hud.css';
import { HudMenu } from './HudMenu';
import { buildingList } from '../sim/entityLists';
import { personListIds, togglePersonList, type PersonListKind } from '../sim/personLists';
import { personMapPosition } from '../sim/mapIntel';

const CATEGORIES:Record<MessageCategory,{name:string;short:string;key:string}>={
  combat:{name:'Combat messages',short:'Combat',key:'F5'},
  police:{name:'Gangsters and Police messages',short:'Police',key:'F6'},
  failed:{name:'Failed Order messages',short:'Failed',key:'Shift+F7'},
  waiting:{name:'Waiting and Priority messages',short:'Waiting',key:'F8'},
};
const OVERLAYS:{id:OverlayKind;label:string;caption:string}[]=[
  {id:'territory',label:'Territory',caption:'Turf'},
  {id:'lieutenant',label:'Lieutenant’s area',caption:'Lt. area'},
  {id:'landValue',label:'Land value',caption:'Value'},
  {id:'security',label:'Security',caption:'Security'},
  {id:'hostility',label:'Hostility',caption:'Hostility'},
  {id:'crime',label:'Crime hot spots',caption:'Crime'},
  {id:'events',label:'Recent events',caption:'Events'},
];
function currentOrder(p:Person,w:WorldState) {
  const staff = Object.values(w.specialistJobs ?? {}).find(j => j.actorId === p.id && j.week === w.week && ['travelling', 'working'].includes(j.state));
  if (staff) return staff.paused ? 'Waiting' : staff.type === 'audit' ? 'Audit' : staff.type === 'bribeOfficials' ? 'Bribe Officials' : staff.type === 'investigateCrime' ? 'Investigate case' : 'Employ Police';
  if (p.tramTrip?.phase === 'riding') return 'Riding tram';
  if (p.tramTrip?.phase === 'waiting') return 'Waiting for tram';
  if(p.streetOrder)return p.streetOrder.type==='hideOut'&&p.buildingId!=null?'Laying low':p.streetOrder.type==='enterBuilding'&&p.buildingId!=null?'Inside building':({goTo:'Go to',enterBuilding:'Entering building',hideOut:'Going to ground',guard:'Guard',patrol:'Patrol',kill:'Kill',assault:'Assault',tail:'Tail',boardVehicle:'Boarding car',pickUp:'Picking up'} as const)[p.streetOrder.type];
  const order=p.orderId==null?null:w.orders[p.orderId];
  return order?.state==='waiting'?(order.businessHold?order.businessHold.label:'Waiting'):cargoActivity(w,p)??(order?ORDERS[order.type].name:restingStatus(w,p));
}
const ALERT_LABELS: Record<LiveAlertKind, string> = {
  gunfight: 'Gunfight',
  buildingAttack: 'Premise Attacked',
  hijack: 'Truck Hijack',
  lawRaid: 'Police / FBI',
  kidnap: 'Kidnapping',
  skimming: 'Audit Alert',
  diplomacy: 'Diplomacy',
};
function alertHeading(m: SimMessage): string {
  if (m.alertKind) return ALERT_LABELS[m.alertKind];
  if (m.category === 'police') return 'Police Alert';
  if (m.category === 'combat') return 'Street Incident';
  return 'Incident';
}
export function WeekHud() {
  const sim=useGame(s=>s.sim)!;
  const organizerOpen=useGame(s=>s.organizerOpen);
  const businessOpen=useGame(s=>s.businessOverviewOpen);
  const armoryOpen=useGame(s=>s.armoryRosterOpen);
  const paused=useGame(s=>s.paused);
  const organizerTab=useGame(s=>s.organizerTab);
  const sheet=useGame(s=>s.sheet);
  const weekPlanOpen=useGame(s=>s.weekPlanOpen);
  const filter=useGame(s=>s.messageFilter), override=useGame(s=>s.messageOverride);
  const messageBox=useGame(s=>s.messageBox), taggedIds=useGame(s=>s.taggedPersonIds);
  const dismissedAlertIds=useGame(s=>s.dismissedAlertIds);
  const autoCut=useGame(s=>s.autoLowerRoofs), overlays=useGame(s=>s.overlays);
  const setMessageBox=useGame(s=>s.setMessageBox);
  useGame(s=>s.version);
  const [view,setView]=useState<CityViewMode>('street');
  const [removed,setRemoved]=useState(false),[flipped,setFlipped]=useState(false);
  const [rosterOpen,setRosterOpen]=useState(false),[rosterMode,setRosterMode]=useState<'people'|'orders'>('people');
  const [listsOpen,setListsOpen]=useState(false);
  const [messageId,setMessageId]=useState<number|null>(null);
  // The street under the view, in the original's words (manual p.74).
  const [place,setPlace]=useState('');
  const [flashes,setFlashes]=useState<MessageCategory[]>([]);
  const [alertNow,setAlertNow]=useState(()=>Date.now());
  // Messages already in a loaded city are not news: no sirens or slow-down for them.
  const lastMessage=useRef(sim.world.messages.at(-1)?.id??0);
  const hudBootMessageId=useRef(sim.world.messages.at(-1)?.id??0);
  const alertSeenAt=useRef<Map<number,number>>(new Map());
  const w=sim.world,gang=sim.playerGang,roster=rosterFor(w,gang),loadout=rosterOpen?gangLoadoutFor(w,gang):null;
  const state=useGame.getState;
  const worldRef=useRef(w);worldRef.current=w;
  useEffect(()=>{
    const sync=()=>{const city=cameraApi.ref;if(city){setView(useGame.getState().weekPlanOpen?'plan':viewForZoom(city.getZoom()));setRemoved(city.areBuildingsRemoved());setFlipped(city.isFlipped());setPlace(streetLocation(worldRef.current,cameraApi.hoverPoint??city.getTarget()));}};
    sync();const timer=window.setInterval(sync,150);return ()=>clearInterval(timer);
  },[]);
  const latest=w.messages.at(-1)?.id??0;
  useEffect(()=>{
    if(latest<=lastMessage.current){lastMessage.current=latest;return;}
    const fresh=w.messages.filter(m=>m.id>lastMessage.current);lastMessage.current=latest;
    if(!fresh.length)return;
    if(fresh.some(m=>m.sound==='gunshot'))audio.gunshot();
    else if(fresh.some(m=>m.category==='combat'))audio.alert();
    else if(fresh.some(m=>m.category==='police'))audio.siren();
    else if(fresh.some(m=>m.category==='failed'||m.alertKind==='diplomacy'))audio.alert();
    if(!override && fresh.some(m=>filter[m.category]))state().setSpeed(1);
    setFlashes([...new Set(fresh.map(m=>m.category))]);
  },[latest,w.messages,override,filter]);
  useEffect(()=>{if(!flashes.length)return;const timer=window.setTimeout(()=>setFlashes([]),5000);return ()=>clearTimeout(timer);},[flashes]);
  useEffect(()=>{setMessageId(null);},[messageBox]);
  const nowStamp=Date.now();
  if(latest<hudBootMessageId.current){hudBootMessageId.current=0;alertSeenAt.current.clear();}
  const spatialAlerts=liveSpatialAlerts(w,dismissedAlertIds).filter(m=>m.id>hudBootMessageId.current);
  for(const m of spatialAlerts){if(!alertSeenAt.current.has(m.id))alertSeenAt.current.set(m.id,nowStamp);}
  if(alertSeenAt.current.size>200){
    const liveIds=new Set(w.messages.map(m=>m.id));
    for(const id of alertSeenAt.current.keys()){
      if(!liveIds.has(id)||alertSeenAt.current.size>200)alertSeenAt.current.delete(id);
    }
  }
  const activeAlerts=spatialAlerts
    .filter(m=>Math.max(alertNow,nowStamp)-(alertSeenAt.current.get(m.id)??nowStamp)<LIVE_ALERT_TTL_MS)
    .slice(0,LIVE_ALERT_MAX_VISIBLE);
  useEffect(()=>{
    if(!activeAlerts.length)return;
    const timer=window.setInterval(()=>setAlertNow(Date.now()),1000);
    return ()=>clearInterval(timer);
  },[activeAlerts.length]);
  const messages=w.messages.filter(m=>m.category===messageBox).slice().reverse();
  const messageIndex=Math.max(0,messages.findIndex(m=>m.id===messageId));
  const message=messages[messageIndex];
  const counts={combat:0,police:0,failed:0,waiting:0};
  for(const m of w.messages)counts[m.category]++;
  const zoom=(mode:CityViewMode)=>{state().setWeekPlanOpen(mode==='plan');setView(mode);cameraApi.ref?.setZoom(VIEW_ZOOM[mode]);};
  const watch=(p:Person)=>{state().selectPerson(p.id);state().centreOnPerson(p.id);};
  // A roster crew is already filtered to people currently out in the city.
  // Send all of them to one destination without first opening each person's
  // tagged window. The map click still goes through the normal live-order API.
  const moveCrew=(people:Person[],name:string)=>{
    const personIds=people.filter(p=>p.status==='active'&&p.gangId===gang.id).map(p=>p.id);
    if(!personIds.length){state().notify(`${name} has nobody available to move.`);return;}
    state().setPickMode({kind:'streetOrder',orderType:'goTo',personIds});
    state().notify(`Click where ${name} should go.`);
  };
  const eventView=(m:typeof message|undefined)=>{
    if(!m)return;
    const site=m.buildingId!=null?w.buildings[m.buildingId]:undefined;
    const targetPos=m.pos??(site?w.lots[site.lotId]?.center:null);
    if(targetPos)state().requestCamera(targetPos);
    if(site){
      state().selectBuilding(site.id);
      if(m.personId!=null&&w.people[m.personId]?.role==='owner')state().tagPerson(m.personId);
    }else if(m.personId!=null){
      state().selectPerson(m.personId);
    }
  };
  const mapToggle = () => { if (organizerOpen) closeLiveBook(); else zoom(weekPlanOpen ? 'street' : 'plan'); };
  const sidebarFooter = <div className="rts-sidebar-footer">
    <div className="rts-people-strip">          <InterfaceButton label="Tagged Characters" icon="groups/personnel" caption="People" count={roster.count} aria-expanded={rosterOpen} aria-controls="street-roster-window" onClick={()=>setRosterOpen(!rosterOpen)}/>
          <InterfaceButton label="Person lists" glyph="☷" caption="Lists"
            count={(gang.watchPersonIds?.length??0)+(gang.hitPersonIds?.length??0)} aria-expanded={listsOpen}
            aria-controls="person-lists-window" onClick={()=>setListsOpen(!listsOpen)}/>
          <InterfaceButton label="Clear Tagged Windows" glyph="×" caption="Untag" disabled={!taggedIds.length} onClick={()=>state().clearTaggedWindows()}/>
</div>
    {!weekPlanOpen && <div className="week-minimap"><Minimap size={154}/>
      <div className="rts-minimap-controls"><button onClick={mapToggle} title="City Map (M)">Map</button>          <InterfaceButton label="Center on Headquarters" glyph="⌂" caption="HQ" onClick={()=>{
            const hq=buildingList(w).find(b=>b.ownerGangId===gang.id&&b.isHQ);
            if(hq)state().requestCamera(w.lots[hq.lotId].center);
          }}/>
</div>
    </div>}
  </div>;
  return <div className="classic-hud">
    {businessOpen && <BusinessOverview/>}
    <header className="rts-top-bar">
      <div className="desk-title" title={gang.name}><small>New Temperance</small><strong>{gang.name}</strong></div>
      <div className="desk-clock"><small>Week {w.week} · {WEEK_DAYS[dayIndex(w.minute,true)]}</small>
        <strong>{weekTime24(w.minute,true)}</strong> {paused && <span>Paused</span>}
      </div>
      <WeekClock/>
      <div className="desk-safe"><small>Safe</small><strong><MoneyRoll value={gang.cash}/></strong></div>
      {weekPlanOpen || organizerOpen
        ? <MapAccess className="rts-find" label="Find [F]"/>
        : <div className="desk-count"><small>Deployed</small><strong>{roster.count} active</strong></div>}
      <nav className="desk-shortcuts" aria-label="Organizer shortcuts">
        <button aria-pressed={organizerOpen} onClick={()=>organizerOpen?closeLiveBook():openWeekSection('lieutenants')}>
          <Icon name="tabs/lieutenants" size={18}/>Book <kbd>O</kbd>
        </button>
        <button aria-pressed={armoryOpen} title="HQ Armory, Garage, Guard Roster & Recruits (I)"
          onClick={()=>state().openArmoryRoster()}>
          Armory &amp; Roster <kbd>I</kbd>
          {gang.recruitIds.length > 0 && <b className="desk-count-badge">{gang.recruitIds.length}</b>}
        </button>
        <button title="Business Overview (B / F7)" aria-pressed={businessOpen} onClick={()=>openWeekSection('businesses')}>
          <Icon name="orders/runBusiness" size={18}/>Businesses <kbd>B</kbd>
        </button>
        <HudMenu label="☰ Menu" className="desk-menu">
          {RTS_BOOK_LINKS.filter(({id})=>id!=='lieutenants' && id!=='businesses').map(({id,label})=>
            <button key={id} aria-pressed={organizerOpen && organizerTab===id} onClick={()=>openWeekSection(id)}>{label}</button>)}
          <button onClick={()=>openWeekSection('maps')}>City reports</button>
          <button onClick={mapToggle}>City map [M]</button>
          <button onClick={()=>state().setHelpOpen(true)}>Help [?]</button>
          <button onClick={()=>openWeekSection('options')}>Options</button>
          <button onClick={()=>state().setQuitPrompt(true)}>Exit [Ctrl+Q]</button>
        </HudMenu>
      </nav>
    </header>
    <HoodsCommandBar sidebarFooter={sidebarFooter}/>
    {!organizerOpen && !weekPlanOpen && <>
      <div className={`rts-camera-pill${sheet?' sheet-open':''}`} aria-label="3D camera controls">
        <InterfaceButton label="Street View" icon="orders/explore" caption="Street" aria-pressed={view==='street'} title="Street View (Page Up)" onClick={()=>zoom('street')}/>
        <InterfaceButton label="Rooftop View" glyph="▱" caption="Rooftop" aria-pressed={view==='roof'} title="Rooftop View (Home)" onClick={()=>zoom('roof')}/>
        <MapAccess className="rts-find" label="Find [F]"/>
        <HudMenu label="View" persistent>
        <InterfaceButton label="Automatic cutaway" icon="orders/setUpBusiness" caption="Cutaway" aria-pressed={autoCut} onClick={()=>state().setAutoLowerRoofs(!autoCut)}/>
        <InterfaceButton label={removed?'Restore buildings':'Remove buildings'} icon="orders/buyPremises" caption={removed?'Restore':'Remove'} aria-pressed={removed} title="Remove or restore buildings (Shift+B)" onClick={()=>cameraApi.ref?.toggleBuildingsRemoved()}/>
        <InterfaceButton label="Reverse view" glyph="↔" caption="Reverse" aria-pressed={flipped} title="Reverse view (Shift+F)" onClick={()=>cameraApi.ref?.flipView()}/>
        </HudMenu>
      </div>
      {view==='roof' && <div className="rts-roof-overlays">{OVERLAYS.map(o=><InterfaceButton key={o.id} label={o.label} icon={`overlays/${o.id}`} caption={o.caption} aria-pressed={overlays.includes(o.id)} onClick={()=>state().toggleOverlay(o.id)}/>)}
            <InterfaceButton label="Clear overlays" glyph="∅" caption="Clear" onClick={()=>state().setOverlays([])}/>
</div>}
      {!businessOpen && activeAlerts.length>0 && <aside className={`rts-live-alerts${sheet?' sheet-open':''}`} aria-label="Live event alerts">
        {activeAlerts.map((m,idx)=>{
          const ageMs=Math.max(alertNow,nowStamp)-(alertSeenAt.current.get(m.id)??nowStamp);
          const fading=ageMs>=LIVE_ALERT_TTL_MS-3000;
          return <div key={m.id} role="button" tabIndex={0}
            className={`rts-alert-toast${fading?' is-fading':''}`}
            data-kind={m.alertKind??m.category}
            title={m.alertKind==='diplomacy'?'Click to open Diplomacy in the Organizer (Space)':'Click to jump camera to incident (Space)'}
            onClick={()=>{if(state().focusAlert(m.id)&&m.alertKind!=='diplomacy'){setView('street');cameraApi.ref?.setZoom(VIEW_ZOOM.street);}}}
            onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();if(state().focusAlert(m.id)&&m.alertKind!=='diplomacy'){setView('street');cameraApi.ref?.setZoom(VIEW_ZOOM.street);}}}}>
            <div className="rts-alert-toast-head">
              <span className="rts-alert-kind">{alertHeading(m)}</span>
              <time>{weekTime24(m.minute,!!w.options.continuousTime)}</time>
              {idx===0 && <kbd className="rts-alert-space" title="Press Space to jump to latest incident">[Space]</kbd>}
              <button type="button" className="rts-alert-dismiss" aria-label="Dismiss alert" title="Dismiss alert"
                onClick={e=>{e.stopPropagation();state().dismissAlert(m.id);}}>×</button>
            </div>
            <p className="rts-alert-toast-body">{m.text}</p>
          </div>;
        })}
      </aside>}
      <span className="rts-street-address" title={place}>{place}</span>
    </>}
    {!organizerOpen && <HudMenu className={`desk-reports${sheet?' sheet-open':''}`} persistent
      label={<><Icon name="tabs/newspaper" size={18}/> Reports
        <span className={flashes.length?'message-flash':''} title={w.messages.at(-1)?.text}>{w.messages.at(-1)?.text ?? 'All clear'}</span></>}>
      <div className="report-categories">{(Object.keys(CATEGORIES) as MessageCategory[]).map(c=><InterfaceButton key={c} label={CATEGORIES[c].name} icon={`messages/${c}`} caption={CATEGORIES[c].short} count={counts[c]}
            className={flashes.includes(c)?'message-flash':''} aria-pressed={messageBox===c} title={`${CATEGORIES[c].name} (${CATEGORIES[c].key}); right-click to view latest event`}
            onClick={()=>{setMessageBox(c);setMessageId(null);}} onContextMenu={e=>{e.preventDefault();eventView(w.messages.filter(m=>m.category===c).at(-1));}}/>) }</div>
      <small>Slow time on reports · override</small>
        <div className="rts-alert-rules" role="group" aria-label="Slow time on reports">
          {(Object.keys(CATEGORIES) as MessageCategory[]).map(c=><button key={c} aria-label={`Slow time for ${CATEGORIES[c].short}`} aria-pressed={filter[c]} className={flashes.includes(c)?'message-flash':''}
            title={`${CATEGORIES[c].short} — ${filter[c]?'disable':'enable'} slowing time`} onClick={()=>state().toggleMessageFilter(c)}><Icon name={`messages/${c}`} size={14}/></button>)}
          <button aria-label="Message Override" aria-pressed={override} title="Override — keep accelerated time" onClick={()=>state().toggleMessageOverride()}><Icon name="hud/override" size={14}/></button>
        </div>
    </HudMenu>}
    <div className="week-windows">
      {taggedIds.map(id=><TaggedWindow key={id} id={id}/>)}
      {listsOpen && <section id="person-lists-window" className="interface-window street-list" aria-label="Person lists">
        <WindowHeading title="Person lists" onClose={()=>setListsOpen(false)}/>
        <div className="street-list-content">
          {(['watch','hit'] as PersonListKind[]).map(kind=><div className="street-list-group" key={kind}>
            <div className="street-list-heading"><b>{kind==='watch'?'Watch list':'Hit list'}</b>
              <span>{personListIds(w,gang.id,kind).length}</span></div>
            {personListIds(w,gang.id,kind).map(id=>{
              const p=w.people[id],pos=p?.status==='active'||p?.status==='beaten'?personMapPosition(w,gang.id,p):null;
              return p && <div key={id} className="person-list-entry">
                <button disabled={!pos} onClick={()=>{state().selectPerson(id);state().requestCamera(pos!);}}>
                  {p.name} <small>{p.status==='active'?'':p.status}</small>
                </button>
                {kind==='hit' && <button disabled={p.status!=='active'||!gang.teamIds.length}
                  title={`Prepare a Kill order against ${p.name}`}
                  onClick={()=>{
                    const game=state();game.setTab('lieutenants');game.beginOrder('kill',gang.teamIds[0]);
                    game.updateJobCard({personId:id});game.setOrganizerOpen(true);setListsOpen(false);
                  }}>Plan</button>}
                <button aria-label={`Remove ${p.name} from ${kind} list`}
                  onClick={()=>state().notify(act(s=>togglePersonList(s.world,gang.id,id,kind)))}>×</button>
              </div>;
            })}
            {!personListIds(w,gang.id,kind).length && <p className="street-list-summary">No people on this list.</p>}
          </div>)}
          <p className="street-list-summary">The hit list records targets; give a Kill order separately.</p>
        </div>
      </section>}
      <div className="week-tutorial"><TutorialPanel/></div>
      {rosterOpen && <section id="street-roster-window" className="interface-window street-list" aria-label="Tagged characters">
        <WindowHeading title="Tagged Characters" onClose={()=>setRosterOpen(false)}/>
        <div className="street-list-summary">On the streets · {roster.count}</div>
        <div className="street-list-content">
          {!roster.count && <p>Nobody deployed. The boss and indoor staff are not counted.</p>}
          {roster.groups.map(group=><div className="street-list-group" key={group.key}>
            <div className="street-list-heading"><b>{group.name}</b><div className="street-list-heading-actions"><span>{group.people.length}{group.team?` of ${group.crewSize}`:''} deployed</span>{group.team&&<button className="street-team-move" title={`Order every deployed member of ${group.name} to move`} onClick={()=>moveCrew(group.people,group.name)}>Move crew</button>}</div></div>
            {group.people.map(p=>{
              const weapon=loadout?.get(p.id),order=currentOrder(p,w),role=p.role==='lieutenant'?'Lieutenant':p.role==='accountant'?'Accountant':p.role==='lawyer'?'Lawyer':'Hood';
              return <button key={p.id} className={`street-list-person${group.team&&p.id!==group.team.lieutenantId?' subordinate':''}`} aria-pressed={taggedIds.includes(p.id)}
                title={`${p.name} · ${role} · ${order} · ${weapon?WEAPONS[weapon].name:'Unarmed'}`} onClick={()=>watch(p)}>
                <Icon name={p.role==='accountant'?'roles/accountant':p.role==='lawyer'?'roles/lawyer':weapon?`weapons/${weapon}`:'skills/fists'} size={20}/>
                <span><b>{rosterMode==='people'?p.name:order}</b><small>{rosterMode==='people'?role:p.name}</small></span>
              </button>;
            })}
          </div>)}
        </div>
        <footer className="interface-window-tabs">
          <button aria-pressed={rosterMode==='people'} onClick={()=>setRosterMode('people')}>People</button>
          <button aria-pressed={rosterMode==='orders'} onClick={()=>setRosterMode('orders')}>Orders</button>
        </footer>
      </section>}
    </div>
    {sheet && !organizerOpen && <RightSheet/>}
    {messageBox && <section className="interface-window message-window" aria-label="Message Box">
      <WindowHeading title={CATEGORIES[messageBox].name} onClose={()=>setMessageBox(null)}/>
      <div className="message-paper" aria-live="polite">{message?<><time>{WEEK_DAYS[dayIndex(message.minute,!!w.options.continuousTime)]} · {weekTime(message.minute,!!w.options.continuousTime)}</time><p>{message.text}</p></>:<p>Nothing to report.</p>}</div>
      <footer className="message-navigation">
        <button aria-label="Most recent message" title="Most recent message" disabled={!message||messageIndex===0} onClick={()=>setMessageId(null)}>«</button>
        <button aria-label="Newer message" title="Newer message" disabled={!message||messageIndex===0} onClick={()=>setMessageId(messages[messageIndex-1].id)}>‹</button>
        <span>{messages.length?messageIndex+1:0} / {messages.length}</span>
        <button aria-label="Older message" title="Older message" disabled={!message||messageIndex===messages.length-1} onClick={()=>setMessageId(messages[messageIndex+1].id)}>›</button>
        <button aria-label="Earliest message" title="Earliest message" disabled={!message||messageIndex===messages.length-1} onClick={()=>setMessageId(messages.at(-1)!.id)}>»</button>
        <button disabled={!message||(!message.pos&&message.personId==null&&message.buildingId==null)} onClick={()=>eventView(message)}>View event</button>
        {messageBox==='police' && <button onClick={()=>{openWeekSection('lawyer');setMessageBox(null);}}>Investigations</button>}
        <button disabled={!message} title="Remove this report from the message box" onClick={()=>{
          if(message){w.messages=w.messages.filter(m=>m.id!==message.id);state().bump();}
          setMessageId(null);
        }}>Clear</button>
      </footer>
    </section>}
  </div>;
}
