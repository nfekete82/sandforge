import {test,expect} from '@playwright/test';

test('research HUD displays nine full 3D miniatures left of the upgrade data',async({page})=>{
 test.setTimeout(150000);
 const errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.setViewportSize({width:1440,height:900});
 await page.goto('/webgl-preview.html?bastions=4&seed=2074&terrain=dunes&play=1&lite=1&pause=1&fog=off',
  {waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>window.__sandforgeWebGL?.loaded===true,null,{timeout:100000});
 const lab=await page.evaluate(()=>{
  const {game:g,battlefield:b,camera,controls,renderer}=window.__sandforgeWebGL;
  const p=g.startRegions[0].center;
  g.credits[0]=50000;
  g.bases.push({
   id:9930,owner:0,kind:'research',x:p.x+230,y:p.y,hp:950,territory:0,radius:59,
   queue:[],queueTypes:[],production:0,buildRemaining:0,cooldown:0,rally:null
  });
  g.updateVision();
  b.selected.clear();b.selectedBase=null;b.sync(true);b.drawInterface();
  const center=b.pos(p.x+230,p.y,b.heightAt(p.x+230,p.y)+22);
  camera.position.add(center.clone().sub(controls.target));
  controls.target.copy(center);
  controls.update();
  const rect=renderer.domElement.getBoundingClientRect();
  const point=center.project(camera);
  return {x:rect.left+(point.x+1)*rect.width/2,y:rect.top+(1-point.y)*rect.height/2};
 });
 await expect(page.locator('#sf-research-overlay')).toBeHidden();
 await page.mouse.click(lab.x,lab.y);
 expect(await page.evaluate(()=>window.__sandforgeWebGL.battlefield.selectedBase)).toBe(9930);
 await expect(page.locator('#sf-research-overlay')).toBeVisible();
 const cards=page.locator('.sf-research-upgrade');
 await expect(cards).toHaveCount(9);
 await page.waitForFunction(()=>
  document.querySelectorAll('.sf-research-upgrade img[data-sf-art-status="ready"]').length===9,
  null,{timeout:25000});
 const result=await cards.evaluateAll(items=>items.map(card=>{
  const art=card.querySelector('.sf-research-upgrade-icon');
  const image=art.querySelector('img');
  const info=card.querySelector('.sf-research-upgrade-copy');
  const title=info.querySelector('strong');
  const effect=info.querySelector('[data-sf-tech-status]');
  const meta=info.querySelector('small');
  const progress=card.querySelector('.sf-research-upgrade-progress i');
  const a=art.getBoundingClientRect(),b=info.getBoundingClientRect();
  return {
   kind:card.dataset.sfTechKind,
   src:image.currentSrc||image.src,
   ready:image.complete&&image.naturalWidth===256&&image.naturalHeight===256,
   artWidth:a.width,visible:image.getBoundingClientRect().width>0,artRight:a.right,textLeft:b.left,
   text:Boolean(title?.textContent?.trim()&&effect?.textContent?.trim()&&meta?.textContent?.trim()&&progress?.style.width)
  };
 }));
 expect(result.map(x=>x.kind)).toEqual([
  'armor1','armor2','engines','tankArmor','tankMobility','precision',
  'rocketDevelopment','infantryTraining','radar'
 ]);
 for(const entry of result){
  expect(entry.src).toMatch(/^data:image\/png;base64,/);
  expect(entry.ready).toBe(true);
  expect(entry.artWidth).toBeGreaterThanOrEqual(100);
  expect(entry.visible).toBe(true);
  expect(entry.artRight).toBeLessThanOrEqual(entry.textLeft);
  expect(entry.text).toBe(true);
 }
 for(const entry of result){
  await page.locator('[data-sf-tech-kind="'+entry.kind+'"]').click();
  await expect(page.locator('[data-sf-tech-description]')).not.toBeEmpty();
  await expect(page.locator('[data-sf-tech-name]')).toHaveText(await page.locator('[data-sf-tech-kind="'+entry.kind+'"] strong').innerText());
 }
 const start=page.locator('[data-sf-tech-start]');
 await page.locator('[data-sf-tech-kind="armor2"]').click();
 await expect(start).toBeDisabled();
 await page.locator('[data-sf-tech-kind="armor1"]').click();
 await expect(start).toBeEnabled();
 await start.click();
 await expect(start).toBeDisabled();
 expect(await page.evaluate(()=>{
  const {game}=window.__sandforgeWebGL;
  return [game.research[0].active,game.research[0].remaining,game.credits[0]];
 })).toEqual(['armor1',40,49200]);
 expect(errors).toEqual([]);
});

test('research and silo are detailed, batched PBR structures in the real world',async({page})=>{
 test.setTimeout(120000);
 const errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto('/webgl-preview.html?bastions=4&seed=2074&terrain=dunes&play=1&lite=1&pause=1',
  {waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>window.__sandforgeWebGL?.loaded===true,null,{timeout:100000});
 const result=await page.evaluate(()=>{
  const {game:g,battlefield:b,scene}=window.__sandforgeWebGL;
  const p=g.startRegions[0].center;
  const fake=(kind,id,x)=>({
   id,owner:0,kind,x,y:p.y,hp:kind==='silo'?1900:950,territory:0,
   radius:kind==='silo'?91:59,queue:[],queueTypes:[],production:0,
   buildRemaining:0,cooldown:0,rally:null,
   ...(kind==='silo'?{siloCharge:600}:{})
  });
  g.bases.push(fake('research',9931,p.x+230),fake('silo',9932,p.x+590));
  g.updateVision();b.sync(true);
  return ['research','silo'].map(kind=>{
   const model=scene.getObjectByName('Strategic_'+kind);
   const children=[];
   model?.traverse(obj=>{if(obj.isMesh)children.push(obj);});
   return {kind,exists:!!model,meshCount:children.length,
    textured:children.some(m=>!!m.material?.map),
    batched:children.some(m=>m.name.startsWith('SF_StaticBatch_')),
    glow:children.some(m=>m.material?.emissiveIntensity>.1)};
  });
 });
 for(const item of result){
  expect(item.exists).toBe(true);
  expect(item.meshCount).toBeLessThan(20);
  expect(item.textured).toBe(true);
  expect(item.batched).toBe(true);
  expect(item.glow).toBe(true);
 }
 expect(errors).toEqual([]);
});
