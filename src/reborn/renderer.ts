import {paintOfflineRadar} from './radar-offline.js';
import {drawRoleBadge,drawRank,hasRole} from './role-visuals.js';
import {getVeterancyLevel} from './veterancy.js';
import {WeatherPresentation} from './weather-presentation.js';
import {FOG_SCALE,FOG_BACKGROUND,fogMaskChanged,makeSmoothFogAlpha,fogOverlayRgb} from './fog-presentation.js';
import { profiler } from './performance.js';
import { ASSETS, RULES, clamp, distance, type Point } from './config.js';
import { Simulation, type Base, type Unit } from './simulation.js';
import { type Territory } from './world.js';
import {captureSeconds} from './territory-warfare.js';
import { BUILDINGS, UNITS, buildingSpec, unitSpec, type BuildingKind, type UnitKind } from './catalog.js';
import { UnitPresentation, unitVisualLift } from './unit-presentation.js';
import {angleDifference} from './sprite-animator.js';
import { BuildingPresentation, classicBuildingKinds } from './building-presentation.js';
import {buildingArtWidth,bastionArtWidth,unitArtScale} from './visual-scale.js';
import {rosterImageRect,ROSTER_IMAGE_WIDTH,ROSTER_IMAGE_HEIGHT} from './portrait-layout.js';
import { TERRAIN_FRAMES, TERRAIN_PLACEMENTS } from './terrain-art.js';
import { paintGeneratedTerrain } from './terrain-presentation.js';
import { BattlefieldEffects, createGroundDetails, paintGroundDetails, type GroundDetail } from './battlefield-atmosphere.js';
import {PalmGrove} from './palm-grove.js';
import {productionExitPose,productionExitDustPoint,PRODUCTION_EXIT_DURATION} from './production-exit.js';
import {drawRocketProjectile} from './rocket-presentation.js';
import {DesertAtmosphere} from './desert-atmosphere.js';
import {environmentPropVisible,propSiteClear} from './prop-placement.js';
import {PropAtlas} from './prop-atlas.js';
import {BuildingDecor} from './building-decor.js';
import {attackBlinkAlpha} from './attack-alerts.js';
import { buildTerrainVariants, type TerrainVariantAtlases } from './terrain-variants.js';
import {visibleInViewport} from './viewport-culling.js';
import {visibleCliffIds} from './cliff-visibility.js';

