import {finishKit} from './webgl-field-finish.js';
import * as THREE from 'three';
import {BLOOM_LAYER} from '/webgl-visual-post.js';
import {SandforgeFlameJet} from '/webgl-flame-jet.js';
import {tankCannonMuzzleWorld} from '/webgl-tank-muzzle-origin.js';
import {UNITS} from '/src/reborn/catalog.js';
import {hitResponseFor,impactHeight,damagedVehicleIntensity} from '/webgl-hit-response.js';
import {addWreckRecord,advanceWreckRecords,wreckSink,WRECK_CAP,
 WRECK_CAP_LITE,CRASH_CAP,CRASH_LIFETIME_SECONDS,isWreckableUnit,wreckSmokeFraction,
 isAircraftWreck} from '/webgl-wreck-lifecycle.js';
import {guidedRocketAimY,aircraftAimOffsetY,adoptAircraftForCrash,disposeAircraftCrash,crashDurationFor,aircraftCrashPose} from '/webgl-aircraft-effects.js';
import {vehicleDustEligible,vehicleDustTail,VEHICLE_DUST_CAP,VEHICLE_DUST_CAP_LITE} from '/webgl-vehicle-dust.js';
import {ORDNANCE_TRAIL_SEGMENTS,ORDNANCE_VISUALS,ordnanceVisualKind,ordnanceVisualProfile,appendOrdnanceTrail} from '/webgl-ordnance-profile.js';

const vehicleKinds=new Set(['tank','flamer','rover','supply','artillery']);
const trackedKinds=new Set(['tank','flamer','artillery']);
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);

// Static canvas-generated textures are copied to the GPU once, not rebuilt
// during battle. No gameplay RNG, navigation cells or saved state are touched.
function radialTexture({inner='#ffffff',outer='#ffffff',mode='smoke',biome='desert'}){
 const canvas=document.createElement('canvas');canvas.width=canvas.height=128;
 const ctx=canvas.getContext('2d');
 const g=ctx.createRadialGradient(64,64,0,64,64,63);
 if(mode==='flash'){
  // The blinding detonation core is deliberately brief; smoke and terrain
  // dust supply the long-lived shape, rather than one oversized fireball.
  g.addColorStop(0,'rgba(255,255,246,1)');
  g.addColorStop(.19,'rgba(255,250,205,.98)');
  g.addColorStop(.40,'rgba(255,197,91,.78)');
  g.addColorStop(.68,'rgba(251,106,28,.29)');
  g.addColorStop(1,'rgba(255,101,27,0)');
 }else if(mode==='rocketSmoke'){
  // Missile motor plume: dense sunlit off-white exhaust with a cool ash rim.
  // Realistic rocket smoke is not the oily charcoal of burning wrecks.
  g.addColorStop(0,'rgba(255,251,234,.92)');
  g.addColorStop(.24,'rgba(235,234,220,.86)');
  g.addColorStop(.53,'rgba(210,213,204,.54)');
  g.addColorStop(.76,'rgba(175,180,174,.23)');
  g.addColorStop(1,'rgba(155,165,159,0)');
 }else if(mode==='smoke'){
  // Charcoal combustion smoke, not the former flat white circles.
  g.addColorStop(0,'rgba(30,33,32,.82)');
  g.addColorStop(.29,'rgba(56,57,53,.79)');
  g.addColorStop(.56,'rgba(83,78,69,.45)');
  g.addColorStop(.82,'rgba(119,104,87,.16)');
  g.addColorStop(1,'rgba(141,119,95,0)');
 }else if(mode==='flame'){
  g.addColorStop(0,'rgba(255,255,242,1)');
  g.addColorStop(.17,'rgba(255,235,140,.98)');
  g.addColorStop(.33,'rgba(255,137,33,.89)');
  g.addColorStop(.56,'rgba(202,48,11,.55)');
  g.addColorStop(.78,'rgba(72,27,15,.19)');
  g.addColorStop(1,'rgba(57,18,11,0)');
 }else if(mode==='spark'){
  // Tiny bright metal impacts, never a flame ball or an explosion plume.
  g.addColorStop(0,'rgba(255,252,228,1)');
  g.addColorStop(.25,'rgba(255,224,123,.97)');
  g.addColorStop(.65,'rgba(255,171,62,.48)');
  g.addColorStop(1,'rgba(255,145,34,0)');
 }else if(mode==='dust'){
  // Impact dust is snow powder or humid dark soil, not desert sand.
  const tones=biome==='snow'
   ?['rgba(243,249,253,.60)','rgba(211,226,238,.44)','rgba(172,190,205,.17)','rgba(156,171,184,0)']
   :biome==='jungle'
    ?['rgba(158,149,103,.60)','rgba(121,116,80,.44)','rgba(89,93,66,.17)','rgba(74,83,59,0)']
    :['rgba(187,147,105,.55)','rgba(163,123,83,.41)','rgba(137,104,71,.17)','rgba(120,92,65,0)'];
  g.addColorStop(0,tones[0]);g.addColorStop(.39,tones[1]);
  g.addColorStop(.72,tones[2]);g.addColorStop(1,tones[3]);
 }else if(mode==='debris'){
  g.addColorStop(0,'rgba(54,50,44,.98)');
  g.addColorStop(.57,'rgba(45,41,35,.96)');
  g.addColorStop(.72,'rgba(32,29,26,.48)');
  g.addColorStop(1,'rgba(25,24,23,0)');
 }else if(mode==='scorch'){
  g.addColorStop(0,'rgba(48,36,28,.85)');
  g.addColorStop(.25,'rgba(58,40,29,.76)');
  g.addColorStop(.56,'rgba(73,47,31,.40)');
  g.addColorStop(.85,'rgba(98,64,40,.13)');
  g.addColorStop(1,'rgba(112,75,46,0)');
 }else{
  g.addColorStop(0,'rgba(69,48,33,.85)');
  g.addColorStop(.5,'rgba(80,55,37,.5)');
  g.addColorStop(1,'rgba(104,73,44,0)');
 }
 if(mode==='flame'){
  // Several rising, asymmetrical flames instead of an orange round disc.
  // Drawn ONCE into a shared atlas; particle instance count stays unchanged.
  for(const [cx,base,width,height,lean,alpha] of [
   [64,118,30,75,6,1],[45,113,16,61,-9,.85],
   [83,115,20,80,8,.78],[61,112,12,101,-3,.67]
  ]){
   const fill=ctx.createLinearGradient(cx,base,cx+lean,base-height);
   fill.addColorStop(0,'rgba(166,50,16,.38)');
   fill.addColorStop(.20,'rgba(239,94,19,.88)');
   fill.addColorStop(.49,'rgba(255,174,51,.94)');
   fill.addColorStop(.78,'rgba(255,230,129,.78)');
   fill.addColorStop(1,'rgba(255,247,197,0)');
   ctx.globalAlpha=alpha;ctx.fillStyle=fill;
   ctx.beginPath();ctx.moveTo(cx-width,base);
   ctx.bezierCurveTo(cx-width*.78,base-height*.27,
    cx-width*.55+lean,base-height*.60,cx+lean,base-height);
   ctx.bezierCurveTo(cx+width*.36,base-height*.72,
    cx+width*.77,base-height*.28,cx+width,base);
   ctx.closePath();ctx.fill();
  }
  ctx.globalAlpha=1;
  const core=ctx.createRadialGradient(64,104,1,64,104,26);
  core.addColorStop(0,'rgba(255,255,229,.99)');
  core.addColorStop(.48,'rgba(255,231,132,.7)');
  core.addColorStop(1,'rgba(255,156,53,0)');
  ctx.fillStyle=core;ctx.fillRect(35,79,58,49);
 }else{
  ctx.fillStyle=g;ctx.fillRect(0,0,128,128);
 }
 if(mode==='scorch'){
  // Eroded char and displaced sand should never read as a perfectly round
  // black sticker. This deterministic alpha relief is generated only once.
  const pixels=ctx.getImageData(0,0,128,128);
  for(let y=0;y<128;y++)for(let x=0;x<128;x++){
   const dx=x-64,dy=y-64,theta=Math.atan2(dy,dx);
   const radius=Math.hypot(dx,dy);
   const edge=52+4*Math.sin(theta*7+.6)+3*Math.sin(theta*13-1.3);
   const erosion=Math.max(0,Math.min(1,(edge-radius)/7));
   const grit=.78+.12*Math.sin(x*.83+y*.39)+.10*Math.cos(x*.47-y*.62);
   const a=(y*128+x)*4+3;
   pixels.data[a]=Math.round(pixels.data[a]*erosion*Math.max(.35,grit));
  }
  ctx.putImageData(pixels,0,0);
 }
 // Stable, generated-once irregular wisps break up the radial-sprite look.
 // Texture-space only; no RNG consumed by gameplay or added frame draws.
 if(mode==='smoke'||mode==='rocketSmoke'||mode==='dust'){
  for(let i=0;i<22;i++){
   const angle=i*2.399963229728653;
   const radius=12+Math.sqrt((i+.5)/22)*43;
   const px=64+Math.cos(angle)*radius,py=64+Math.sin(angle)*radius;
   const d=8+(i*7%17);
   const puff=ctx.createRadialGradient(px,py,0,px,py,d);
   puff.addColorStop(0,mode==='smoke'?'rgba(19,23,22,.19)':
    mode==='rocketSmoke'?'rgba(176,180,169,.12)':'rgba(79,60,43,.13)');
   puff.addColorStop(1,'rgba(0,0,0,0)');
   ctx.fillStyle=puff;ctx.fillRect(px-d,py-d,d*2,d*2);
  }
 }
 if(mode==='smoke'||mode==='rocketSmoke'){
  // No perfect gray circles: tear the silhouette into turbulent lobes.
  // The alpha field is pre-baked, not recalculated every rendered frame.
  const pixels=ctx.getImageData(0,0,128,128);
  for(let y=0;y<128;y++)for(let x=0;x<128;x++){
   const dx=x-64,dy=y-64,theta=Math.atan2(dy,dx),radius=Math.hypot(dx,dy);
   const edge=50+7*Math.sin(theta*7+.9)+4*Math.sin(theta*13-1.7);
   const wisps=.87+.11*Math.sin(x*.24+y*.31)+.08*Math.cos(x*.39-y*.17);
   const shape=Math.max(0,Math.min(1,(edge-radius)/10));
   pixels.data[(y*128+x)*4+3]=Math.round(
    pixels.data[(y*128+x)*4+3]*shape*Math.max(.45,wisps));
  }
  ctx.putImageData(pixels,0,0);
 }
 const texture=new THREE.CanvasTexture(canvas);
 texture.colorSpace=THREE.SRGBColorSpace;texture.anisotropy=4;
 return texture;
}
function materialFor(mode,opacity,biome='desert'){
 return new THREE.MeshBasicMaterial({
  map:radialTexture({mode,biome}),transparent:true,opacity,depthWrite:false,
  alphaTest:.015,side:THREE.DoubleSide,polygonOffset:true,polygonOffsetFactor:-1,
  toneMapped:mode!=='flame'&&mode!=='spark'&&mode!=='flash'
 });
}
// One alpha per instance. Billboards can dissipate at full diameter
// without shrinking back into dots or sorting a transparent mesh per puff.
function installFade(mesh){
 const fade=new THREE.InstancedBufferAttribute(new Float32Array(mesh.instanceMatrix.count),1);
 fade.setUsage(THREE.DynamicDrawUsage);
 mesh.geometry.setAttribute('sfFade',fade);
 mesh.material.forceSinglePass=true;
 mesh.material.onBeforeCompile=shader=>{
  shader.vertexShader='attribute float sfFade; varying float sfOpacity;\n'+
   shader.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\nsfOpacity=sfFade;');
  shader.fragmentShader='varying float sfOpacity;\n'+shader.fragmentShader.replace(
   '#include <alphatest_fragment>','diffuseColor.a*=sfOpacity;\n#include <alphatest_fragment>');
 };
 return fade;
}
function uploadInstances(mesh,count){
 mesh.count=count;
 mesh.visible=count>0;
 if(!count)return;
 for(const attribute of [mesh.instanceMatrix,mesh.geometry.attributes.sfFade]){
  attribute.clearUpdateRanges();
  attribute.addUpdateRange(0,count*attribute.itemSize);
  attribute.needsUpdate=true;
 }
}
function makePool(scene,mode,max,opacity,biome='desert'){
 const mesh=new THREE.InstancedMesh(new THREE.PlaneGeometry(1,1),materialFor(mode,opacity,biome),max);
 mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
 mesh.frustumCulled=false;mesh.renderOrder=mode==='flash'?19:mode==='spark'?18:mode==='flame'?16:mode==='dust'?10:14;mesh.count=0;
 mesh.name='visual-combat-'+mode;
 mesh.userData={visualOnly:true,nonPlayable:true,combatParticles:true,mode};
 mesh.raycast=()=>{};
 scene.add(mesh);
 return {mesh,fade:installFade(mesh),particles:[],free:[],max,mode};
}
/** Four shaped steel stabilizers baked into ONE triangular-prism geometry.
 * Unlike four standalone fins per missile, this adds a single instanced draw
 * call even when a barrage launches dozens of real rocket projectiles.
 * Local +Y is forward, with the tail at negative Y.
 */
