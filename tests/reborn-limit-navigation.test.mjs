import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Simulation} from '../dist/src/reborn/simulation.js';
import {World} from '../dist/src/reborn/world.js';
import {RULES} from '../dist/src/reborn/config.js';
import '../scripts/webgl-desert-maps.js';

test('active units and queued orders share the 48 slots of each faction',()=>{
 const g=new Simulation(2026,2);
 assert.equal(RULES.capacity,48);
 for(const owner of [0,1]){
  const hq=g.producer(owner,'engineer');
  while(g.count(owner)<47)g.spawn(owner,hq,'infantry');
  g.credits[owner]=10000;
  assert.equal(g.recruit(hq.id,'engineer'),true);
  assert.equal(g.queued(owner),1);
  const credits=g.credits[owner];
  assert.equal(g.recruit(hq.id,'engineer'),false);
  assert.equal(g.credits[owner],credits);
  assert.equal(g.queued(owner),1);
  assert.equal(g.count(owner),47);
 }
});

test('a save with 96 units loads, while a 97th unit exceeds the save limit',()=>{
 const g=new Simulation(2026,2);
 for(const owner of [0,1]){
  const hq=g.producer(owner,'engineer');
  while(g.count(owner)<48)g.spawn(owner,hq,'infantry');
  assert.equal(g.count(owner),48);
  g.credits[owner]=10000;
  assert.equal(g.recruit(hq.id,'engineer'),false);
 }
 const loaded=Simulation.load(g.save());
 assert.equal(loaded.count(0),48);
 assert.equal(loaded.count(1),48);
 // Only the raw scenario helper can bypass production to create this input.
 g.spawn(0,g.producer(0,'engineer'),'infantry');
 assert.equal(g.units.length,97);
 assert.throws(()=>Simulation.load(g.save()),/Spielstand/);
});

test('the terrain slope cache reproduces both triangle gradients on every map',()=>{
 for(const map of globalThis.SandforgeDesertMaps.maps){
  const world=new World(map.seed,map.mapVersion,map.terrain,0,map.generatorVersion);
  const {heights:h,segments:n,size}=world.generated.battlefield;
  const step=size/n;
  for(let j=0;j<n;j+=7)for(let i=0;i<n;i+=5){
   const k=j*(n+1)+i;
   const a=Math.hypot(h[k+1]-h[k],h[k+n+1]-h[k])/step;
   const b=Math.hypot(h[k+n+2]-h[k+n+1],h[k+n+2]-h[k+1])/step;
   for(const offset of [.25,.75,.5,.25,.75]){
    const x=(i+offset)*step,y=(j+offset)*step;
    // At the diagonal the original grid projection can round to either side.
    const expected=x/size*n-i+y/size*n-j<=1?a:b;
    assert.equal(world.terrainSlope(x,y),expected,map.id);
   }
  }
 }
});

test('obstacle clearance retains the exact open circle boundary',()=>{
 const world=new World();
 const obstacle={x:1500,y:1500,radius:55};
 for(const clearance of [0,6,12,32]){
  const radius=obstacle.radius+RULES.infantry.radius+clearance;
  for(const angle of [0,Math.PI/4,Math.PI/2,Math.PI,3*Math.PI/2]){
   for(const d of [radius-1e-6,radius,radius+1e-6,500]){
    const p={x:obstacle.x+d*Math.cos(angle),y:obstacle.y+d*Math.sin(angle)};
    const blocked=Math.hypot(p.x-obstacle.x,p.y-obstacle.y)<radius;
    assert.equal(world.walkable(p,[obstacle],clearance),!blocked&&world.walkable(p,[],clearance));
   }
  }
 }
});

test('long movement checks match the original full obstacle scan',()=>{
 const world=new World();
 const a={x:850,y:1350},b={x:2450,y:1350};
 const obstacles=Array.from({length:10},(_,i)=>({x:1200+i*40,y:700,radius:36}));
 for(const clearance of [0,6,12,32]){
  for(const [from,to] of [[a,b],[b,a],[a,{x:2450,y:1650}]]){
   const steps=Math.ceil(Math.hypot(from.x-to.x,from.y-to.y)/(world.cell*.45));
   const point=i=>({x:from.x+(to.x-from.x)*i/steps,y:from.y+(to.y-from.y)*i/steps});
   const p=point(Math.floor(steps/2)),distance=36+RULES.infantry.radius+clearance;
   for(const offset of [0,distance-1e-6,distance,distance+1e-6,500]){
    const circles=[...obstacles,{x:p.x,y:p.y+offset,radius:36}];
    let expected=true;
    for(let i=1;i<=steps;i++)if(!world.walkable(point(i),circles,clearance)){
     expected=false;
     break;
    }
    assert.equal(world.line(from,to,circles,clearance),expected);
   }
  }
 }
});