interface Sprite { image:HTMLImageElement|HTMLCanvasElement; x:number; y:number; w:number; h:number; center?:number; foot?:number; bodyWidth?:number; bodyHeight?:number }
export class Renderer {
  readonly units=new UnitPresentation();
  readonly weatherEffects=new WeatherPresentation();
  readonly structures=new BuildingPresentation();
  readonly battlefield=new BattlefieldEffects();
  readonly propAtlas=new PropAtlas();
  readonly palms=new PalmGrove(this.propAtlas);
  private emittedReleases=new Set<number>();
  readonly atmosphere=new DesertAtmosphere();
  readonly decor=new BuildingDecor(this.propAtlas);
  private groundDetails:GroundDetail[]=[];
  private readonly groundSprites={crater:new Image(),rocks:new Image()};
  private exhaustAt=new Map<number,number>();
  private groundTextures!:TerrainVariantAtlases;
  private animationGame:Simulation|null=null;private seenImpacts=new WeakSet<object>();private effectTime=0;private workEmitted=new Map<string,number>();private rocketTrails=new Map<number,number>();
  readonly context:CanvasRenderingContext2D;
  readonly mini:CanvasRenderingContext2D;
  camera={x:1200,y:2500,zoom:1};
  selected=new Set<number>(); selectedBase:number|null=null; overlay=false; attackMode=false;
  placement:BuildingKind|null=null;placementFacing:0|1=0;pointer:Point|null=null;
  commandMode:'heal'|'repair'|'move'|'load'|'unload'|null=null;
  box:{from:Point;to:Point}|null=null; marker:{point:Point;life:number;attack:boolean}|null=null;
  width=0;height=0;terrain!:HTMLImageElement; infantry!:Sprite; headquarters!:Sprite;
  private bastions!:Record<'blue'|'red'|'neutral',Sprite>;
  private readonly reducedMotion=window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  private buildings={} as Record<BuildingKind,Sprite>;private redBuildings={} as Record<BuildingKind,Sprite>;
  private cliffs:Sprite[]=[];private shadows=new Map<Sprite,Sprite>();private icons=new Map<string,string>();
  private terrainSurface=document.createElement('canvas');private interpolation=1;
  private sand=new Image();private sandstone=new Image();
  private fog=document.createElement('canvas');private fogRevision=-1;
  private previousFogVisible=new Uint8Array(0);private previousFogExplored=new Uint8Array(0);
  private miniTerrain=document.createElement('canvas');
  constructor(readonly canvas:HTMLCanvasElement,readonly miniCanvas:HTMLCanvasElement,public game:Simulation){
    this.context=canvas.getContext('2d',{alpha:false})!;this.mini=miniCanvas.getContext('2d',{alpha:false})!;
    this.fog.width=this.fog.height=RULES.grid*FOG_SCALE;this.miniTerrain.width=this.miniTerrain.height=224;
    this.resize();
    new ResizeObserver(()=>this.resize()).observe(canvas);
  }
  private async sprite(url:string,grounded=false):Promise<Sprite>{
    const image=new Image();image.src=url;await image.decode();
    const c=document.createElement('canvas');c.width=image.width;c.height=image.height;const ctx=c.getContext('2d')!;ctx.drawImage(image,0,0);
    const pixels=ctx.getImageData(0,0,c.width,c.height).data;
    let x=c.width,y=c.height,r=0,b=0;
    for(let j=0;j<c.height;j++)for(let i=0;i<c.width;i++)if(pixels[(j*c.width+i)*4+3]>32){x=Math.min(x,i);y=Math.min(y,j);r=Math.max(r,i);b=Math.max(b,j);}
    const result:Sprite={image,x,y,w:r-x+1,h:b-y+1};
    if(grounded){
      let left=image.width,top=image.height,right=0,bottom=0;
      // Register solid armor, excluding the authored translucent ground shadow.
      for(let j=0;j<c.height;j++)for(let i=0;i<c.width;i++){
        const at=(j*c.width+i)*4;
        if(pixels[at+3]>200&&Math.max(pixels[at],pixels[at+1],pixels[at+2])>75){left=Math.min(left,i);top=Math.min(top,j);right=Math.max(right,i);bottom=Math.max(bottom,j);}
      }
      result.center=(left+right)/2-x;result.foot=bottom-y+1;result.bodyWidth=right-left+1;result.bodyHeight=bottom-top+1;
    }
    return result;
  }
  async load():Promise<void>{
    this.terrain=new Image();this.terrain.src=ASSETS.terrain;
    this.sand.src='/src/assets/reborn/sand-ripples-v2.png';this.sandstone.src='/src/assets/reborn/sandstone-strata-v1.png';
    for(const [kind,image] of Object.entries(this.groundSprites))image.src='/src/assets/reborn/battlefield/'+kind+'.png';
    const [cliffs]=await Promise.all([this.sprite(ASSETS.cliffs),this.terrain.decode(),this.units.load(),this.structures.load(),this.propAtlas.load(),this.sand.decode(),this.sandstone.decode(),...Object.values(this.groundSprites).map(image=>image.decode())]);
    const infantry=this.units.asset('infantry'),frame=infantry.data.frames[0];
    this.infantry={image:infantry.image,x:frame.x,y:frame.y,w:frame.w,h:frame.h};
    for(const kind of classicBuildingKinds){this.buildings[kind]=this.structures.sprite(kind,0);this.redBuildings[kind]=this.structures.sprite(kind,1);}
    this.headquarters=this.buildings.headquarters;
    this.bastions={blue:this.structures.sprite('bastion',0),red:this.structures.sprite('bastion',1),neutral:this.structures.sprite('bastion',-1)};
    this.cliffs=TERRAIN_FRAMES.map(frame=>({...frame,image:cliffs.image}));
    await Promise.all(this.cliffs.map(async sprite=>{
      const c=document.createElement('canvas');c.width=sprite.w;c.height=sprite.h;const ctx=c.getContext('2d')!;
      ctx.drawImage(sprite.image,sprite.x,sprite.y,sprite.w,sprite.h,0,0,c.width,c.height);ctx.globalCompositeOperation='source-in';ctx.fillStyle='#191713';ctx.fillRect(0,0,c.width,c.height);
      const image=new Image();image.src=c.toDataURL();await image.decode();this.shadows.set(sprite,{image,x:0,y:0,w:c.width,h:c.height});
    }));
    this.groundTextures=buildTerrainVariants(this.groundSprites);
    this.battlefield.setCraterSprite(this.groundTextures.crater);
    this.prepareMap();this.battlefield.reset(this.game);this.home();
  }
  private prepareMap():void {
    this.prepareTerrain();
    const sites=[...this.game.territories.map(t=>t.point),...this.game.bases.filter(b=>b.kind==='headquarters'),...this.game.startRegions.map(r=>r.center)];
    this.groundDetails=createGroundDetails(this.game.world,sites);
    // Keep the blocked ground readable with the existing desert rock art.
    // The map still owns the original collision footprints and save data.
    for(const ruin of this.game.world.generated?.ruins??[]){
      this.groundDetails.push({
        kind:'rock',x:ruin.x,y:ruin.y,rotation:ruin.rotation,
        radius:Math.max(ruin.width/3.7,ruin.depth/2.4),variant:ruin.variant
      });
    }
    paintGroundDetails(this.terrainSurface.getContext('2d')!,this.groundDetails,this.groundTextures);
    this.palms.reset(this.groundDetails,this.game);
    const mini=this.miniTerrain.getContext('2d',{willReadFrequently:true})!;mini.drawImage(this.terrainSurface,0,0,224,224);mini.save();mini.scale(224/this.game.world.size,224/this.game.world.size);this.paintCliffs(mini);mini.restore();
  }
  private prepareTerrain():void{
    if(this.game.world.generated){paintGeneratedTerrain(this.terrainSurface,this.game.world,this.sand,this.sandstone);return;}
    const surface=this.terrainSurface;surface.width=surface.height=this.game.world.size;
    const ctx=surface.getContext('2d',{willReadFrequently:true})!,tile=document.createElement('canvas');tile.width=tile.height=190;
    const tc=tile.getContext('2d')!;tc.drawImage(this.terrain,445/1254*this.terrain.width,675/1254*this.terrain.height,190/1254*this.terrain.width,190/1254*this.terrain.height,0,0,190,190);
    const detail=tc.getImageData(0,0,190,190).data;tc.filter='blur(6px)';tc.drawImage(tile,0,0);const low=tc.getImageData(0,0,190,190).data;
    const pixels=ctx.createImageData(surface.width,surface.height);let seed=92531;
    const noise=new Float32Array(32*32);for(let i=0;i<noise.length;i++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;noise[i]=(seed/4294967296-.5)*18;}
    for(let y=0;y<surface.height;y++)for(let x=0;x<surface.width;x++){
      const gx=x/128,gy=y/128,ix=Math.floor(gx),iy=Math.floor(gy),fx=gx-ix,fy=gy-iy;
      const n=(noise[iy*32+ix]*(1-fx)+noise[iy*32+ix+1]*fx)*(1-fy)+(noise[(iy+1)*32+ix]*(1-fx)+noise[(iy+1)*32+ix+1]*fx)*fy;
      const tx=(x+Math.floor(y/128)*73)%190,ty=(y+Math.floor(x/128)*59)%190,ti=(ty*190+tx)*4,i=(y*surface.width+x)*4;
      const grain=(detail[ti]+detail[ti+1]+detail[ti+2]-low[ti]-low[ti+1]-low[ti+2])/3*.95;
      pixels.data[i]=208+n+grain;pixels.data[i+1]=151+n*.86+grain;pixels.data[i+2]=88+n*.65+grain;pixels.data[i+3]=255;
    }
    ctx.putImageData(pixels,0,0);
  }
  private paintCliffs(ctx:CanvasRenderingContext2D):void{
    if(this.game.world.generated)return;
    for(const p of TERRAIN_PLACEMENTS){const sprite=this.cliffs[p.frame],shadow=this.shadows.get(sprite);
      if(shadow){ctx.save();ctx.globalAlpha=.25;ctx.translate(p.x+p.w/2,p.y+p.h-2);ctx.transform(1,0,-.42,-.14,0,0);ctx.drawImage(shadow.image,shadow.x,shadow.y,shadow.w,shadow.h,-p.w/2,-p.h,p.w,p.h);ctx.restore();}
      ctx.drawImage(sprite.image,sprite.x,sprite.y,sprite.w,sprite.h,p.x,p.y,p.w,p.h);
    }
  }
  /** Paint only the known rock pixels again over the terrain fog.
   * The saved/authoritative fog is untouched: paths and entities BEHIND the
   * formation stay dark/invisible. Never do this merely for explored cliffs.
   * Each mesa uses its baked polygon silhouette, not its broad bounding box. */
  private revealVisibleCliffs(ctx:CanvasRenderingContext2D,view:{left:number;right:number;top:number;bottom:number}):void{
    const g=this.game,world=g.world,generated=world.generated;
    const count=generated?generated.mesas.length:TERRAIN_PLACEMENTS.reduce((n,p)=>Math.max(n,p.region+1),0);
    const lit=visibleCliffIds(g.visible[0],world.cliffIds,count);
    if(generated){
      for(const [id,mesa] of generated.mesas.entries()){
        if(!lit[id])continue;
        const points=mesa.columns.flatMap(column=>[...column.base,...column.top]);
        if(!points.length)continue;
        const left=Math.max(0,Math.floor(Math.min(...points.map(p=>p.x))-2)),
          top=Math.max(0,Math.floor(Math.min(...points.map(p=>p.y))-2)),
          right=Math.min(world.size,Math.ceil(Math.max(...points.map(p=>p.x))+2)),
          bottom=Math.min(world.size,Math.ceil(Math.max(...points.map(p=>p.y))+2));
        if(right<=view.left||left>=view.right||bottom<=view.top||top>=view.bottom||right<=left||bottom<=top)continue;
        ctx.save();ctx.beginPath();
        const polygon=(points:readonly Point[])=>{
          if(points.length<3)return;
          ctx.moveTo(points[0].x,points[0].y);
          for(let i=1;i<points.length;i++)ctx.lineTo(points[i].x,points[i].y);
          ctx.closePath();
        };
        for(const column of mesa.columns){
          const cy=column.base.reduce((n,p)=>n+p.y,0)/column.base.length;
          column.base.forEach((a,i)=>{
            const b=column.base[(i+1)%column.base.length];
            if((a.y+b.y)/2>cy-4)polygon([a,b,column.top[(i+1)%column.top.length],column.top[i]]);
          });
          polygon(column.top);
        }
        ctx.clip();
        // Sample the original fully lit sandstone colors from the static terrain.
        // Never draw units or props through the fog.
        ctx.drawImage(this.terrainSurface,left,top,right-left,bottom-top,left,top,right-left,bottom-top);
        ctx.restore();
      }
      return;
    }
    // Legacy cliff atlas uses transparent sprites instead of generated polygon
    // geometry. Repaint only the visible static rock sprite, not its terrain box.
    for(const placement of TERRAIN_PLACEMENTS){
      if(!lit[placement.region]||placement.x+placement.w<view.left||
        placement.x>view.right||placement.y+placement.h<view.top||placement.y>view.bottom)continue;
      const sprite=this.cliffs[placement.frame];
      ctx.drawImage(sprite.image,sprite.x,sprite.y,sprite.w,sprite.h,
        placement.x,placement.y,placement.w,placement.h);
    }
  }
  icon(type:'unit'|'building',kind:UnitKind|BuildingKind):string{
    const key=type+kind,cached=this.icons.get(key);if(cached)return cached;
    if(type==='building'){const result=this.structures.icon(kind as BuildingKind);this.icons.set(key,result);return result;}
    const c=document.createElement('canvas');c.width=ROSTER_IMAGE_WIDTH;c.height=ROSTER_IMAGE_HEIGHT;const ctx=c.getContext('2d')!;
    {
      const {data,image}=this.units.asset(kind as UnitKind),frame=data.frames[data.clips.idle.frames[1][0]],tile=document.createElement('canvas');tile.width=frame.w;tile.height=frame.h;const tc=tile.getContext('2d')!;tc.drawImage(image,frame.x,frame.y,frame.w,frame.h,0,0,frame.w,frame.h);
      for(const tag of ['turret','barrel'])if(data.clips[tag]){const layer=data.frames[data.clips[tag].frames[1][0]];tc.drawImage(image,layer.x,layer.y,layer.w,layer.h,frame.pivot[0]-layer.pivot[0],frame.pivot[1]-layer.pivot[1],layer.w,layer.h);}
      const pixels=tc.getImageData(0,0,frame.w,frame.h).data;let left=frame.w,top=frame.h,right=0,bottom=0;
      for(let y=0;y<frame.h;y++)for(let x=0;x<frame.w;x++)if(pixels[(y*frame.w+x)*4+3]>180){left=Math.min(left,x);top=Math.min(top,y);right=Math.max(right,x);bottom=Math.max(bottom,y);}
      const width=right-left+1,height=bottom-top+1,frameRect=rosterImageRect(width,height);ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';ctx.drawImage(tile,left,top,width,height,frameRect.x,frameRect.y,frameRect.w,frameRect.h);
    }
    const result=c.toDataURL();this.icons.set(key,result);return result;
  }
  resize():void {
    const dpr=Math.min(2,window.devicePixelRatio||1),rect=this.canvas.getBoundingClientRect();
    const width=rect.width,height=rect.height;if(width<=0||height<=0)return;
    const pixelsX=Math.max(1,Math.round(width*dpr)),pixelsY=Math.max(1,Math.round(height*dpr));
    if(this.width===width&&this.height===height&&this.canvas.width===pixelsX&&this.canvas.height===pixelsY)return;
    this.width=width;this.height=height;this.canvas.width=pixelsX;this.canvas.height=pixelsY;
    this.context.setTransform(pixelsX/width,0,0,pixelsY/height,0,0);this.boundCamera();
  }
  home():void {const b=this.game.bases.find(b=>b.owner===0&&b.kind==='headquarters'&&b.hp>0)??this.game.units.find(u=>u.owner===0&&u.hp>0&&u.kind==='engineer')??this.game.units.find(u=>u.owner===0&&u.hp>0);if(b){this.camera.zoom=1;this.camera.x=b.x+this.width*(.5-.33);this.camera.y=b.y-Math.max(this.height*.35,Math.min(this.height*.63,this.height-300))+this.height/2;this.boundCamera();}}
  invalidate():void{if(this.infantry)this.prepareMap();this.fogRevision=-1;this.previousFogVisible=new Uint8Array(0);this.previousFogExplored=new Uint8Array(0);this.units.clear();this.seenImpacts=new WeakSet();this.battlefield.reset(this.game);}
  boundCamera():void {
    const w=this.width/this.camera.zoom/2,h=this.height/this.camera.zoom/2,s=this.game.world.size;
    this.camera.x=w>=s/2?s/2:clamp(this.camera.x,w,s-w);this.camera.y=h>=s/2?s/2:clamp(this.camera.y,h,s-h);
  }
  screen(p:Point):Point{return {x:(p.x-this.camera.x)*this.camera.zoom+this.width/2,y:(p.y-this.camera.y)*this.camera.zoom+this.height/2};}
  world(p:Point):Point{return {x:(p.x-this.width/2)/this.camera.zoom+this.camera.x,y:(p.y-this.height/2)/this.camera.zoom+this.camera.y};}
  /** Resolve a visible/remembered tower or its label to its ground capture point. */
  bastionAt(p:Point):Territory|undefined {
    return this.game.territories.find(t=>{
      if(!this.game.hasExplored(0,t.point))return false;
      const b=this.structures.asset('bastion',t.owner).data.body,s=67/b.solidBounds.w;
      const tower=Math.abs(p.x-t.point.x)<=33.5&&p.y>=t.point.y+(b.top-b.pivot[1])*s&&p.y<=t.point.y+(b.solidBounds.y+b.solidBounds.h-b.pivot[1])*s;
      const label=Math.abs(p.x-t.point.x)<=53&&p.y>=t.point.y+19&&p.y<=t.point.y+49;
      return tower||label;
    });
  }
  zoom(delta:number,screen:Point={x:this.width/2,y:this.height/2}):void {
    const before=this.world(screen);this.camera.zoom=clamp(this.camera.zoom*Math.exp(-delta*.001),.38,1.9);
    const after=this.world(screen);this.camera.x+=before.x-after.x;this.camera.y+=before.y-after.y;this.boundCamera();
  }
  private polygon(points:Point[]):void {const c=this.context;c.beginPath();points.forEach((p,i)=>i?c.lineTo(p.x,p.y):c.moveTo(p.x,p.y));c.closePath();}
  private spriteDraw(s:Sprite,p:Point,width:number,flip=false,alpha=1):void{
    const c=this.context,scale=width/(s.bodyWidth??s.w);c.save();c.globalAlpha=alpha;c.translate(p.x,p.y);if(flip)c.scale(-1,1);
    const center=s.bodyWidth===undefined?s.w/2:s.center??s.w/2;
    c.drawImage(s.image,s.x,s.y,s.w,s.h,-center*scale,-(s.foot??s.h)*scale,s.w*scale,s.h*scale);c.restore();
  }
  private bar(p:Point,width:number,ratio:number,color:string):void{
    const c=this.context;c.fillStyle='#0a0d10d9';c.fillRect(p.x-width/2-1,p.y-1,width+2,5);
    c.fillStyle=color;c.fillRect(p.x-width/2,p.y,width*clamp(ratio,0,1),3);
  }
  private drawUnit(u:Unit):void {
    const c=this.context,selected=this.selected.has(u.id),blue=u.owner===0,spec=unitSpec(u);
    const artWidth=spec.width*unitArtScale(u.kind);
    const p={x:u.previousX+(u.x-u.previousX)*this.interpolation,y:u.previousY+(u.y-u.previousY)*this.interpolation};
    if(selected){c.strokeStyle='#88cffa';c.lineWidth=1/this.camera.zoom;c.beginPath();c.ellipse(p.x,u.kind==='scout'?p.y:p.y-unitVisualLift(u),spec.flying?artWidth*.2:u.kind==='rover'?artWidth*.28:15,spec.flying?9:6,0,0,Math.PI*2);c.stroke();}
    const release=this.game.productionReleases.find(r=>r.unitId===u.id&&r.owner===u.owner);
    const pose=release?productionExitPose(release,this.game.time,this.reducedMotion):null;
    if(pose?.active){c.save();c.globalAlpha*=pose.alpha;
      this.units.draw(c,u,{x:p.x+pose.x,y:p.y+pose.y});c.restore();
    }else this.units.draw(c,u,p);
    if(u.kind==='scout'&&u.transport){c.font='9px monospace';c.textAlign='left';c.fillStyle=u.owner===0?'#b9e3f2':'#f0b29f';const label=u.transport.phase==='cruise'?`${u.transport.cargo.length}/10`:({approach:'LANDEANFLUG',landing:'LANDET',loading:'EINSTEIGEN',unloading:'AUSSTEIGEN',takeoff:'STARTET'} as Record<string,string>)[u.transport.phase];c.fillText(label,p.x+artWidth*.4,p.y-20-unitVisualLift(u));}
    const rank=getVeterancyLevel(u.xp);
    if(selected||u.hp<spec.hp||rank){const height=spec.group==='Infanterie'?56*unitArtScale(u.kind):artWidth*.68+(spec.flying?32:0)+unitVisualLift(u);this.bar({x:p.x,y:p.y-height},spec.group==='Infanterie'?27*unitArtScale(u.kind):artWidth*.55,u.hp/spec.hp,blue?'#75c5e8':'#ed7866');drawRank(c,rank,p.x,p.y-height-8/this.camera.zoom,8/this.camera.zoom);}
    if(hasRole(u.kind))drawRoleBadge(c,u.kind,p.x+13*unitArtScale(u.kind)+5/this.camera.zoom,p.y-24*unitArtScale(u.kind),10/this.camera.zoom);
  }

