import {test,expect} from '@playwright/test';

test('rendered roster and facility hardware use complete UV materials at RTS zoom',async({page})=>{
 test.setTimeout(150000);
 const errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 page.on('console',m=>{if(m.type()==='error'&&/shader|GL_INVALID|WebGLProgram/i.test(m.text()))errors.push(m.text());});
 await page.setViewportSize({width:1366,height:800});
 await page.goto('/?bastions=8&seed=9999&play=1&terrain=flat&biome=desert&landscape=network&pause=1',{waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>window.__sandforgeWebGL?.loaded,null,{timeout:85000});
 await page.evaluate(()=>{
  const {game:g,battlefield:b}=window.__sandforgeWebGL,p=g.units.find(u=>u.owner===0);
  for(const [i,kind] of ['tank','rover','artillery','scout','heavy','rocket','medic','bomber','drone'].entries())
   g.spawn(0,{x:p.x+(i%4-1.6)*69,y:p.y+(i<4?85:145)},kind);
  for(const [i,kind] of ['headquarters','barracks','factory','generator','research','airfield','turret','bunker','silo','interceptor','wall','wallGate'].entries())
   g.bases.push({id:9900+i,kind,radius:55,production:0,cooldown:0,owner:0,x:p.x-420+(i%4)*294,y:p.y-172-Math.floor(i/4)*340,
    facing:0,buildRemaining:0,hp:800,queue:[],queueTypes:[],queueCosts:[]});
  g.spatial.rebuild(g.units);b.sync(true);
 });
 await page.waitForFunction(()=>{
  const b=window.__sandforgeWebGL.battlefield;
  return [...b.units.values(),...b.bases.values()].filter(e=>e.owner===0).every(e=>
   ['drone','bunker','research','silo','interceptor','wall','wallGate'].includes(e.kind)?e.placeholder:e.detail);
 },null,{timeout:45000});
 const state=await page.evaluate(()=>{
  const {camera,battlefield:b,effects,renderer,scene,game:g}=window.__sandforgeWebGL;
  const missing=new Set(),counts={};
  function inspect(root,kind){
   root.traverseVisible(mesh=>{
    if(!mesh.isMesh)return;
    for(const m of Array.isArray(mesh.material)?mesh.material:[mesh.material]){
     if(!m.isMeshStandardMaterial)continue;
     counts[kind]=(counts[kind]??0)+1;
     const a=mesh.geometry.attributes;
     if(!a.normal||!a.uv||!m.map?.image||!m.normalMap?.image||!m.roughnessMap?.image||m.map.colorSpace!=='srgb')
      missing.add(kind+' / '+mesh.name+' / '+m.name);
    }
   });
  }
  for(const e of [...b.units.values(),...b.bases.values()])if(e.owner===0)inspect(e.node,e.kind);
  for(const part of [effects.rockets,effects.artilleryFins,effects.bombBodies,effects.wreckHull])inspect(part,'effects');
  const trim=[...b.units.values()].filter(e=>e.owner===0).flatMap(e=>e.uniformTrim??[]);
  const initial=camera.zoom;
  const zoomTo=value=>{
   camera.zoom=value;camera.updateProjectionMatrix();b.sync(true);renderer.render(scene,camera);
   return trim.filter(mesh=>mesh.visible).length;
  };
  const zoomCounts=[zoomTo(.59),zoomTo(1.5),zoomTo(initial)];
  const p=g.units[0];
  g.blasts.push({x:p.x,y:p.y,id:888888,at:g.time});
  effects.update(.12,true);renderer.render(scene,camera);
  const alpha=effects.smoke.fade.getX(0);
  effects.update(.35,true);renderer.render(scene,camera);
  return {zoomCounts,trim:trim.length,missing:[...missing],counts,zoom:camera.zoom,alpha,next:effects.smoke.fade.getX(0)};
 });
 expect(errors).toEqual([]);
 expect(state.missing).toEqual([]);
 expect(state.trim).toBeGreaterThan(0);
 expect(state.zoomCounts).toEqual([0,state.trim,0]);
 expect(state.zoom).toBeCloseTo(.59);
 for(const kind of ['tank','rover','artillery','scout','heavy','rocket','medic','infantry','engineer','bomber',
  'headquarters','barracks','factory','generator','effects','drone','airfield','turret','bunker','research','silo','interceptor','wall','wallGate'])expect(state.counts[kind],kind).toBeGreaterThan(0);
 expect(state.counts.tank).toBeLessThan(160);
 expect(state.counts.rover).toBeLessThan(100);
 expect(state.next).toBeLessThan(state.alpha);
});

test('title audio test and options work without loading a campaign',async({page})=>{
 await page.setViewportSize({width:1366,height:768});
 await page.goto('/');
 await page.locator('#sf3d-main-options').click();
 await expect(page.locator('#sf3d-options-save')).toBeInViewport({ratio:1});
 await page.locator('#sf3d-audio-test').click();
 await expect(page.locator('#sf3d-audio-status')).toContainText('Soundtest gespielt');
 await page.locator('#sf3d-options-save').click();
 await expect(page.locator('#sf3d-options-dialog')).toBeHidden();
});
