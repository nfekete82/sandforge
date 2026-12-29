import * as THREE from 'three';
import {disposeSkinnedTrousers} from './webgl-human-skinned-trousers.js';
import {disposeRocketLauncher} from '/webgl-rocket-infantry.js';
import {restoreHumanStance,applyHumanStance} from '/webgl-human-stance.js';
import {updateEngineerTools} from '/webgl-engineer-tools.js';
import {UNITS,BUILDINGS} from '/src/reborn/catalog.js';
import {healthFraction,healthColor,showHealthBar} from '/webgl-health.js';
import {turretMuzzleOffset} from '/webgl-scale.js';

const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
const infantry=new Set(['infantry','medic','engineer','heavy','rocket']);
const air=new Set(['scout','bomber','drone']);
const barGeo=new THREE.PlaneGeometry(1,1);
const bgMat=new THREE.MeshBasicMaterial({
 color:'#101c21',transparent:true,opacity:.93,depthTest:false,depthWrite:false,side:THREE.DoubleSide
});
// Small blue/red outline around the existing green HP bar. Health fraction
// stays green/yellow/red: only the owner border indicates the faction.
const outlineMats=[0,1].map(owner=>new THREE.MeshBasicMaterial({
 color:owner===0?'#64bfe3':'#ed8b77',transparent:true,opacity:.93,
 depthTest:false,depthWrite:false,side:THREE.DoubleSide,toneMapped:false
}));

function muzzleTexture(){
 const canvas=document.createElement('canvas');
 canvas.width=canvas.height=64;
 const ctx=canvas.getContext('2d');
 const grad=ctx.createRadialGradient(32,32,0,32,32,31);
 grad.addColorStop(0,'rgba(255,255,237,1)');
 grad.addColorStop(.17,'rgba(255,238,151,1)');
 grad.addColorStop(.4,'rgba(255,172,46,.85)');
 grad.addColorStop(.67,'rgba(235,97,26,.35)');
 grad.addColorStop(1,'rgba(204,70,21,0)');
 ctx.fillStyle=grad;ctx.fillRect(0,0,64,64);
 const texture=new THREE.CanvasTexture(canvas);
 texture.colorSpace=THREE.SRGBColorSpace;
 return texture;
}
const flashTex=muzzleTexture();
const ownerColor=owner=>owner===0?'#68ddf5':'#ff8a69';
const pulseSize=kind=>infantry.has(kind)?17:air.has(kind)?36:kind==='tank'?40:35;
const barWidth=(kind,type)=>type==='building'
 ?Math.max(36,Math.min(56,(BUILDINGS[kind]?.width??115)*.26)):
 infantry.has(kind)?19:air.has(kind)?36:31;
const barAltitude=(kind,type)=>type==='building'
 ?Math.max(65,Math.min(144,(BUILDINGS[kind]?.width??130)*.55)):
 infantry.has(kind)?43:air.has(kind)?49:56;

function statusBar(scene,entity,type){
 const width=barWidth(entity.kind,type);
 const root=new THREE.Group();
 root.name='hp-'+type+'-'+entity.id;
 root.userData={type,id:entity.id,healthBar:true};
 const surround=new THREE.Mesh(barGeo,outlineMats[entity.owner===1?1:0]);
 surround.scale.set(width+1.4,4.0,1);surround.position.z=0;surround.renderOrder=1016;
 root.add(surround);
 const back=new THREE.Mesh(barGeo,bgMat);
 back.scale.set(width,2.8,1);back.position.z=.9;back.renderOrder=1017;
 root.add(back);
 // All three health pieces must share the transparent rendering pass: an
 // opaque fill drawn before the translucent background appeared BLACK.
 const fillMaterial=new THREE.MeshBasicMaterial({color:'#24e568',transparent:true,opacity:1,depthTest:false,
  depthWrite:false,side:THREE.DoubleSide,toneMapped:false});
 const fill=new THREE.Mesh(barGeo,fillMaterial);
 fill.scale.set(width-1.8,2.0,1);fill.position.z=1.8;fill.renderOrder=1018;root.add(fill);
 root.renderOrder=1015;
 scene.add(root);
 return {root,fill,fillMaterial,width:width-1.8,altitude:barAltitude(entity.kind,type),
   previousHp:entity.hp,hitPulse:0,healPulse:0};
}

