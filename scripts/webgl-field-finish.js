import * as THREE from 'three';
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js';

const baked=new Map();
function shareBakes(material){
 for(const slot of ['map','normalMap','metalnessMap','roughnessMap']){
  const tile=material[slot];
  if(!tile||!/^(steel|canvas|polymer|stone)-(normal|albedo|orm)$/.test(tile.name))continue;
  if(!baked.has(tile.name))baked.set(tile.name,tile);
  material[slot]=baked.get(tile.name);
 }
}
// Batch once on the cached template. Keep each animated parent, weapon
// socket, transparent surface and the tank turret's paint target separate.
export function batchRigidParts(gltf,scenery=false){
 const parents=[];
 const animated=new Set(gltf.animations.flatMap(clip=>clip.tracks.map(track=>
  THREE.PropertyBinding.parseTrackName(track.name).nodeName)));
 gltf.scene.traverse(parent=>{
  if(parent.isMesh)for(const m of Array.isArray(parent.material)?parent.material:[parent.material])shareBakes(m);
  if(parent.children.length>1&&(scenery||
   /^(Hull|RoverWheel_[LR]_(Front|Rear)|Atlas_Humvee_ReconCarrier|Atlas_Rifle|TurretHead|Atlas_turret)$/.test(parent.name)))
   parents.push(parent);
 });
 for(const parent of parents){
  const sets=new Map();
  for(const mesh of parent.children){
   if(!mesh.isMesh||!mesh.visible||mesh.isSkinnedMesh||mesh.children.length||
      mesh.morphTargetInfluences||animated.has(mesh.name)||mesh.material.transparent||
      Array.isArray(mesh.material)||/muzzle|socket|flag|beacon|pivot/i.test(mesh.name))continue;
   mesh.updateMatrix();
   if(mesh.matrix.determinant()<=0)continue;
   const g=mesh.geometry,key=[mesh.material.uuid,!!g.index,...Object.keys(g.attributes).sort()].join('|');
   if(!sets.has(key))sets.set(key,[]);
   sets.get(key).push(mesh);
  }
  for(const meshes of sets.values()){
   if(meshes.length<2)continue;
   const merged=mergeGeometries(meshes.map(m=>m.geometry.clone().applyMatrix4(m.matrix)));
   if(!merged)continue;
   // Bounds used by the shadow budget must include every part.
   merged.computeBoundingBox();merged.computeBoundingSphere();
   const batch=new THREE.Mesh(merged,meshes[0].material);
   batch.name=meshes[0].name+'_batch';
   parent.remove(...meshes);parent.add(batch);
  }
 }
 return gltf;
}

// Small runtime kit uses neutral multipliers so authored team colours,
// cloth prints and the existing metal/roughness factors stay in control.
const sets=new Map();
function kitMaps(fabric){
 if(sets.has(fabric))return sets.get(fabric);
 const n=64,planes=Array.from({length:3},()=>new Uint8Array(n*n*4));
 const h=(x,y)=>{
  const k=(x&63)+64*(y&63);
  const grain=((Math.imul(k^(k<<7),1597334677)>>>24)/255-.5);
  return grain*.44+(fabric?(((x^y)&2) ? .36 : -.36):.095*Math.sin(y*Math.PI/2));
 };
 for(let y=0;y<n;y++)for(let x=0;x<n;x++){
  const i=4*(y*n+x),v=h(x,y),c=247+v*12;
  planes[0].set([c,c,c-1,255],i);
  planes[1].set([128+16*(h(x-1,y)-h(x+1,y)),128+16*(h(x,y-1)-h(x,y+1)),254,255],i);
  planes[2].set([255,244+v*18,255,255],i);
 }
 const maps=planes.map((bytes,i)=>{
  const t=new THREE.DataTexture(bytes,n,n);
  t.name='Field '+(fabric?'weave ':'finish ')+['albedo','normal','roughness'][i];
  t.colorSpace=i?THREE.NoColorSpace:THREE.SRGBColorSpace;
  t.generateMipmaps=true;t.wrapS=t.wrapT=THREE.RepeatWrapping;
  t.magFilter=THREE.LinearFilter;t.minFilter=THREE.LinearMipmapLinearFilter;
  t.needsUpdate=true;return t;
 });
 sets.set(fabric,maps);return maps;
}
// Some authored radar and sandbag details use a single UV coordinate.
// Repair their existing attribute once on the cached geometry, preserving
// every vertex, index, animation pivot and already usable UV layout.
const checkedUVs=new WeakSet();
export function ensureSurfaceUV(geometry){
 const uv=geometry.attributes.uv;
 if(!uv||checkedUVs.has(geometry))return;
 checkedUVs.add(geometry);
 let u=false,v=false;
 for(let i=1;i<uv.count&&!(u&&v);i++){
  u||=uv.getX(i)!==uv.getX(0);
  v||=uv.getY(i)!==uv.getY(0);
 }
 if(u&&v)return;
 const pos=geometry.attributes.position;
 if(!geometry.boundingBox)geometry.computeBoundingBox();
 const bounds=geometry.boundingBox;
 const span=bounds.getSize(new THREE.Vector3());
 const axes=['x','y','z'].sort((a,b)=>span[b]-span[a]);
 const [x,y]=axes;
 if(!span[y])return;
 const point=new THREE.Vector3();
 for(let i=0;i<pos.count;i++){
  point.fromBufferAttribute(pos,i);
  uv.setXY(i,(point[x]-bounds.min[x])/span[x],(point[y]-bounds.min[y])/span[y]);
 }
 uv.needsUpdate=true;
}

