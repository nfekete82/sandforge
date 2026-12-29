import * as THREE from 'three';

// A conservative vertex cluster for high-density rigid vehicle parts.
// A cluster fits inside a fraction of a projected pixel at the RTS zoom.
// Hard edges, UV seams, animated rigs and original geometry are retained.
const variants=new WeakMap();
export function vehicleLOD(source,scale,tread=false){
 if(variants.has(source))return variants.get(source);
 const {position,normal,uv}=source.attributes;
 if(!position||!normal||!uv||source.groups.length||
    Object.keys(source.attributes).length!==3||!scale||(source.index?.count??position.count)<2400)return source;
 // The dense black tread consists of hundreds of tiny separate lugs.
 // Adjacent UV islands on this rubber have the same finish. Retain the
 // fine seam boundaries on body panels, markings and exposed metal.
 const cell=(tread?.8:.58)/scale;
 const direction=tread?1:3;
 const texels=tread?0:12;
 const clusters=new Map(),vertices=[],remap=new Uint32Array(position.count);
 for(let i=0;i<position.count;i++){
  const x=position.getX(i),y=position.getY(i),z=position.getZ(i);
  const nx=normal.getX(i),ny=normal.getY(i),nz=normal.getZ(i);
  const u=uv.getX(i),v=uv.getY(i);
  const key=[Math.floor(x/cell),Math.floor(y/cell),Math.floor(z/cell),
   Math.round(nx*direction),Math.round(ny*direction),Math.round(nz*direction),
   Math.floor(u*texels),Math.floor(v*texels)].join('/');
  let slot=clusters.get(key);
  if(slot===undefined){
   slot=vertices.length;
   clusters.set(key,slot);
   vertices.push([x,y,z,nx,ny,nz,u,v,1]);
  }else{
   const a=vertices[slot];
   a[0]+=x;a[1]+=y;a[2]+=z;
   a[3]+=nx;a[4]+=ny;a[5]+=nz;
   a[6]+=u;a[7]+=v;a[8]++;
  }
  remap[i]=slot;
 }
 const faces=[];
 const indices=source.index?.array;
 const count=indices?.length??position.count;
 for(let i=0;i<count;i+=3){
  const a=remap[indices?indices[i]:i],b=remap[indices?indices[i+1]:i+1],c=remap[indices?indices[i+2]:i+2];
  if(a!==b&&b!==c&&c!==a)faces.push(a,b,c);
 }
 if(faces.length>=count*.9||faces.length<count*.12){
  variants.set(source,source);
  return source;
 }
 const positions=[],normals=[],coords=[];
 for(const a of vertices){
  const n=a[8],length=Math.hypot(a[3],a[4],a[5]);
  positions.push(a[0]/n,a[1]/n,a[2]/n);
  normals.push(a[3]/length,a[4]/length,a[5]/length);
  coords.push(a[6]/n,a[7]/n);
 }
 const mesh=new THREE.BufferGeometry();
 mesh.setIndex(faces);
 mesh.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
 mesh.setAttribute('normal',new THREE.Float32BufferAttribute(normals,3));
 mesh.setAttribute('uv',new THREE.Float32BufferAttribute(coords,2));
 mesh.computeBoundingSphere();
 variants.set(source,mesh);
 return mesh;
}
export function prepareVehicleLOD(model){
 model.updateWorldMatrix(true,true);
 model.traverse(o=>{
  if(!o.isMesh||o.isSkinnedMesh||o.material.transparent||o.morphTargetInfluences)return;
  const g=o.geometry;
  if((g.index?.count??g.attributes.position.count)>=2400)vehicleLOD(g,o.matrixWorld.getMaxScaleOnAxis(),o.name.startsWith('StaggeredTreadLug_'));
 });
}
export function cachedVehicleLOD(geometry){
 return variants.get(geometry)??geometry;
}
