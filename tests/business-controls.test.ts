import {describe,it,expect} from 'vitest';
import {defaultGameOptions} from '../src/app/newGame';
import {Sim} from '../src/sim/sim';
import {minuteRate} from '../src/sim/constants';
import {campaignMinute, weekDuration} from '../src/sim/calendar';
import {quoteBuildingSale,setTrading,shutdownBuilding,sellBuilding} from '../src/sim/api';
import {financeNet,openFinances,receiveCash} from '../src/sim/finances';
import {weeklyEconomy} from '../src/sim/systems/economy';
import {buildingValue} from '../src/sim/execution';
import {addCaseEvidence, ensurePoliceFile} from '../src/sim/caseEvidence';
import {raidRtsSite} from '../src/sim/fbiRts';
import {buildingDoor} from '../src/sim/world';

function fixture() {
  const sim=new Sim({...defaultGameOptions(),seed:404,citySize:10,startMoney:100_000});
  const w=sim.world,g=sim.playerGang;
  w.orders={};for(const t of Object.values(w.teams)){t.orderIds=[];t.timeUsed=0;}
  const hq=Object.values(w.buildings).find(b=>b.ownerGangId===g.id&&b.isHQ)!;
  const manager=w.people[hq.managerId!];
  hq.managerId=null;
  // Set HQ aside (`ceased` / `$0` profit & `$0` carrying cost via `'office'` placeholder or non-owned)?
  // Better: keep HQ trading with $0 base profit effect on ceased-shop tests by giving `g` an ordinary non-HQ cafe with `manager`,
  // while `hq` stays `trading` (`closedSiteUpkeep === 0` while `hq.state === 'trading'`).
  const b=Object.values(w.buildings).find(site=>!site.isHQ&&site.ownerGangId==null&&site.protection==null&&site.cls==='commercial'&&site.hidesId==null)!;
  b.ownerGangId=g.id;b.hidesId=null;b.typeId='cafe';b.cls='commercial';b.state='trading';
  b.managerId=manager.id;manager.buildingId=b.id;manager.pos={...w.lots[b.lotId].center};
  b.stock={liquor:0,stolen:0,counterfeit:0};
  b.knowledge[g.id]=4;
  // Isolate `b`'s legal income/upkeep from HQ restaurant trading profit during weeklyEconomy checks.
  hq.typeId='office';hq.cls='illegal';
  for(const p of Object.values(w.people))if(p.gangId===g.id){p.pay=0;p.payDemand=0;}
  manager.pay=200;manager.payDemand=200;
  return {sim,w,g,b,manager};
}
function settle(sim:Sim) {sim.launchWeek();sim.world.minute=weekDuration(sim.world)-1;sim.advance(1/minuteRate(),1);}

