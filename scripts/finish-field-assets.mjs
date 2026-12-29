// Only operate on the build copy. Keep the rig, animations, material factors,
// authored images and accessors intact. All tiles are local Blender bakes.
import {readFileSync,writeFileSync,readdirSync} from 'node:fs';
import {BufferGeometry,BufferAttribute} from 'three';

function surface(name){
 if(/cloth|canvas|fabric|strap|bag|stitch|flag|webbing/i.test(name))return 'canvas';
 if(/concrete|plaster|stone|wall|sand$|brick/i.test(name))return 'stone';
 if(/rubber|seal|tire|tyre|glass|lamp|optic|light|lens|visor/i.test(name))return 'polymer';
 return 'steel';
}
const tiles=new Map();
function indexRigidTriangles(doc,streams,append){
 const references=new Map();
 for(const mesh of doc.meshes)for(const p of mesh.primitives)
  for(const a of Object.values(p.attributes))references.set(a,(references.get(a)??0)+1);
 const views=new Set(),shared=new Set();
 for(const a of doc.accessors){
  if(views.has(a.bufferView))shared.add(a.bufferView);
  views.add(a.bufferView);
 }
 for(const mesh of doc.meshes)for(const p of mesh.primitives){
  if(p.indices!=null||p.targets||(p.mode??4)!==4)continue;
  const ids=Object.values(p.attributes),attributes=ids.map(i=>doc.accessors[i]);
  const count=attributes[0].count;
  if(count>65535||ids.some(i=>references.get(i)>1)||attributes.some(a=>
    a.count!==count||a.byteOffset||a.sparse||shared.has(a.bufferView)||a.componentType!==5126||
    !['VEC2','VEC3'].includes(a.type)||streams[a.bufferView].length!==count*(a.type==='VEC2'?8:12)))continue;
  const parts=attributes.map(a=>streams[a.bufferView]),strides=parts.map(b=>b.length/count);
  const unique=new Map(),index=new Uint16Array(count),keep=[];
  for(let i=0;i<count;i++){
   let key='';
   for(let j=0;j<parts.length;j++)key+=parts[j].toString('latin1',i*strides[j],(i+1)*strides[j]);
   if(!unique.has(key)){unique.set(key,keep.length);keep.push(i);}
   index[i]=unique.get(key);
  }
  if(keep.length>count*.85)continue;
  attributes.forEach((a,j)=>{
   const stride=strides[j],out=Buffer.alloc(keep.length*stride);
   keep.forEach((k,i)=>parts[j].copy(out,i*stride,k*stride,(k+1)*stride));
   streams[a.bufferView]=out;a.count=keep.length;
  });
  const bufferView=append(Buffer.from(index.buffer));
  doc.bufferViews[bufferView].target=34963;
  p.indices=doc.accessors.push({bufferView,componentType:5123,count,type:'SCALAR'})-1;
 }
}
function finish(file){
 const bytes=readFileSync(file),end=20+bytes.readUInt32LE(12);
 const doc=JSON.parse(bytes.subarray(20,end)),binary=bytes.subarray(end+8);
 const textures=new Map();
 const streams=doc.bufferViews.map(v=>binary.subarray(v.byteOffset??0,(v.byteOffset??0)+v.byteLength));
 const originalCount=streams.length;
 function append(data){
  streams.push(data);
  return doc.bufferViews.push({buffer:0,byteLength:data.length})-1;
 }
 function texture(name){
  if(!textures.has(name)){
   if(!tiles.has(name))tiles.set(name,readFileSync(new URL('./field-surfaces/'+name+'.png',import.meta.url)));
   const bufferView=append(tiles.get(name));
   const source=(doc.images??=[]).push({name,mimeType:'image/png',bufferView})-1;
   textures.set(name,(doc.textures??=[]).push({source})-1);
  }
  return {index:textures.get(name)};
 }
 for(const m of doc.materials){
  const p=m.pbrMetallicRoughness??={},role=surface(m.name);
  p.baseColorTexture??=texture(role+'-albedo');
  m.normalTexture??=texture(role+'-normal');
  p.metallicRoughnessTexture??=texture(role+'-orm');
 }
 // Legacy exports with no normals use flatShading in GLTFLoader. Derive
 // area-weighted normals from the existing splits and UV seams.
 function read(index,size){
  const a=doc.accessors[index],v=doc.bufferViews[a.bufferView];
  const Type=({5126:Float32Array,5123:Uint16Array,5125:Uint32Array,5121:Uint8Array})[a.componentType];
  if(a.sparse||!Type||(v.byteStride&&v.byteStride!==size*Type.BYTES_PER_ELEMENT))
   throw Error('Unsupported attribute layout in '+file);
  return new Type(binary.buffer,binary.byteOffset+(v.byteOffset??0)+(a.byteOffset??0),a.count*size);
 }
 function attribute(array,size){
  const bufferView=append(Buffer.from(array.buffer,array.byteOffset,array.byteLength));
  return doc.accessors.push({bufferView,componentType:5126,count:array.length/size,type:'VEC'+size})-1;
 }
 for(const mesh of doc.meshes)for(const p of mesh.primitives){
  const a=p.attributes;
  if(a.NORMAL!=null&&a.TEXCOORD_0!=null)continue;
  const pos=read(a.POSITION,3);
  if(a.NORMAL==null){
   const geo=new BufferGeometry();
   geo.setAttribute('position',new BufferAttribute(pos,3));
   if(p.indices!=null)geo.setIndex(new BufferAttribute(read(p.indices,1),1));
   geo.computeVertexNormals();
   a.NORMAL=attribute(geo.attributes.normal.array,3);
  }
  if(a.TEXCOORD_0==null){
   // The Humvee's waving identification pennant lies in the local XY plane.
   if(!file.includes('/rover-'))throw Error('Missing UV layout in '+file);
   const {min,max,count}=doc.accessors[a.POSITION],uv=new Float32Array(count*2);
   for(let i=0;i<count;i++)for(let axis=0;axis<2;axis++)
    uv[i*2+axis]=(pos[i*3+axis]-min[axis])/(max[axis]-min[axis]);
   a.TEXCOORD_0=attribute(uv,2);
  }
 }
 // Collapse only byte-identical vertex tuples. Different UV islands,
 // split normals and hard edges remain distinct even at the same position.
 if(file.includes('/rover-')||file.includes('/prototype/'))indexRigidTriangles(doc,streams,append);
 if(streams.length===originalCount)return;
 const chunks=[];
 let length=0;
 streams.forEach((s,i)=>{
  const v=doc.bufferViews[i],pad=(-s.length)&3;
  v.byteOffset=length;v.byteLength=s.length;
  chunks.push(s,Buffer.alloc(pad));length+=s.length+pad;
 });
 doc.buffers[0].byteLength=length;
 const json=Buffer.from(JSON.stringify(doc)),pad=Buffer.alloc((-json.length)&3,32);
 const header=Buffer.from(bytes.subarray(0,20)),binHeader=Buffer.from(bytes.subarray(end,end+8));
 header.writeUInt32LE(28+json.length+pad.length+length,8);
 header.writeUInt32LE(json.length+pad.length,12);
 binHeader.writeUInt32LE(length,0);
 writeFileSync(file,Buffer.concat([header,json,pad,binHeader,...chunks]));
}
for(const folder of ['animation','prototype','buildings-3d','props-3d','oasis-village']){
 const root='dist/src/assets/reborn/'+folder;
 // The two independently authored facilities must ship byte-for-byte.
 // Their remaining hardware uses shared runtime maps in finishKit.
 for(const name of readdirSync(root)){
  if(!name.endsWith('.glb')||/^(headquarters|barracks)-/.test(name))continue;
  finish(root+'/'+name);
 }
}
