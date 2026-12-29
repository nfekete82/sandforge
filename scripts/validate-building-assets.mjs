import assert from 'node:assert/strict';
import * as THREE from 'three';
import {ensureSurfaceUV,ensureSurfaceNormals} from './webgl-field-finish.js';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {decodePNG} from './animation/offline-canvas.mjs';

const root=fileURLToPath(new URL('..',import.meta.url)),directory=path.join(root,'src/assets/reborn/buildings-3d');
const kinds=['headquarters','factory','barracks','airfield','generator','turret','bastion'];
const decoded=new Map();
function png(bytes){const hash=createHash('sha256').update(bytes).digest('hex');if(!decoded.has(hash))decoded.set(hash,decodePNG(bytes));return decoded.get(hash);}
function accessor(g,binary,id){
 const a=g.accessors[id],v=g.bufferViews[a.bufferView],sizes={5121:1,5123:2,5125:4,5126:4},components={SCALAR:1,VEC2:2,VEC3:3,VEC4:4,MAT4:16},size=sizes[a.componentType],items=components[a.type],stride=v.byteStride??size*items,start=(v.byteOffset??0)+(a.byteOffset??0),values=[];
 assert.ok(size&&items,'supported building accessor');assert.ok(start+(a.count-1)*stride+size*items<=binary.length,'accessor fits in GLB');
 const read=a.componentType===5126?'readFloatLE':a.componentType===5125?'readUInt32LE':a.componentType===5123?'readUInt16LE':'readUInt8';
 for(let i=0;i<a.count;i++)for(let c=0;c<items;c++){const value=binary[read](start+i*stride+c*size);assert.ok(Number.isFinite(value),'no NaN/Infinity in GLB');values.push(value);}return values;
}
function frameStats(image,f){
 assert.ok(f.x>=0&&f.y>=0&&f.x+f.w<=image.width&&f.y+f.h<=image.height,'frame fits PNG');
 let solid=0,white=0,dark=0;
 for(let y=f.y;y<f.y+f.h;y++)for(let x=f.x;x<f.x+f.w;x++){
  const i=(y*image.width+x)*4,p=image.pixels;if(p[i+3]<200)continue;solid++;if(p[i]>248&&p[i+1]>248&&p[i+2]>248)white++;if(p[i]+p[i+1]+p[i+2]<60)dark++;
 }
 return {solid,white,dark};
}
function auditSpriteFrames(prefix,meta){
  const body=png(fs.readFileSync(path.join(directory,meta.body.image))),stats=frameStats(body,{x:0,y:0,w:512,h:512});
  assert.ok(stats.solid>3000,'body is not empty');assert.ok(stats.white/stats.solid<.01,'no white/untextured building');assert.ok(stats.dark/stats.solid<.45,'building is not crushed to black');
  assert.deepEqual(meta.body.pivot,[256,382]);assert.equal(meta.bakedShadow,true);assert.ok(meta.body.solidBounds.y+meta.body.solidBounds.h<512,'no clipped foundation');
  const layers={};
  for(const key of ['activity','beacon','sweep','turret'])if(meta[key]){
   const layer=meta[key],image=png(fs.readFileSync(path.join(directory,layer.image)));
   assert.deepEqual(layer.pivot,[256-layer.originalBounds.x,382-layer.originalBounds.y]);
   for(const frame of layer.frames)assert.ok(frameStats(image,frame).solid>0,'nonempty '+prefix+' '+key+' frame');
   if(key!=='beacon')assert.equal(layer.frames.length,64);
   if(key==='turret'){assert.equal(layer.muzzles.length,64);assert.ok(layer.muzzles.flat(2).every(Number.isFinite));}
   layers[key]=layer.frames.length;
  }
  return {stats,layers};
}