function artilleryFinGeometry(){
 const positions=[],indices=[],uv=[];
 for(let i=0;i<4;i++){
  const angle=i*Math.PI*.5;
  const c=Math.cos(angle),sn=Math.sin(angle);
  const outline=[[2.05,-4.3],[7.8,-10.1],[2.05,-12.0]];
  const base=positions.length/3;
  for(const thickness of [-.55,.55]){
   for(const [radius,height] of outline){
    uv.push((radius-2)/6,(height+12)/8);
    positions.push(c*radius-sn*thickness,height,sn*radius+c*thickness);
   }
  }
  indices.push(base,base+2,base+1,base+3,base+4,base+5);
  for(let j=0;j<3;j++){
   const k=(j+1)%3;
   indices.push(base+j,base+k,base+k+3,base+j,base+k+3,base+j+3);
  }
 }
 const geometry=new THREE.BufferGeometry();
 geometry.name='Four tapered artillery missile stabilizer fins';
 geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
 geometry.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
 geometry.setIndex(indices);
 geometry.computeVertexNormals();
 return geometry;
}
const rocketVisualOrientation=new THREE.Quaternion();
const dummy=new THREE.Object3D();
const emptyMatrix=(()=>{
 const d=new THREE.Object3D();d.scale.setScalar(.00001);d.updateMatrix();return d.matrix;
})();
function clearInstances(pool){
 const {mesh}=pool;mesh.count=pool.max;
 for(let i=0;i<pool.max;i++)mesh.setMatrixAt(i,emptyMatrix);
 mesh.instanceMatrix.needsUpdate=true;
 mesh.count=0; // zero particles must not draw the full inactive GPU pool
}
export class SandforgeCombatEffects {
 constructor({scene,camera,game,world,heightAt,pos,battlefield=null,lowQuality=false,biome='desert',vehicleDust=true}){
  Object.assign(this,{scene,camera,game,world,heightAt,pos,battlefield,lowQuality,biome,vehicleDust});
  this.smoke=makePool(scene,'smoke',lowQuality?70:260,.68);
  // Separate bounded off-white jet plume; wreck smoke remains dark and never
  // consumes the artillery trail budget. One instanced draw call.
  this.rocketSmoke=makePool(scene,'rocketSmoke',lowQuality?48:160,.68);
  this.flash=makePool(scene,'flash',lowQuality?16:48,.86);
  this.flames=makePool(scene,'flame',lowQuality?48:210,.94);
  this.flameJet=new SandforgeFlameJet(scene,lowQuality);
  this.flameJet.outer.layers.enable(BLOOM_LAYER);
  this.flameJet.inner.layers.enable(BLOOM_LAYER);
  this.dust=makePool(scene,'dust',lowQuality?40:170,.50,biome);
  this.trailDust=makePool(scene,'dust',lowQuality?VEHICLE_DUST_CAP_LITE:VEHICLE_DUST_CAP,.27,biome);
  this.trailDust.mesh.name='visual-moving-vehicle-dust';
  this.trailDust.mesh.userData.vehicleDust=true;
  this.sparks=makePool(scene,'spark',lowQuality?90:300,.96);
  this.debris=makePool(scene,'debris',lowQuality?42:120,.84);
  this.pools=[this.smoke,this.rocketSmoke,this.flash,this.flames,this.dust,this.trailDust,this.sparks,this.debris];
  for(const pool of [this.flash,this.flames,this.sparks])pool.mesh.layers.enable(BLOOM_LAYER);
  for(const pool of this.pools)clearInstances(pool);
  this.scorch=new THREE.InstancedMesh(new THREE.PlaneGeometry(1,1),materialFor('scorch',.93),lowQuality?70:210);
  this.scorch.geometry.rotateX(-Math.PI*.5);
  this.scorch.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  this.scorch.count=0;this.scorch.frustumCulled=false;this.scorch.renderOrder=4;
  scene.add(this.scorch);
  this.scorchCount=0;
  // Vehicle grooves are a bounded cosmetic ring, never an unbounded
  // GPU workload that remains after a large battle.
  this.track=new THREE.InstancedMesh(new THREE.PlaneGeometry(1,1),materialFor('track',.48),lowQuality?350:900);
  this.track.geometry.rotateX(-Math.PI*.5);
  this.track.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  this.track.count=0;this.track.frustumCulled=false;this.track.renderOrder=3;
  scene.add(this.track);
  this.trackCount=0;
  // The former black rectangular "wrecks" were permanently retained
  // BoxGeometry slabs with no clean-up. Build identifiable charred hulls,
  // turrets and broken barrels from a capped instanced 3D pool instead.
  const wreckLimit=lowQuality?WRECK_CAP_LITE:WRECK_CAP;
  this.wreckMat=new THREE.MeshStandardMaterial({
   color:'#85745d',roughness:.94,metalness:.17,flatShading:true
  });
  this.wreckMetal=new THREE.MeshStandardMaterial({
   color:'#494b42',roughness:.88,metalness:.30,flatShading:true
  });
  this.wreckHull=new THREE.InstancedMesh(
   new THREE.CylinderGeometry(.86,1,1,10,1),this.wreckMat,wreckLimit);
  this.wreckTurret=new THREE.InstancedMesh(
   new THREE.DodecahedronGeometry(1,0),this.wreckMetal,wreckLimit);
  this.wreckBarrel=new THREE.InstancedMesh(
   new THREE.CylinderGeometry(1,1,1,7),this.wreckMetal,wreckLimit);
  for(const mesh of [this.wreckHull,this.wreckTurret,this.wreckBarrel]){
   mesh.name='visual-burned-vehicle-'+
    (mesh===this.wreckHull?'hull':mesh===this.wreckTurret?'turret':'barrel');
   mesh.userData={visualOnly:true,nonPlayable:true,wreck:true};
   mesh.raycast=()=>{};
   mesh.count=0;mesh.frustumCulled=false;mesh.castShadow=false;
   mesh.receiveShadow=true;
   mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
   scene.add(mesh);
  }
  this.wrecks=[];
  this.wreckSync=0;this.wreckSmokeClock=0;
  this.crashes=[];
  // Crashes reuse the real textured aircraft actor; no gray proxy meshes.
  this.capturedAircraftIds=new Set();
  // Actual 3D torus shockwaves complement the existing GPU smoke and debris.
  this.shockwave=new THREE.InstancedMesh(
   new THREE.TorusGeometry(1,.042,4,42),
   new THREE.MeshBasicMaterial({color:'#f0c692',transparent:true,opacity:.43,
    depthWrite:false,depthTest:true,side:THREE.DoubleSide}),
   lowQuality?16:48
  );
  this.shockFade=installFade(this.shockwave);
  this.shockwave.geometry.rotateX(-Math.PI/2);
  this.shockwave.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  this.shockwave.frustumCulled=false;this.shockwave.count=0;
  this.shockwave.renderOrder=12;this.shockwave.name='3d-explosion-shockwaves';
  this.shockwave.userData={visualOnly:true,nonPlayable:true};
  scene.add(this.shockwave);this.shocks=[];
  // Fixed pool: no light allocation during battle, no shadow-map costs.
  // Keep both light objects in the scene to avoid shader recompilation.
  // Lite mode uses no dynamic explosion light.
  this.visualQualityLevel=0;this.optionalParticleCounter=0;
  this.blastLights=lowQuality?[]:Array.from({length:2},()=>{
   const light=new THREE.PointLight(0xffb56d,0,290,2);
   light.castShadow=false;light.position.set(0,-10000,0);
   light.userData={visualOnly:true,nonPlayable:true,transientBlastLight:true};
   scene.add(light);
   return {light,life:0,ttl:.26,peak:0};
  });
  this.blastLightCursor=0;
  this.blastView=new THREE.Vector3();
  // Real rockets, not instant rifle/MG tracers: each flying missile gets a
  // visible metal body, tapered warhead and luminous exhaust in world space.
  // Bounded instancing keeps draw calls fixed during mass artillery fire.
  const rocketLimit=lowQuality?32:64;
  const rocketMat=new THREE.MeshStandardMaterial({
   color:'#b7afa0',metalness:.57,roughness:.43,emissive:'#b47a32',emissiveIntensity:.17
  });
  const noseMat=new THREE.MeshStandardMaterial({
   color:'#d3caa7',metalness:.64,roughness:.37
  });
  const flameMat=new THREE.MeshBasicMaterial({
   color:'#ffa53a',blending:THREE.AdditiveBlending,transparent:true,
   opacity:.93,depthTest:true,depthWrite:false,toneMapped:false
  });
  this.rockets=new THREE.InstancedMesh(new THREE.CylinderGeometry(2.1,2.3,16,10),
   rocketMat,rocketLimit);
  this.rocketNoses=new THREE.InstancedMesh(new THREE.ConeGeometry(2.1,6,10),
   noseMat,rocketLimit);
  this.rocketExhaust=new THREE.InstancedMesh(new THREE.ConeGeometry(3,14,10),
   flameMat,rocketLimit);
  for(const item of [this.rockets,this.rocketNoses,this.rocketExhaust]){
   item.name='visual-3d-'+(item===this.rockets?'rocket-body':item===this.rocketNoses?'rocket-warhead':'rocket-exhaust');
   item.userData={visualOnly:true,nonPlayable:true,projectile:true};
   item.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
   item.count=0;item.frustumCulled=false;scene.add(item);
  }
  // Recognizable long-range missile silhouette for the 6x6 launcher:
  // four tapered cruciform metal fins, a darker propulsion nozzle and a
  // painted identifying band near the ogive. No textures to load, no GLB
  // clones, no shadows and only three extra instanced draws PER FRAME MAX.
  const missileParts=[
   ['artillery-stabilizer-fins',artilleryFinGeometry(),
    new THREE.MeshStandardMaterial({color:'#555f5b',metalness:.72,roughness:.46,
     side:THREE.DoubleSide})],
   ['artillery-rear-nozzle',new THREE.CylinderGeometry(2.2,2.8,3.1,10),
    new THREE.MeshStandardMaterial({color:'#353f40',metalness:.74,roughness:.5})],
   ['artillery-warhead-band',new THREE.CylinderGeometry(2.18,2.18,2,12),
    new THREE.MeshStandardMaterial({color:'#9b9875',metalness:.28,roughness:.7})]
  ];
  [this.artilleryFins,this.artilleryNozzles,this.artilleryBands]=missileParts.map(
   ([name,geometry,material])=>{
    const mesh=new THREE.InstancedMesh(geometry,material,rocketLimit);
    mesh.name='visual-3d-'+name;
    mesh.userData={visualOnly:true,nonPlayable:true,projectile:true,artillery:true};
    mesh.raycast=()=>{};mesh.castShadow=false;mesh.count=0;
    mesh.frustumCulled=false;mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    scene.add(mesh);return mesh;
   }
  );
  // One cheap pooled mesh per simultaneously falling bomb: the authoritative
  // simulation missile supplies trajectory, timing, ground impact and damage.
  this.bombBodies=new THREE.InstancedMesh(
   new THREE.CylinderGeometry(4.2,4.4,16,12),
   new THREE.MeshStandardMaterial({color:'#373d3c',metalness:.58,roughness:.51}),24
  );
  this.bombBodies.name='visual-3d-falling-bombs';
  this.bombBodies.userData={visualOnly:true,nonPlayable:true,projectile:true};
  this.bombBodies.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  this.bombBodies.count=0;this.bombBodies.frustumCulled=false;
  scene.add(this.bombBodies);
  // Bounded 3D afterglow for real flying ordnance. One instanced draw call
  // creates a luminous yellow-white streak behind tanks and rocket trucks.
  // The old charcoal smoke particles remain, but no permanent trail meshes
  // or unbounded geometry can accumulate after long RTS battles.
  this.rocketStreaks=new THREE.InstancedMesh(
   new THREE.CylinderGeometry(1,1,1,6),
   new THREE.MeshBasicMaterial({color:'#ffe5b0',transparent:true,opacity:.53,
    blending:THREE.AdditiveBlending,depthWrite:false,depthTest:true,toneMapped:false}),
   rocketLimit*(ORDNANCE_TRAIL_SEGMENTS-1));
  this.rocketStreaks.name='visual-3d-guided-rocket-trails';
  this.rocketStreaks.userData={visualOnly:true,nonPlayable:true,projectile:true};
  this.rocketStreaks.raycast=()=>{};
  this.rocketStreaks.castShadow=false;this.rocketStreaks.frustumCulled=false;
  this.rocketStreaks.count=0;
  this.rocketStreaks.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  scene.add(this.rocketStreaks);
  this.rocketExhaust.layers.enable(BLOOM_LAYER);
  this.rocketStreaks.layers.enable(BLOOM_LAYER);
  // A recognizable bomb silhouette: ogive nose and cross-shaped tail fins.
  // Each is a capped GPU instance pool, tied to the authoritative bomb.
  const bombMetal=new THREE.MeshStandardMaterial({
   color:'#4a5150',metalness:.55,roughness:.52,flatShading:true
  });
  const bombParts=[
   ['bomb-noses',new THREE.ConeGeometry(4.3,7,12)],
   ['bomb-tail-fins-a',new THREE.BoxGeometry(13,3,1.25)],
   ['bomb-tail-fins-b',new THREE.BoxGeometry(1.25,3,13)]
  ];
  [this.bombNoses,this.bombFinsA,this.bombFinsB]=bombParts.map(([name,geometry])=>{
   const mesh=new THREE.InstancedMesh(geometry,bombMetal,this.bombBodies.instanceMatrix.count);
   mesh.name='visual-3d-'+name;
   mesh.userData={visualOnly:true,nonPlayable:true,projectile:true};
   mesh.raycast=()=>{};mesh.castShadow=false;
   mesh.count=0;mesh.frustumCulled=false;
   mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
   scene.add(mesh);return mesh;
  });
  this.rocketOrigins=new Map();this.rocketTrailAt=new Map();
  for(const part of [this.wreckHull,this.wreckTurret,this.wreckBarrel,this.rockets,this.rocketNoses,
   this.artilleryFins,this.artilleryNozzles,this.artilleryBands,this.bombBodies,this.bombNoses,this.bombFinsA,this.bombFinsB])
   finishKit(part);
  this.rocketHistory=new Map();this.bombTrailAt=new Map();this.ordnanceKinds=new Map();
  this.statsRocket={launched:0,visible:0};
  this.wreckCount=0;this.emitters=[];this.seenBlasts=new Set();this.seenShots=new WeakSet();
  this.lastUnits=new Map();
  this.seed=game.seed>>>0;this.frame=0;
  this.stats={blasts:0,impacts:0,misses:0,scorch:0,tracks:0,wrecks:0,rockets:0,muzzlePuffs:0,crashes:0};
  this.lastUnitPollTime=NaN;
  this.lastDamageSmoke=new Map();this.lastDamageSmokeSweep=0;
  this.activeParticles=0;
  for(const u of game.units)if(u.hp>0&&!u.carrier)this.lastUnits.set(u.id,{x:u.x,y:u.y,kind:u.kind,owner:u.owner,angle:u.angle,flightHeight:u.flightHeight??1});
 }
 setVisualQuality(level=0){
  this.visualQualityLevel=clamp(Math.round(Number(level)||0),0,2);
 }
 blastGlowAt(x,z,ground,strong){
  if(!this.blastLights.length)return;
  const half=this.world.size*.5;
  const worldX=x-half,worldZ=z-half;
  // Only nearby, already-visible blasts may illuminate their surroundings.
  // The RTS camera is orthographic; its dolly distance is not visibility.
  this.blastView.set(worldX,ground,worldZ).project(this.camera);
  if(Math.abs(this.blastView.x)>1.15||Math.abs(this.blastView.y)>1.15||
   Math.abs(this.blastView.z)>1)return;
  const item=this.blastLights[this.blastLightCursor++%this.blastLights.length];
  item.ttl=item.life=strong?.28:.18;
  item.peak=strong?18000:9000;
  item.light.position.set(worldX,ground+(strong?31:19),worldZ);
  item.light.intensity=item.peak;
 }
 updateBlastGlow(dt){
  for(const item of this.blastLights){
   if(item.life<=0)continue;
   item.life=Math.max(0,item.life-dt);
   const remaining=item.life/item.ttl;
   item.light.intensity=item.peak*remaining*remaining;
  }
 }
 rand(){
  let n=this.seed=(this.seed+0x6d2b79f5)>>>0;
  n=Math.imul(n^(n>>>15),n|1);n^=n+Math.imul(n^(n>>>7),n|61);
  return ((n^(n>>>14))>>>0)/4294967296;
 }
 particle(pool,x,z,y,size,life,vx=0,vz=0,vy=0){
  // Preserve crucial flashes, sparks and flames. Reduce only decorative
  // smoke, dust and chips during sustained GPU pressure.
  if(this.visualQualityLevel&&(
   pool===this.smoke||pool===this.rocketSmoke||pool===this.dust||
   pool===this.trailDust||pool===this.debris)){
   this.optionalParticleCounter=(this.optionalParticleCounter+1)&7;
   if(this.visualQualityLevel===2
     ?this.optionalParticleCounter%2===0
     :this.optionalParticleCounter%4===0)return;
  }
  const p=pool.particles.length>=pool.max?pool.particles.shift():pool.free.pop()??{};
  p.x=x;p.y=y;p.z=z;p.size=size;p.life=p.ttl=life;
  p.vx=vx;p.vz=vz;p.vy=vy;p.floor=pool.mode==='debris'?y-7:undefined;p.angle=(this.rand()-.5)*.45;
  pool.particles.push(p);
 }
 /** Small barrel haze tied only to real visible shots; not an additional
  * blast event. Shared capped smoke pool, no lights, traces or AI work. */
 muzzleAt(shot){
  if(!['rifle','machinegun','heavy','pistol','cannon','turret'].includes(shot.weapon))return;
  const p=shot.groundFrom??shot.from;
  if(!p||!Number.isFinite(p.x)||!Number.isFinite(p.y)||
   !this.game.canSee(0,p))return;
  // The cannon blast originates at the REAL rotated barrel lip.
  const cannon=shot.kind==='tank'&&shot.weapon==='cannon'
   ?tankCannonMuzzleWorld(this.battlefield?.units?.get(shot.source),shot.angle??0):null;
  const ox=cannon?cannon.x+this.world.size*.5:p.x;
  const oz=cannon?cannon.z+this.world.size*.5:p.y;
  const heavy=shot.weapon==='cannon'||shot.weapon==='turret';
  const originY=cannon?.y??this.heightAt(p.x,p.y)+(heavy?34:24);
  this.particle(this.smoke,ox,oz,originY,
   heavy?11:5.6,heavy?.35:.18,
   (this.rand()-.5)*7,(this.rand()-.5)*7,heavy?9:4);
  if(heavy)this.particle(this.dust,p.x,p.y,this.heightAt(p.x,p.y)+5,
   12,.30,(this.rand()-.5)*15,(this.rand()-.5)*15,8);
  this.stats.muzzlePuffs++;
 }
 /** Continuous two-layer, camera-facing fire jet, and local ignition
  * around an actual hit target (never detached ground-fire dots).
  * All hit chance, DPS and visibility live in Simulation, not the shader.
  */
 flameStreamAt(shot){
  const from=shot.groundFrom??shot.from,to=shot.groundTo??shot.to;
  if(!from||!to||!shot.hit||!this.game.canSee(0,from))return;
  const fromHeight=this.heightAt(from.x,from.y);
  const toHeight=this.heightAt(to.x,to.y);
  this.flameJet.add(from,to,fromHeight,toHeight,this.world.size);
  // The jet itself provides the ignition light: no round muzzle flash
  // above the tank (formerly looked like a bright sun).
  // Infantry visibly catches fire at the exact hit location. The flames are
  // brief and capped; there are no immortal burning ground decals.
  if(shot.targetClass==='infantry'){
   for(let i=0;i<8;i++){
    const a=this.rand()*Math.PI*2,r=this.rand()*9;
    const px=to.x+Math.cos(a)*r,pz=to.y+Math.sin(a)*r;
    this.particle(this.flames,px,pz,toHeight+7+this.rand()*17,
     9+this.rand()*12,.21+this.rand()*.19,
     (this.rand()-.5)*9,(this.rand()-.5)*9,24+this.rand()*33);
   }
   this.particle(this.smoke,to.x,to.y,toHeight+20,12,.42,
    (this.rand()-.5)*7,(this.rand()-.5)*7,22);
  }else{
   // A tighter contact flare against metal/concrete, without an artillery
   // explosion or aircraft-sized ball of fire.
   for(let i=0;i<3;i++)
    this.particle(this.flames,to.x+(this.rand()-.5)*12,
     to.y+(this.rand()-.5)*12,toHeight+19,10,.17,0,0,12);
  }
 }

