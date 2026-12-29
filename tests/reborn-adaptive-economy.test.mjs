import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Simulation} from '../dist/src/reborn/simulation.js';
import {UNITS,weaponDamage} from '../dist/src/reborn/catalog.js';
import {developArmy,directorArmyTarget} from '../dist/src/reborn/army-economy.js';
import {assessBattle,fightingPower,fightingPowerAgainst} from '../dist/src/reborn/battle-response.js';
import {newAdaptive,updateAdaptive} from '../dist/src/reborn/adaptive-strategy.js';
import {addProducer} from './fixtures/reborn-production.mjs';

function scene(){
 const g=new Simulation(2026,4),home=g.bases.find(b=>b.owner===1&&b.kind==='headquarters');
 g.world.blocked.fill(0);g.world.opaque.fill(0);
 const barracks=addProducer(g,'barracks',1),factory=addProducer(g,'factory',1),airfield=addProducer(g,'airfield',1);
 for(let i=0;i<4;i++)g.spawn(1,{x:home.x-100-i*20,y:home.y+100},'infantry');
 const enemy=kind=>g.spawn(0,{x:home.x-220,y:home.y+100},kind);
 const pulse=()=>{g.updateVision();developArmy(g,g.tactical.state,g.units.filter(u=>u.owner===1&&u.hp>0&&!u.carrier),()=>0);};
 return {g,home,barracks,factory,airfield,enemy,pulse};
}

test('matched strength uses the actual heavy armor penalty rather than nominal weapon damage',()=>{
 const {g,home,enemy}=scene(),heavy=g.spawn(1,home,'heavy'),tank=enemy('tank'),infantry=enemy('infantry');
 assert.equal(weaponDamage(heavy,infantry),UNITS.heavy.damage*.75);
 const nominal=fightingPower([heavy]);
 for(const target of [tank,infantry])
  assert.ok(Math.abs(fightingPowerAgainst([heavy],[target])/nominal-
   Math.sqrt(weaponDamage(heavy,target)/UNITS.heavy.damage))<1e-12);
});

test('an artillery army cannot count firepower against known aircraft or claim a safe siege screen',()=>{
 const {g,home,enemy}=scene(),rockets=Array.from({length:8},()=>g.spawn(1,home,'artillery')),air=enemy('bomber');
 assert.equal(fightingPowerAgainst(rockets,[air]),0);
 assert.equal(assessBattle(rockets,[air],[],0,true).stance,'withdraw');
 const tower={id:900,x:home.x-500,y:home.y,hp:650,range:600};
 assert.notEqual(assessBattle(rockets,[air],[tower],0).stance,'siege');
});

test('observed massed infantry creates a paid heavy infantry deficit before discretionary aircraft',()=>{
 const {g,barracks,enemy,pulse}=scene();for(let i=0;i<6;i++)enemy('infantry');
 g.credits[1]=UNITS.heavy.cost;pulse();assert.deepEqual(barracks.queueTypes,['heavy']);
 assert.equal(barracks.queueCosts[0],300);assert.equal(g.credits[1],0);
});

test('observed armor prioritizes a paid shoulder-rocket response before the tank quota',()=>{
 const {g,barracks,factory,enemy,pulse}=scene();enemy('tank');enemy('tank');
 g.credits[1]=550;pulse();
 assert.deepEqual(barracks.queueTypes,['rocket']);
 assert.deepEqual(factory.queueTypes,[]);
 assert.equal(barracks.queueCosts[0],UNITS.rocket.cost);
 assert.equal(g.credits[1],550-UNITS.rocket.cost);
});

test('observed armor receives a fully paid tank response after the rocket quota',()=>{
 const {g,home,factory,enemy,pulse}=scene();enemy('tank');enemy('tank');
 // Cover the shoulder-rocket quota first, then isolate the paid tank response.
 for(let i=0;i<3;i++)g.spawn(1,{x:home.x-140,y:home.y+i*32},'rocket');
 g.credits[1]=550;pulse();assert.deepEqual(factory.queueTypes,['tank']);
 assert.equal(factory.queueCosts[0],550);assert.equal(g.credits[1],0);
});

