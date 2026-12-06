import * as THREE from 'three';
import {describe,it,expect} from 'vitest';
import {CityEffects,FIREFIGHT_DOUSE_SECONDS,MAX_SMOLDER_SITES,SMOLDER_PARTICLES} from '../src/render/cityEffects';
import {ShopfrontFire,buildingFireBays} from '../src/render/shopfrontFire';
import type {Profile} from '../src/render/profile';
import {presentAttack,presentBuildingEffect} from '../src/sim/presentationEvents';
import {CharacterActions} from '../src/render/characterActions';
import type {Building,Lot,Person,WorldState} from '../src/sim/types';
const world=()=>({week:1,minute:10,buildings:{},lots:{},blocks:[],people:{},rngState:987}) as unknown as WorldState;
describe('transient fire and explosion presentation',()=>{
 it('restores bounded, nearby smouldering from saved damage and ends it the following week',()=>{
  const w=world();
  for(let i=1;i<=30;i++){
   w.buildings[i]={id:i,lotId:i,typeId:'poolHall',cls:'commercial',state:'damaged',fireWeek:1} as Building;
   w.lots[i]={id:i,center:{x:i*100,y:10},facing:'south'} as Lot;
  }
  const saved=JSON.stringify(w),fx=new CityEffects(w,new THREE.Scene());fx.syncSmolderSites(w);fx.update(w,1);
  expect(fx.smolderCount).toBe(MAX_SMOLDER_SITES);expect(fx.geometry.instanceCount).toBe(MAX_SMOLDER_SITES*SMOLDER_PARTICLES);
  const positions=fx.geometry.getAttribute('effectCenter');expect(positions.getX(0)).toBeLessThan(110);
  fx.setFocusPoints([{x:3000,z:10}]);fx.update(w,0);expect(positions.getX(0)).toBeGreaterThan(2990);
  const frozen=Array.from(positions.array);fx.update(w,0);expect(Array.from(positions.array)).toEqual(frozen);
  expect(JSON.stringify(w)).toBe(saved);
  w.week=2;fx.update(w,0);fx.syncSmolderSites(w);fx.update(w,0);
  expect(fx.smolderCount).toBe(0);expect(fx.mesh.visible).toBe(false);fx.dispose();
 });
 it('hands an expired fire over to small smouldering puffs and clears them after repair',()=>{
  const w=world();w.buildings[1]={id:1,lotId:1,typeId:'poolHall',cls:'commercial',state:'damaged',fireWeek:1} as Building;
  w.lots[1]={id:1,center:{x:10,y:10},facing:'south'} as Lot;
  const fx=new CityEffects(w,new THREE.Scene());fx.syncSmolderSites(w);
  presentBuildingEffect(w,'fire',{x:10,y:10},1);fx.update(w,0);fx.update(w,5);
  expect(fx.geometry.instanceCount).toBe(24);fx.update(w,14);
  expect(fx.count).toBe(0);expect(fx.geometry.instanceCount).toBe(4);
  expect(fx.geometry.getAttribute('effectData').getZ(0)).toBe(4);
  fx.clear();fx.update(w,0);expect(fx.geometry.instanceCount).toBe(4);
  w.buildings[1].state='trading';delete w.buildings[1].fireWeek;fx.syncSmolderSites(w);fx.update(w,0);
  expect(fx.geometry.instanceCount).toBe(0);fx.dispose();
 });
 it('tags upper-storey smoke for cutaway cameras without moving or restarting the particles',()=>{
  const w=world();w.buildings[1]={id:1,lotId:1,typeId:'poolHall',cls:'commercial',state:'damaged'} as Building;
  w.lots[1]={id:1,center:{x:10,y:10},facing:'south'} as Lot;
  const fx=new CityEffects(w,new THREE.Scene());presentBuildingEffect(w,'fire',{x:10,y:10},1);
  fx.update(w,0);fx.update(w,8);
  const floors=fx.geometry.getAttribute('effectFloor'),positions=Array.from(fx.geometry.getAttribute('effectCenter').array);
  expect(Array.from(floors.array).some(y=>y>0)).toBe(true);
  fx.setLowered(true);expect(fx.material.uniforms.lowered.value).toBe(1);
  fx.setLowered(false);expect(fx.material.uniforms.lowered.value).toBe(0);
  expect(Array.from(fx.geometry.getAttribute('effectCenter').array)).toEqual(positions);
  fx.dispose();
 });
 it('holds the original building presentation until bomb impact without delaying simulation damage',()=>{
  const w=world(),fx=new CityEffects(w,new THREE.Scene()),before={id:12,state:'trading'} as Building;
  w.buildings[12]={...before,state:'destroyed'};
  presentBuildingEffect(w,'explosion',{x:1,y:2},12,2.25,before);fx.update(w,0);
  expect(fx.buildingBeforeImpact(12)?.state).toBe('trading');expect(w.buildings[12].state).toBe('destroyed');
  const revision=fx.revision;fx.update(w,2.24);expect(fx.buildingBeforeImpact(12)).toBe(before);
  fx.update(w,.02);expect(fx.buildingBeforeImpact(12)).toBeUndefined();expect(fx.revision).toBeGreaterThan(revision);fx.dispose();
 });
 it('fades the radial burst without changing it into flame strips or smoke mid-flight',()=>{
  const w=world(),fx=new CityEffects(w,new THREE.Scene());
  presentBuildingEffect(w,'explosion',{x:1,y:2});fx.update(w,0);fx.update(w,.39);
  const data=fx.geometry.getAttribute('effectData');
  expect(data.getZ(0)).toBe(2);const alpha=data.getY(0);expect(alpha).toBeGreaterThan(0);
  fx.update(w,.02);expect(data.getZ(0)).toBe(2);expect(data.getY(0)).toBeLessThan(alpha);
  fx.update(w,.1);expect(data.getY(0)).toBe(0);expect(data.getY(12)).toBeGreaterThan(0);fx.dispose();
 });
 it('clears visible cues without replaying them on the next update',()=>{
  const w=world(),fx=new CityEffects(w,new THREE.Scene());
  presentBuildingEffect(w,'fire',{x:1,y:2});fx.update(w,0);fx.update(w,1);expect(fx.mesh.visible).toBe(true);
  fx.clear();fx.update(w,0);expect(fx.count).toBe(0);expect(fx.geometry.instanceCount).toBe(0);expect(fx.mesh.visible).toBe(false);fx.dispose();
 });
 it('waits for the thrown object to arrive before showing the fire or explosion',()=>{
  const w=world(),fx=new CityEffects(w,new THREE.Scene());
  presentBuildingEffect(w,'fire',{x:1,y:2},undefined,2.25);fx.update(w,0);
  expect(fx.geometry.instanceCount).toBe(0);fx.update(w,2.24);expect(fx.geometry.instanceCount).toBe(0);
  fx.update(w,.02);expect(fx.geometry.instanceCount).toBeGreaterThan(0);fx.dispose();
 });
 it('preserves the save/RNG, freezes on pause, bounds the batch and expires',()=>{
  const w=world(),before=JSON.stringify(w),scene=new THREE.Scene(),fx=new CityEffects(w,scene);
  for(let n=0;n<20;n++)presentBuildingEffect(w,'fire',{x:n,y:20});
  fx.update(w,.1);expect(fx.count).toBe(12);expect(fx.geometry.instanceCount).toBe(288);
  expect(JSON.stringify(w)).toBe(before);
  const data=Array.from(fx.geometry.getAttribute('effectCenter').array);
  fx.update(w,0);expect(Array.from(fx.geometry.getAttribute('effectCenter').array)).toEqual(data);
  fx.update(w,20);expect(fx.count).toBe(0);expect(fx.mesh.visible).toBe(false);
  fx.dispose();expect(scene.children).toHaveLength(0);
 });
 it('does not replay past events after entering the city, loading or a new week',()=>{
  const w=world();presentBuildingEffect(w,'explosion',{x:1,y:2});
  const fx=new CityEffects(w,new THREE.Scene());fx.update(w,0);expect(fx.count).toBe(0);
  presentBuildingEffect(w,'explosion',{x:1,y:2});fx.update(w,.1);expect(fx.count).toBe(1);
  w.week++;fx.update(w,0);expect(fx.count).toBe(0);
  presentBuildingEffect(w,'fire',{x:1,y:2});fx.update(structuredClone(w),0);expect(fx.count).toBe(0);
  fx.dispose();
 });
 it('does not turn building damage into a person attack and ignores unrelated events',()=>{
  const w=world(),fx=new CityEffects(w,new THREE.Scene()),actions=new CharacterActions(w);
  presentBuildingEffect(w,'explosion',{x:1,y:2});actions.update(w,0);expect(actions.has(0)).toBe(false);
  const p={id:1,pos:{x:1,y:2}} as Person;presentAttack(w,p,p,undefined,false);
  fx.update(w,.1);expect(fx.count).toBe(1);fx.dispose();
 });
 it('keeps a building fire burning past 18s while the fire brigade approaches and douses it only when firemen work hoses',()=>{
  const w=world();
  w.buildings[1]={id:1,lotId:1,typeId:'poolHall',cls:'commercial',state:'damaged',fireWeek:1} as Building;
  w.lots[1]={id:1,center:{x:10,y:10},facing:'south'} as Lot;
  w.people[77]={
   id:77,role:'firefighter',status:'active',pos:{x:80,y:10},inVehicle:true,
   emergencyResponse:{
    week:1,buildingId:1,startMinute:10,untilMinute:310,
    kind:'fire',stage:'approaching',vehicle:true,vehicleKind:'fireEngine',
    home:{x:80,y:10},target:{x:10,y:12},lookAt:{x:10,y:10},
   },
  } as unknown as Person;
  const fx=new CityEffects(w,new THREE.Scene());
  fx.syncSmolderSites(w);
  presentBuildingEffect(w,'fire',{x:10,y:10},1);
  fx.update(w,0);
  // 60 seconds pass while fire engine is still 'approaching' -> blaze stays active well beyond 18s!
  fx.update(w,30);
  fx.update(w,30);
  expect(fx.count).toBe(1);
  expect(fx.activeFires()).toHaveLength(1);
  expect(fx.geometry.instanceCount).toBe(24);

  // Fire engine arrives curbside and begins spraying water ('working')
  w.minute=40;
  w.people[77].inVehicle=false;
  w.people[77].emergencyResponse!.stage='working';
  w.people[77].emergencyResponse!.arrivedMinute=40;

  // Halfway through firefighting (~25s): still burning, steam-tinted smoke begins mixing in
  fx.update(w,25);
  expect(fx.count).toBe(1);
  expect(fx.activeFires()).toHaveLength(1);

  // Complete firefighting (50s+ total): flames extinguish and hand off cleanly to smoldering puffs
  fx.update(w,FIREFIGHT_DOUSE_SECONDS-25+1);
  expect(fx.count).toBe(0);
  expect(fx.activeFires()).toHaveLength(0);
  expect(fx.geometry.instanceCount).toBe(SMOLDER_PARTICLES);
  fx.dispose();
 });
 it('knocks down upper-floor flames before the doorway core during hose dousing and restores active brigade fires on load',()=>{
  const tex=new THREE.Texture();
  const scene=new THREE.Scene();
  const prof={base:'shop',ruin:false,masses:[{dx:0,dz:0,y:0,w:14,d:16,h:12.6,cap:true}]} as unknown as Profile;
  const bays=buildingFireBays(prof,11,0.2);
  const fire=new ShopfrontFire(tex,11,bays,scene,50,50,1,0);
  fire.update(20,1,true,0.62);
  // At 62% douse, highest/latest-igniting bays are already extinguished while doorway (bay 0) still burns
  const maxIgnIdx=bays.reduce((best,b,idx)=>b.ignition>bays[best].ignition?idx:best,0);
  expect(fire.volumes[maxIgnIdx].mesh.visible).toBe(false);
  expect(fire.volumes[0].mesh.visible).toBe(true);
  fire.update(20,0,true,1.0);
  expect(fire.volumes.every(v=>!v.mesh.visible)).toBe(true);
  fire.dispose();
  tex.dispose();

  // Save/load mid-fire: fresh CityEffects restores active blaze while fire crew is approaching
  const w=world();
  w.buildings[3]={id:3,lotId:3,typeId:'bakers',cls:'commercial',state:'damaged',fireWeek:1} as Building;
  w.lots[3]={id:3,center:{x:30,y:30},facing:'south'} as Lot;
  w.people[88]={
   id:88,role:'firefighter',status:'active',pos:{x:90,y:30},inVehicle:true,
   emergencyResponse:{
    week:1,buildingId:3,startMinute:10,untilMinute:310,
    kind:'fire',stage:'approaching',vehicle:true,vehicleKind:'fireEngine',
    home:{x:90,y:30},target:{x:30,y:32},lookAt:{x:30,y:30},
   },
  } as unknown as Person;
  const restoredFx=new CityEffects(w,new THREE.Scene());
  restoredFx.update(w,0.1);
  expect(restoredFx.count).toBe(1);
  expect(restoredFx.activeFires()).toHaveLength(1);
  restoredFx.dispose();
 });
});