const checkedNormals=new WeakSet();
export function ensureSurfaceNormals(geometry){
 if(checkedNormals.has(geometry))return;
 checkedNormals.add(geometry);
 if(!geometry.attributes.normal)geometry.computeVertexNormals();
 const normals=geometry.attributes.normal;
 let normalize=false;
 for(let i=0;i<normals.count;i++){
  const length=Math.hypot(normals.getX(i),normals.getY(i),normals.getZ(i));
  if(!Number.isFinite(length)||length<1e-6){
   geometry.computeVertexNormals();
   // Degenerate triangles and unused vertices have no face normal.
   for(let j=0;j<normals.count;j++){
    const length=Math.hypot(normals.getX(j),normals.getY(j),normals.getZ(j));
    if(!Number.isFinite(length)||length<1e-6)normals.setXYZ(j,0,1,0);
   }
   normals.needsUpdate=true;
   return;
  }
  if(Math.abs(length-1)>.015)normalize=true;
 }
 if(normalize){
  geometry.normalizeNormals();
  normals.needsUpdate=true;
 }
}

export function finishKit(root,desert=false){
 root.traverse(mesh=>{
  if(!mesh.isMesh||!mesh.geometry.attributes.uv)return;
  ensureSurfaceUV(mesh.geometry);
  ensureSurfaceNormals(mesh.geometry);
  for(const mat of Array.isArray(mesh.material)?mesh.material:[mesh.material]){
   if(!mat?.isMeshStandardMaterial)continue;
   if(desert&&!mat.envMap&&(mat.metalness>.38||mat.roughness<.32)){
    mat.envMap=desertReflection();mat.envMapIntensity=.32;
    mat.needsUpdate=true;
   }
   if(mat.map&&mat.normalMap&&mat.roughnessMap)continue;
   const [albedo,normal,rough]=kitMaps(/sleeve|armband|webbing|fabric|jacket|trouser|vest|pouch|nylon|uniform|helmet|carrier|flag/i.test(mat.name+' '+mesh.name));
   mat.map??=albedo;mat.normalMap??=normal;mat.roughnessMap??=rough;
   mat.needsUpdate=true;
  }
 });
}

// The black map exterior is not a light source. A small sky/ground gradient
// supplies broad reflections on steel and glass without a live cubemap pass.
let reflection;
function desertReflection(){
 if(reflection)return reflection;
 const width=128,height=64,pixels=new Uint8Array(width*height*4);
 const sand=new THREE.Color('#a47d59'),horizon=new THREE.Color('#ffe3b7');
 const sky=new THREE.Color('#8baec6'),color=new THREE.Color();
 for(let y=0;y<height;y++){
  const elevation=Math.sin(Math.PI*((y+.5)/height-.5));
  color.copy(horizon).lerp(elevation<0?sand:sky,Math.sqrt(Math.abs(elevation)));
  for(let x=0;x<width;x++){
   const k=(y*width+x)*4;
   pixels[k]=color.r*255;pixels[k+1]=color.g*255;pixels[k+2]=color.b*255;pixels[k+3]=255;
  }
 }
 reflection=new THREE.DataTexture(pixels,width,height);
 reflection.mapping=THREE.EquirectangularReflectionMapping;
 reflection.colorSpace=THREE.LinearSRGBColorSpace;
 reflection.needsUpdate=true;
 return reflection;
}