// Retain the original offline exporter contract for the pre-2026-11
// three-atlas family. The playable revisions use different layouts.
export function auditLegacyBuildingAssets(){
 const report=[];
 for(const kind of kinds)for(const team of kind==='bastion'?[0,1,-1]:[0,1]){
  const prefix=kind+'-'+team,meta=JSON.parse(fs.readFileSync(path.join(directory,prefix+'.json'))),bytes=fs.readFileSync(path.join(directory,prefix+'.glb'));
  assert.equal(bytes.subarray(0,4).toString(),'glTF');assert.equal(bytes.readUInt32LE(4),2);assert.equal(bytes.readUInt32LE(8),bytes.length);
  const jsonLength=bytes.readUInt32LE(12),g=JSON.parse(bytes.subarray(20,20+jsonLength)),binary=bytes.subarray(28+jsonLength);
  assert.equal(g.buffers.length,1);assert.ok(!g.buffers[0].uri,'buffer embedded');assert.ok(binary.length>=g.buffers[0].byteLength);
  assert.equal(meta.design.surfaceRevision,4);assert.ok(meta.design.serviceDetails>0);assert.ok(meta.design.parts<=meta.design.sourceGeometry.parts+6,'new hardware is batched, not one draw call per bolt');
  assert.equal(g.images.length,3,'one shared albedo / normal / ORM atlas');
  const images=g.images.map(image=>{
   assert.ok(!image.uri,'no external image URI');assert.equal(image.mimeType,'image/png');const v=g.bufferViews[image.bufferView];assert.ok(v.byteOffset+v.byteLength<=binary.length);
   const p=png(binary.subarray(v.byteOffset,v.byteOffset+v.byteLength));assert.deepEqual([p.width,p.height],[2048,2048]);return p;
  });
  let painted=0;const mapUsage=new Set();
  for(const m of g.materials){
   const role=m.extras.atlasSurface;assert.ok(role,'every material has an explicit physical surface');if(role==='light')continue;
   const p=m.pbrMetallicRoughness;assert.ok(p.baseColorTexture&&p.metallicRoughnessTexture&&m.normalTexture&&m.occlusionTexture,'complete PBR surface');
   assert.equal(p.metallicRoughnessTexture.index,m.occlusionTexture.index,'shared packed ORM');
   for(const t of [p.baseColorTexture,p.metallicRoughnessTexture,m.normalTexture])mapUsage.add(g.textures[t.index].source);
   painted++;
  }
  assert.equal(mapUsage.size,3);assert.ok(painted>=5);
  let triangles=0;
  for(const node of g.nodes.filter(n=>n.mesh!==undefined))for(const primitive of g.meshes[node.mesh].primitives){
   const p=accessor(g,binary,primitive.attributes.POSITION),normal=accessor(g,binary,primitive.attributes.NORMAL),material=g.materials[primitive.material];
   assert.equal(p.length,normal.length);
   for(let i=0;i<normal.length;i+=3)assert.ok(Math.abs(Math.hypot(normal[i],normal[i+1],normal[i+2])-1)<.015,'unit surface normal');
   if(material.extras.atlasSurface!=='light'){
    assert.ok(primitive.attributes.TEXCOORD_0!==undefined,'every non-emissive surface has UVs');
    const uv=accessor(g,binary,primitive.attributes.TEXCOORD_0);assert.ok(uv.every(v=>v>=0&&v<=1),'UVs stay inside atlas');
    const min=[Infinity,Infinity],max=[-Infinity,-Infinity];for(let i=0;i<uv.length;i++){const axis=i%2;min[axis]=Math.min(min[axis],uv[i]);max[axis]=Math.max(max[axis],uv[i]);}
    assert.ok(max[0]-min[0]>1e-6&&max[1]-min[1]>1e-6,'texture coordinates do not collapse to a line or a single blank pixel');
   }
   if(primitive.indices!==undefined){const indices=accessor(g,binary,primitive.indices);assert.ok(indices.every(i=>i<p.length/3),'indices address real vertices');triangles+=indices.length/3;}else triangles+=p.length/9;
  }
  assert.equal(Math.round(triangles),meta.design.triangles);
  for(const clip of g.animations){
   const expected=meta.clips.find(c=>c.name===clip.name);assert.ok(expected,'GLB and sprites have the same clips');
   for(const channel of clip.channels){assert.ok(g.nodes[channel.target.node],'animated pivot exists');const sampler=clip.samplers[channel.sampler],times=accessor(g,binary,sampler.input);assert.ok(times.every((t,i)=>i===0||t>times[i-1]));assert.ok(Math.abs(times.at(-1)-expected.duration)<1e-4);accessor(g,binary,sampler.output);}
  }
  const {stats,layers}=auditSpriteFrames(prefix,meta);
  // Examine real embedded texture pixels, not merely JSON texture references.
  const albedo=images[g.textures[g.materials.find(m=>m.pbrMetallicRoughness?.baseColorTexture).pbrMetallicRoughness.baseColorTexture.index].source],colors=new Set();
  for(let i=0;i<albedo.pixels.length;i+=4*137){assert.equal(albedo.pixels[i+3],255);colors.add(albedo.pixels[i]+','+albedo.pixels[i+1]+','+albedo.pixels[i+2]);}
  assert.ok(colors.size>500,'textured paint has real color variation');
  const reference=g.materials.find(m=>m.normalTexture),norm=images[g.textures[reference.normalTexture.index].source],packed=images[g.textures[reference.pbrMetallicRoughness.metallicRoughnessTexture.index].source];
  const lo=[255,255,255],hi=[0,0,0];let normalDetail=0;
  for(let i=0;i<norm.pixels.length;i+=4*137){
   const n=[0,1,2].map(k=>norm.pixels[i+k]/127.5-1);assert.ok(Math.abs(Math.hypot(...n)-1)<.025,'normal texture encodes unit tangent vectors');
   if(Math.abs(n[0])>.04||Math.abs(n[1])>.04)normalDetail++;
   for(let k=0;k<3;k++){lo[k]=Math.min(lo[k],packed.pixels[i+k]);hi[k]=Math.max(hi[k],packed.pixels[i+k]);}
  }
  assert.ok(normalDetail>100,'normal map carries actual surface detail');
  assert.ok(lo[0]<235&&hi[0]>250,'AO includes recesses and open surfaces');
  assert.ok(lo[1]<90&&hi[1]>220,'roughness separates glass, steel and dusty paint');
  assert.ok(lo[2]===0&&hi[2]>200,'metalness separates rubber/glass from exposed steel');
  report.push({kind,team,bytes:bytes.length,parts:meta.design.parts,triangles:meta.design.triangles,embeddedMaps:3,textureSize:2048,opaqueBodyPixels:stats.solid,whiteBodyPixels:stats.white,layers,baker:meta.baker});
 }
 return report;
}
// Reviewed geometry signatures of the two-team originals and deterministic
// generator revisions. Hash positions and indices independently of PNG
// encoding. A different mesh, order or topology requires a reviewed update.
const geometryContract={
 headquarters:[43,12726,'44ff1bb61225dd4ea7eaf34c88f17e95196dccd0e9d613c3f0b7dfd5b591656a'],
 barracks:[213,10862,'0d63b233208d0612540e5cc37aca598c372e89f16ae042e88f2997ba2a61acdf'],
 airfield:[30,3732,'a15619bf8677ee5ff17ebdd78e1576308db3db2ba4f7f1cdb1b8c1a2a35be09a'],
 bastion:[21,2622,'2f609e835a6b96537a532a9245dc176c091b942c722725fd38fee95518529298'],
 factory:[17,1700,'455d74ac2152035b7e77df2263006b23c5cb4b187358bc1e91a8695fb02f46fb'],
 generator:[14,1724,'dad7f621d08c25dc6a034894c4ee37aecf8c3b276dabe1b4083d8476efbd65c2'],
 turret:[175,72334,'e1dd01ca0d7c4de0f0af079a94c01b34d8d716a8e173452bcfd7abf52794ff33']
};
export function auditGeometry(kind,g,binary){
 const [parts,total,signature]=geometryContract[kind];
 assert.equal(g.meshes.length,parts,kind);
 const hash=createHash('sha256');
 let triangles=0;
 for(const mesh of g.meshes)for(const primitive of mesh.primitives){
  const attributes=primitive.attributes;
  for(const id of [attributes.POSITION,primitive.indices]){
   if(id==null)continue;
   const a=g.accessors[id],v=g.bufferViews[a.bufferView];
   const start=(v.byteOffset??0)+(a.byteOffset??0);
   const length=a.count*(a.type==='VEC3'?12:a.componentType===5123?2:4);
   assert.ok(start+length<=binary.length);
   hash.update(binary.subarray(start,start+length));
  }
  triangles+=g.accessors[primitive.indices??attributes.POSITION].count/3;
 }
 assert.equal(triangles,total,kind);
 assert.equal(hash.digest('hex'),signature,kind+' topology and vertex positions');
 return triangles;
}

