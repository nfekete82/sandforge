import {addProducer} from './fixtures/reborn-production.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Simulation} from '../dist/src/reborn/simulation.js';
import {distance} from '../dist/src/reborn/config.js';
const advance=(g,s)=>{for(let i=0;i<Math.round(s/.05);i++)g.step();};
function fixture(){
 const g=new Simulation();g.units=[];g.aiClock=-1e8;g.time=30;g.credits=[10000,0];g.world.blocked.fill(0);g.world.opaque.fill(0);
 Object.assign(g.bases[1],{x:900,y:1900});Object.assign(g.bases[0],{x:3300,y:3300});
 for(const t of g.territories){t.owner=-1;t.neighbors=[];}
 const own=g.territories[0],target=g.territories[1];own.owner=1;own.point={x:900,y:1900};own.neighbors=[1];target.point={x:3100,y:1900};target.neighbors=[0];
 for(let i=0;i<5;i++)g.spawn(1,{x:1100+i*18,y:1900+i*12});g.updateVision();return g;
}
test('AI pressure: paid reinforcements leave home, keep a guard and join the active attack without stopping the original column',()=>{
 const g=fixture();g.tactical.plan();assert.equal(g.tactical.state.phase,'attack');
 const oldGroup=[...g.tactical.state.group],oldIds=new Set(g.units.map(u=>u.id)),barracks=addProducer(g,'barracks',1);g.credits[1]=200;
 assert.ok(g.recruit(barracks.id,'infantry'));assert.ok(g.recruit(barracks.id,'infantry'));assert.equal(g.credits[1],0);
 advance(g,11);const recruits=g.units.filter(u=>!oldIds.has(u.id));assert.equal(recruits.length,2);
 g.tactical.plan();const travelling=recruits.find(u=>u.orders[0]?.tactical?.mode==='safe');assert.ok(travelling,'reinforcements must leave the production area');assert.equal(travelling.orders[0].march,undefined,'the distant recruit must not hold up the front');
 assert.ok(g.units.some(u=>u.owner===1&&!g.tactical.state.group.includes(u.id)&&!u.orders.length),'retain a real home guard');
 const before={...travelling};advance(g,1);assert.ok(distance(before,travelling)>50);
 const front=g.units.filter(u=>oldGroup.includes(u.id)),anchor=front.reduce((p,u)=>({x:p.x+u.x/front.length,y:p.y+u.y/front.length}),{x:0,y:0});Object.assign(travelling,{x:anchor.x+30,y:anchor.y+30});
 g.tactical.plan();assert.ok(g.tactical.state.group.includes(travelling.id),JSON.stringify({phase:g.tactical.state.phase,group:g.tactical.state.group,oldGroup,travelling:{id:travelling.id,x:travelling.x,y:travelling.y,order:travelling.orders[0]},units:g.units.filter(u=>u.owner===1).map(u=>({id:u.id,x:u.x,y:u.y,kind:u.kind,order:u.orders[0]?.tactical?.mode}))}));assert.ok(oldGroup.every(id=>g.tactical.state.group.includes(id)));assert.ok(travelling.orders.length);
});
test('AI pressure: rallying troops approach independently instead of waiting on a marching cohort',()=>{
 const g=fixture();g.tactical.state.rally={x:1500,y:1700};g.tactical.plan();assert.equal(g.tactical.state.phase,'gather');
 const waiting=g.units.filter(u=>u.orders[0]?.tactical?.mode==='safe');assert.ok(waiting.length>=4);assert.ok(waiting.every(u=>u.orders[0].march===undefined));
 const before=waiting.map(u=>({...u}));advance(g,1);assert.ok(waiting.every((u,i)=>distance(u,before[i])>50));
});
test('AI pressure: a late reinforcement cannot hold three ready fighters at an undefended rally forever',()=>{
 const g=fixture();g.units=[];for(let i=0;i<3;i++)g.spawn(1,{x:1100+i*15,y:1900});
 const late=g.spawn(1,{x:900,y:2900}),guard=g.spawn(1,{x:900,y:1800});g.time=60;g.tactical.state.phase='gather';g.tactical.state.phaseAt=60;g.tactical.state.rally={x:1100,y:1900};g.updateVision();
 g.tactical.plan();assert.equal(g.tactical.state.phase,'gather');g.time+=19;g.tactical.plan();assert.equal(g.tactical.state.phase,'attack');assert.equal(g.tactical.state.group.length,3);assert.ok(!g.tactical.state.group.includes(late.id));assert.ok(!g.tactical.state.group.includes(guard.id));
});
test('AI pressure: a rock detour does not freeze the leader; open-ground cohesion remains bounded',()=>{
 const g=fixture();g.units=[];const leader=g.spawn(1,{x:2400,y:2100}),lagger=g.spawn(1,{x:1200,y:2100}),goal={x:2700,y:2100};
 for(const u of [leader,lagger]){u.orders=[{...goal,kind:'move',tactical:{group:1,mode:'safe'},march:[leader.id,lagger.id]}];u.repath=10;}
 leader.path=[goal];lagger.path=[{x:1200,y:2300},goal];g.step();assert.ok(leader.x>2400,'do not deadlock around a bend');
 Object.assign(leader,{x:2400,y:2100});Object.assign(lagger,{x:1200,y:2100});leader.path=[goal];lagger.path=[goal];g.step();assert.equal(leader.x,2400,'wait for the lagging front on clear straight ground');
});
for(const seed of [2026,42])test(`AI pressure: real campaign ${seed} reaches the player front and fires within five simulated minutes`,()=>{
 const g=Simulation.campaign(seed),blue=new Set(g.territories.filter(t=>t.owner===0).map(t=>t.id));let firstFire=null,firstCapture=null;
 // Campaign bootstrap starts with no buildings and an unguarded outer
 // sector. Give the player a real HQ and a guard on the exposed front.
 const engineer=g.units.find(u=>u.owner===0&&u.kind==='engineer');
 const rifle=g.units.find(u=>u.owner===0&&u.kind==='infantry');
 const site=g.headquartersCandidates(0).find(p=>!g.buildError(0,'headquarters',p));
 const hq=g.build(0,'headquarters',site,[engineer.id]);
 assert.ok(hq&&hq.buildRemaining>0);
 const enemy=g.startRegions[1].center;
 const distance=t=>Math.hypot(t.point.x-enemy.x,t.point.y-enemy.y);
 const front=g.territories.filter(t=>blue.has(t.id)&&t.neighbors.some(n=>!blue.has(n)))
  .sort((a,b)=>distance(a)-distance(b))[0];
 assert.equal(g.command([rifle.id],{kind:'move',...front.point}),1);
 for(let i=0;i<3000&&g.status==='playing';i++){
  g.step(.1);
  if(firstFire===null&&g.shots.some(s=>s.owner===1)){
   assert.equal(hq.buildRemaining,0);
   assert.ok(g.shots.some(s=>s.owner===1&&s.hit&&s.targetClass==='infantry'));
  }
  if(firstFire===null&&g.shots.some(s=>s.owner===1))firstFire=g.time;
  if(firstCapture===null&&g.territories.some(t=>blue.has(t.id)&&t.owner===1))firstCapture=g.time;
 }
 assert.ok(firstFire!==null&&firstFire<300,`no real attack in seed ${seed}`);assert.ok(firstCapture!==null&&firstCapture<240,`no player-front pressure in seed ${seed}`);
});