 impactAt(shot){
  const p=shot.groundTo??shot.to;
  if(!this.game.canSee(0,{x:p.x,y:p.y}))return;
  const response=hitResponseFor(shot);
  if(response.kind==='explosion'){
   this.blastAt(p.x,p.y,false);
   return;
  }
  this.stats.impacts++;
  const impactGround=this.heightAt(p.x,p.y);
  const from=shot.groundFrom??shot.from;
  const dirX=p.x-from.x,dirZ=p.y-from.y,len=Math.max(1,Math.hypot(dirX,dirZ));
  const nx=dirX/len,nz=dirZ/len;
  const armored=response.kind==='armor';
  const height=impactGround+(armored?impactHeight(shot):7);
  // Metal makes sharp bright ricochets and flying chips. Sand kicks up
  // low ochre dust. Infantry hits never create a giant fireball or splat.
  // More noticeable but still GPU-bounded impacts only in Action matches.
  const actionFeedback=this.game.balancePreset==='action';
  const sparkBudget=actionFeedback?Math.min(16,Math.ceil(response.sparkCount*1.2)):response.sparkCount;
  const chipBudget=actionFeedback?Math.min(12,Math.ceil(response.chipCount*1.2)):response.chipCount;
  const dustBudget=actionFeedback?Math.min(16,Math.ceil(response.dustCount*1.2)):response.dustCount;
  for(let i=0;i<sparkBudget;i++){
   const a=this.rand()*Math.PI*2;
   const side=armored?22:8;
   const vx=Math.cos(a)*(18+this.rand()*side)+nx*(armored?17:5);
   const vz=Math.sin(a)*(18+this.rand()*side)+nz*(armored?17:5);
   this.particle(this.sparks,p.x+(this.rand()-.5)*7,
    p.y+(this.rand()-.5)*7,height+this.rand()*6,
    armored?2.9+this.rand()*4:2.4+this.rand()*2.3,
    .08+this.rand()*(armored?.17:.07),vx,vz,armored?27+this.rand()*46:15);
  }
  for(let i=0;i<chipBudget;i++){
   const a=this.rand()*Math.PI*2;
   this.particle(this.debris,p.x,p.y,height+2,
    2+this.rand()*3,.23+this.rand()*.27,
    Math.cos(a)*(23+this.rand()*38)+nx*17,
    Math.sin(a)*(23+this.rand()*38)+nz*17,25+this.rand()*40);
  }
  for(let i=0;i<dustBudget;i++){
   const a=this.rand()*Math.PI*2;
   this.particle(this.dust,p.x+(this.rand()-.5)*9,p.y+(this.rand()-.5)*9,
    impactGround+3,armored?8+this.rand()*7:11+this.rand()*15,
    .20+this.rand()*.20,Math.cos(a)*18,Math.sin(a)*18,4+this.rand()*9);
  }
 }
 /** Sand-only kinetic miss response: small dark ground scar, soft spray of
  * grit and 1-2 chips. Not a fireball, enemy reveal or damage event. All
  * geometry uses existing bounded instance pools with fixed GPU budgets.
  */
 sandMissAt(shot){
  const point=shot.groundTo??shot.to;
  if(!this.game.canSee(0,point))return;
  const height=this.heightAt(point.x,point.y);
  this.stats.misses++;
  this.stats.impacts++;
  // The turret's heavier high-velocity rounds leave a slightly wider
  // irregular ground dent and a short, low dust puff. Both use the EXISTING
  // bounded GPU instance pools, without new meshes or terrain deformation.
  const towerRound=shot.weapon==='turret';
  this.placeScorch(point.x,point.y,towerRound?10+this.rand()*6:7+this.rand()*5);
  for(let i=0;i<(towerRound?7:5);i++){
   const a=this.rand()*Math.PI*2,r=2+this.rand()*(towerRound?9:6);
   this.particle(this.dust,
    point.x+Math.cos(a)*r,point.y+Math.sin(a)*r,height+1.6,
    (towerRound?9:6)+this.rand()*8,.15+this.rand()*.21,
    Math.cos(a)*(11+this.rand()*18),Math.sin(a)*(11+this.rand()*18),
    3+this.rand()*7);
  }
  for(let i=0;i<(towerRound?3:2);i++){
   const a=this.rand()*Math.PI*2;
   this.particle(this.debris,point.x,point.y,height+1.7,
    1.5+this.rand()*2,.13+this.rand()*.14,
    Math.cos(a)*(13+this.rand()*22),
    Math.sin(a)*(13+this.rand()*22),9+this.rand()*16);
  }
 }
 sparkAt(x,z,armored=false){
  if(!this.game.canSee(0,{x,y:z}))return;
  this.stats.impacts++;
  // Rifle, turret and tank MG hits get only a handful of short white-gold
  // pinpricks. Never create shockwaves, flames, prolonged smoke or scorches.
  const count=armored?5:3;
  for(let i=0;i<count;i++){
   const px=x+(this.rand()-.5)*8,pz=z+(this.rand()-.5)*8;
   this.particle(this.sparks,px,pz,this.heightAt(px,pz)+12+this.rand()*13,
    3.5+this.rand()*4.5,.09+this.rand()*.09,
    (this.rand()-.5)*28,(this.rand()-.5)*28,17+this.rand()*35);
  }
 }
 blastAt(x,z,strong=true,weaponKind='default'){
  if(!this.game.canSee(0,{x,y:z}))return;
  this.stats.blasts++;
  const impactScale=(strong?(ORDNANCE_VISUALS[weaponKind]??ORDNANCE_VISUALS.default).impactScale:1)*
   (this.game.balancePreset==='action'?1.10:1);
  // A single precise terrain sample is sufficient for a 25-unit visual
  // particle burst. Previously a bombing run triggered 50+ expensive
  // procedural terrain samples synchronously on the impact frame.
  const impactGround=this.heightAt(x,z);
  const size=(strong?115:65)*impactScale;
  // Real blast stages: short hot core, outward dirt ring, dark buoyant
  // combustion clouds, and thrown fragments. Everything is pooled,
  // visual-only and disappears; it cannot grow per simulated minute.
  // Cache the impact's ground height: the shockwave must not re-sample
  // procedural terrain every animation frame during a bomber carpet strike.
  this.shocks.push({x,z,y:impactGround+3,life:.49,ttl:.49,max:(strong?110:59)*impactScale});
  if(this.shocks.length>this.shockwave.instanceMatrix.count)this.shocks.shift();
  this.placeScorch(x,z,size);
  this.blastGlowAt(x,z,impactGround,strong);
  // First 120 ms: bright ignition front. Subsequent frames are dust,
  // airborne fragments and rolling dark combustion smoke.
  this.particle(this.flash,x,z,impactGround+(strong?31:21)*impactScale,
   (strong?96:58)*impactScale,weaponKind==='bomb'?.15:.12,0,0,0);
  const light=weaponKind==='scoutRocket';
  const action=this.game.balancePreset==='action';
  const budget=n=>action?Math.min(24,Math.ceil(n*1.17)):n;
  const fires=budget(light?3:strong?(weaponKind==='bomb'?14:11):6),
   smokes=budget(light?5:strong?(weaponKind==='bomb'?19:16):9),
   dust=budget(light?5:strong?(weaponKind==='bomb'?19:15):8);
  for(let i=0;i<fires;i++){
   const a=this.rand()*Math.PI*2,r=Math.sqrt(this.rand())*(strong?25:13);
   const fx=x+Math.cos(a)*r,fz=z+Math.sin(a)*r;
   this.particle(this.flames,fx,fz,impactGround+5,
    12+this.rand()*22,.19+this.rand()*.38,
    Math.cos(a)*(8+this.rand()*16),Math.sin(a)*(8+this.rand()*16),
    26+this.rand()*35);
  }
  for(let i=0;i<smokes;i++){
   const a=this.rand()*Math.PI*2,r=this.rand()*(strong?27:15);
   const fx=x+Math.cos(a)*r,fz=z+Math.sin(a)*r;
   this.particle(this.smoke,fx,fz,impactGround+14,
    14+this.rand()*28,1.45+this.rand()*2.15,
    Math.cos(a)*(5+this.rand()*18),Math.sin(a)*(5+this.rand()*18),
    21+this.rand()*33);
  }
  for(let i=0;i<dust;i++){
   const a=i*Math.PI*2/dust+(this.rand()-.5)*.25;
   const speed=strong?90:55,fx=x+Math.cos(a)*6,fz=z+Math.sin(a)*6;
   this.particle(this.dust,fx,fz,impactGround+5,
    10+this.rand()*23,.48+this.rand()*.55,
    Math.cos(a)*(speed+this.rand()*35),
    Math.sin(a)*(speed+this.rand()*35),4+this.rand()*9);
  }
  const fragments=light?3:strong?12:6;
  for(let i=0;i<fragments;i++){
   const a=this.rand()*Math.PI*2,speed=38+this.rand()*80;
   this.particle(this.debris,x,z,impactGround+7,
    3+this.rand()*5,.35+this.rand()*.55,
    Math.cos(a)*speed,Math.sin(a)*speed,32+this.rand()*95);
  }
  // Sparse lingering smoke columns, not a continuous wall of flame sprites.
  this.emitters.push({x,z,life:strong?4.1:2.0,
   frequency:strong?.37:.5,clock:0});
  if(this.emitters.length>16)this.emitters.shift();
 }
 placeScorch(x,z,size){
  const at=this.scorchCount++%this.scorch.instanceMatrix.count;
  dummy.position.set(x-this.world.size*.5,this.heightAt(x,z)+1.25,z-this.world.size*.5);
  dummy.rotation.set(0,(this.rand()-.5)*.7,0);dummy.scale.set(size,size,1);
  dummy.updateMatrix();this.scorch.setMatrixAt(at,dummy.matrix);
  this.scorch.count=Math.min(this.scorch.instanceMatrix.count,Math.max(this.scorch.count,at+1));
  this.scorch.instanceMatrix.needsUpdate=true;this.stats.scorch++;
 }
 tracksFor(u,old){
  if(!vehicleKinds.has(u.kind)||!u.moving||!this.game.canSee(0,u))return;
  const len=distance(u,old);
  if(len>=3&&len<=85)this.vehicleDustFor(u,old);
  if(len<18||len>210)return;
  const angle=Math.atan2(u.x-old.x,u.y-old.y);
  const offset=trackedKinds.has(u.kind)?16:13;
  for(const side of [-1,1]){
   const x=u.x+Math.cos(angle)*offset*side,z=u.y-Math.sin(angle)*offset*side;
   const i=worldIndex(this.world,x,z);
   if(i<0||this.world.blocked[i])continue;
   const at=this.trackCount++%this.track.instanceMatrix.count;
   dummy.position.set(x-this.world.size*.5,this.heightAt(x,z)+1.15,z-this.world.size*.5);
   dummy.rotation.set(0,angle,0);dummy.scale.set(5.5,22,1);dummy.updateMatrix();
   this.track.setMatrixAt(at,dummy.matrix);
   this.track.count=Math.min(this.track.instanceMatrix.count,Math.max(this.track.count,at+1));
   this.track.instanceMatrix.needsUpdate=true;this.stats.tracks++;
  }
  if(this.dust.particles.length<this.dust.max-8&&this.rand()>.55){
   const x=u.x,z=u.y;this.particle(this.dust,x,z,this.heightAt(x,z)+9,18+this.rand()*20,
    .65+this.rand()*.65,(this.rand()-.5)*9,(this.rand()-.5)*9,7+this.rand()*13);
  }
 }
 /** One visual-only instance pool; at most ~7 wisps/second per moving tank.
  * Far away and lite-mode vehicles have reduced or no emission.
  */
 vehicleDustFor(u,old){
  const dx=u.x-old.x,dz=u.y-old.y,len=Math.hypot(dx,dz);
  const half=this.world.size*.5;
  const cameraDist=Math.hypot(this.camera.position.x-(u.x-half),
   this.camera.position.z-(u.y-half));
  if(!vehicleDustEligible({kind:u.kind,moving:u.moving,dx,dz,biome:this.biome,
   visible:true,enabled:this.vehicleDust,distanceToCamera:cameraDist,
   lite:this.lowQuality,tick:this.game.time*20,id:u.id}))return;
  if(this.trailDust.particles.length>=this.trailDust.max)return;
  const tail=vehicleDustTail(u,dx,dz,UNITS[u.kind]?.width??76);
  const side=(this.rand()-.5)*13;
  const x=tail.x-dz/len*side,z=tail.y+dx/len*side;
  this.particle(this.trailDust,x,z,this.heightAt(x,z)+7,
   u.kind==='tank'?35:u.kind==='artillery'?31:25,.55+this.rand()*.24,
   -dx/len*9+(this.rand()-.5)*4,-dz/len*9+(this.rand()-.5)*4,6+this.rand()*4);
 }
 addWreck(u){
  if(!addWreckRecord(this.wrecks,u,this.wreckHull.instanceMatrix.count))return;
  this.wreckCount=this.wrecks.length;
  this.stats.wrecks++;
  this.blastAt(u.x,u.y,true);
  this.drawWrecks();
 }
 drawWrecks(){
  let i=0;
  for(const w of this.wrecks){
   const ground=this.pos(w.x,w.y),yaw=w.yaw;
   const sink=wreckSink(w);
   // Three small sparse parts, not a full fake vehicle silhouette.
   const scale=w.kind==='bomber'?1.30:w.kind==='scout'?.95:
    w.kind==='rover'?.85:1;
   const forwardX=Math.sin(yaw),forwardZ=Math.cos(yaw);
   const sideX=Math.cos(yaw),sideZ=-Math.sin(yaw);
   const offset=(forward,side,height)=>{
    dummy.position.copy(ground);
    dummy.position.x+=forwardX*forward+sideX*side;
    dummy.position.z+=forwardZ*forward+sideZ*side;
    dummy.position.y+=height-sink;
   };
   // One battered armor plate partly buried in the sand.
   offset(-8*scale,-6*scale,2.3*scale);
   dummy.rotation.set(.29,yaw+.26,.41);
   dummy.scale.set(8*scale,2.5*scale,10*scale);
   dummy.updateMatrix();this.wreckHull.setMatrixAt(i,dummy.matrix);
   // One loose metal machinery chunk / wheel assembly.
   offset(8*scale,8*scale,3.3*scale);
   dummy.rotation.set(.52,yaw-.7,.66);
   dummy.scale.set(4.4*scale,3.3*scale,5.3*scale);
   dummy.updateMatrix();this.wreckTurret.setMatrixAt(i,dummy.matrix);
   // One short broken axle, gun barrel or wing spar.
   offset(0,-12*scale,1.7*scale);
   dummy.rotation.set(Math.PI/2-.19,yaw+.84,.11);
   dummy.scale.set(1.1*scale,10*scale,1.2*scale);
   dummy.updateMatrix();this.wreckBarrel.setMatrixAt(i,dummy.matrix);
   i++;
  }
  for(const mesh of [this.wreckHull,this.wreckTurret,this.wreckBarrel]){
   mesh.count=i;
   if(i)mesh.instanceMatrix.needsUpdate=true;
  }
 }
 captureAircraftCrash(entry,u){
  if(!entry?.node?.visible||!isAircraftWreck(u.kind))return false;
  const captured=adoptAircraftForCrash(entry);
  if(!captured)return false;
  if(this.crashes.length>=CRASH_CAP)this.releaseAircraftCrash(this.crashes.shift());
  // The Simulation removes dead units before sync(); the provided death
  // record may therefore contain only id/kind/hp. Recover the last 20-Hz
  // position captured by CombatEffects, never animate NaN world coordinates.
  const snapshot=this.lastUnits.get(u.id);
  const x=Number.isFinite(snapshot?.x)?snapshot.x:
   captured.root.position.x+this.world.size*.5;
  const y=Number.isFinite(snapshot?.y)?snapshot.y:
   captured.root.position.z+this.world.size*.5;
  const ground=this.pos(x,y);
  const start=Math.max(0,captured.root.position.y-ground.y);
  this.scene.add(captured.root);
  this.crashes.push({...captured,mesh:captured.root,id:u.id,
   x,y,angle:snapshot?.angle??u.angle??0,age:0,start,
   smokeClock:0,
   duration:crashDurationFor(u.kind),kind:u.kind});
  this.stats.crashes++;
  if(this.lastUnits.has(u.id))this.capturedAircraftIds.add(u.id);
  return true;
 }
 releaseAircraftCrash(record){
  disposeAircraftCrash(record);
 }
 updateAircraftCrashes(dt){
  if(!dt)return;
  for(let i=this.crashes.length-1;i>=0;i--){
   const c=this.crashes[i];
   c.age+=dt;
   const flight=aircraftCrashPose(c.kind,{x:c.x,y:c.y},
    c.angle,c.age,c.duration);
   const x=clamp(flight.x,8,this.world.size-8);
   const z=clamp(flight.y,8,this.world.size-8);
   const point=this.pos(x,z);
   c.mesh.position.copy(point);
   c.mesh.position.y+=c.start*flight.lift;
   c.mesh.rotation.z=flight.bank;
   c.mesh.rotation.x=flight.pitch;
   c.mesh.rotation.y=c.angle+flight.spin;
   // Frame-independent emission; short trails even on slower machines.
   c.smokeClock+=dt;
   while(c.smokeClock>=.14&&c.age<c.duration){
    c.smokeClock-=.14;
    this.particle(this.smoke,x,z,c.mesh.position.y+8,
     c.kind==='scout'?19:25,1.15,
     (this.rand()-.5)*9,(this.rand()-.5)*9,20);
    if(c.age>c.duration*.74&&this.rand()>.58)
     this.particle(this.flames,x,z,c.mesh.position.y+2,
      10+this.rand()*8,.17,0,0,12);
   }
   // End the crash from its OWN animation clock. The former if(t>=1)
   // referenced an undefined variable and crashed the entire WebGL loop
   // whenever a helicopter or bomber was destroyed.
   if(c.age>=c.duration){
    this.crashes.splice(i,1);
    this.releaseAircraftCrash(c);
    this.addWreck({...c,x,y:z});
   }
  }
 }
 // The simulation already supplies authoritative missiles and impact times.
 // This renderer interpolates their 3D trajectory without altering damage.
 rocketLaunchWorld(missile){
  const entry=this.battlefield?.units?.get(missile.source);
  // A tank anti-armor rocket is fired down its main cannon, not the roof
  // MG, Atlas infantry rifle or the center of the vehicle model.
  if(missile.type==='antiArmor'&&entry?.kind==='tank'){
   const muzzle=tankCannonMuzzleWorld(entry,missile.angle??0);
   if(muzzle)return muzzle;
  }
  const barrel=missile.id%6;
  // The procedural camouflaged shoulder launcher has its own real muzzle
  // node. Never fall back to the tank's offset for a human-sized rocket.
  const muzzle=missile.type==='scoutRocket'
   ?entry?.scoutRocketMuzzles?.[missile.id%2]
   :entry?.kind==='rocket'
   ?entry?.placeholder?.getObjectByName('RocketMuzzle_0')??entry?.detail?.getObjectByName('RocketMuzzle_0')
   :missile.type==='antiArmor'
   ?entry?.detail?.getObjectByName('AtlasMuzzleTip')
   :entry?.rocketMuzzles?.[barrel]??
    entry?.detail?.getObjectByName('RocketMuzzle_'+barrel);
  if(muzzle&&entry?.node){
   entry.node.updateWorldMatrix(true,true);
   return muzzle.getWorldPosition(new THREE.Vector3());
  }
  const a=missile.angle??Math.atan2(
   missile.to.y-missile.from.y,missile.to.x-missile.from.x);
  const forward=missile.type==='scoutRocket'?24:missile.type==='antiArmor'?29:32;
  const x=missile.from.x+Math.cos(a)*forward;
  const z=missile.from.y+Math.sin(a)*forward;
  return this.pos(x,z,this.heightAt(missile.from.x,missile.from.y)+
   (missile.type==='scoutRocket'?183:missile.type==='antiArmor'?43:52));
 }
 updateRockets(active=true,subTick=0){
  const live=new Set(),up=new THREE.Vector3(0,1,0);
  let count=0,streakCount=0,artilleryCount=0;
  for(const missile of this.game.missiles){
   if(missile.type==='bomb')continue;
   live.add(missile.id);
   const sourceKind=this.game.unitById?.get(missile.source)?.kind??
    this.battlefield?.units?.get(missile.source)?.kind;
   const kind=ordnanceVisualKind(missile,sourceKind);
   const profile=ordnanceVisualProfile(missile,sourceKind);
   if(!this.rocketOrigins.has(missile.id)){
    const origin=this.rocketLaunchWorld(missile);
    this.rocketOrigins.set(missile.id,origin);
    this.ordnanceKinds.set(missile.id,kind);
    this.statsRocket.launched++;
    // Short, source-specific muzzle blast at the real authored barrel.
    if(active&&this.game.canSee(0,missile.from)){
     const firing=this.battlefield?.units?.get(missile.source);
     if(kind==='tank'&&firing)firing.mainLaunchAt=missile.at;
     const x=origin.x+this.world.size*.5,z=origin.z+this.world.size*.5;
     this.particle(this.flash,x,z,origin.y,profile.muzzleFlash,.14);
     const backblast=kind==='artillery'?4:kind==='tank'?2:1;
     for(let n=0;n<backblast;n++){
      this.particle(this.smoke,x+(this.rand()-.5)*7,z+(this.rand()-.5)*7,
       origin.y,profile.smokeSize*(1.15+this.rand()*.6),.42+this.rand()*.38,
       (this.rand()-.5)*26,(this.rand()-.5)*26,4+this.rand()*8);
     }
    }
   }
   const duration=Math.max(.01,missile.impactAt-missile.at);
   const progress=clamp((this.game.time+(active?subTick:0)-missile.at)/duration,0,.999);
   const origin=this.rocketOrigins.get(missile.id);
   const targetUnit=missile.target===undefined?null:
    this.game.units.find(u=>u.id===missile.target&&u.hp>0);
   const targetEntry=targetUnit?this.battlefield?.units?.get(targetUnit.id):null;
   const terrainY=this.heightAt(missile.to.x,missile.to.y);
   const actualY=targetUnit&&targetEntry?.node?.visible&&
    (targetUnit.kind==='scout'||targetUnit.kind==='bomber')
    ?targetEntry.node.position.y+aircraftAimOffsetY(targetUnit.kind,targetEntry.modelHeight)
    :guidedRocketAimY(missile,targetUnit,terrainY,targetEntry?.modelHeight);
   const target=this.pos(missile.to.x,missile.to.y,actualY);
   const displacement=target.clone().sub(origin);
   const arc=Math.min(120,Math.max(35,
    Math.hypot(missile.to.x-missile.from.x,missile.to.y-missile.from.y)*.14));
   const point=origin.clone().addScaledVector(displacement,progress);
   point.y+=Math.sin(progress*Math.PI)*arc;
   // Never reveal unseen enemy fire, even through its glowing wake.
   const x=point.x+this.world.size*.5,z=point.z+this.world.size*.5;
   if(!this.game.canSee(0,{x,y:z}))continue;
   if(count>=this.rockets.instanceMatrix.count)break;
   const heading=displacement.clone();
   heading.y+=Math.cos(progress*Math.PI)*Math.PI*arc;
   heading.normalize();
   dummy.position.copy(point);
   dummy.quaternion.setFromUnitVectors(up,heading);
   dummy.scale.setScalar(profile.body);dummy.updateMatrix();
   this.rockets.setMatrixAt(count,dummy.matrix);
   dummy.position.copy(point).addScaledVector(heading,11*profile.body);
   dummy.updateMatrix();this.rocketNoses.setMatrixAt(count,dummy.matrix);
   dummy.position.copy(point).addScaledVector(heading,-14*profile.body);
   dummy.quaternion.setFromUnitVectors(up,heading.clone().negate());
   dummy.scale.setScalar(profile.exhaust);dummy.updateMatrix();
   this.rocketExhaust.setMatrixAt(count,dummy.matrix);
   if(kind==='artillery'){
    // Match the body quaternion BEFORE assigning local fin/collar frames;
    // all geometry remains centered on this one authoritative missile.
    rocketVisualOrientation.setFromUnitVectors(up,heading);
    dummy.quaternion.copy(rocketVisualOrientation);
    dummy.scale.setScalar(profile.body);
    dummy.position.copy(point);dummy.updateMatrix();
    this.artilleryFins.setMatrixAt(artilleryCount,dummy.matrix);
    dummy.position.copy(point).addScaledVector(heading,-8.5*profile.body);
    dummy.updateMatrix();
    this.artilleryNozzles.setMatrixAt(artilleryCount,dummy.matrix);
    dummy.position.copy(point).addScaledVector(heading,5.8*profile.body);
    dummy.updateMatrix();
    this.artilleryBands.setMatrixAt(artilleryCount,dummy.matrix);
    artilleryCount++;
   }
   count++;
   let history=this.rocketHistory.get(missile.id);
   if(active)history=appendOrdnanceTrail(history,point);
   if(history)this.rocketHistory.set(missile.id,history);
   // Actual 3D geometry of the fading bright trail, pooled per frame.
   if(history)for(let k=0;k<history.length-1;k++){
    if(streakCount>=this.rocketStreaks.instanceMatrix.count)break;
    const a=history[k],b=history[k+1];
    const delta=b.clone().sub(a),span=delta.length();
    if(span<.01)continue;
    dummy.position.copy(a).add(b).multiplyScalar(.5);
    dummy.quaternion.setFromUnitVectors(up,delta.normalize());
    dummy.scale.set(.88*profile.streak,span,.88*profile.streak);
    dummy.updateMatrix();
    this.rocketStreaks.setMatrixAt(streakCount++,dummy.matrix);
   }
   if(active&&this.game.time-(this.rocketTrailAt.get(missile.id)??-1)>profile.smokeRate){
    this.rocketTrailAt.set(missile.id,this.game.time);
    const tail=point.clone().addScaledVector(heading,-14*profile.body);
    const rocketJet=kind==='artillery';
    this.particle(rocketJet?this.rocketSmoke:this.smoke,
     tail.x+this.world.size*.5,tail.z+this.world.size*.5,
     tail.y,profile.smokeSize+this.rand()*(rocketJet?11:6),
     rocketJet?.88+this.rand()*.55:.66+this.rand()*.40,
     (this.rand()-.5)*(rocketJet?10:8),
     (this.rand()-.5)*(rocketJet?10:8),4+this.rand()*7);
    // Slightly offset second translucent puff makes a rolling 3D exhaust
    // plume instead of a perfectly uniform orange cone/ribbon.
    if(rocketJet&&this.rand()>.43){
     const along=point.clone().addScaledVector(heading,-26*profile.body);
     this.particle(this.rocketSmoke,along.x+this.world.size*.5,
      along.z+this.world.size*.5,along.y,12+this.rand()*11,
      .67+this.rand()*.28,(this.rand()-.5)*9,(this.rand()-.5)*9,3+this.rand()*7);
    }
   }
  }
  for(const mesh of [this.rockets,this.rocketNoses,this.rocketExhaust]){
   mesh.count=count;
   if(count)mesh.instanceMatrix.needsUpdate=true;
  }
  for(const mesh of [this.artilleryFins,this.artilleryNozzles,this.artilleryBands]){
   mesh.count=artilleryCount;
   if(artilleryCount)mesh.instanceMatrix.needsUpdate=true;
  }
  this.rocketStreaks.count=streakCount;
  if(streakCount)this.rocketStreaks.instanceMatrix.needsUpdate=true;
  this.stats.rockets=count;this.statsRocket.visible=count;
  for(const id of this.rocketOrigins.keys())if(!live.has(id)){
   this.rocketOrigins.delete(id);
   this.rocketTrailAt.delete(id);
   this.rocketHistory.delete(id);
  }
 }
 updateFallingBombs(active=true,subTick=0){
  let count=0;
  const live=new Set(),up=new THREE.Vector3(0,1,0);
  for(const missile of this.game.missiles){
   if(missile.type!=='bomb')continue;
   live.add(missile.id);
   if(!this.ordnanceKinds.has(missile.id))this.ordnanceKinds.set(missile.id,'bomb');
   const duration=Math.max(.01,missile.impactAt-missile.at);
   const progress=clamp((this.game.time+(active?subTick:0)-missile.at)/duration,0,.999);
   const x=missile.from.x+(missile.to.x-missile.from.x)*progress;
   const z=missile.from.y+(missile.to.y-missile.from.y)*progress;
   if(!this.game.canSee(0,{x,y:z}))continue;
   if(count>=this.bombBodies.instanceMatrix.count)break;
   const from=this.pos(missile.from.x,missile.from.y,
    this.heightAt(missile.from.x,missile.from.y)+170);
   const to=this.pos(missile.to.x,missile.to.y,
    this.heightAt(missile.to.x,missile.to.y)+8);
   const point=from.clone().lerp(to,progress);
   const fall=to.clone().sub(from).normalize();
   dummy.position.copy(point);
   dummy.quaternion.setFromUnitVectors(up,fall);
   dummy.scale.setScalar(1);dummy.updateMatrix();
   this.bombBodies.setMatrixAt(count,dummy.matrix);
   dummy.position.copy(point).addScaledVector(fall,11);
   dummy.updateMatrix();this.bombNoses.setMatrixAt(count,dummy.matrix);
   dummy.position.copy(point).addScaledVector(fall,-8);
   dummy.updateMatrix();
   this.bombFinsA.setMatrixAt(count,dummy.matrix);
   this.bombFinsB.setMatrixAt(count,dummy.matrix);
   count++;
   if(active&&this.game.time-(this.bombTrailAt.get(missile.id)??-1)>.10){
    this.bombTrailAt.set(missile.id,this.game.time);
    // Falling bombs have a subtle slipstream, not a rocket motor flame.
    this.particle(this.smoke,x,z,point.y+9,ORDNANCE_VISUALS.bomb.smokeSize,
     .30+this.rand()*.22,(this.rand()-.5)*3,(this.rand()-.5)*3,4);
   }
  }
  for(const mesh of [this.bombBodies,this.bombNoses,this.bombFinsA,this.bombFinsB]){
   mesh.count=count;
   if(count)mesh.instanceMatrix.needsUpdate=true;
  }
  for(const id of this.bombTrailAt.keys())if(!live.has(id))this.bombTrailAt.delete(id);
 }
 pollSimulation(){
  for(const blast of this.game.blasts){
   const key=String(blast.id)+'@'+String(blast.at);
   if(this.seenBlasts.has(key))continue;
   this.seenBlasts.add(key);
   if(this.seenBlasts.size>1500)this.seenBlasts.clear();
   const weaponKind=this.ordnanceKinds.get(blast.id)??'default';
   this.blastAt(blast.x,blast.y,true,weaponKind);
   this.ordnanceKinds.delete(blast.id);
  }
  for(const shot of this.game.shots){
   if(this.seenShots.has(shot))continue;
   this.seenShots.add(shot);
   if(shot.weapon==='flame'){this.flameStreamAt(shot);continue;}
   this.muzzleAt(shot);
   if(shot.miss){
    this.sandMissAt(shot);
    continue;
   }
   if(!shot.hit)continue;
   const p=shot.groundTo??shot.to;
   if(['cannon','rocket','turret','machinegun','rifle','heavy','pistol'].includes(shot.weapon))
    this.impactAt(shot);
  }
  // Expensive per-unit visual history only changes on a fixed simulation
  // tick (20 Hz), not every 60–120 FPS rendering frame.
  if(this.lastUnitPollTime===this.game.time)return;
  this.lastUnitPollTime=this.game.time;
  const next=new Map();
  for(const u of this.game.units){
   if(u.hp<=0||u.carrier)continue;
   const old=this.lastUnits.get(u.id),current={x:u.x,y:u.y,angle:u.angle,kind:u.kind,owner:u.owner,flightHeight:u.flightHeight??1};
   if(old)this.tracksFor(u,old);
   next.set(u.id,current);
  }
  for(const [id,old] of this.lastUnits){
   if(next.has(id))continue;
   const found=this.game.units.find(u=>u.id===id);
   if(found?.carrier)continue; // boarding a transport is not a death
   if(!this.game.canSee(0,{x:old.x,y:old.y}))continue;
   if(this.capturedAircraftIds.delete(id))continue; // already flying as its authored textured GLB
   if(isAircraftWreck(old.kind))this.addWreck(old); // no model loaded: explode, never show a gray dummy
   else if(isWreckableUnit(old.kind))this.addWreck(old);
  }
  this.lastUnits=next;
  this.damagedVehicleSmoke(this.game.units);
 }
 damagedVehicleSmoke(units){
  let emitted=0;
  const sweeping=this.game.time-this.lastDamageSmokeSweep>=1.5;
  const live=sweeping?new Set():null;
  for(const u of units){
   if(!u.hp||u.carrier)continue;
   if(live)live.add(u.id);
   // Track the entire roster for cleanup, without emitting past the cap.
   if(emitted>=6)continue;
   const intensity=damagedVehicleIntensity(u,UNITS[u.kind]?.hp);
   if(intensity<=0||!this.game.canSee(0,u))continue;
   const last=this.lastDamageSmoke.get(u.id)??-Infinity;
   if(this.game.time-last<(.76-intensity*.36))continue;
   this.lastDamageSmoke.set(u.id,this.game.time);
   this.particle(this.smoke,u.x,u.y,this.heightAt(u.x,u.y)+34,
    13+intensity*22,1.1+intensity*1.6,
    (this.rand()-.5)*8,(this.rand()-.5)*8,12+intensity*20);
   if(intensity>.91&&this.rand()>.75)
    this.particle(this.flames,u.x,u.y,this.heightAt(u.x,u.y)+27,
     8+this.rand()*8,.18+this.rand()*.22,0,0,16);
   emitted++;
  }
  // Remove dead vehicles from the small cooldown table every ~1.5 s;
  // rebuilding once per frame would create more work than these effects.
  if(sweeping){
   this.lastDamageSmokeSweep=this.game.time;
   for(const id of this.lastDamageSmoke.keys())
    if(!live.has(id))this.lastDamageSmoke.delete(id);
  }
 }
 update(dt,active=true,subTick=0){
  this.pollSimulation();
  this.updateRockets(active,subTick);
  this.updateFallingBombs(active,subTick);
  if(!active)return;
  this.frame++;
  this.flameJet.update(dt,this.camera);
  this.updateBlastGlow(dt);
  this.updateAircraftCrashes(dt);
  this.wreckSync+=dt;
  this.wreckSmokeClock+=dt;
  if(this.wreckSmokeClock>=.38){
   this.wreckSmokeClock=0;
   // Only the newest visible burning hulls emit; max four puffs per tick.
   let smoked=0;
   for(let i=this.wrecks.length-1;i>=0&&smoked<4;i--){
    const wreck=this.wrecks[i],intensity=wreckSmokeFraction(wreck);
    if(intensity<=0||!this.game.canSee(0,{x:wreck.x,y:wreck.y}))continue;
    const x=wreck.x,z=wreck.y;
    this.particle(this.smoke,x,z,this.heightAt(x,z)+10,
     14+intensity*20,1+intensity*1.5,
     (this.rand()-.5)*6,(this.rand()-.5)*6,13+intensity*17);
    if(intensity>.65&&this.rand()>.83)
     this.particle(this.flames,x,z,this.heightAt(x,z)+8,7+intensity*7,.23);
    smoked++;
   }
  }
  if(advanceWreckRecords(this.wrecks,dt)){
   this.wreckCount=this.wrecks.length;
   if(this.wreckSync>=.20){
    this.wreckSync=0;
    this.drawWrecks();
   }
  }
  for(const emitter of this.emitters){
   emitter.life-=dt;emitter.clock+=dt;
   while(emitter.clock>=emitter.frequency&&emitter.life>0){
    emitter.clock-=emitter.frequency;
    const x=emitter.x+(this.rand()-.5)*28,z=emitter.z+(this.rand()-.5)*28;
    this.particle(this.smoke,x,z,this.heightAt(x,z)+18,28+this.rand()*30,2+this.rand()*2,
      (this.rand()-.5)*14,(this.rand()-.5)*14,26+this.rand()*36);
    if(this.rand()>.90)this.particle(this.flames,x,z,this.heightAt(x,z)+7,9+this.rand()*12,.2+this.rand()*.28,0,0,15);
   }
  }
  // Reuse arrays through long firefights instead of allocating per frame.
  let kept=0;
  for(let i=0;i<this.emitters.length;i++)
   if(this.emitters[i].life>0)this.emitters[kept++]=this.emitters[i];
  this.emitters.length=kept;
  kept=0;
  for(let i=0;i<this.shocks.length;i++){
   const item=this.shocks[i];item.life-=dt;
   if(item.life>0)this.shocks[kept++]=item;
  }
  this.shocks.length=kept;
  let shockIndex=0;
  for(const shock of this.shocks){
   const progress=1-shock.life/shock.ttl;
   const radius=Math.max(1,shock.max*(1-.84*(1-progress)**2));
   dummy.position.set(shock.x-this.world.size*.5,shock.y,
    shock.z-this.world.size*.5);
   dummy.rotation.set(0,0,0);
   this.shockFade.setX(shockIndex,(1-progress)**2);
   dummy.scale.set(radius,radius*.48,radius);
   dummy.updateMatrix();this.shockwave.setMatrixAt(shockIndex++,dummy.matrix);
  }
  uploadInstances(this.shockwave,shockIndex);
  for(const pool of this.pools){
   let k=0;
   const particles=pool.particles;
   for(let i=0;i<particles.length;i++){
    const p=particles[i];
    p.life-=dt;
    if(p.life<=0){pool.free.push(p);continue;}
    p.x+=p.vx*dt;p.z+=p.vz*dt;
    p.y+=p.vy*dt;
    if(pool.mode==='debris'){
     p.y-=115*dt*dt;p.vy-=230*dt;
     if(p.y<=p.floor){
      p.y=p.floor;p.vy=Math.abs(p.vy)*.19;p.vx*=.42;p.vz*=.42;
     }
    }
    // Slow irregular smoke advection avoids a stationary stack of identical
    // circular sprites; deterministic elapsed time, no frame RNG or gameplay.
    if(pool.mode==='smoke'||pool.mode==='rocketSmoke'){
     const age=p.ttl-p.life;
     p.x+=Math.sin(age*2.2+p.angle*15)*dt*5;
     p.z+=Math.cos(age*1.7+p.angle*13)*dt*4;
    }
    const progress=clamp(p.life/p.ttl,0,1);
    const age=1-progress;
    const vapor=pool.mode==='smoke'||pool.mode==='rocketSmoke'||pool.mode==='dust';
    const scale=p.size*(vapor?.65+age*1.25:pool.mode==='flame'?.78+.5*age:1);
    pool.fade.setX(k,vapor?progress*(2-progress)*Math.min(1,progress*2):
     pool.mode==='flash'?progress:Math.min(1,progress*3));
    dummy.position.set(p.x-this.world.size*.5,p.y,p.z-this.world.size*.5);
    dummy.quaternion.copy(this.camera.quaternion);
    if(vapor||pool.mode==='debris'||pool.mode==='flame')
     dummy.rotateZ(p.angle*(1+age*(pool.mode==='debris'?32:3)));
    const width=scale*(pool.mode==='spark'?.45:
     pool.mode==='smoke'||pool.mode==='rocketSmoke'?1.13:1);
    const height=scale*(pool.mode==='dust'?.57:pool.mode==='flame'?1.27:pool.mode==='debris'?.66:1);
    dummy.scale.set(width,height,1);dummy.updateMatrix();
    pool.mesh.setMatrixAt(k,dummy.matrix);
    particles[k++]=p;
   }
   particles.length=k;
   uploadInstances(pool.mesh,k);
  }
  this.activeParticles=this.particleCount;
 }
 get particleCount(){return this.smoke.particles.length+this.rocketSmoke.particles.length+this.flash.particles.length+this.flames.particles.length+this.dust.particles.length+this.trailDust.particles.length+this.sparks.particles.length+this.debris.particles.length;}
}
const worldIndex=(world,x,z)=>world.index({x,y:z});
