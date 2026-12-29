import {BATTLEFIELD_GENERATOR,battlefieldHeightAt,battlefieldSlopeAt,type TerrainProfile,type BattlefieldGeneratorVersion} from './battlefield-terrain.js';
import {validateBattlefield,type BattlefieldValidation} from './battlefield-validation.js';
import { profiler } from './performance.js';
import { RULES, type Point, type Owner, type MapVersion, mapLayout, campaignLayout, mapWorldSize } from './config.js';
import { TERRAIN_BLOCKED, TERRAIN_CLIFFS } from './terrain-art.js';
import { generateMap, polygonContains, segmentDistance, type GeneratedMap } from './world-generation.js';
import { navigationLine } from './navigation-line.js';
import {canyonCliffBlocked,canyonRuinBlocked} from './canyon-front.js';
import {raisedMesaCliffBlocked,raisedMesaRouteWaypoint} from './raised-mesas.js';
import {canyonPassWaypoint} from './ai36-terrain-routes.js';

export interface Territory {
  id: number; name: string; polygon: Point[]; point: Point; neighbors: number[];
  owner: Owner; capturing: Owner; progress: number; income: number; value: number;
  /** Optional paid tier 2; missing/1 means normal income (legacy saves). */
  upgradeLevel?:1|2;
}
// Hand-traced against the supplied landscape, in original image pixels.
const ROCKS = [
  [[0,0],[233,0],[253,91],[188,126],[148,192],[0,246]],
  [[470,0],[954,0],[931,74],[917,165],[848,229],[754,218],[692,169],[604,177],[562,117]],
  [[1141,89],[1254,96],[1254,402],[1169,371],[1113,322],[1077,281],[1090,210]],
  [[0,337],[118,346],[175,416],[190,467],[126,490],[0,464]],
  [[0,602],[60,636],[72,692],[0,733]],
  [[0,859],[123,882],[202,936],[226,971],[199,1005],[162,1033],[100,1082],[0,1090]],
  [[205,1050],[265,1007],[323,1014],[376,1068],[399,1145],[465,1154],[585,1254],[142,1254],[210,1173]],
  [[1194,487],[1254,494],[1254,673],[1212,650],[1181,598]],
  [[1136,1054],[1254,1072],[1254,1254],[1020,1254],[1008,1200],[1060,1120]],
  // Raised interior outcrops and their feet, not merely the large edge mesas.
  [[403,619],[424,609],[449,620],[457,637],[435,651],[409,645]],
  [[612,948],[643,941],[674,963],[692,990],[661,1007],[627,992]],
  [[304,849],[322,844],[342,861],[338,884],[315,890],[299,872]],
  [[826,994],[845,983],[864,998],[863,1021],[840,1025],[825,1012]],
  [[651,802],[669,798],[682,812],[680,829],[659,834],[647,821]],
  [[814,510],[839,503],[852,516],[847,535],[827,539],[813,528]],
];
interface TerrainCache { blocked:Uint8Array; opaque:Uint8Array; cliffs:Int16Array; components:Int16Array }
let navigationCache:TerrainCache|undefined;
const clearanceDirections=Array.from({length:8},(_,n)=>({x:Math.cos(n*Math.PI/4),y:Math.sin(n*Math.PI/4)}));
export function inside(p: Point, polygon: Point[]): boolean {
  let result = false;
  for (let i=0,j=polygon.length-1;i<polygon.length;j=i++) {
    const a=polygon[i], b=polygon[j];
    if ((a.y>p.y)!==(b.y>p.y) && p.x<(b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x) result=!result;
  }
  return result;
}
export class World {
  readonly size:number;
  readonly cell:number;
  readonly rocks: Point[][] = ROCKS.map(poly=>poly.map(([x,y])=>({x:x*3,y:y*3})));
  readonly blocked = new Uint8Array(RULES.grid ** 2);
  /** Physical tall relief, without navigation clearance or low rubble. */
  readonly opaque = new Uint8Array(RULES.grid ** 2);
  readonly cliffIds = new Int16Array(RULES.grid ** 2).fill(-1);
  readonly components = new Int16Array(RULES.grid ** 2).fill(-1);
  readonly cliffCells:number[][]=[];
  readonly generated?:GeneratedMap;
  readonly validation?:BattlefieldValidation;
  constructor(readonly seed=2026,readonly mapVersion:MapVersion=0,profile?:TerrainProfile,candidate=0,readonly generatorVersion:BattlefieldGeneratorVersion=BATTLEFIELD_GENERATOR) {
    this.size=mapWorldSize(mapVersion);this.cell=this.size/RULES.grid;
    if(mapVersion===0&&navigationCache){
      this.blocked.set(navigationCache.blocked);this.opaque.set(navigationCache.opaque);this.cliffIds.set(navigationCache.cliffs);this.components.set(navigationCache.components);
      this.cliffIds.forEach((id,i)=>{if(id>=0)(this.cliffCells[id]??=[]).push(i);});return;
    }
    if(mapVersion!==0){
      this.generated=generateMap(seed,mapVersion,profile,candidate,generatorVersion);
      this.rocks=this.generated.mesas.map(m=>m.outline);
      for(const [id,mesa] of this.generated.mesas.entries()){
        this.cliffCells[id]=[];
        const minX=Math.max(0,Math.floor(Math.min(...mesa.outline.map(p=>p.x))/this.cell)-1),maxX=Math.min(RULES.grid-1,Math.ceil(Math.max(...mesa.outline.map(p=>p.x))/this.cell)+1);
        const minY=Math.max(0,Math.floor(Math.min(...mesa.outline.map(p=>p.y))/this.cell)-1),maxY=Math.min(RULES.grid-1,Math.ceil(Math.max(...mesa.outline.map(p=>p.y))/this.cell)+1);
        for(let y=minY;y<=maxY;y++)for(let x=minX;x<=maxX;x++){
          const i=y*RULES.grid+x,p=this.center(i),solid=polygonContains(p,mesa.outline);
          if(solid||mesa.outline.some((a,n)=>segmentDistance(p,a,mesa.outline[(n+1)%mesa.outline.length])<this.cell)){this.blocked[i]=1;}
          if(solid){this.opaque[i]=1;this.cliffIds[i]=id;this.cliffCells[id].push(i);}
        }
      }
      // Same geometry as the painted canyon mesh. Ramps are real openings,
      // not merely a texture painted across an impassable rock wall.
      for(const [n,ridge] of this.generated.ridges.entries()){
        const id=this.generated.mesas.length+n;
        this.cliffCells[id]=[];
        // The v3 renderer's stratified cliff occupies a wider footprint
        // than the old .5-width collision spine. Without this skirt tanks
        // and infantry can drive into the VISIBLE hillside and then stall
        // when the strict vehicle slope test rejects every further step.
        // Keep genuine passes and protected Bastion clearings unchanged.
        const collisionRidge=this.generatorVersion>=3
          ?{...ridge,width:ridge.width*1.9}:ridge;
        for(let i=0;i<this.blocked.length;i++){
          const p=this.center(i);
          if(!canyonCliffBlocked(p,collisionRidge))continue;
          this.blocked[i]=1;this.opaque[i]=1;this.cliffIds[i]=id;
          this.cliffCells[id].push(i);
        }
      }
      // V7 authentic buildable mesas: only their measured CLIFF RIM is
      // opaque/blocked. Flat summit and the single carved vehicle ramp stay
      // fully walkable. Ground height is the same WebGL terrain field.
      if(this.generatorVersion>=7)for(const [n,mesa] of
        (this.generated.plateaus??[]).entries()){
        const id=this.generated.mesas.length+this.generated.ridges.length+n;
        this.cliffCells[id]=[];
        for(let i=0;i<this.blocked.length;i++){
          const p=this.center(i);
          if(!raisedMesaCliffBlocked(p,mesa,this.terrainSlope(p.x,p.y)))continue;
          this.blocked[i]=1;this.opaque[i]=1;this.cliffIds[i]=id;
          this.cliffCells[id].push(i);
        }
      }
      // Collide with the actual rectangular 3D ruin footprints. No vehicles
      // can phase through fallen walls; flying movement remains unblocked.
      for(const ruin of this.generated.ruins)for(let i=0;i<this.blocked.length;i++){
        if(canyonRuinBlocked(this.center(i),ruin,8))this.blocked[i]=1;
      }
    }else{
      this.blocked.set(Uint8Array.from(atob(TERRAIN_BLOCKED),c=>c.charCodeAt(0)));
      const cliffData=Uint8Array.from(atob(TERRAIN_CLIFFS),c=>c.charCodeAt(0));
      for(let i=0;i<this.blocked.length;i++) {
        const cliff=cliffData[i]-1;
        if(cliff>=0){this.opaque[i]=1;this.cliffIds[i]=cliff;(this.cliffCells[cliff]??=[]).push(i);}
      }
    }
    // Physical cliff topology cleanup for the new v8 highland maps only:
    // a single exposed raster pixel fully enclosed by 4 opaque cliff cells
    // is actually part of that 3D rock face, not a 32-unit playable island.
    // Fill only such single-cell pinholes. This never closes any traversable
    // path (it has no walkable cardinal neighbor), never touches old saves,
    // and keeps the collision mask aligned with the continuous PBR cliff.
    if(this.generatorVersion>=8){
      const grid=RULES.grid;
      for(let y=1;y<grid-1;y++)for(let x=1;x<grid-1;x++){
        const i=y*grid+x;
        if(this.blocked[i])continue;
        const neighbors=[i-1,i+1,i-grid,i+grid];
        if(neighbors.every(j=>this.blocked[j]!==0)&&
           neighbors.some(j=>this.cliffIds[j]>=0)){
          const source=neighbors.find(j=>this.cliffIds[j]>=0)!;
          const id=this.cliffIds[source];
          this.blocked[i]=1;this.opaque[i]=1;this.cliffIds[i]=id;
          (this.cliffCells[id]??=[]).push(i);
        }
      }
    }
    // V8 layered ridge-and-mesa geology can leave sub-64-cell sand flecks
    // trapped *inside* two adjoining cliff faces. These are not playable
    // islands: no ground unit can enter or leave them, and they are smaller
    // than a real construction pad. Classify only cliff-bounded tiny holes
    // as continuous rock, never clear the original collision or add routes.
    // Do not touch old maps, larger platforms, reachable valleys or Bastions.
    if(this.generatorVersion>=8){
      const grid=RULES.grid,visited=new Uint8Array(this.blocked.length);
      for(let root=0;root<this.blocked.length;root++){
        if(visited[root]||this.blocked[root])continue;
        const queue=[root];visited[root]=1;let cliffId=-1;
        for(let head=0;head<queue.length;head++){
          const i=queue[head],x=i%grid,y=Math.floor(i/grid);
          for(const neighbor of [
            x?i-1:-1,x<grid-1?i+1:-1,
            y?i-grid:-1,y<grid-1?i+grid:-1
          ]){
            if(neighbor<0)continue;
            if(this.blocked[neighbor]){
              if(this.cliffIds[neighbor]>=0)cliffId=this.cliffIds[neighbor];
            }else if(!visited[neighbor]){
              visited[neighbor]=1;queue.push(neighbor);
            }
          }
        }
        if(queue.length>64||cliffId<0||!this.generated||
           queue.some(i=>this.generated!.sites.some(site=>{
             const p=this.center(i);
             return Math.hypot(site.x-p.x,site.y-p.y)<190;
           })))continue;
        for(const i of queue){
          this.blocked[i]=1;this.opaque[i]=1;this.cliffIds[i]=cliffId;
          (this.cliffCells[cliffId]??=[]).push(i);
        }
      }
    }
    // Static connectivity keeps move destinations out of isolated terrain pockets.
    let component=0;
    for(let i=0;i<this.blocked.length;i++)if(!this.blocked[i]&&this.components[i]<0){
      const queue=[i];this.components[i]=component;
      for(let head=0;head<queue.length;head++){
        const at=queue[head],x=at%RULES.grid,y=Math.floor(at/RULES.grid);
        for(const [dx,dy] of [[-1,0],[1,0],[0,-1],[0,1]]){
          const nx=x+dx,ny=y+dy;if(nx<0||ny<0||nx>=RULES.grid||ny>=RULES.grid)continue;
          const next=ny*RULES.grid+nx;if(!this.blocked[next]&&this.components[next]<0){this.components[next]=component;queue.push(next);}
        }
      }component++;
    }
    if(mapVersion>=23){
      this.validation=validateBattlefield(this);
      if(!this.validation.valid){
        if(candidate>=3){
          if(this.generatorVersion>=7&&this.validation.errors.includes('isolated-ground')){
            const groups=new Map<number,{count:number;example:Point}>();
            for(let i=0;i<this.blocked.length;i++){
              if(this.blocked[i])continue;
              const id=this.components[i],g=groups.get(id);
              if(g)g.count++;
              else groups.set(id,{count:1,example:this.center(i)});
            }
            console.error('Mesa v7 disconnected navigation:',[...groups.entries()]
              .map(([id,g])=>({id,count:g.count,example:g.example}))
              .sort((a,b)=>b.count-a.count));
          }
          throw new Error('Battlefield validation failed: '+this.validation.errors.join(', '));
        }
        const corrected=new World(seed,mapVersion,profile,candidate+1,generatorVersion);
        this.generated=corrected.generated;this.rocks=corrected.rocks;this.validation=corrected.validation;
        this.blocked.set(corrected.blocked);this.opaque.set(corrected.opaque);this.cliffIds.set(corrected.cliffIds);this.components.set(corrected.components);
        this.cliffCells.length=0;this.cliffCells.push(...corrected.cliffCells);
      }
    }
    if(mapVersion===0)navigationCache={blocked:this.blocked.slice(),opaque:this.opaque.slice(),cliffs:this.cliffIds.slice(),components:this.components.slice()};
  }
  /** Opt-in per-frame A* diagnostics: no new save fields or path caching. */
  profilePaths=false;
  pathCalls=0;pathCostMs=0;pathMaxMs=0;pathVisitedNodes=0;
  resetPathProfile():void{
    this.pathCalls=0;this.pathCostMs=0;this.pathMaxMs=0;this.pathVisitedNodes=0;
  }
  /** New terrain authority. Old versions deliberately keep their old samplers. */
  terrainHeight(x:number,y:number):number{return this.generated?.battlefield?battlefieldHeightAt(this.generated.battlefield,x,y):0;}
  terrainSlope(x:number,y:number):number{return this.generated?.battlefield?battlefieldSlopeAt(this.generated.battlefield,x,y):0;}
  /** Vehicle-only grade check on modern 3D battlefields. The authored
   * canyon ramps stay open if they meet the same measured slope limit.
   * Older seeded map navigation and all infantry/aircraft stay unchanged.
   * Check wheel/track contact offsets, not just the vehicle center.
   */
  groundVehicleSlopeSafe(p:Point,maxSlope:number,footprint=0,measuredSlope?:number):boolean{
    if(!this.generated?.battlefield||!Number.isFinite(maxSlope))return true;
    const x=p.x,y=p.y,radius=Math.max(0,Math.min(footprint,26))*.72;
    if((measuredSlope??this.terrainSlope(x,y))>maxSlope)return false;
    if(radius<1)return true;
    // Hot path for every wheel/track contact and A* edge. Four numeric
    // checks avoid a fresh array, tuple objects and callback per sample.
    return this.terrainSlope(x+radius,y)<=maxSlope&&
      this.terrainSlope(x-radius,y)<=maxSlope&&
      this.terrainSlope(x,y+radius)<=maxSlope&&
      this.terrainSlope(x,y-radius)<=maxSlope;
  }
  /** The actual world-space displacement must not tunnel up a cliff, even
   * if a short 50-ms step ends in a neighboring walkable navigation cell.
   * If a loaded old vehicle already sits on the slope, allow ONLY a step
   * toward strictly gentler ground, so it can escape instead of freezing.
   */
  groundVehicleStepSafe(from:Point,to:Point,maxSlope:number,footprint=0):boolean{
    if(!this.generated?.battlefield||!Number.isFinite(maxSlope))return true;
    const dist=Math.hypot(to.x-from.x,to.y-from.y);
    if(dist<1e-9)return true;
    const steps=Math.max(1,Math.ceil(dist/Math.max(7,this.cell*.32)));
    const oldSlope=this.terrainSlope(from.x,from.y);
    // At a cliff LIP, a broad vehicle can have its centre on safe sand,
    // but one wheel/track sample is still within a forbidden slope. The old
    // method rejected movement in EVERY direction because it looked only at
    // the centre to detect a possible escape. Permit only a short, verified
    // outward movement that aims toward completely clear, gentler ground.
    const radius=Math.max(0,Math.min(footprint,26))*.72;
    const startOverhang=radius>=1&&oldSlope<=maxSlope&&
      !this.groundVehicleSlopeSafe(from,maxSlope,footprint);
    const forward=Math.max(32,radius*2.5);
    const safeAhead=startOverhang&&this.groundVehicleSlopeSafe({
      x:from.x+(to.x-from.x)/dist*forward,
      y:from.y+(to.y-from.y)/dist*forward
    },maxSlope,footprint);
    const peakSlope=(p:Point)=>Math.max(this.terrainSlope(p.x,p.y),
      this.terrainSlope(p.x+radius,p.y),this.terrainSlope(p.x-radius,p.y),
      this.terrainSlope(p.x,p.y+radius),this.terrainSlope(p.x,p.y-radius));
    const startPeak=safeAhead?peakSlope(from):0;
    let last=from,lastHeight=this.terrainHeight(from.x,from.y);
    for(let i=1;i<=steps;i++){
      const point={x:from.x+(to.x-from.x)*i/steps,
        y:from.y+(to.y-from.y)*i/steps};
      const slope=this.terrainSlope(point.x,point.y);
      const escaping=oldSlope>maxSlope&&slope<oldSlope-.007;
      const normalSafe=this.groundVehicleSlopeSafe(point,maxSlope,footprint,slope);
      const overhangRetreat=safeAhead&&slope<=maxSlope&&
        peakSlope(point)<=startPeak+1e-6;
      if(!escaping&&!normalSafe&&!overhangRetreat)return false;
      const height=this.terrainHeight(point.x,point.y);
      const segment=Math.hypot(point.x-last.x,point.y-last.y);
      if(!escaping&&segment>1e-6&&
        Math.abs(height-lastHeight)/segment>maxSlope+.015)return false;
      last=point;lastHeight=height;
    }
    return true;
  }
  buildable(p:Point,radius:number):boolean{
    if(!this.walkable(p))return false;
    let min=this.terrainHeight(p.x,p.y),max=min;
    for(let i=0;i<16;i++){
      const a=i*Math.PI/8,q={x:p.x+Math.cos(a)*radius,y:p.y+Math.sin(a)*radius};
      if(!this.walkable(q))return false;
      const h=this.terrainHeight(q.x,q.y);min=Math.min(min,h);max=Math.max(max,h);
      if(this.generated?.battlefield&&this.terrainSlope(q.x,q.y)>.14)return false;
    }
    return !this.generated?.battlefield||(max-min<=10&&this.terrainSlope(p.x,p.y)<=.14);
  }
  index(p: Point): number {
    return this.indexXY(p.x,p.y);
  }
  private indexXY(px:number,py:number):number {
    const x=Math.floor(px/this.cell), y=Math.floor(py/this.cell);
    return x<0||y<0||x>=RULES.grid||y>=RULES.grid ? -1 : y*RULES.grid+x;
  }
  center(i: number): Point { return {x:(i%RULES.grid+.5)*this.cell,y:(Math.floor(i/RULES.grid)+.5)*this.cell}; }
  walkable(p: Point, obstacles: {x:number;y:number;radius:number}[]=[],clearance=0): boolean {
    const i=this.index(p);
    if(!(i>=0&&p.x>=10&&p.y>=10&&p.x<=this.size-10&&p.y<=this.size-10&&!this.blocked[i]))return false;
    for(const o of obstacles){
      const radius=o.radius+RULES.infantry.radius+clearance;
      const dx=p.x-o.x,dy=p.y-o.y;
      // Reject distant bases and decorations before the exact circle test.
      if(Math.abs(dx)>=radius||Math.abs(dy)>=radius)continue;
      if(Math.hypot(dx,dy)<radius)return false;
    }
    if(clearance>0)for(const d of clearanceDirections){const j=this.indexXY(p.x+d.x*clearance,p.y+d.y*clearance);if(j<0||this.blocked[j])return false;}
    return true;
  }
  nearest(p: Point, obstacles: {x:number;y:number;radius:number}[]=[], occupied: Point[]=[], from?:Point,clearance=0,maxSlope=Infinity): Point | null {
    const start=from?this.index(from):-1,component=start>=0?this.components[start]:-1;
    const valid=(q:Point)=>this.walkable(q,obstacles,clearance)&&this.groundVehicleSlopeSafe(q,maxSlope,clearance+10)&&(component<0||this.components[this.index(q)]===component)&&occupied.every(u=>Math.hypot(u.x-q.x,u.y-q.y)>23+clearance);
    if(valid(p))return {...p};
    const origin=this.index({x:Math.max(0,Math.min(this.size-1,p.x)),y:Math.max(0,Math.min(this.size-1,p.y))});
    const search=from?RULES.grid:Math.ceil(700/this.cell);
    for(let r=1;r<search;r++) for(let y=-r;y<=r;y++) for(let x=-r;x<=r;x++) {
      if(Math.abs(x)!==r&&Math.abs(y)!==r)continue;
      const cx=origin%RULES.grid+x,cy=Math.floor(origin/RULES.grid)+y;
      if(cx<0||cy<0||cx>=RULES.grid||cy>=RULES.grid)continue;
      const q=this.center(cy*RULES.grid+cx);
      if(valid(q))return q;
    }
    return null;
  }
  /** Place the complete building footprint on flat ground, away from a cliff. */
  clearSite(p:Point,radius:number):Point|null{
    const clear=(q:Point)=>this.buildable(q,radius)&&Array.from({length:16},(_,i)=>({x:q.x+Math.cos(i*Math.PI/8)*radius,y:q.y+Math.sin(i*Math.PI/8)*radius})).every(a=>this.walkable(a));
    if(clear(p))return {...p};
    const cx=Math.floor(p.x/this.cell),cy=Math.floor(p.y/this.cell);
    for(let r=1;r<40;r++){
      const candidates:Point[]=[];
      for(let y=-r;y<=r;y++)for(let x=-r;x<=r;x++)if(Math.abs(x)===r||Math.abs(y)===r){
        if(cx+x<0||cy+y<0||cx+x>=RULES.grid||cy+y>=RULES.grid)continue;
        const q=this.center((cy+y)*RULES.grid+cx+x);if(clear(q))candidates.push(q);
      }
      if(candidates.length)return candidates.sort((a,b)=>Math.hypot(a.x-p.x,a.y-p.y)-Math.hypot(b.x-p.x,b.y-p.y))[0];
    }
    return null;
  }
  line(a: Point,b: Point,obstacles: {x:number;y:number;radius:number}[]=[],clearance=0,maxSlope=Infinity): boolean {
    const steps=Math.max(1,Math.ceil(Math.hypot(a.x-b.x,a.y-b.y)/(this.cell*.45)));
    // A long ray samples the same obstacles many times. Keep all circles
    // touching its expanded bounds, including the boundary, for the exact
    // per-probe checks. The extra unit covers floating-point interpolation.
    if(steps>=8&&obstacles.length>=8){
      const minX=Math.min(a.x,b.x),maxX=Math.max(a.x,b.x);
      const minY=Math.min(a.y,b.y),maxY=Math.max(a.y,b.y);
      obstacles=obstacles.filter(o=>{
        const extent=o.radius+RULES.infantry.radius+clearance+1;
        return o.x+extent>=minX&&o.x-extent<=maxX&&
          o.y+extent>=minY&&o.y-extent<=maxY;
      });
    }
    for(let i=1;i<=steps;i++) if(!this.walkable({x:a.x+(b.x-a.x)*i/steps,y:a.y+(b.y-a.y)*i/steps},obstacles,clearance))return false;
    return this.groundVehicleStepSafe(a,b,maxSlope,clearance+10);
  }
  /** The first opaque face is visible; only terrain beyond that face is hidden. */
  sightLine(a:Point,b:Point):boolean{
    const end=this.index(b);if(end<0)return false;
    const steps=Math.max(1,Math.ceil(Math.hypot(a.x-b.x,a.y-b.y)/(this.cell*.4)));
    // The optional v7 summit is REALLY elevated. Test visibility against
    // the same physical terrain triangles rather than a flat 2D cliff mask:
    // high units can see over a ledge, low units cannot see through its wall.
    const raised=this.generatorVersion>=7&&Boolean(this.generated?.plateaus?.length);
    const eyeA=raised?this.terrainHeight(a.x,a.y)+25:0;
    const eyeB=raised?this.terrainHeight(b.x,b.y)+25:0;
    for(let i=1;i<=steps;i++){
      const t=i/steps,x=a.x+(b.x-a.x)*t,y=a.y+(b.y-a.y)*t;
      const index=this.indexXY(x,y);
      if(index<0)return false;if(index===end)return true;
      if(raised){
        if(this.terrainHeight(x,y)+8>eyeA+(eyeB-eyeA)*t)return false;
      }else if(this.opaque[index])return false;
    }
    return true;
  }
  /** Modern WebGL battles cannot synchronously exhaust a 240x240 grid
   * when a vehicle goal is walled off. A bounded search returns a verified
   * approach segment for moving units, or [] for strategic reachability checks.
   * Expansion counts, not wall-clock timing, keep multiplayer/replays
   * deterministic across machines. Legacy map versions remain unchanged. */
  path(start: Point, target: Point, obstacles: {x:number;y:number;radius:number}[]=[],clearance=0,risk?:Float32Array,air=false,exact=false,allowPartial=false,maxSlope=Infinity,mesaLane=0): Point[] {
    if(!profiler&&!this.profilePaths)return this.findPath(start,target,obstacles,clearance,risk,air,exact,allowPartial,maxSlope,mesaLane);
    const at=performance.now();this.pathNodes=0;
    try{return this.findPath(start,target,obstacles,clearance,risk,air,exact,allowPartial,maxSlope,mesaLane);}
    finally{
      const ms=performance.now()-at;
      if(this.profilePaths){
        this.pathCalls++;this.pathCostMs+=ms;
        this.pathMaxMs=Math.max(this.pathMaxMs,ms);
        this.pathVisitedNodes+=this.pathNodes;
      }
      profiler?.record('pathfinding',ms,this.pathNodes);
    }
  }
  private pathNodes=0;
  // Searches are synchronous; reuse workspace, resetting traversal for every search.
  // Never cache across calls: construction, fog knowledge and test maps can change.
  // Sparse per-search generation tags avoid clearing the entire 240×240
  // field for every A* query. Especially valuable with many moving tanks,
  // high terrain variation and 4× gameplay speed.
  private pathWorkspace?:{costs:Float64Array;prev:Int32Array;closed:Uint32Array;
    walkable:Int8Array;seen:Uint32Array;walkEpoch:Uint32Array;
    heuristic:Float64Array;heuristicEpoch:Uint32Array};
  private pathEpoch=0;
  /** Static, per-vehicle physical pass viability. Calculated at most once
   * for each direction/footprint/slope; unlike runtime movement it ignores
   * transient buildings and enemy units, which the actual route still checks.
   * No precomputed artificial route or Fog-of-War information is shared.
   */
  private passRouteCache=new Map<string,boolean>();
  private physicalPassAvailable(near:Point,far:Point,clearance:number,maxSlope:number):boolean{
    const key=[Math.round(near.x),Math.round(near.y),
      Math.round(far.x),Math.round(far.y),clearance,maxSlope].join(':');
    const cached=this.passRouteCache.get(key);
    if(cached!==undefined)return cached;
    // World.line is a fast positive proof. A failed direct line is NOT a
    // failed pass: a legal mountain crossing may need a slight bend.
    const feasible=this.line(near,far,[],clearance,maxSlope)||
      this.findPath(near,far,[],clearance,undefined,false,false,false,maxSlope)
       .some(p=>Math.hypot(p.x-far.x,p.y-far.y)<this.cell*1.4);
    this.passRouteCache.set(key,feasible);
    return feasible;
  }

  private findPath(start: Point, target: Point, obstacles: {x:number;y:number;radius:number}[]=[],clearance=0,risk?:Float32Array,air=false,exact=false,allowPartial=false,maxSlope=Infinity,mesaLane=0): Point[] {
    const precise=exact&&this.mapVersion>=3&&!air;
    const walk=(p:Point)=>air?(p.x>=10&&p.y>=10&&p.x<=this.size-10&&p.y<=this.size-10):this.walkable(p,obstacles,clearance)&&this.groundVehicleSlopeSafe(p,maxSlope,clearance+10);
    const line=(a:Point,b:Point)=>air?walk(a)&&walk(b):precise
      // An existing tank may sit with one track over a slope boundary. Its
      // first waypoint is permitted only if the centre is legally clear,
      // and the real track-footprint step is a verified escape, not a climb.
      ?(walk(a)||(a===start&&this.walkable(a,obstacles,clearance)))&&walk(b)&&
       navigationLine(a,b,this.cell,RULES.grid,this.blocked,obstacles,RULES.infantry.radius,clearance)&&
       (maxSlope===Infinity||this.groundVehicleStepSafe(a,b,maxSlope,clearance+10))
      :this.line(a,b,obstacles,clearance,maxSlope);
    // Coarse A* is intentionally cheap, but its final segments must never
    // cut through a tiny cliff corner or the edge of a raised plateau.
    // Validate only the selected route with exact grid traversal. An invalid
    // coarse candidate returns [] so the caller retries with exact A*.
    // Keep legacy maps and the existing A* expansion budget unchanged.
    const strictHighlandRoute=allowPartial&&this.mapVersion>=23&&this.generatorVersion>=7&&!air&&!precise;
    const safeLine=(a:Point,b:Point)=>line(a,b)&&(!strictHighlandRoute||
      navigationLine(a,b,this.cell,RULES.grid,this.blocked,obstacles,
        RULES.infantry.radius,clearance));
    // A* is intentionally capped on 6200-unit WebGL maps. When its goal is
    // directly behind a long canyon wall, aim at the nearest real pass
    // entrance first instead of repeatedly returning partial paths into
    // the rock face. This applies to both factions and all ground vehicles.
    // Strategic reachability calls (allowPartial=false) are unchanged.
    // v5 physical pass ranking: a traversable gap is not necessarily
    // accessible from this particular vehicle's position. Prefer a pass
    // with both a legal direct approach AND a proven crossing. This is an
    // inexpensive positive test, not another recursive A* search.
    // When every approach needs a bend, retain the proven v5 path selector.
    // v3/v4 historical saves intentionally take their original exact route.
    const verifyApproach=allowPartial&&!air&&this.generatorVersion>=5&&
      Number.isFinite(maxSlope)&&Boolean(this.generated?.ridges.length);
    const directlyReachablePass=verifyApproach
      ?canyonPassWaypoint(start,target,this.generated!.ridges,clearance,
        (near,far)=>this.line(start,near,obstacles,clearance,maxSlope)&&
          this.physicalPassAvailable(near,far,clearance,maxSlope))
      :undefined;
    const pass=directlyReachablePass??(allowPartial&&!air&&this.generatorVersion>=3&&
      this.generated?.ridges.length
      ?canyonPassWaypoint(start,target,this.generated.ridges,clearance,
        this.generatorVersion>=5&&Number.isFinite(maxSlope)
         // The original pass proof remains the fallback for curved approaches
         // and for vehicles already stranded on an unsafe slope.
         ?(near,far)=>this.physicalPassAvailable(near,far,clearance,maxSlope):undefined)
      :undefined);
    // Unlike canyon ridges, raised mesas have their own authored ramp
    // directions. Route toward an actual tank-grade entrance, not the cliff
    // edge reached by bounded partial A* on large 3D maps. No change to
    // older maps/replays; passenger and infantry pathing are unaffected.
    const mesaWaypoint=allowPartial&&!air&&this.mapVersion>=23&&
     this.generatorVersion>=10&&Number.isFinite(maxSlope)&&
     this.generated?.plateaus?.length
      ?raisedMesaRouteWaypoint(start,target,this.generated.plateaus,
       p=>this.walkable(p,obstacles,clearance)&&
        this.groundVehicleSlopeSafe(p,maxSlope,clearance+10),mesaLane)
      :undefined;
    const routingTarget=pass??mesaWaypoint??target;
    const end=air?{x:Math.max(10,Math.min(this.size-10,target.x)),y:Math.max(10,Math.min(this.size-10,target.y))}:this.nearest(routingTarget,obstacles,[],start,clearance,maxSlope);
    if(!end)return [];
    const cost=(a:Point,b:Point)=>{const d=Math.hypot(b.x-a.x,b.y-a.y),steps=Math.max(1,Math.ceil(d/(this.cell*.6)));let sum=0;for(let i=0;i<=steps;i++)sum+=risk?.[this.index({x:a.x+(b.x-a.x)*i/steps,y:a.y+(b.y-a.y)*i/steps})]??0;return d/this.cell*(1+sum/(steps+1));};
    if(safeLine(start,end)&&(!risk||cost(start,end)<=Math.hypot(end.x-start.x,end.y-start.y)/this.cell*1.01))return [end];
    const s=this.index(start), goal=this.index(end), n=this.blocked.length;
    if(s<0||goal<0)return [];
    const workspace=this.pathWorkspace??={costs:new Float64Array(n),prev:new Int32Array(n),
      closed:new Uint32Array(n),walkable:new Int8Array(n),
      seen:new Uint32Array(n),walkEpoch:new Uint32Array(n),
      heuristic:new Float64Array(n),heuristicEpoch:new Uint32Array(n)};
    const {costs,prev,closed,walkable,seen,walkEpoch,heuristic,heuristicEpoch}=workspace;
    let epoch=(this.pathEpoch+1)>>>0;
    if(!epoch){seen.fill(0);closed.fill(0);walkEpoch.fill(0);heuristicEpoch.fill(0);epoch=1;}
    this.pathEpoch=epoch;
    const cellCost=(i:number)=>seen[i]===epoch?costs[i]:Infinity;
    const setCost=(i:number,c:number)=>{seen[i]=epoch;costs[i]=c;};
    const cellWalkable=(i:number)=>{
      if(walkEpoch[i]!==epoch){walkEpoch[i]=epoch;walkable[i]=walk(this.center(i))?1:-1;}
      return walkable[i]===1;
    };
    // Keep the exact historical binary-heap order and tie-breaking, but
    // avoid allocating one {i,f} object for every OPEN-set insertion.
    // On hard canyons a single paid AI opening visited 300k+ nodes in
    // 78 path requests, producing many short-lived GC objects.
    // These parallel numeric heaps are LOCAL to the call: recursive pass
    // verification cannot corrupt another A* search's priority queue.
    const heapIndex:number[]=[],heapPriority:number[]=[];
    // Identical floating-point A* heuristic, memoized only WITHIN the
    // current search epoch. A cell reinserted by multiple predecessors
    // no longer recomputes hypot. A new target/search gets a new epoch;
    // no route score or priority semantics can carry across searches.
    const h=(i:number):number=>{
      if(heuristicEpoch[i]!==epoch){
        heuristicEpoch[i]=epoch;
        heuristic[i]=Math.hypot(i%RULES.grid-goal%RULES.grid,
          Math.floor(i/RULES.grid)-Math.floor(goal/RULES.grid));
      }
      return heuristic[i];
    };
    const push=(i:number,f:number):void=>{
      let k=heapIndex.length;heapIndex.push(i);heapPriority.push(f);
      while(k>0){
        const p=(k-1)>>1;
        if(heapPriority[p]<=f)break;
        heapIndex[k]=heapIndex[p];heapPriority[k]=heapPriority[p];k=p;
      }
      heapIndex[k]=i;heapPriority[k]=f;
    };
    const pop=():number=>{
      const top=heapIndex[0],lastIndex=heapIndex.pop()!,
       lastPriority=heapPriority.pop()!;
      if(heapIndex.length){
        let k=0;
        while(k*2+1<heapIndex.length){
          let c=k*2+1;
          if(c+1<heapIndex.length&&heapPriority[c+1]<heapPriority[c])c++;
          if(heapPriority[c]>=lastPriority)break;
          heapIndex[k]=heapIndex[c];heapPriority[k]=heapPriority[c];k=c;
        }
        heapIndex[k]=lastIndex;heapPriority[k]=lastPriority;
      }
      return top;
    };
    // One endgame command previously expanded ~54,000 nodes, blocked the
    // main browser thread for 500–560 ms, and repeated every 1.4 s. Limit
    // work BEFORE expanding the full map, including exact-path retries.
    // More costly exact visibility checks get a smaller search allowance.
    const maxNodes=this.mapVersion>=23
      ?(precise?1600:allowPartial?2600:4200):Infinity;
    const startH=h(s);let closest=s,closestH=startH,expanded=0;
    const reconstruct=(finish:number,complete:boolean):Point[]=>{
      // The partial endpoint is already included by walking the predecessor
      // chain. Adding it here too would duplicate the last waypoint.
      const route:Point[]=complete?[end]:[];
      let at=finish;
      while(at!==s&&at>=0){
        route.push(precise&&complete&&at===goal?end:this.center(at));
        at=prev[at];
      }
      route.reverse();
      const prefix=[0];
      for(let j=0;j<route.length;j++)
        prefix.push(prefix[j]+(risk?cost(j?route[j-1]:start,route[j]):0));
      const smooth:Point[]=[];let anchor=start;
      for(let k=0;k<route.length;){
        let next=k;
        while(next+1<route.length&&safeLine(anchor,route[next+1])&&
          (!risk||cost(anchor,route[next+1])<=(prefix[next+2]-prefix[k])*1.04))
          next++;
        if((precise||strictHighlandRoute)&&!safeLine(anchor,route[next]))return [];
        smooth.push(route[next]);anchor=route[next];k=next+1;
      }
      return smooth;
    };
    setCost(s,0);push(s,startH);
    while(heapIndex.length) {
      const i=pop();if(closed[i]===epoch)continue;closed[i]=epoch;
      if(profiler||this.profilePaths)this.pathNodes++;
      if(i===goal)return reconstruct(i,true);
      const distToGoal=h(i);
      if(distToGoal<closestH){closest=i;closestH=distToGoal;}
      if(++expanded>=maxNodes){
        // Only movement (never AI planning or construction reachability)
        // may use a partial route, and it must advance at least 2 cells.
        // Every segment is still smoothed through the same collision checks.
        return allowPartial&&closest!==s&&closestH<startH-2
          ?reconstruct(closest,false):[];
      }
      const ix=i%RULES.grid,iy=Math.floor(i/RULES.grid);
      for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
        if(!dx&&!dy)continue;const x=ix+dx,y=iy+dy;
        if(x<0||y<0||x>=RULES.grid||y>=RULES.grid)continue;
        const j=y*RULES.grid+x;if(closed[j]===epoch||!cellWalkable(j))continue;
        if(dx&&dy&&(!cellWalkable(iy*RULES.grid+x)||!cellWalkable(y*RULES.grid+ix)))continue;
        const g=cellCost(i)+(dx&&dy?Math.SQRT2:1)*(1+Math.max(0,risk?.[j]??0));if(g<cellCost(j)){
          // Endpoint clearance alone cannot prove that an edge is traversable.
          // Only a cheaper candidate can change the route, so avoid repeating
          // the pure geometric check for candidates already ruled out by cost.
          if(precise&&!line(i===s?start:this.center(i),j===goal?end:this.center(j)))continue;
          setCost(j,g);prev[j]=i;push(j,g+h(j));
        }
      }
    }
    return [];
  }
  territories(seed=2026): Territory[] {
    let random=seed>>>0;const rand=()=>{random=(Math.imul(random,1664525)+1013904223)>>>0;return random/4294967296;};
    const layout=campaignLayout(this.mapVersion,this.seed),cols=layout.columns,rows=layout.rows,w=this.size/cols,h=this.size/rows;
    const vertices:Point[][]=Array.from({length:rows+1},(_,y)=>Array.from({length:cols+1},(_,x)=>({
      x:x*w+(x===0||x===cols?0:(rand()-.5)*w*.24),y:y*h+(y===0||y===rows?0:(rand()-.5)*h*.24)})));
    if(this.mapVersion>=2)for(let y=0;y<=rows;y++)for(let x=0;x<=cols;x++){
      if(y*(cols+1)+x>=(rows+1)*(cols+1)/2)continue;
      vertices[rows-y][cols-x]=y===rows-y&&x===cols-x?{x:this.size/2,y:this.size/2}:{x:this.size-vertices[y][x].x,y:this.size-vertices[y][x].y};
    }
    const names=['Westgrat','Staubpfad','Sonnenbruch','Basaltpass','Roter Kamm','Feindliche Zitadelle',
      'Dünenwacht','Steinbogen','Alte Trasse','Kiesebene','Eisengrund','Ascheposten',
      'Sandmeer','Prospektor-Tal','Zentralpass','Trockensee','Splittergrat','Ostpass',
      'Südwacht','Blaue Bastion','Nomadenpfad','Quarzsenke','Sichelgrat','Fernposten',
      'Klippenrand','Heimische Dünen','Südpass','Goldene Senke','Wandergrund','Letzte Wacht'];
    const campaignNames=['Westgrat','Staubpfad','Roter Kamm','Rote Zitadelle','Dünenwacht','Steinbogen','Zentralpass','Ascheposten','Sandmeer','Prospektor-Tal','Trockensee','Splittergrat','Blaue Bastion','Heimische Dünen','Südpass','Letzte Wacht'];
    return Array.from({length:cols*rows},(_,id)=>{
      const x=id%cols,y=Math.floor(id/cols),point=this.generated?{...this.generated.sites[id]}:this.nearest({x:(x+.5)*w,y:(y+.5)*h})!;
      const mirrored=this.mapVersion>=2?Math.min(id,cols*rows-1-id):id;
      // Modern campaign HQ sectors are always the middle economic tier.
      // Keep the top-tier neutral sectors at +35 and map symmetry intact.
      const homeBastion=layout.headquarters.some(hq=>hq===id);
      const nextToHome=layout.headquarters.some(hq=>Math.abs(hq%cols-x)+Math.abs(Math.floor(hq/cols)-y)===1);
      const value=this.mapVersion>=3&&homeBastion?1:mirrored%7===0?2:mirrored%3===0?1:0;
      // New campaign economy: the HQ's own bastion earns 50; its directly
      // adjacent, capturable neighbors earn 25. Earlier save generations stay unchanged.
      // Faction-independent geometry keeps both teams' starting economies equal.
      const income=this.mapVersion>=11?(homeBastion?50:nextToHome?25:layout.incomes[value]):layout.incomes[value];
      return {id,name:this.mapVersion===2?campaignNames[id]:this.mapVersion>=3?`Sektor ${id+1}`:names[id],polygon:[vertices[y][x],vertices[y][x+1],vertices[y+1][x+1],vertices[y+1][x]],
        point,neighbors:[x>0?id-1:-1,x<cols-1?id+1:-1,y>0?id-cols:-1,y<rows-1?id+cols:-1].filter(i=>i>=0),
        owner:layout.starts[0].some(i=>i===id)?0:layout.starts[1].some(i=>i===id)?1:-1,capturing:-1,progress:0,income,value};
    });
  }
}
