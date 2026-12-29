import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import * as THREE from 'three';
import {batchRigidParts,finishKit} from '../scripts/webgl-field-finish.js';
import {fieldAcoustics} from '../dist/src/reborn/audio.js';

function glb(path){
 const b=readFileSync(path);
 assert.equal(b.readUInt32LE(8),b.length);
 const end=20+b.readUInt32LE(12);
 return {doc:JSON.parse(b.subarray(20,end)),bin:b.subarray(end+8)};
}
test('shipped combat, facility and scenery surfaces have UV and embedded PBR maps',()=>{
 for(const category of ['prototype','animation','buildings-3d','props-3d','oasis-village','desert-ecoregions']){
  const root='dist/src/assets/reborn/'+category;
  for(const name of readdirSync(root).filter(n=>n.endsWith('.glb'))){
   const {doc,bin}=glb(root+'/'+name);
   assert.equal(doc.buffers[0].byteLength,bin.length,name);
   for(const mesh of doc.meshes)for(const p of mesh.primitives){
    const attrs=p.attributes,mat=doc.materials[p.material],pbr=mat.pbrMetallicRoughness;
    assert.equal(doc.accessors[attrs.TEXCOORD_0]?.count,doc.accessors[attrs.POSITION].count,name);
    // These two original GLBs are byte-locked. Verify the supplemental
    // maps on the rendered facility meshes in the browser integration spec.
    if(/^(headquarters|barracks)-/.test(name))continue;
    assert.equal(doc.accessors[attrs.NORMAL]?.count,doc.accessors[attrs.POSITION].count,name);
    for(const tex of [pbr.baseColorTexture,mat.normalTexture,pbr.metallicRoughnessTexture]){
     assert.ok(tex,name+' / '+mat.name);
     const t=doc.textures[tex.index],image=doc.images[t.source??t.extensions?.EXT_texture_webp?.source];
     const v=doc.bufferViews[image.bufferView];
     assert.ok(v.byteLength>48&&(v.byteOffset??0)+v.byteLength<=bin.length,name);
    }
   }
  }
 }
});

test('indexed streams reproduce every original infantry and rover triangle, including UV seams',()=>{
 for(const kind of ['animation/rover','prototype/infantry','prototype/medic','prototype/engineer','prototype/heavy']){
  for(const owner of [0,1]){
   const file='src/assets/reborn/'+kind+'-'+owner+'.glb',src=glb(file),out=glb('dist/'+file);
   assert.deepEqual(out.doc.nodes,src.doc.nodes);
   assert.deepEqual(out.doc.animations,src.doc.animations);
   assert.ok(out.bin.length<src.bin.length);
   for(const [i,mesh] of src.doc.meshes.entries())for(const [j,p] of mesh.primitives.entries()){
    const updated=out.doc.meshes[i].primitives[j];
    if(p.indices!=null||updated.indices==null)continue;
    const index=out.doc.accessors[updated.indices],offset=out.doc.bufferViews[index.bufferView].byteOffset;
    for(const [attr,id] of Object.entries(p.attributes)){
     const a=src.doc.accessors[id],stride=a.type==='VEC2'?8:12;
     const before=src.doc.bufferViews[a.bufferView].byteOffset??0;
     const after=out.doc.bufferViews[a.bufferView].byteOffset;
     assert.equal(index.count,a.count);
     for(let v=0;v<index.count;v++){
      const n=out.bin.readUInt16LE(offset+2*v);
      for(let k=0;k<stride;k+=4)
       assert.equal(out.bin.readUInt32LE(after+n*stride+k),src.bin.readUInt32LE(before+v*stride+k));
     }
    }
   }
  }
 }
});

test('rigid batches share maps and preserve animated parts, normals and muzzle sockets',()=>{
 const scene=new THREE.Group(),hull=new THREE.Group();scene.add(hull);hull.name='Hull';
 const mat=new THREE.MeshStandardMaterial(),g=new THREE.BoxGeometry();
 for(const [i,name] of ['deck','panel','slide','muzzle'].entries()){
  const m=new THREE.Mesh(g,mat);m.name=name;m.position.x=i;hull.add(m);
 }
 const clip=new THREE.AnimationClip('drive',1,[new THREE.NumberKeyframeTrack('slide.position[x]',[0,1],[0,1])]);
 batchRigidParts({scene,animations:[clip]});finishKit(scene);
 assert.equal(hull.children.length,3);
 assert.ok(hull.getObjectByName('slide')&&hull.getObjectByName('muzzle'));
 assert.equal(hull.getObjectByName('deck_batch').geometry.boundingBox.max.x,1.5);
 const next=new THREE.Mesh(g,new THREE.MeshStandardMaterial());finishKit(next);
 for(const key of ['map','normalMap','roughnessMap']){
  assert.ok(mat[key].isDataTexture&&mat[key].generateMipmaps);
  assert.equal(mat[key],next.material[key]);
  assert.equal(mat[key].colorSpace,key==='map'?THREE.SRGBColorSpace:THREE.NoColorSpace);
 }
});
test('weapon and impact mix is centered, symmetric, bounded and softer with distance',()=>{
 const left=fieldAcoustics(0,800,0),right=fieldAcoustics(800,800,0);
 const far=fieldAcoustics(400,800,1);
 assert.equal(left.pan,-right.pan);assert.equal(far.pan,0);
 assert.ok(far.gain<left.gain&&far.brightness<left.brightness);
 assert.deepEqual(far,fieldAcoustics(400,800,100));
});
