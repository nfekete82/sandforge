// Run with the local preview already serving a production build.
import {chromium} from 'playwright';
import {execFileSync} from 'node:child_process';
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const label=process.argv[2]||'battle';
assert.match(label,/^[a-zA-Z0-9_-]+$/);
const limitMap=process.env.LIMIT_MAP;
const fixture=limitMap?JSON.parse(readFileSync('release-artifacts/cap/'+limitMap+'-front.json','utf8')):null;
const dir=fixture?'release-artifacts/cap/'+label:'release-artifacts/perf/'+label;
const populations=fixture?[fixture.save.units.length]:(process.env.POPULATIONS||'24,72,144,288').split(',').map(Number);
const duration=Number(process.env.DURATION_MS||12000);
const mode=process.env.MEASURE||'live';
mkdirSync(dir,{recursive:true});
const browser=await chromium.launch({channel:'chrome',headless:true});
const cdp=await browser.newBrowserCDPSession(),errors=[];
const stats=async()=>{
 const ids=(await cdp.send('SystemInfo.getProcessInfo')).processInfo.map(p=>p.id);
 const ram=execFileSync('ps',['-o','rss=','-p',ids.join(',')],{encoding:'utf8'}).trim().split(/\s+/).reduce((a,b)=>a+Number(b),0)/1024;
 if(process.platform!=='darwin')return {ram};
 const counters=execFileSync('ioreg',['-r','-c','AGXAccelerator'],{encoding:'utf8',maxBuffer:16e6});
 const gpu=Number(counters.match(/"Device Utilization %"=(\d+)/)?.[1]);
 const gpuMiB=Number(counters.match(/"In use system memory"=(\d+)/)?.[1])/1048576;
 return {ram,gpu,gpuMiB};
};
try{
 const page=await browser.newPage({viewport:{width:1440,height:900}});
 page.on('pageerror',err=>errors.push(err.message));
 page.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,200))});
 const session=await page.context().newCDPSession(page);
 const info=await cdp.send('SystemInfo.getInfo');
 console.log(info.gpu.auxAttributes.glRenderer);
 const base=process.env.SANDFORGE_BASE_URL||'http://127.0.0.1:8107';
 if(fixture){
  const {map,save}=fixture;
  await page.addInitScript(saved=>localStorage.setItem('sandforge:webgl:v1',JSON.stringify(saved)),save);
  const params=new URLSearchParams({map:map.id,bastions:map.bastions,seed:map.seed,terrain:map.terrain,
   play:1,resume:1,biome:'desert',landscape:'network',pause:1,perf:1,instances:process.env.INSTANCES||'on'});
  await page.goto(base+'/webgl-preview.html?'+params);
 }else await page.goto((process.env.SANDFORGE_BASE_URL||'http://127.0.0.1:8107')+'/?bastions=8&seed=9999&play=1&terrain=flat&biome=desert&landscape=network&pause=1&fog=off&perf=1&instances='+(process.env.INSTANCES||'on'));
 await page.waitForFunction(()=>window.__sandforgeWebGL?.loaded,null,{timeout:90000});
 const fixed=process.argv.includes('--fixed');
 await page.evaluate(()=>{
  const a=window.__sandforgeWebGL,r=a.renderer,gl=r.getContext();
  const ext=gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const pending=[];
  const flags={timer:!!ext, multiDraw:!!gl.getExtension('WEBGL_multi_draw')};
  window.benchmarkCapabilities=flags;
  const old=r.render;
  let frames=0;
  r.render=function(scene,camera){
   const s=window.sample;
   if(!s||s.done||scene!==a.scene)return old.call(this,scene,camera);
   const started=performance.now();
   if(window.hideParticles)for(const p of a.effects.pools)p.mesh.visible=false;
   if(++frames===15&&window.profileMode){
    const occupants=new Map();
    for(const entry of a.battlefield.units.values())entry.node.traverse(o=>occupants.set(o,entry.kind));
    const buckets={};
    a.scene.traverseVisible(o=>{
     if(!o.isMesh&&!o.isSprite)return;
     const key=o.isInstancedMesh?'instanced':(occupants.get(o)??'other')+'/'+o.material.type+'/'+(o.material.transparent?'alpha':'solid');
     const row=buckets[key]??={n:0,tri:0,shadow:0};
     row.n++;
     row.tri+=Math.round((o.geometry.index?.count??o.geometry.attributes.position.count)/3*(o.count??1));
     row.shadow+=+o.castShadow;
    });
    s.buckets=buckets;
    const direct=this.renderBufferDirect;
    s.draws={};
    this.renderBufferDirect=function(camera,scene,g,m,o,group){
     const key=(m.isMeshDepthMaterial?'shadow/':'main/')+(o.isInstancedMesh?(o.name.startsWith('UnitBatch_')?'unit-batch':'instance'):(occupants.get(o)??'other'))+'/'+m.type;
     s.draws[key]=(s.draws[key]??0)+1;
     return direct.apply(this,arguments);
    };
    s.restore=()=>this.renderBufferDirect=direct;
   }
   if(ext){
    while(pending.length&&gl.getQueryParameter(pending[0],gl.QUERY_RESULT_AVAILABLE)){
     const q=pending.shift();
     if(!gl.getParameter(ext.GPU_DISJOINT_EXT))s.gpuMs.push(gl.getQueryParameter(q,gl.QUERY_RESULT)/1e6);
     gl.deleteQuery(q);
    }
    if(pending.length<10){
     const q=gl.createQuery();gl.beginQuery(ext.TIME_ELAPSED_EXT,q);pending.push(q);
    }
   }
   old.call(this,scene,camera);
   if(s.restore){s.restore();delete s.restore;}
   if(ext&&gl.getQuery(ext.TIME_ELAPSED_EXT,gl.CURRENT_QUERY))gl.endQuery(ext.TIME_ELAPSED_EXT);
   s.submitMs.push(performance.now()-started);
   s.callsByFrame.push(r.info.render.calls);
   s.trisByFrame.push(r.info.render.triangles);
  };
  window.timingAvailable=!!ext;
 });
 console.log('GPU timer',await page.evaluate(()=>window.benchmarkCapabilities));
 const report=async(label)=>{
  await session.send('HeapProfiler.collectGarbage');
  const heap=(await session.send('Runtime.getHeapUsage')).usedSize/1048576;
  console.log(label,JSON.stringify({...await stats(),heap,...await page.evaluate(()=>{
   const {renderer,battlefield:b,effects:e,game:g}=window.__sandforgeWebGL;
   return {...renderer.info.memory,bases:g.bases.length,units:g.units.length,actors:b.units.size,clock:g.time,fx:e.stats};
  })}));
 };
 await page.evaluate(center=>{
  const a=window.__sandforgeWebGL,g=a.game,c=g.world.size/2;
  const {x,y}=center??{x:c,y:c};
  const target=a.controls.target.clone().set(x-c,a.heightAt(x,y)+25,y-c);
  a.camera.position.add(target.clone().sub(a.controls.target));a.controls.target.copy(target);a.controls.update();
  window.original=g.units.map(u=>u.id);
 },fixture?.center);
 await report('initial');
 // Fixed waves keep autonomous reinforcement and base construction out of the
 // lifetime measurement. Do not mix their timings with the live benchmark.
 if(fixed)await page.evaluate(()=>{window.__sandforgeWebGL.game.aiClock=-1e8});
 for(let wave=0;wave<populations.length;wave++){
  const population=populations[wave];
  assert.ok(Number.isInteger(population)&&population>=4&&population%2===0);
  if(!fixture)await page.evaluate(population=>{
   const a=window.__sandforgeWebGL,g=a.game,c=g.world.size/2;
   for(let owner=0;owner<2;owner++){
    const sign=owner?1:-1;
    const kinds=['tank','rover','rocket','heavy','infantry','artillery','engineer','infantry','medic','tank','scout','bomber','drone','rover'];
    for(let i=0;i<(population-window.original.length)/2;i++){
     const x=c+sign*(108+Math.floor(i/10)*66),y=c+(i%10-4.5)*77;
     const u=g.spawn(owner,{x,y},kinds[i%kinds.length]);
     g.command([u.id],{kind:'attackMove',x:c-sign*150,y});
    }
   }
   g.spatial.rebuild(g.units);a.battlefield.sync(true);
  },population);
  await page.waitForFunction(()=>[...window.__sandforgeWebGL.battlefield.units.values()].every(e=>e.kind==='drone'?e.placeholder:e.detail),null,{timeout:60000});
  if(fixture){
   await page.waitForFunction(()=>{
    const a=window.__sandforgeWebGL;
    return a.authenticDesertReady&&[...a.battlefield.bases.values()].every(e=>
     ['research','bunker','interceptor','wall','wallGate','silo'].includes(e.kind)?e.placeholder:e.detail);
   },null,{timeout:60000});
   const state=await page.evaluate(()=>{
    const a=window.__sandforgeWebGL,g=a.game;
    return {map:a.desertMapId,version:g.world.generatorVersion,terrain:g.world.generated.landscapeKind,
     caps:[g.count(0),g.count(1)],queues:[g.queued(0),g.queued(1)],ai:g.aiClock,
     shadow:a.renderer.shadowMap.enabled,zoom:a.camera.zoom,bases:g.bases.length,
     visibleBases:[...a.battlefield.bases.values()].filter(e=>{
      if(!e.node.visible)return false;
      const p=e.node.position.clone().project(a.camera);
      return Math.abs(p.x)<1&&Math.abs(p.y)<.87;
     }).length,
     width:a.renderer.domElement.width,height:a.renderer.domElement.height};
   });
   console.log('campaign',JSON.stringify(state));
   assert.equal(state.map,fixture.map.id);
   assert.equal(state.version,fixture.map.generatorVersion);
   assert.deepEqual(state.caps,[48,48]);
   assert.deepEqual(state.queues,[0,0]);
   assert.equal(state.shadow,true);
   assert.ok(state.ai>=0);
   assert.ok(state.bases>=14);
   assert.ok(state.visibleBases>=3);
  }
  await page.waitForTimeout(1400);
  await report('ready');
  assert.equal(await page.evaluate(()=>window.__sandforgeWebGL.game.units.length),population);
  if(mode==='profile')console.log('profile',JSON.stringify(await page.evaluate(()=>{
   const {renderer:r,scene,camera,battlefield:b}=window.__sandforgeWebGL;
   const lookup=new Map();
   for(const e of b.units.values())e.node.traverse(o=>lookup.set(o,e.kind));
   const stats={},materials=new Map(),geos=new Map(),objects=new Map(),draw=r.renderBufferDirect;
   r.renderBufferDirect=function(camera,scene,g,m,o,group){
    const kind=lookup.get(o)??o.name??'other';
    const pass=m.isMeshDepthMaterial?'shadow':'main';
    const key=pass+'/'+(kind||'other');
    const data=stats[key]??={calls:0,triangles:0,skinned:0};
    data.calls++;
    data.triangles+=(group?.count??g.index?.count??g.attributes.position.count)/3*(o.count??1);
    data.skinned+=+!!o.isSkinnedMesh;
    if(pass==='main'&&lookup.has(o)){
     materials.set(m.id,m.name);geos.set(g.id,o.name);
     const k=kind+'/'+o.name;
     objects.set(k,(objects.get(k)??0)+1);
    }
    return draw.apply(this,arguments);
   };
   r.render(scene,camera);r.renderBufferDirect=draw;
   return {stats:Object.entries(stats).sort((a,b)=>b[1].calls-a[1].calls).slice(0,30),materials:materials.size,geos:geos.size,
    objects:[...objects].sort((a,b)=>b[1]-a[1]).slice(0,8),calls:r.info.render.calls};
  })));
  if(process.env.CPU_PROFILE){
   await session.send('Profiler.enable');
   await session.send('Profiler.setSamplingInterval',{interval:500});
   await session.send('Profiler.start');
  }
  await page.evaluate(({duration,mode,center})=>{
   const a=window.__sandforgeWebGL;
   const r=a.renderer;
   window.profileMode=mode==='profile';
   window.hideParticles=mode==='no-particles';
   if(mode==='no-shadow')r.shadowMap.enabled=false;
   if(mode==='cached-shadow')r.shadowMap.autoUpdate=false;
   if(mode==='static-shadow')r.shadowMap.autoUpdate=false;
   if(mode==='no-units')for(const e of a.battlefield.units.values())e.node.visible=false;
   if(mode==='no-particles')for(const p of a.effects.pools)p.mesh.visible=false;
   if(center){
    const g=a.game;
    for(const owner of [0,1]){
     const force=g.units.filter(u=>u.owner===owner&&u.kind!=='engineer'&&u.kind!=='drone');
     const count=g.command(force.map(u=>u.id),{kind:'attackMove',...center});
     if(!count)throw Error('Attack order rejected');
    }
   }
   a.setSimulationRunning(!['static','static-shadow','no-units'].includes(mode));
   const s=window.sample={frames:[],cpu:[],maxParticles:0,calls:0,tris:0,gpuMs:[],submitMs:[],callsByFrame:[],trisByFrame:[]},t0=performance.now();
   s.smoke=0;s.explosions=0;s.maxActors=0;s.maxBuildings=0;s.peakClock=0;
   s.combatFrames=[];
   let last=t0;
   const tick=t=>{
    if(last!==t0){
     s.frames.push(t-last);
     if(center)s.combatFrames.push({
      actors:a.game.units.length,clock:a.game.time,blasts:a.effects.stats.blasts,
      flashes:a.effects.flash.mesh.count,
      smoke:a.effects.smoke.mesh.count+a.effects.rocketSmoke.mesh.count,
      pathMs:a.game.world.pathCostMs,simMs:a.performance.simMs,renderMs:a.performance.renderMs
     });
    }
    last=t;
    s.cpu.push(a.performance.renderMs+a.performance.simMs+a.performance.syncMs+a.performance.auxMs+a.performance.effectsMs);
    s.smoke=Math.max(s.smoke,a.effects.smoke.mesh.count+a.effects.rocketSmoke.mesh.count);
    s.explosions=Math.max(s.explosions,a.effects.stats.blasts);
    s.maxActors=Math.max(s.maxActors,a.game.units.length);
    s.maxBuildings=Math.max(s.maxBuildings,a.game.bases.length);
    s.peakClock=a.game.time;
    s.maxParticles=Math.max(s.maxParticles,a.effects.pools.reduce((n,p)=>n+p.mesh.count,0));
    s.calls=Math.max(s.calls,a.renderer.info.render.calls);
    s.tris=Math.max(s.tris,a.renderer.info.render.triangles);
    if(t-t0<duration)requestAnimationFrame(tick);else s.done=true;
   };requestAnimationFrame(tick);
  },{duration,mode,center:fixture?.center});
  const samples=[];
  while(!await page.evaluate(()=>window.sample.done)){
   samples.push(await stats());
   await page.waitForTimeout(450);
   if(samples.length>duration/300+20)throw Error('Sampling stalled');
  }
  if(process.env.CPU_PROFILE){
   const {profile}=await session.send('Profiler.stop');
   writeFileSync(dir+'/cpu'+wave+'.json',JSON.stringify(profile));
  }
  const data=await page.evaluate(()=>window.sample);
  writeFileSync(dir+'/wave'+wave+'.json',JSON.stringify({samples,...data}));
  const {frames,maxParticles,calls,tris}=data;
  if(fixture)console.log('combat',JSON.stringify({smoke:data.smoke,explosions:data.explosions,actors:data.maxActors,bases:data.maxBuildings,clock:data.peakClock}));
  if(data.draws)console.log('draws',JSON.stringify(data.draws));
  if(data.buckets)console.log('buckets',JSON.stringify(Object.entries(data.buckets).sort((a,b)=>b[1].n-a[1].n).slice(0,20)));
  const work=await page.evaluate(()=>window.__sandforgeWebGL.performance.snapshot());
  console.log('cpu',JSON.stringify(Object.fromEntries(Object.entries(work).filter(([k,v])=>typeof v==='number'&&/P95|Ms$/.test(k)))));
  const mean=v=>v.reduce((a,b)=>a+b)/v.length;
  frames.sort((a,b)=>a-b);
  const median=v=>v.length?[...v].sort((a,b)=>a-b)[Math.floor(v.length/2)]:null;
  const percentile=(list,p)=>list.length?[...list].sort((a,b)=>a-b)[Math.min(list.length-1,Math.floor(list.length*p))]:null;
  console.log({wave,population,mode,cpuMs:median(data.cpu),cpuP95:percentile(data.cpu,.95),
   gpuP95:percentile(data.gpuMs,.95),gpuP99:percentile(data.gpuMs,.99),gpuSamples:data.gpuMs.length,submitMs:median(data.submitMs),gpuMs:median(data.gpuMs),medianCalls:median(data.callsByFrame),medianTris:median(data.trisByFrame),fps:1000/mean(frames),p95:frames[Math.floor(.95*frames.length)],p99:frames[Math.floor(.99*frames.length)],maxParticles,calls,tris,
   gpu:mean(samples.map(s=>s.gpu)),peakRAM:Math.max(...samples.map(s=>s.ram))});
  await page.screenshot({path:dir+'/wave'+wave+'.jpg',quality:92});
  await page.evaluate(()=>window.__sandforgeWebGL.setSimulationRunning(false));
  await report('fight');
  if(fixture){
   assert.equal(data.maxActors,population);
   assert.ok(data.smoke>0&&data.explosions>0,'Expected live battle effects');
   assert.ok(data.gpuMs.length>0,'Missing GPU timer samples');
   assert.ok(data.combatFrames.some(f=>f.actors===population&&f.flashes>0&&f.smoke>0),
    'No explosions and smoke at full strength');
   continue;
  }
  if(fixed){
   // Let projectiles and crashes expire against the real simulation clock.
   await page.evaluate(()=>{
    const a=window.__sandforgeWebGL,g=a.game;
    for(const u of g.units)if(!window.original.includes(u.id))u.hp=0;
    a.setSimulationSpeed(4);a.setSimulationRunning(true);
   });
   await page.waitForTimeout(3800);
   await page.evaluate(()=>{
    const a=window.__sandforgeWebGL;
    a.setSimulationRunning(false);a.setSimulationSpeed(1);
   });
  }
  if(!fixed)await page.evaluate(()=>{
   const a=window.__sandforgeWebGL,g=a.game;
   // Retire survivors between waves. Do not count this as normal combat.
   g.units=g.units.filter(u=>window.original.includes(u.id));
   g.spatial.rebuild(g.units);a.battlefield.sync(true);
   for(let i=0;i<110;i++){
    a.battlefield.presentation.stepRemnants(.1,true);a.effects.update(.1,true);
   }
  });
  await page.waitForTimeout(800);
  await report('rest');
  assert.ok(maxParticles>0&&frames.length>0);
  if(fixed)assert.equal(await page.evaluate(()=>window.__sandforgeWebGL.battlefield.units.size),4);
 }
 assert.deepEqual(errors,[]);
}finally{console.log('errors',errors.slice(0,5));await browser.close()}