test('observed armor receives a fully paid tank response during an attack',()=>{
 const {g,barracks,factory,enemy,pulse}=scene();enemy('tank');enemy('tank');
 g.credits[1]=UNITS.rocket.cost;pulse();
 assert.deepEqual(barracks.queueTypes,['rocket']);
 assert.equal(g.credits[1],0);
 g.credits[1]=UNITS.rocket.cost;pulse();
 assert.deepEqual(barracks.queueTypes,['rocket','rocket']);
 assert.deepEqual(barracks.queueCosts,[UNITS.rocket.cost,UNITS.rocket.cost]);
 assert.equal(g.credits[1],0);
 g.credits[1]=UNITS.tank.cost;pulse();
 assert.deepEqual(factory.queueTypes,['tank']);
 assert.equal(factory.queueCosts[0],UNITS.tank.cost);assert.equal(g.credits[1],0);
});

test('known air force funds an affordable anti-air screen and reinforces it rather than buying ground-only aircraft',()=>{
 const {g,barracks,factory,airfield,enemy,pulse}=scene();for(let i=0;i<5;i++)enemy('bomber');
 g.credits[1]=UNITS.heavy.cost;pulse();assert.deepEqual(barracks.queueTypes,['heavy']);assert.deepEqual(factory.queueTypes,[]);
 g.credits[1]=UNITS.heavy.cost;pulse();assert.deepEqual(barracks.queueTypes,['heavy','heavy']);assert.deepEqual(airfield.queueTypes,[]);assert.equal(barracks.queueCosts[1],300);
 assert.equal(g.credits[1],0);assert.equal(factory.queueTypes.includes('artillery'),false);
});

test('recent observed air doctrine persists through fog but ages out',()=>{
 const {g,home,enemy,pulse}=scene();const air=enemy('bomber');g.updateVision();
 const s=g.tactical.state;s.adaptive=newAdaptive();updateAdaptive(g,s.adaptive,home,[]);
 assert.equal(s.adaptive.strategy,'air');g.units=g.units.filter(u=>u!==air);g.credits[1]=200;pulse();
 assert.equal(s.savingFor,'rocket');g.time=31;g.credits[1]=200;pulse();
 assert.notEqual(s.savingFor,'rocket');
});

test('production diagnostics distinguish saving for a role, a completed composition, full queues and army cap',()=>{
 const {g,barracks,factory,airfield,pulse}=scene();g.credits[1]=0;pulse();
 assert.equal(g.tactical.state.economy.production.facilities[factory.id].reason,'saving-unit');
 assert.ok(g.tactical.state.economy.production.facilities[factory.id].missing>0);
 assert.equal(g.tactical.state.economy.production.facilities[g.bases.find(b=>b.owner===1&&b.kind==='headquarters').id].reason,'composition-complete');
 g.credits[1]=1100;assert.ok(g.recruit(factory.id,'tank'));assert.ok(g.recruit(factory.id,'tank'));pulse();
 assert.equal(g.tactical.state.economy.production.facilities[factory.id].reason,'queue-blocked');
 const target=Math.min(42,Math.max(24,Math.floor(g.income(1)/2.5)+13));
 assert.equal(directorArmyTarget(g.income(1)),target);
 while(g.count(1)+g.queued(1)<target)g.spawn(1,{x:barracks.x,y:barracks.y},'infantry');pulse();
 assert.equal(g.tactical.state.economy.production.reason,'army-cap');
 const loaded=Simulation.load(g.save());assert.deepEqual(loaded.tactical.state.economy.production,g.tactical.state.economy.production);
 const broken=g.save();broken.ai.economy.production.missing=-1;assert.throws(()=>Simulation.load(broken));
});