export function auditBuildingAssets(){
 const report=[];
 for(const kind of kinds)for(const team of kind==='bastion'?[0,1,-1]:[0,1]){
  const prefix=kind+'-'+team;
  const meta=JSON.parse(fs.readFileSync(path.join(directory,prefix+'.json')));
  const bytes=fs.readFileSync(path.join(directory,prefix+'.glb'));
  assert.equal(bytes.toString('ascii',0,4),'glTF');
  assert.equal(bytes.readUInt32LE(4),2);
  assert.equal(bytes.readUInt32LE(8),bytes.length);
  const length=bytes.readUInt32LE(12);
  const g=JSON.parse(bytes.subarray(20,20+length)),binary=bytes.subarray(28+length);
  assert.equal(g.buffers.length,1);
  assert.ok(!g.buffers[0].uri&&binary.length>=g.buffers[0].byteLength);
  const triangles=auditGeometry(kind,g,binary);
  const images=g.images.map(image=>{
   assert.ok(!image.uri);
   const view=g.bufferViews[image.bufferView],offset=view.byteOffset??0;
   assert.ok(offset+view.byteLength<=binary.length);
   const data=binary.subarray(offset,offset+view.byteLength);
   assert.equal(image.mimeType,'image/png',prefix);
   assert.equal(data.toString('ascii',1,4),'PNG');
   assert.ok(data.readUInt32BE(16)>0&&data.readUInt32BE(20)>0);
   return data;
  });
  const imageFor=tex=>images[g.textures[tex.index].source];
  const required={headquarters:16+team,barracks:8,factory:17,turret:13,airfield:0,generator:0,bastion:0};
  let mapped=0;
  for(const m of g.materials){
   const p=m.pbrMetallicRoughness;
   if(p?.baseColorTexture)assert.ok(imageFor(p.baseColorTexture));
   if(m.normalTexture&&p?.metallicRoughnessTexture){
    assert.ok(imageFor(m.normalTexture)&&imageFor(p.metallicRoughnessTexture));
    mapped++;
   }
  }
  assert.equal(mapped,required[kind],prefix+' baked normal and roughness pairs');
  for(const mesh of g.meshes)for(const primitive of mesh.primitives){
   const a=primitive.attributes;
   const positions=accessor(g,binary,a.POSITION);
   const uv=accessor(g,binary,a.TEXCOORD_0);
   assert.equal(uv.length/2,positions.length/3);
   const geometry=new THREE.BufferGeometry();
   geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
   geometry.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
   ensureSurfaceUV(geometry);
   const coords=geometry.attributes.uv;
   for(const axis of ['getX','getY']){
    let varies=false;
    for(let i=1;i<coords.count;i++)if(coords[axis](i)!==coords[axis](0)){varies=true;break;}
    assert.ok(varies,prefix+' UV variation '+mesh.name);
   }
   if(primitive.indices!==undefined)geometry.setIndex(accessor(g,binary,primitive.indices));
   if(a.NORMAL!==undefined)geometry.setAttribute('normal',new THREE.Float32BufferAttribute(accessor(g,binary,a.NORMAL),3));
   else assert.equal(kind,'headquarters','runtime computes missing HQ normals');
   ensureSurfaceNormals(geometry);
   {
    const normals=geometry.attributes.normal.array;
    assert.equal(normals.length,positions.length);
    for(let i=0;i<normals.length;i+=3)
     assert.ok(Math.abs(Math.hypot(normals[i],normals[i+1],normals[i+2])-1)<.015,prefix+' normal '+mesh.name+' '+i);
   }
   if(primitive.indices!==undefined)
    assert.ok(accessor(g,binary,primitive.indices).every(i=>i<positions.length/3));
  }
  for(const clip of g.animations??[])for(const channel of clip.channels){
   assert.ok(g.nodes[channel.target.node]);
   const sampler=clip.samplers[channel.sampler];
   const t=accessor(g,binary,sampler.input);
   assert.ok(t.length>1&&t.every((v,i)=>!i||v>t[i-1]));
   assert.ok(accessor(g,binary,sampler.output).length>=t.length);
  }
  const {stats,layers}=auditSpriteFrames(prefix,meta);
  report.push({kind,team,bytes:bytes.length,parts:g.meshes.length,triangles,
   embeddedMaps:images.length,opaqueBodyPixels:stats.solid,layers});
 }
 return report;
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
 const models=auditBuildingAssets(),report={models,modelsValidated:models.length,result:'passed'};
 if(process.argv.includes('--report'))fs.writeFileSync(path.join(root,'docs/buildings-3d/pbr-validation.json'),JSON.stringify(report,null,2)+'\n');
 console.log('Validated',models.length,'GLBs: embedded PBR, UVs, geometry, clips, all teams and every sprite frame.');
}
