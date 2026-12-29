import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {Simulation} from '../../dist/src/reborn/simulation.js';
import {RULES,distance} from '../../dist/src/reborn/config.js';
import {BUILDINGS,UNITS} from '../../dist/src/reborn/catalog.js';
import '../../scripts/webgl-desert-maps.js';

const output='release-artifacts/cap';
mkdirSync(output,{recursive:true});
const armies={
 barracks:['infantry','heavy','rocket','medic','infantry','heavy','rocket','infantry','medic','heavy','rocket','infantry','heavy','rocket','infantry','heavy','rocket','infantry','heavy','rocket'],
 factory:['tank','rover','artillery','tank','rover','tank','artillery','rover','tank','artillery','rover','tank','rover','artillery','tank','rover','tank','artillery'],
 headquarters:['drone'],
 airfield:['scout','bomber','scout','bomber','scout','bomber','scout']
};
for(const [base,queue] of Object.entries(armies))
 for(const kind of queue)assert.ok(UNITS[kind].producers.includes(base),kind);
const size=Object.values(armies).flat().length+2;
assert.equal(size,RULES.capacity);
const factions=[0,1];
const maps=globalThis.SandforgeDesertMaps.maps;
for(const map of maps.filter(m=>!process.argv[2]||process.argv.includes(m.id))){
 const reuse=process.env.REUSE_ARMIES==='1';
 const g=reuse?Simulation.load(JSON.parse(readFileSync(output+'/'+map.id+'.json')).save):
  Simulation.campaign(map.seed,map.mapVersion,map.terrain,map.generatorVersion);
 g.aiClock=-1e8;
 g.stageWebGLProduction=true;
 g.infantryVisionBonus=1.15;
 g.highGroundEnabled=true;
 const workers=factions.map(owner=>g.units.find(u=>u.owner===owner&&u.kind==='engineer'));
 const builds=['mesa-highlands','broken-empire'].includes(map.id)
  ?['headquarters','generator','barracks','factory','airfield','turret','generator']
  :['headquarters','generator','airfield','factory','barracks','turret','generator'];
 const todo=factions.map(()=>[...builds]);
 const orders=factions.map(()=>structuredClone(armies));
 const site=(owner,kind)=>{
  if(kind==='headquarters')return g.headquartersCandidates(owner).find(p=>!g.buildError(owner,kind,p));
  const hq=g.bases.find(b=>b.owner===owner&&b.kind==='headquarters');
  const side=owner?1:-1;
  for(let r=190;r<=680;r+=30)for(let i=0;i<32;i++){
   const angle=i*Math.PI/16;
   const p={x:hq.x+side*r*Math.cos(angle),y:hq.y+side*r*Math.sin(angle)};
   if(!g.buildError(owner,kind,p)&&(['mesa-highlands','broken-empire'].includes(map.id)||g.world.line(workers[owner],p,g.obstacles(),1)))return p;
  }
 };
 if(!reuse)for(let tick=0;tick<32000;tick++){
  if(tick%10===0)for(const owner of factions){
   const worker=workers[owner],kind=todo[owner][0];
   if(!['mesa-highlands','broken-empire'].includes(map.id)&&worker.orders[0]?.kind==='build'&&tick%300===0&&tick>300){
    const target=g.bases.find(b=>b.id===worker.orders[0].target);
    if(target&&target.buildRemaining>0&&distance(target,worker)>200)g.command([worker.id],{kind:'build',...target,target:target.id});
   }
   if(kind&&g.credits[owner]>=BUILDINGS[kind].cost&&!worker.orders.length){
    const p=site(owner,kind);
    if(p&&g.build(owner,kind,p,[worker.id]))todo[owner].shift();
   }
   if(!todo[owner].length)for(const [producer,queue] of Object.entries(orders[owner])){
    const base=g.bases.find(b=>b.owner===owner&&b.kind===producer);
    if(queue.length&&g.recruit(base.id,queue[0]))queue.shift();
   }
   if(!todo[owner].length&&Object.values(orders[owner]).every(q=>q.length===0)){
    const producer=g.producer(owner,'infantry');
    if(producer&&g.count(owner)+g.queued(owner)<size)g.recruit(producer.id,'infantry');
   }
   assert.ok(g.count(owner)+g.queued(owner)<=RULES.capacity);
  }
  g.step(.1);
  if(tick%8000===7999)console.log('progress',map.id,Math.round(g.time),factions.map(o=>[g.count(o),g.queued(o),g.credits[o],g.income(o)]));
  if(factions.every(o=>g.count(o)===size&&g.credits[o]>=UNITS.infantry.cost))break;
  if(g.status!=='playing')throw Error('Staging ended: '+g.status);
 }
 console.log(map.id,Math.round(g.time),g.units.length,g.bases.length,todo,workers.map(u=>u.orders[0]?.kind),g.credits,factions.map(o=>g.income(o)),g.bases.map(b=>b.queue.length));
 for(const owner of factions){
  assert.equal(g.count(owner),size);
  assert.equal(g.queued(owner),0);
  assert.ok(g.bases.filter(b=>b.owner===owner&&b.buildRemaining===0).length>=builds.length);
  assert.ok(g.credits[owner]>=UNITS.infantry.cost);
  assert.equal(g.recruit(g.producer(owner,'infantry').id,'infantry'),false);
 }
 console.log('composition',factions.map(o=>g.units.filter(u=>u.owner===o).reduce((a,u)=>{a[u.kind]=(a[u.kind]??0)+1;return a},{})));
 const home=g.bases.find(b=>b.owner===0&&b.kind==='headquarters');
 const angle=Math.atan2(g.startRegions[1].center.y-home.y,g.startRegions[1].center.x-home.x);
 const center={x:home.x+Math.cos(angle)*420,y:home.y+Math.sin(angle)*420};
 // The starting armies were paid for in the normal economy. Set up a
 // controlled deployment on the actual map for the battle benchmark.
 // Each ground position must pass the same terrain and footprint checks.
 const staging=[];
 const blockers=[...g.obstacles(),...g.bastionColliders()];
 const occupied=[];
 const bearing=Math.atan2(g.startRegions[1].center.y-g.startRegions[0].center.y,
  g.startRegions[1].center.x-g.startRegions[0].center.x);
 const ux=Math.cos(bearing),uy=Math.sin(bearing);
 for(const owner of factions){
  const force=g.units.filter(u=>u.owner===owner);
  // Deploy armour in front of the infantry and support vehicles. Keep
  // the paid roster intact and let the normal weapons resolve the fight.
  const priority=['tank','rover','artillery','rocket','heavy','infantry','medic','engineer','scout','bomber','drone'];
  force.sort((a,b)=>priority.indexOf(a.kind)-priority.indexOf(b.kind));
  const sign=owner?1:-1;
  for(const [index,u] of force.entries()){
   const spec=UNITS[u.kind],rank=Math.floor(index/8),lane=(index%8-3.5)*65;
   const offset=sign*(105+rank*74);
   const p={x:center.x+offset*ux-lane*uy,y:center.y+offset*uy+lane*ux};
   const clearance=Math.max(0,spec.radius-10);
   const maxSlope=u.kind==='artillery'?.185:u.kind==='tank'?.215:.195;
   let spot;
   for(let r=0;r<=600&&!spot;r+=20)for(let i=0;i<24;i++){
    const a=i*Math.PI/12;
    const q={x:p.x+r*Math.cos(a),y:p.y+r*Math.sin(a)};
    if(q.x<40||q.y<40||q.x>g.world.size-40||q.y>g.world.size-40)continue;
    if(g.bases.some(b=>distance(b,q)<b.radius+spec.radius+25))continue;
    if(occupied.some(o=>distance(o,q)<o.radius+spec.radius+10))continue;
    if(!spec.flying&&!g.world.walkable(q,blockers,clearance))continue;
    if(spec.group==='Fahrzeuge'&&!g.world.groundVehicleSlopeSafe(q,maxSlope,spec.radius))continue;
    spot=q;break;
   }
   assert.ok(spot,map.id+' '+u.kind);
   g.stop([u.id]);
   Object.assign(u,spot,{previousX:spot.x,previousY:spot.y});
   occupied.push({...spot,radius:spec.radius});
  }
  staging.push(force.map(u=>({kind:u.kind,x:u.x,y:u.y})));
 }
 g.spatial.rebuild(g.units);
 g.updateVision();
 console.log('staged',g.units.length,center,factions.map(o=>g.units.filter(u=>u.owner===o&&distance(u,center)<890).length));
 assert.equal(g.units.length,size*2);
 assert.equal(g.status,'playing');
 const save=g.save();
 const loaded=Simulation.load(save);
 assert.equal(loaded.units.length,size*2);
 writeFileSync(output+'/'+map.id+'-front.json',JSON.stringify({save,center,map,staging}));
}