function flashSprite(entry,entity,type){
 if(type==='unit'&&(entity.kind==='drone'||entity.kind==='supply'))return null;
 if(type==='building'&&entity.kind==='turret')return null;
 // Rocket artillery flashes belong to the individual launch tubes. The
 // former generic sprite looked like an MG and hovered above the truck.
 if(type==='unit'&&entity.kind==='artillery')return null;
 const mat=new THREE.SpriteMaterial({map:flashTex,color:'#fff3bd',
  blending:THREE.AdditiveBlending,transparent:true,depthWrite:false,depthTest:true,
  opacity:0,toneMapped:false});
 const flash=new THREE.Sprite(mat);
 flash.name='weapon-flash';
 const kind=entity.kind,wide=type==='unit'?(UNITS[kind]?.width??38):Math.min(60,(BUILDINGS[kind]?.width??120)*.32);
 flash.position.set(wide*.10,type==='unit'?(infantry.has(kind)?26:38):60,wide*.42);
 flash.scale.setScalar(pulseSize(kind));
 flash.visible=false;
 entry.node.add(flash);
 return flash;
}

/** Presentation owns ONLY graphics. HP, visibility, combat and movement remain
 * authoritative in Simulation and the existing unit/structure collections.
 */
export class SandforgeActorPresentation {
 constructor(scene,camera,game){
  Object.assign(this,{scene,camera,game});
  this.seenShots=new WeakSet();
  this.status=new Map();
  this.stats={shots:0,hits:0,heals:0,visibleBars:0,walking:0,shooting:0};
  this.time=0;
  // Default: unobtrusive health indicators, always available by HUD toggle.
  // Full-health unselected actors do not cover the scene in green bars.
  this.showHealth='smart';
  // Keep the actual rendered infantry model briefly after death, prone on
  // the sand. No dark rectangular "death decal" or new polygon geometry.
  // Move, don't clone, the existing model: bounded and GPU-cheap.
  this.remnants=[];
  this.maxRemnants=28;
  this.remnantSeconds=9;
  this.remnantFadeSeconds=2.1;
 }
 attach(entry,entity,type){
  const bar=statusBar(this.scene,entity,type);
  const flash=flashSprite(entry,entity,type);
  // Separate emitters track the simulation's actual 0/1 barrel index.
  // Place them in scene/world space so the building's cardinal facing does
  // not introduce a second rotation or move the flashes off the barrels.
  const turretFlashes=type==='building'&&entity.kind==='turret'
   ?[0,1].map(barrel=>{
     const material=new THREE.SpriteMaterial({map:flashTex,color:'#fff1b0',
      blending:THREE.AdditiveBlending,transparent:true,depthWrite:false,depthTest:true,
      opacity:0,toneMapped:false});
     const sprite=new THREE.Sprite(material);
     sprite.name='turret-muzzle-'+barrel;
     sprite.userData={barrel,visualOnly:true};
     sprite.visible=false;this.scene.add(sprite);
     return sprite;
    }):null;
  const state={bar,flash,turretFlashes,turretPulses:[0,0],
   shotPulse:0,shotTrigger:0,type,unitId:entity.id};
  entry.presentation=state;
  this.status.set(type+':'+entity.id,state);
  return state;
 }
 remove(entry,entity=null){
  const state=entry?.presentation;
  if(!state)return;
  // Soldiers must remain recognizable, not a flat dark rectangle.
  // The GLB or fallback mesh is reused at the last known position, posed
  // on its side. Release ONLY actor-owned resources on expiry.
  if(entity?.hp<=0&&infantry.has(entity.kind)&&entry.node.visible){
   const detail=entry.detail??entry.placeholder;
   if(detail){
    const wasFallback=detail===entry.placeholder;
    if(entry.animation?.mixer){
     entry.animation.mixer.stopAllAction();
     if(entry.detail)entry.animation.mixer.uncacheRoot(entry.detail);
     entry.animation=null;
    }
    entry.node.remove(detail);
    if(wasFallback)entry.placeholder=null;
    else entry.detail=null;
    const fallen=new THREE.Group(),pose=new THREE.Group();
    fallen.name='fallen-soldier-'+entity.kind+'-'+entity.id;
    fallen.userData={deathEffect:true,nonPlayable:true,corpse:true};
    fallen.position.copy(entry.node.position);
    fallen.rotation.y=entry.node.rotation.y;
    pose.position.y=3;
    pose.rotation.x=Math.PI/2;
    pose.rotation.z=(entity.id%2?1:-1)*.13;
    pose.add(detail);fallen.add(pose);
    // Reuse the real soldier's rig and PBR textures, but clone just its
    // material instances. Fading must never modify globally cached GLB
    // materials shared with living units or other fallen soldiers.
    const fadeMaterials=[],ownedOriginals=new Set(),materialCopies=new Map();
    detail.traverse(mesh=>{
     if(!mesh.isMesh)return;
     mesh.raycast=()=>{};
     const cloneMaterial=material=>{
      if(!material)return material;
      if(materialCopies.has(material))return materialCopies.get(material);
      const copy=material.clone();
      copy.transparent=true;copy.depthWrite=true;
      copy.userData={...copy.userData,cosmeticRemnant:true};
      delete copy.userData.sandforgeFactionTint;
      fadeMaterials.push({material:copy,opacity:material.opacity??1});
      if(wasFallback||material.userData?.sandforgeFactionTint)
       ownedOriginals.add(material);
      materialCopies.set(material,copy);
      return copy;
     };
     mesh.material=Array.isArray(mesh.material)
      ?mesh.material.map(cloneMaterial):cloneMaterial(mesh.material);
    });
    this.scene.add(fallen);
    this.remnants.push({
     mesh:fallen,model:detail,wasFallback,fadeMaterials,ownedOriginals,
     time:this.remnantSeconds,total:this.remnantSeconds
    });
    while(this.remnants.length>this.maxRemnants)
     this.removeRemnant(this.remnants.shift());
   }
  }
  this.scene.remove(state.bar.root);
  state.bar.fillMaterial.dispose();
  if(state.flash){
   state.flash.material.dispose();
   entry.node.remove(state.flash);
  }
  for(const sprite of state.turretFlashes??[]){
   this.scene.remove(sprite);sprite.material.dispose();
  }
  this.status.delete(state.type+':'+state.unitId);
  entry.presentation=null;
 }
 removeRemnant(r){
  if(!r)return;
  this.scene.remove(r.mesh);
  if(!r.wasFallback){
   disposeRocketLauncher(r.model);
   disposeSkinnedTrousers(r.model);
  }
  const geometries=new Set(),materials=new Set();
  r.model?.traverse(node=>{
   if(!node.isMesh)return;
   if(r.wasFallback&&node.geometry)geometries.add(node.geometry);
   for(const mat of Array.isArray(node.material)?node.material:[node.material]){
    if(mat&&(r.wasFallback||mat.userData?.sandforgeFactionTint))
     materials.add(mat);
   }
  });
  for(const owned of r.ownedOriginals??[])materials.add(owned);
  for(const {material} of r.fadeMaterials??[])materials.add(material);
  for(const material of materials)material.dispose();
  for(const geometry of geometries)geometry.dispose();
  r.mesh.clear();
 }
 stepRemnants(dt=0,active=true){
  if(!active)return;
  this.remnants=this.remnants.filter(r=>{
   r.time-=dt;
   if(r.time>0){
    // Remain identifiable on the sand before fading over the final 2.1s.
    // No new meshes; cloned material instances share existing PBR textures.
    if(r.time<this.remnantFadeSeconds){
     const alpha=Math.max(0,r.time/this.remnantFadeSeconds);
     for(const {material,opacity} of r.fadeMaterials)
      material.opacity=opacity*alpha;
     r.mesh.position.y-=dt*2.4;
    }
    return true;
   }
   this.removeRemnant(r);
   return false;
  });
 }
 setHealthMode(mode){
  if(['smart','all','selected','damaged','off'].includes(mode))this.showHealth=mode;
 }
 consumeShots(units,bases){
  for(const shot of this.game.shots){
   if(this.seenShots.has(shot))continue;
   this.seenShots.add(shot);
   if(!shot.source)continue;
   const entry=units.get(shot.source)??bases.get(shot.source);
   if(!entry||!entry.node.visible)continue;
   const state=entry.presentation;
   if(!state)continue;
   state.shotPulse=.23;
   if(state.turretFlashes&&shot.weapon==='turret')
    state.turretPulses[shot.barrel===1?1:0]=.17;
   state.shotTrigger++;
   this.stats.shots++;
  }
 }
 // Health bars and turret muzzle sprites live directly in the scene, not
 // beneath entry.node. Hiding an enemy's 3D model alone can otherwise leak
 // its old HP bar after a bomber reveals and then leaves the sector.
 // This cheap path skips animation/HP calculations when culled under fog.
 hideWhenCulled(entry){
  const state=entry?.presentation;
  if(!state)return;
  state.bar.root.visible=false;
  if(state.flash)state.flash.visible=false;
  for(const sprite of state.turretFlashes??[])sprite.visible=false;
  state.shotPulse=0;
  if(state.turretPulses)state.turretPulses.fill(0);
 }
 update(entry,entity,type,dt=0,selected=false,active=true){
  const state=entry.presentation??this.attach(entry,entity,type);
  const bar=state.bar;
  const hp=Math.max(0,entity.hp);
  const maxHp=type==='unit'?this.game.maxUnitHp(entity):(BUILDINGS[entity.kind]?.hp??hp);
  const pct=healthFraction(hp,maxHp);
  if(hp<bar.previousHp-.001){
   bar.hitPulse=.26;
   state.hurtTime=.25;
   this.stats.hits++;
  }
  if(hp>bar.previousHp+.001){bar.healPulse=.22;this.stats.heals++;}
  bar.previousHp=hp;
  bar.hitPulse=Math.max(0,bar.hitPulse-dt);
  bar.healPulse=Math.max(0,bar.healPulse-dt);
  const visible=entry.node.visible&&hp>0;
  // Hold a full-HP attacker's bar for a short time after its latest real
  // shot. Damaged units remain visible; no opponent is exposed through fog.
  if(state.shotPulse>0||bar.hitPulse>0||entity.fire>0)
   state.healthCombatUntil=Math.max(state.healthCombatUntil??0,this.game.time+3.2);
  const fighting=!!(state.healthCombatUntil>this.game.time||
   entity.defendUntil>this.game.time);
  const showBar=showHealthBar({mode:this.showHealth,visible,selected,
    fraction:pct,combatActive:fighting});
  bar.root.visible=showBar&&!entry.productionMotion?.hideHealth;
  // Headquarters may be captured and switch faction without respawning.
  bar.root.children[0].material=outlineMats[entity.owner===1?1:0];
  if(bar.root.visible)this.stats.visibleBars++;
  if(visible){
   bar.root.position.copy(entry.node.position);
   bar.root.position.y+=entry.modelHeight?Math.max(bar.altitude,entry.modelHeight+5):bar.altitude;
   bar.root.quaternion.copy(this.camera.quaternion);
   bar.fill.scale.x=bar.width*pct;
   bar.fill.position.x=-(bar.width*(1-pct))/2;
   // Health is authoritative: full HP green, depleted HP loses actual width
   // and transitions through yellow/orange/red. Hit flashes never overwrite it.
   const color=healthColor(pct);
   bar.fraction=pct;
   if(bar.lastColor!==color){bar.fillMaterial.color.set(color);bar.lastColor=color;}
   // No selection enlargement: fixed physical size, like the Canvas UI.
   bar.root.scale.setScalar(1);
  }
  // A brief additive muzzle flash is driven only by real Shot events.
  state.shotPulse=Math.max(0,state.shotPulse-dt);
  if(state.flash){
   state.flash.visible=visible&&state.shotPulse>0;
   if(state.flash.visible){
    const strength=clamp(state.shotPulse/.23,0,1);
    state.flash.material.opacity=.96*strength*strength;
    const scale=pulseSize(entity.kind)*(.5+(1-strength)*.7);
    state.flash.scale.set(scale,scale,1);
   }
  }
  if(state.turretFlashes){
   const angle=Number.isFinite(entity.turretAngle)?entity.turretAngle:0;
   const muzzles=entry.motion?.muzzles;
   if(!state.turretPulses.some(p=>p>0)&&!state.turretFlashes.some(f=>f.visible))return;
   for(let barrel=0;barrel<2;barrel++){
    const sprite=state.turretFlashes[barrel];
    state.turretPulses[barrel]=Math.max(0,state.turretPulses[barrel]-dt);
    const pulse=state.turretPulses[barrel];
    // Read the actual GLB barrel endpoints after target rotation, model
    // normalization and building placement. Never guess world offsets.
    if(muzzles?.[barrel])muzzles[barrel].getWorldPosition(sprite.position);
    else{
     const offset=turretMuzzleOffset(angle,barrel);
     sprite.position.set(entry.node.position.x+offset.x,
      entry.node.position.y+(entry.modelHeight??92)*.83,
      entry.node.position.z+offset.z);
    }
    sprite.visible=visible&&pulse>0;
    if(sprite.visible){
     const strength=clamp(pulse/.17,0,1);
     sprite.material.opacity=.95*Math.min(1,strength*3.5);
     const size=12+12*(1-strength);
     sprite.scale.set(size,size,1);
    }
   }
  }
  if(type!=='unit')return;
  // Built-in glTF clips are preferred. The procedural pose is used only if
  // clips are absent/incomplete (or during asynchronous model loading).
  const moving=entity.moving===true;
  const shooting=state.shotPulse>0||entity.fire>0;
  if(moving&&visible)this.stats.walking++;
  if(shooting&&visible)this.stats.shooting++;
  if(entry.animation){
   const clips=entry.animation;
   const hurt=(state.hurtTime??0)>0;
   const desired=hurt&&clips.hit?clips.hit:
    shooting&&clips.attack?clips.attack:
    moving?clips.walk:clips.idle;
   const retrigger=shooting&&state.shotTrigger!==(state.lastClipTrigger??-1);
   if(desired&&typeof entry.playAnimation==='function')
    entry.playAnimation(desired,retrigger);
   if(retrigger)state.lastClipTrigger=state.shotTrigger;
   if(visible&&active&&dt>0){
    const action=desired?clips.mixer.existingAction(desired):null;
    // Keep both rotor tracks phase-locked as collective increases.
    if(action)action.setEffectiveTimeScale(
     entity.kind==='scout'?1+.26*clamp(entity.flightHeight??1,0,1):
     ['rover','tank','artillery'].includes(entity.kind)&&!moving&&desired===clips.idle
      ?0:entry.productionMotion&&moving
       // Foot units use the same walk animation cadence as normal play.
       // The former driveSpeed/80 made the first steps ~31% faster.
       ?infantry.has(entity.kind)?1:clamp((entity.driveSpeed??80)/80,.15,3):1);
    // Reset only the prior secondary leg pose, then let the original GLB
    // mixer author all bones (including both weapon grip hands) as usual.
    if(entry.humanStance)
     restoreHumanStance(entry.humanStance);
    clips.mixer.update(Math.min(.08,dt));
    if(entry.humanStance){
     const walking=clips.mixer.existingAction(clips.walk);
     const phase=walking&&clips.walk.duration>0?
      (walking.time/clips.walk.duration)%1:0;
     applyHumanStance(entry.humanStance,{
      moving,shooting,hurt,dt,walkPhase:phase
     });
    }
   }
  }
  const body=entry.detail??entry.placeholder;
  if(!body)return;
  if(entity.kind==='engineer')
   updateEngineerTools(entry.engineerTools,entity.workingTarget!=null&&!entity.moving,this.game.time);
  const base=entry.visualBaseY??body.position.y;
  if(!Number.isFinite(entry.visualBaseY))entry.visualBaseY=base;
  if(!Number.isFinite(entry.visualBaseZ))entry.visualBaseZ=body.position.z;
  // Keep the glTF transform immutable: only a tiny relative suspension/bob.
  // Fallback models have no clips, so this also makes their motion readable.
  if(active&&dt>0){
   state.motionDistance=(state.motionDistance??0)+
    (moving?Math.min(1.5,dt*7):0);
  }
  const animated=Boolean(entry.animation?.walk&&entry.animation.walk!==entry.animation.idle);
  const bob=moving&&!animated&&infantry.has(entity.kind)?
   Math.sin((entity.walkDistance??state.motionDistance)*.18)*1.4:0;
  state.hurtTime=Math.max(0,(state.hurtTime??0)-(active?dt:0));
  const remaining=clamp(state.shotPulse/.23,0,1);
  // A fast impulse followed by a longer spring return. The rigid gun
  // retracts along its own bearing even as the hull turns independently.
  const recoil=shooting?remaining*remaining*Math.min(1,(1-remaining)*7)*3.1:0;
  if(entity.kind==='tank'&&entry.tankRig?.gun){
   const {gun,restPosition}=entry.tankRig;
   // Main rounds are missiles. An independent roof MG shot must never
   // kick the cannon back or restart its recovery.
   const t=clamp((this.game.time-(entry.mainLaunchAt??-Infinity))/.28,0,1);
   const kick=3.3*Math.min(1,t*5)*(1-t)**2;
   gun.position.copy(restPosition);
   gun.translateZ(-kick/Math.max(.001,body.scale.z));
  }
  if(active&&dt>0&&['tank','rover','artillery','scout'].includes(entity.kind)){
   const drive=moving?1:0;
   state.drive=(state.drive??0)+(drive-(state.drive??0))*(1-Math.exp(-dt*9));
   state.travelPhase=((state.travelPhase??0)+dt*state.drive*9)%6.283185307;
   state.suspension=entity.kind==='scout'?
    Math.sin(this.game.time*2.2+entity.id)*1.65*(entity.flightHeight??1):
    Math.sin(state.travelPhase)*state.drive*.45;
  }
  const stagger=state.hurtTime>0?Math.sin((1-state.hurtTime/.25)*Math.PI)*1.7:0;
  body.position.y=base+bob+(state.suspension??0);
  if(!air.has(entity.kind))body.position.z=entry.visualBaseZ+(entity.kind==='tank'?0:recoil)-stagger;
 }
 refreshStats(){
  this.stats.visibleBars=0;this.stats.walking=0;this.stats.shooting=0;
 }
}