describe('business costs and confirmed offers',()=>{
  it('charges the ceased cafe its site cost and manager wage, with no income or goods sales',()=>{
    const s=fixture();s.b.stock.counterfeit=2;setTrading(s.w,s.g.id,s.b.id,false);const cash=s.g.cash;
    weeklyEconomy(s.w,s.sim.rng);
    expect(s.g.lastWeekIncome.legal).toBe(0);expect(s.b.lastProfit).toBe(0);expect(s.b.stock.counterfeit).toBe(2);
    expect(s.g.finances!.costs.wages).toBe(200);expect(s.g.finances!.costs.upkeep).toBe(31);
    expect(s.g.finances!.closedSiteUpkeep).toBe(31);
    expect(s.g.cash).toBe(cash-231);expect(s.g.finances!.taxableProfit).toBe(-231);
    expect(s.g.finances!.openingCash+financeNet(s.g.finances!)).toBe(s.g.cash);
  });
  it('retains site costs throughout a saved cease/restart week and deducts them before tax',()=>{
    const s=fixture();setTrading(s.w,s.g.id,s.b.id,false);setTrading(s.w,s.g.id,s.b.id,true);
    receiveCash(s.w,s.g,'legal',1000);const restored=Sim.fromSave(structuredClone(s.w));settle(restored);
    const g=restored.playerGang,report=g.lastFinanceReport!;
    expect(report.income.legal).toBe(1000);expect(report.costs.upkeep).toBe(31);
    expect(report.taxableProfit).toBe(769);expect(report.costs.tax).toBe(185);
    expect(restored.world.buildings[s.b.id].state).toBe('trading');
    expect(report.openingCash+financeNet(report)).toBe(report.closingCash);
    const second=Sim.fromSave(structuredClone(restored.world));settle(second);
    expect(second.playerGang.lastFinanceReport!.closedSiteUpkeep).toBe(0);
    expect(second.playerGang.lastFinanceReport!.income.legal).toBeGreaterThan(0);
  });
  it('reports only the carrying costs actually paid when cash is short',()=>{
    const s=fixture();setTrading(s.w,s.g.id,s.b.id,false);s.g.cash=120;openFinances(s.w,s.g);weeklyEconomy(s.w,s.sim.rng);
    expect(s.g.finances!.costs.wages).toBe(100);expect(s.g.finances!.costs.upkeep).toBe(16);expect(s.g.cash).toBe(4);
    expect(s.g.finances!.closedSiteUpkeep).toBe(16);
  });
  it.each(['shutdown','sell'] as const)('stops site costs after %s while still paying the former manager',action=>{
    const s=fixture();setTrading(s.w,s.g.id,s.b.id,false);
    expect((action==='shutdown'?shutdownBuilding:sellBuilding)(s.w,s.g.id,s.b.id).ok).toBe(true);
    const cash=s.g.cash;weeklyEconomy(s.w,s.sim.rng);
    expect(s.g.finances!.costs.upkeep).toBe(0);expect(s.g.cash).toBe(cash-200);
  });
  it('does not accept an old price after the property value changes',()=>{
    const s=fixture(),offer=buildingValue(s.w,s.b);s.w.blocks[s.b.blockId].landValue+=10;
    const before=structuredClone(s.w);
    expect(sellBuilding(s.w,s.g.id,s.b.id,offer).ok).toBe(false);expect(s.w).toEqual(before);
  });
  it('quotes without changing the world and accepts that exact price only once',()=>{
    const s=fixture(),before=structuredClone(s.w),offer=quoteBuildingSale(s.w,s.g.id,s.b.id);
    expect(s.w).toEqual(before);expect(offer.ok).toBe(true);if(!offer.ok)throw Error(offer.error);
    const cash=s.g.cash;s.b.acquisitionCost=offer.value-100;
    expect(sellBuilding(s.w,s.g.id,s.b.id,offer.value).ok).toBe(true);
    expect(s.g.cash).toBe(cash+offer.value);expect(s.g.finances!.taxableProfit).toBe(100);
    expect(s.b.managerId).toBeNull();expect(s.manager.buildingId).toBeNull();
    expect(s.g.poolIds.filter(id=>id===s.manager.id)).toHaveLength(1);
    const after=structuredClone(s.w);expect(sellBuilding(s.w,s.g.id,s.b.id,offer.value).ok).toBe(false);expect(s.w).toEqual(after);
  });
  it.each(['ownership','hidden','illegal','hq','damage'] as const)('invalidates an offer after %s changes',change=>{
    const s=fixture(),offer=quoteBuildingSale(s.w,s.g.id,s.b.id);if(!offer.ok)throw Error(offer.error);
    if(change==='ownership')s.b.ownerGangId=null;
    if(change==='hidden')s.b.hidesId=Object.values(s.w.buildings).find(b=>b.ownerGangId===s.g.id&&b.isHQ)!.id;
    if(change==='illegal')s.b.cls='illegal';
    if(change==='hq')s.b.isHQ=true;
    if(change==='damage')s.b.state='damaged';
    const before=structuredClone(s.w);expect(sellBuilding(s.w,s.g.id,s.b.id,offer.value).ok).toBe(false);expect(s.w).toEqual(before);
  });
  it('uses the damage discount in the displayed offer and accepted sale',()=>{
    const s=fixture();s.b.state='damaged';const expected=Math.round(buildingValue(s.w,s.b)*.4),cash=s.g.cash;
    expect(quoteBuildingSale(s.w,s.g.id,s.b.id)).toEqual({ok:true,value:expected});
    expect(sellBuilding(s.w,s.g.id,s.b.id,expected).ok).toBe(true);expect(s.g.cash).toBe(cash+expected);
  });
  it('retains carrying costs after a federal closure until the operation is shut down',()=>{
    const s=fixture();s.b.stock.stolen=10;
    const agent=s.w.people[s.w.fbiIds[0]],door=buildingDoor(s.w,s.b),now=campaignMinute(s.w);
    agent.status='active';agent.buildingId=null;agent.pos={...door};agent.streetOrder=null;
    const crime={id:s.w.sequences.crime++,week:s.w.week,gangId:s.g.id,perpetratorId:s.g.bossId,kind:'illegalBusiness' as const,
      buildingId:s.b.id,victimId:null,witnesses:[],arrestRisk:0,reported:true,reportedAt:now,leadOnly:true};
    s.w.crimes.push(crime);
    const file=ensurePoliceFile(s.w,crime,door,'fbi');
    addCaseEvidence(s.w,crime,{kind:'surveillance',strength:70,collectedAt:now,buildingId:s.b.id,note:'Observed contraband'});
    file.raidDueAt=now;
    expect(raidRtsSite(s.w,s.sim.rng,s.b,agent)).toBe(true);
    weeklyEconomy(s.w,s.sim.rng);
    expect(s.g.finances!.closedSiteUpkeep).toBe(31);expect(s.g.lastWeekIncome.legal).toBe(0);
  });
  it('retains the cost breakdown in saves, accepts older reports, and rejects impossible breakdowns',()=>{
    const s=fixture();setTrading(s.w,s.g.id,s.b.id,false);settle(s.sim);
    const restored=Sim.fromSave(structuredClone(s.w));expect(restored.playerGang.lastFinanceReport!.closedSiteUpkeep).toBe(31);
    delete restored.playerGang.lastFinanceReport!.closedSiteUpkeep;expect(()=>Sim.fromSave(structuredClone(restored.world))).not.toThrow();
    for(const amount of [-1,32,Infinity]){
      const state=structuredClone(s.w);state.gangs[s.g.id].lastFinanceReport!.closedSiteUpkeep=amount;
      expect(()=>Sim.fromSave(state)).toThrow();
    }
  });
  it('does not invent paid site costs when the safe is empty',()=>{
    const s=fixture();setTrading(s.w,s.g.id,s.b.id,false);s.g.cash=0;openFinances(s.w,s.g);weeklyEconomy(s.w,s.sim.rng);
    expect(s.g.finances!.closedSiteUpkeep).toBe(0);expect(s.g.finances!.costs.upkeep).toBe(0);expect(s.g.cash).toBe(0);
  });
});