  private drawRange(b:Base):void {
    if(b.kind!=='turret'||b.hp<=0||b.owner!==0||this.selectedBase!==b.id)return;
    const c=this.context;c.save();c.strokeStyle='#9cd8f44d';c.lineWidth=1/this.camera.zoom;c.setLineDash([7/this.camera.zoom,6/this.camera.zoom]);
    c.beginPath();c.arc(b.x,b.y,RULES.turret.range,0,Math.PI*2);c.stroke();c.restore();
  }
  private drawBase(b:Base,alpha=1):void {
    const c=this.context,selected=this.selectedBase===b.id,spec=buildingSpec(b),sprite=(b.owner===0?this.buildings:this.redBuildings)[b.kind];
    const anchor={x:b.x,y:b.y},artWidth=buildingArtWidth(b.kind,spec.width),height=artWidth*(sprite.bodyHeight??sprite.h)/(sprite.bodyWidth??sprite.w);
    const angle=this.game.paused||this.game.shots.some(s=>s.source===b.id)?b.turretAngle??0:(b.previousTurretAngle??b.turretAngle??0)+angleDifference(b.previousTurretAngle??b.turretAngle??0,b.turretAngle??0)*this.interpolation;
    const draw=(opacity=1)=>{this.spriteDraw(sprite,anchor,artWidth,false,opacity);if(b.kind==='turret'){const firing=this.units.particles.enabled&&!this.reducedMotion?this.game.shots.find(s=>s.source===b.id&&this.game.time-(s.at??0)<.07):undefined;const recoil=firing?Math.sin(Math.min(1,(this.game.time-(firing.at??0))/.07)*Math.PI)*1.1:0;this.structures.drawTurret(c,b.owner,{x:anchor.x-Math.cos(angle)*recoil,y:anchor.y-Math.sin(angle)*recoil*.65},artWidth,b.facing===1?Math.PI-angle:angle,opacity);}};
    if(b.hp<=0){c.save();if(b.facing===1){c.translate(2*b.x,0);c.scale(-1,1);}draw(.18);c.restore();return;}
    if(selected){c.strokeStyle='#78c8f1';c.lineWidth=1.1;c.setLineDash([8,5]);c.beginPath();c.ellipse(b.x,b.y-8,spec.radius+17,(spec.radius+17)*.47,0,0,Math.PI*2);c.stroke();c.setLineDash([]);}
    c.save();if(b.facing===1){c.translate(2*b.x,0);c.scale(-1,1);}
    if(b.buildRemaining>0){
      const progress=1-b.buildRemaining/spec.buildTime;
      if(!this.structures.drawConstruction(c,b.kind,b.owner,anchor,artWidth,progress,alpha)){
        // Keep the previous clipped preview for builds using legacy art.
        draw(alpha*.3);c.save();c.beginPath();c.rect(b.x-artWidth/2,anchor.y-height*progress,artWidth,height*progress);c.clip();draw(alpha);c.restore();
      }
      c.restore(); // Construction artwork mirrors, but German progress text remains legible.
      this.bar({x:b.x,y:b.y+spec.radius*.46+6},Math.min(85,spec.width*.6),progress,'#e9bb61');c.fillStyle='#f1d48e';c.font='10px monospace';c.textAlign='center';c.fillText(`${b.constructionActive?'BAU':'PAUSIERT'} ${Math.ceil(b.buildRemaining)} S`,b.x,b.y+spec.radius*.46+24);
    }else{
      c.restore();
      const visible=(p:{x:number;y:number;size:number})=>propSiteClear(p,p.size,this.game,{base:b.id});
      this.decor.draw(c,b.kind,anchor,spec.radius,b.id,this.game.seed,b.owner,'behind',this.game.time,this.reducedMotion,alpha,b.facing,visible);
      c.save();if(b.facing===1){c.translate(2*b.x,0);c.scale(-1,1);}
      draw(alpha);
      this.structures.drawActivity(c,b.kind,b.owner,anchor,artWidth,this.game.time,this.reducedMotion,alpha);
      c.restore();
      this.decor.draw(c,b.kind,anchor,spec.radius,b.id,this.game.seed,b.owner,'front',this.game.time,this.reducedMotion,alpha,b.facing,visible);
    }
    if(selected||b.hp<spec.hp)this.bar({x:b.x,y:anchor.y-height-8},86,b.hp/spec.hp,b.owner===0?'#75c5e8':'#ed7866');
    if(b.queue.length&&b.owner===0)this.bar({x:b.x,y:b.y+24},75,b.production/b.queue[0],'#dfb278');
    if(selected&&b.rally){c.strokeStyle='#94d9f399';c.setLineDash([5,6]);c.beginPath();c.moveTo(b.x,b.y);c.lineTo(b.rally.x,b.rally.y);c.stroke();c.setLineDash([]);
      c.fillStyle='#9dddff';c.fillRect(b.rally.x-1,b.rally.y-30,2,30);c.beginPath();c.moveTo(b.rally.x,b.rally.y-30);c.lineTo(b.rally.x+17,b.rally.y-24);c.lineTo(b.rally.x,b.rally.y-18);c.fill();}
  }
  private paintSandWind(time:number):void {
    if(this.reducedMotion||!this.units.particles.enabled)return;
    const c=this.context,step=155,size=this.game.world.size,halfW=this.width/this.camera.zoom/2,halfH=this.height/this.camera.zoom/2;
    const left=Math.max(0,Math.floor((this.camera.x-halfW-140)/step)),right=Math.min(Math.ceil(size/step),Math.ceil((this.camera.x+halfW+140)/step));
    const top=Math.max(0,Math.floor((this.camera.y-halfH-60)/step)),bottom=Math.min(Math.ceil(size/step),Math.ceil((this.camera.y+halfH+60)/step));
    c.save();c.lineCap='round';
    for(let gy=top;gy<=bottom;gy++)for(let gx=left;gx<=right;gx++){
      const seed=((Math.imul(gx+1,73856093)^Math.imul(gy+1,19349663))>>>0)/4294967296;
      const phase=(time*.085+seed*7)%1,envelope=Math.sin(phase*Math.PI)**2;
      const x=gx*step+seed*90+phase*65,y=gy*step+seed*125+Math.sin(time*.3+seed*20)*2;
      if(x<0||y<0||x>=size||y>=size||!this.game.canSee(0,{x,y}))continue;
      const cell=Math.floor(y/this.game.world.cell)*RULES.grid+Math.floor(x/this.game.world.cell);
      if(this.game.world.blocked[cell])continue;
      const length=34+seed*75,gradient=c.createLinearGradient(x,y,x+length,y+12);
      gradient.addColorStop(0,'#efd5a800');gradient.addColorStop(.45,`rgba(255,227,174,${.07*envelope})`);gradient.addColorStop(1,'#efd5a800');
      c.strokeStyle=gradient;
      for(let strand=0;strand<3;strand++){
        const offset=strand*2.4;c.lineWidth=strand===1?2.2:.6;
        c.beginPath();c.moveTo(x,y+offset);c.bezierCurveTo(x+length*.35,y-4+offset,x+length*.72,y+14+offset,x+length,y+10+offset);c.stroke();
      }
    }
    c.restore();
  }
  private updateFog():void {
    if(!profiler)return this.updateFogMeasured();const at=performance.now();try{this.updateFogMeasured();}finally{profiler.record('fog',performance.now()-at);}
  }
  private updateFogMeasured():void {
    if(this.fogRevision===this.game.revision)return;
    this.fogRevision=this.game.revision;
    const v=this.game.visible[0],e=this.game.explored[0];
    // Weather changes the authoritative visibility mask, not the artwork.
    if(!fogMaskChanged(v,e,this.previousFogVisible,this.previousFogExplored))return;
    this.previousFogVisible=v.slice();this.previousFogExplored=e.slice();
    const alpha=makeSmoothFogAlpha(v,e,RULES.grid),c=this.fog.getContext('2d')!;
    const data=c.createImageData(this.fog.width,this.fog.height),width=this.fog.width;
    for(let i=0;i<alpha.length;i++){
      const x=i%width,y=Math.floor(i/width);
      const index=Math.floor(y/FOG_SCALE)*RULES.grid+Math.floor(x/FOG_SCALE);
      const [r,g,b]=fogOverlayRgb(alpha[i],v[index]===1,x,y),j=i*4;
      data.data[j]=r;data.data[j+1]=g;data.data[j+2]=b;data.data[j+3]=alpha[i];
    }
    c.putImageData(data,0,0);
  }
  private drawBastion(t:Territory,dim=false):void{
    const c=this.context,g=this.game,p=t.point,color=t.owner===0?'#72cfff':t.owner===1?'#ff7869':'#f4f5f4';
    c.save();if(dim)c.globalAlpha=.32;
    if(!dim)this.decor.draw(c,'bastion',p,42,t.id,g.seed,t.owner,'behind',g.time,this.reducedMotion,1,0,p=>propSiteClear(p,p.size,g,{territory:t.id}));
    this.spriteDraw(this.bastions[t.owner===0?'blue':t.owner===1?'red':'neutral'],p,bastionArtWidth,false,dim?.32:1);
    this.structures.drawActivity(c,'bastion',t.owner,p,bastionArtWidth,g.time,this.reducedMotion,dim?.32:1);
    if(!dim)this.atmosphere.drawBastion(c,t,g.time,this.reducedMotion);
    if(!dim)this.decor.draw(c,'bastion',p,42,t.id,g.seed,t.owner,'front',g.time,this.reducedMotion,1,0,p=>propSiteClear(p,p.size,g,{territory:t.id}));
    c.font='500 10px system-ui';c.textAlign='center';c.fillStyle='#100e0b99';c.fillRect(p.x-53,p.y+19,106,30);
    c.fillStyle='#e1d2b7';c.fillText(t.name.toLocaleUpperCase('de-DE'),p.x,p.y+31);c.fillStyle=color;c.font='10px monospace';c.fillText(`${t.owner===0?'BLAU':t.owner===1?'ROT':'NEUTRAL'} · +${t.income} / 10 s`,p.x,p.y+43);
    const hovered=!dim&&this.pointer&&this.bastionAt(this.pointer)?.id===t.id;
    const nearbyBlue=!dim&&g.units.some(u=>u.owner===0&&u.hp>0&&!u.carrier&&distance(u,p)<RULES.captureRadius+120);
    const state=!dim&&t.owner!==0&&(hovered||nearbyBlue)?g.captureReadiness(t,0):null;
    if(state){
      // The circle is measured from the tower FOOT, not its tall visible mast.
      c.save();c.strokeStyle=state==='capturing'?'#a6d2aa':state==='contested'?'#e6ad77':'#d0b379';
      c.lineWidth=1.7;c.setLineDash([10,6]);c.beginPath();c.arc(p.x,p.y,RULES.captureRadius,0,Math.PI*2);c.stroke();c.setLineDash([]);
      const hint=state==='no-unit'?'EINHEIT ZUM KONTROLLPUNKT':state==='out-of-range'?'NOCH ZU WEIT':state==='contested'?'UMKÄMPFT':state==='enemy-hq'?'ERST FEIND-HQ ZERSTÖREN':'EROBERUNG LÄUFT';
      c.font='bold 10px monospace';const width=Math.max(144,c.measureText(hint).width+16);
      c.fillStyle='#28251fe8';c.fillRect(p.x-width/2,p.y+53,width,20);c.strokeStyle='#a9946a';c.lineWidth=.8;c.strokeRect(p.x-width/2,p.y+53,width,20);c.fillStyle=state==='capturing'?'#d0e8bb':'#f0d8ad';c.fillText(hint,p.x,p.y+67);c.restore();
    }
    if(!dim&&(t.progress>0||state==='contested')){
      const contested=state==='contested'||g.units.some(u=>u.hp>0&&!u.carrier&&u.owner!==t.capturing&&distance(u,p)<=RULES.captureRadius);
      const seconds=captureSeconds({version:g.world.mapVersion,territory:t,attacker:t.capturing,units:g.units,bases:g.bases});
      const captureProgress=Math.min(1,t.progress/seconds);
      if(t.progress>0)this.bar({x:p.x,y:p.y-99},65,captureProgress,contested?'#e6b475':t.capturing===0?'#71c5f4':'#ed7f6d');
      c.fillStyle='#f0dfbe';c.font='10px monospace';c.fillText(contested?'UMKÄMPFT':`SICHERN ${Math.round(captureProgress*100)} %`,p.x,p.y-106);}
    c.restore();
  }
  render(dt:number,interpolation=1):void {
    if(!profiler)return this.renderMeasured(dt,interpolation);const at=performance.now();try{this.renderMeasured(dt,interpolation);}finally{profiler.record('render',performance.now()-at);}
  }
  private renderMeasured(dt:number,interpolation=1):void {
    if(!this.terrain?.complete||!this.infantry)return;
    const c=this.context,g=this.game,s=this.game.world.size;this.updateFog();
    if(this.animationGame!==g){this.units.clear();this.seenImpacts=new WeakSet();this.battlefield.reset(g);this.palms.reset(this.groundDetails,g);this.emittedReleases.clear();this.animationGame=g;this.effectTime=g.time;this.workEmitted.clear();this.rocketTrails.clear();this.exhaustAt.clear();}
    this.units.update(g.units,g.paused?0:dt,p=>g.canSee(0,p));
    this.battlefield.update(g,p=>g.canSee(0,p));
    this.palms.update(g);
    const effectDt=g.paused?0:Math.max(0,g.time-this.effectTime);this.effectTime=g.time;
    const particles=this.units.particles;particles.reducedMotion=this.reducedMotion;particles.update(effectDt);
    // Small, budgeted vehicle exhaust. Never emit for hidden enemies or offscreen units.
    if(!g.paused&&!this.reducedMotion&&particles.enabled){
      let emitted=0;
      for(const u of g.units){
       if(emitted>=8)break;
       if(u.hp<=0||u.carrier||unitSpec(u).group!=='Fahrzeuge'||unitSpec(u).flying||
          !g.canSee(0,u)||!visibleInViewport(u,{left:this.camera.x-this.width/this.camera.zoom*.5-60,
          right:this.camera.x+this.width/this.camera.zoom*.5+60,
          top:this.camera.y-this.height/this.camera.zoom*.5-60,bottom:this.camera.y+this.height/this.camera.zoom*.5+60}))continue;
       const last=this.exhaustAt.get(u.id)??-Infinity;
       if(g.time-last<(u.moving?1.6:3.2))continue;
       this.exhaustAt.set(u.id,g.time);emitted++;
       const heading=u.angle??0;
       const rear={x:u.x-Math.cos(heading)*unitSpec(u).width*.32,y:u.y-Math.sin(heading)*unitSpec(u).width*.32-12};
       particles.emit(u.moving?'dust':'smoke',rear);
      }
      if(this.exhaustAt.size>100)for(const id of this.exhaustAt.keys())
       if(!g.units.some(u=>u.id===id&&u.hp>0))this.exhaustAt.delete(id);
    }
    // Exactly one soft, short dust puff at the actual production exit.
    // Initial units and resurrected saves never trigger release events.
    for(const release of g.productionReleases){
      if(this.emittedReleases.has(release.unitId))continue;
      const elapsed=g.time-release.at;
      if(elapsed<0||elapsed>PRODUCTION_EXIT_DURATION)continue;
      this.emittedReleases.add(release.unitId);
      if(release.owner===0||g.canSee(0,release.to)){
        if(!g.paused&&!this.reducedMotion&&particles.enabled)
          particles.emit('dust',productionExitDustPoint(release));
      }
    }
    if(this.emittedReleases.size>64)this.emittedReleases=new Set(g.productionReleases.map(r=>r.unitId));
    for(const shot of g.shots)if(!this.seenImpacts.has(shot)){
      this.seenImpacts.add(shot);
      if(g.paused||g.time-(shot.at??g.time)>.15||(!g.canSee(0,shot.groundFrom??shot.from)&&!g.canSee(0,shot.groundTo??shot.to)))continue;
      const from=shot.projected?shot.from:this.units.muzzleForShot(shot);
      if(shot.weapon==='rocket'){particles.emit('muzzle',from,shot.angle);particles.emit('smoke',from);if(shot.kind==='artillery'&&!this.reducedMotion){const base=shot.groundFrom??shot.from;particles.emit('dust',{x:base.x-24,y:base.y+8});particles.emit('dust',{x:base.x+24,y:base.y+8});}continue;}
      particles.shot(from,shot.to,shot.weapon==='heavy'||shot.weapon==='turret'||shot.weapon==='cannon',shot.armored);
      this.battlefield.impact(shot.groundTo??shot.to,g.time);
    }
    for(const blast of g.blasts)if(!this.seenImpacts.has(blast)){this.seenImpacts.add(blast);if(g.canSee(0,blast)&&g.time-blast.at<.15){particles.emit('explosion',{x:blast.x,y:blast.y-8});this.battlefield.blast(blast,g.time);}}
    this.interpolation=g.paused?1:clamp(interpolation,0,1);
    c.fillStyle=FOG_BACKGROUND;c.fillRect(0,0,this.width,this.height);c.save();
    c.translate(this.width/2,this.height/2);c.scale(this.camera.zoom,this.camera.zoom);c.translate(-this.camera.x,-this.camera.y);
    c.drawImage(this.terrainSurface,0,0);
    this.paintSandWind(g.time);
    this.paintCliffs(c);
    // Cull off-screen imprints and keep sand effects beneath fog and units.
    const halfWidth=this.width/(2*this.camera.zoom),halfHeight=this.height/(2*this.camera.zoom);
    const effectsView={left:this.camera.x-halfWidth-28,right:this.camera.x+halfWidth+28,
      top:this.camera.y-halfHeight-28,bottom:this.camera.y+halfHeight+28};
    const inView=(point:Point,padding=0)=>visibleInViewport(point,effectsView,padding);
    this.atmosphere.drawHeat(c,g,effectsView,this.reducedMotion);
    this.atmosphere.drawSand(c,g,effectsView,this.reducedMotion);
    // Outside direct sight, keep the original fog-shaded terrain decorations.
    // Palms and skulls in direct sight belong to the same world-Y sort as units,
    // otherwise soldiers appear to stand on TOP of the foliage.
    const nearbyPalms=this.palms.visibleTrees(effectsView);
    const nearbySkulls=this.groundDetails.filter(d=>d.kind==='skull'&&inView(d,40)&&environmentPropVisible(d,g));
    for(const d of nearbyPalms)if(!g.canSee(0,d))this.palms.drawOne(c,d);
    for(const d of nearbySkulls)if(!g.canSee(0,d))
      this.propAtlas.draw(c,'desert-skull',d,d.radius*2.5,Math.floor(d.variant*4));
    this.battlefield.drawTracks(c,g,effectsView);
    this.battlefield.drawMarks(c,g);
    this.battlefield.drawWindVeil(c,g,effectsView,this.reducedMotion);
    for(const t of g.territories){
      if(t.owner>=0){this.polygon(t.polygon);c.fillStyle=t.owner===0?'#53b4ee0b':'#e257490b';c.fill();}
      if(this.overlay){this.polygon(t.polygon);c.strokeStyle=t.owner===0?'#83d3ff8c':t.owner===1?'#e2766c8c':'#ead2ac55';c.lineWidth=1.2/this.camera.zoom;c.stroke();}
    }
    // Fog shades terrain; entities use visibility at their ground position.
    // Drawing it over sprites clipped tall masts against unrelated terrain cells.
    c.save();c.imageSmoothingEnabled=true;c.imageSmoothingQuality='high';c.drawImage(this.fog,0,0,s,s);c.restore();
    this.revealVisibleCliffs(c,effectsView);
    const ranged=g.bases.find(b=>b.id===this.selectedBase);if(ranged)this.drawRange(ranged);
    const corpseAt=profiler?performance.now():0;this.units.drawCorpses(c,p=>g.canSee(0,p),p=>inView(p,250));if(profiler)profiler.record('corpses',performance.now()-corpseAt);
    const spritesAt=profiler?performance.now():0;
    const entities:({y:number;unit:Unit}|{y:number;base:Base}|{y:number;territory:Territory}|{y:number;palm:GroundDetail}|{y:number;skull:GroundDetail})[]=[];
    for(const d of nearbyPalms)if(g.canSee(0,d))entities.push({y:d.y+.001,palm:d});
    for(const d of nearbySkulls)if(g.canSee(0,d))entities.push({y:d.y+.001,skull:d});
    for(const t of g.territories)if(inView(t.point,160)){if(g.canSee(0,t.point))entities.push({y:t.point.y,territory:t});else if(g.hasExplored(0,t.point))this.drawBastion(t,true);}
    for(const b of g.bases)if(inView(b,500)&&(b.owner===0||g.canSee(0,b)))entities.push({y:b.y,base:b});
    for(const m of g.memories[0])if(inView(m,500)&&m.owner!==0&&!g.canSee(0,m)){
      const kind=m.kind??'headquarters';this.spriteDraw(this.redBuildings[kind],{x:m.x,y:m.y},buildingArtWidth(kind,BUILDINGS[kind].width),false,m.hp>0?.22:.07);if(kind==='turret')this.structures.drawTurret(c,m.owner,{x:m.x,y:m.y},buildingArtWidth(kind,BUILDINGS[kind].width),0,m.hp>0?.22:.07);
    }
    // Depth must use the same interpolated ground-foot position as drawUnit().
    // Otherwise a moving soldier can pop in front of the canopy one frame early.
    for(const u of g.units)if(!u.carrier&&inView(u,250)&&(u.owner===0||g.canSee(0,u)))
      entities.push({y:u.previousY+(u.y-u.previousY)*this.interpolation,unit:u});
    entities.sort((a,b)=>a.y-b.y);
    for(const e of entities){
      if('unit' in e)this.drawUnit(e.unit);
      else if('base' in e)this.drawBase(e.base);
      else if('territory' in e)this.drawBastion(e.territory);
      else if('palm' in e)this.palms.drawOne(c,e.palm);
      else this.propAtlas.draw(c,'desert-skull',e.skull,e.skull.radius*2.5,Math.floor(e.skull.variant*4));
    }
    if(profiler)profiler.record('sprites',performance.now()-spritesAt);
    if(this.placement&&this.pointer){
      const spec=BUILDINGS[this.placement],p=this.pointer,valid=g.units.some(u=>this.selected.has(u.id)&&u.kind==='engineer'&&u.owner===0&&u.hp>0)&&!g.buildError(0,this.placement,p);
      c.save();c.strokeStyle=valid?'#96e0b8':'#f27e67';c.fillStyle=valid?'#6bcda52a':'#e66a552a';c.lineWidth=1.5;
      c.beginPath();c.moveTo(p.x-spec.radius,p.y);c.lineTo(p.x,p.y-spec.radius*.5);c.lineTo(p.x+spec.radius,p.y);c.lineTo(p.x,p.y+spec.radius*.5);c.closePath();c.fill();c.stroke();
      c.save();if(this.placementFacing===1){c.translate(2*p.x,0);c.scale(-1,1);}
      this.spriteDraw(this.buildings[this.placement],p,buildingArtWidth(this.placement,spec.width),false,.65);
      if(this.placement==='turret')this.structures.drawTurret(c,0,p,buildingArtWidth(this.placement,spec.width),this.placementFacing===1?Math.PI:0,.65);
      c.restore();
      // Always-visible, camera-size-independent help beside the live ghost.
      // The shortcut does not depend on the selection-panel being open.
      c.save();
      c.translate(p.x,p.y+spec.radius*.5+22/this.camera.zoom);
      c.scale(1/this.camera.zoom,1/this.camera.zoom);
      c.fillStyle='#172324ef';c.strokeStyle=valid?'#a8c39d':'#d69a80';c.lineWidth=1;
      c.fillRect(-84,0,168,27);c.strokeRect(-84,0,168,27);
      c.fillStyle='#e1c68a';c.fillRect(-76,5,19,17);
      c.fillStyle='#182023';c.font='bold 12px system-ui';c.textAlign='center';c.fillText('R',-66.5,18);
      c.font='bold 10px system-ui';c.fillStyle='#eee5cb';
      c.fillText('GEBÄUDE DREHEN',13,17.5);
      c.restore();
      c.restore();
    }
    this.drawRockets();
    this.drawWork();
    const particlesAt=profiler?performance.now():0;this.units.particles.draw(c,p=>g.canSee(0,p));this.battlefield.drawExplosions(c,g,this.reducedMotion);this.battlefield.drawSmoke(c,g,this.reducedMotion);if(profiler)profiler.record('particles',performance.now()-particlesAt);
    if(this.marker){this.marker.life-=dt;if(this.marker.life<=0)this.marker=null;else{
      const p=this.marker.point,r=12+(1-this.marker.life)*13;c.strokeStyle=this.marker.attack?'#ed8a78':'#9ad9f5';c.lineWidth=1.5/this.camera.zoom;c.globalAlpha=Math.min(1,this.marker.life*2);
      c.beginPath();c.ellipse(p.x,p.y,r,r*.55,0,0,Math.PI*2);c.stroke();c.beginPath();c.moveTo(p.x-6,p.y);c.lineTo(p.x+6,p.y);c.moveTo(p.x,p.y-4);c.lineTo(p.x,p.y+4);c.stroke();c.globalAlpha=1;}}
    // Selected routes are commander orders and may extend into unexplored ground.
    if(this.selected.size)for(const u of g.units)if(this.selected.has(u.id)&&u.orders.length){
      c.strokeStyle='#a5dcf03d';c.lineWidth=1/this.camera.zoom;c.setLineDash([4,8]);c.beginPath();c.moveTo(u.x,u.y);for(const o of u.orders)c.lineTo(o.x,o.y);c.stroke();c.setLineDash([]);}
    // Hit positions are already friendly/known coordinates. No enemy information
    // is exposed through the alert overlay, even inside unexplored territory.
    for(const alert of g.attackAlerts.visible(g.time)){
      const alpha=attackBlinkAlpha(g.time,alert.at,this.reducedMotion);
      if(alpha<=0)continue;
      c.save();c.strokeStyle='#ff3f3f';c.fillStyle='#ff3838';
      c.globalAlpha=alpha*.17;c.beginPath();c.arc(alert.x,alert.y,54,0,Math.PI*2);c.fill();
      c.globalAlpha=alpha;c.lineWidth=3.6/this.camera.zoom;
      c.beginPath();c.arc(alert.x,alert.y,40+Math.sin((g.time-alert.at)*9)*5,0,Math.PI*2);c.stroke();
      c.restore();
    }
    c.restore();
    this.weatherEffects.draw(this,this.reducedMotion);
    if(this.box){const {from,to}=this.box;c.fillStyle='#71c5f414';c.strokeStyle='#88d5fa';c.lineWidth=1;c.fillRect(from.x,from.y,to.x-from.x,to.y-from.y);c.strokeRect(from.x,from.y,to.x-from.x,to.y-from.y);}
    this.renderMini();
  }
  private drawRockets():void{
    const g=this.game,c=this.context,particles=this.units.particles;if(!particles.enabled)return;
    for(const m of g.missiles){const t=clamp((g.time-m.at)/(m.impactAt-m.at),0,1),ground={x:m.from.x+(m.to.x-m.from.x)*t,y:m.from.y+(m.to.y-m.from.y)*t};if(!g.canSee(0,ground))continue;
      const from=this.units.muzzleForShot({from:m.from,to:m.to,owner:m.owner,life:1,hit:false,kind:m.type==='antiArmor'?'tank':'artillery',source:m.source,barrel:m.type==='antiArmor'?0:m.id%6,angle:m.angle,groundFrom:m.from});
      const x=from.x+(m.to.x-from.x)*t,y=from.y+(m.to.y-20-from.y)*t-(this.reducedMotion?0:Math.sin(t*Math.PI)*34),angle=Math.atan2(m.to.y-20-from.y-(this.reducedMotion?0:Math.cos(t*Math.PI)*34*Math.PI),m.to.x-from.x);
      drawRocketProjectile(c,{x,y},angle,1);
      if(!g.paused&&!this.reducedMotion&&g.time-(this.rocketTrails.get(m.id)??-1)>.09){particles.emit('smoke',{x,y});this.rocketTrails.set(m.id,g.time);}
    }
    for(const id of this.rocketTrails.keys())if(!g.missiles.some(m=>m.id===id))this.rocketTrails.delete(id);
  }
  private drawWork():void {
    const g=this.game,c=this.context,particles=this.units.particles;if(!particles.enabled)return;
    c.save();
    for(const u of g.units)if(u.kind==='medic'&&u.hp>0&&!u.carrier&&(u.owner===0||g.canSee(0,u))&&(this.selected.has(u.id)||g.workEffects.some(e=>e.kind==='heal'&&e.sources.includes(u.id)&&g.time-e.at<.12))){
      c.strokeStyle='#83dda03b';c.fillStyle='#71ce8c08';c.lineWidth=.8/this.camera.zoom;c.beginPath();c.arc(u.x,u.y,g.healRadius(u),0,Math.PI*2);c.fill();c.stroke();
    }
    for(const e of g.workEffects){
      const unit=e.kind==='heal'?g.units.find(u=>u.id===e.target):undefined,base=e.kind!=='heal'?g.bases.find(b=>b.id===e.target):undefined,target=unit??base;
      if(!target||unit?.carrier||target.hp<=0||(target.owner!==0&&!g.canSee(0,target)))continue;
      const age=g.time-e.at,fade=Math.max(0,1-age/.4),pulse=this.reducedMotion?1:.85+.15*Math.sin(g.time*7);
      if(!fade)continue;
      const active=!g.paused&&age<.11&&e.sources.some(id=>g.units.some(u=>u.id===id&&u.hp>0&&(e.kind==='heal'?u.workingTarget!=null:u.workingTarget===e.target)&&(e.kind==='heal'||u.defendUntil<=g.time)));
      const key=e.kind+e.target;
      if(active&&g.time-(this.workEmitted.get(key)??-1)>.24){
        this.workEmitted.set(key,g.time);particles.emit(e.kind==='heal'?'heal':e.kind==='repair'?'repair':'build',{x:target.x+(base?base.radius*.3:0),y:target.y-(unit?31:12)});
        if(e.kind==='build')particles.emit('dust',{x:target.x,y:target.y+12});
      }
      const height=base?buildingArtWidth(base.kind,buildingSpec(base).width)*(this.buildings[base.kind].bodyHeight??100)/(this.buildings[base.kind].bodyWidth??100):41;
      const x=target.x+(base?buildingSpec(base).width*.28:0),y=target.y-height-(this.reducedMotion?0:Math.min(age,.3)*6);
      c.save();c.translate(x,y);c.scale(clamp(1/this.camera.zoom,.8,1.35),clamp(1/this.camera.zoom,.8,1.35));c.globalAlpha=fade*pulse;
      c.fillStyle=e.kind==='heal'?'#8ee5a5':e.kind==='repair'?'#f0d47f':'#eeb15f';
      c.globalAlpha*=.12;c.beginPath();c.arc(0,0,9,0,Math.PI*2);c.fill();c.globalAlpha=fade*pulse;
      if(e.kind==='heal'){c.fillRect(-1.5,-5,3,10);c.fillRect(-5,-1.5,10,3);}
      else if(e.kind==='repair'){
        c.rotate(-.65);c.lineWidth=2;c.strokeStyle='#f0d47f';c.beginPath();c.moveTo(0,5);c.lineTo(0,-2);c.moveTo(-3,-5);c.lineTo(-3,-2);c.lineTo(0,0);c.lineTo(3,-2);c.lineTo(3,-5);c.stroke();
      }else{c.strokeStyle='#eeb15f';c.lineWidth=1;c.strokeRect(-4,-4,8,8);c.beginPath();c.moveTo(-6,0);c.lineTo(6,0);c.stroke();}
      c.restore();
    }
    for(const key of this.workEmitted.keys())if(!g.workEffects.some(e=>key===e.kind+e.target))this.workEmitted.delete(key);
    c.restore();
  }
  private renderMini():void {
    if(!profiler)return this.renderMiniMeasured();const at=performance.now();try{this.renderMiniMeasured();}finally{profiler.record('minimap',performance.now()-at);}
  }
  private renderMiniMeasured():void {
    const c=this.mini,g=this.game,n=this.miniCanvas.width;
    if(!g.radarOnline(0)){paintOfflineRadar(c,n,performance.now()/1000,this.reducedMotion);return;}
    const k=n/g.world.size;
    c.drawImage(this.miniTerrain,0,0,n,n);
    for(const t of g.territories)if(t.owner>=0){c.beginPath();t.polygon.forEach((p,i)=>i?c.lineTo(p.x*k,p.y*k):c.moveTo(p.x*k,p.y*k));c.closePath();c.fillStyle=t.owner===0?'#429fe33d':'#d84b493d';c.fill();}
    c.save();c.imageSmoothingEnabled=true;c.imageSmoothingQuality='high';c.drawImage(this.fog,0,0,n,n);c.restore();
    for(const t of g.territories)if(g.hasExplored(0,t.point)){c.fillStyle=t.owner===0?'#81d2ff':t.owner===1?'#e6786a':'#f4f5f4';c.fillRect(t.point.x*k-1,t.point.y*k-1,2,2);}
    for(const b of g.bases)if(b.owner===0||g.canSee(0,b)){c.fillStyle=b.owner===0?'#82d5ff':'#f77f6b';c.fillRect(b.x*k-3,b.y*k-3,6,6);}
    for(const u of g.units)if(!u.carrier&&(u.owner===0||g.canSee(0,u))){c.fillStyle=u.owner===0?'#9bdcff':'#ff8170';c.fillRect(u.x*k-1.5,u.y*k-1.5,3,3);}
    // Prominent red warning beacon at the friendly impact location, above fog
    // and units. It fades after 5.5 s and does not reveal the attacker.
    for(const alert of g.attackAlerts.visible(g.time)){
      const alpha=attackBlinkAlpha(g.time,alert.at,this.reducedMotion);
      if(alpha<=0)continue;
      const x=alert.x*k,y=alert.y*k;
      c.save();c.globalAlpha=alpha;
      c.fillStyle='#fc2929';c.strokeStyle='#ff3d35';c.lineWidth=2.6;
      c.beginPath();c.arc(x,y,7.2,0,Math.PI*2);c.fill();
      c.beginPath();c.arc(x,y,11.5+(1-alpha)*2,0,Math.PI*2);c.stroke();
      c.restore();
    }
    const w=this.width/this.camera.zoom,h=this.height/this.camera.zoom;
    c.strokeStyle='#e8d7b5';c.lineWidth=1;c.strokeRect((this.camera.x-w/2)*k,(this.camera.y-h/2)*k,w*k,h*k);
  }
}
