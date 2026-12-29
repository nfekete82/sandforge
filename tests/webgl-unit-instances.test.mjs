import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {UnitInstances} from '../scripts/webgl-unit-instances.js';
import {prepareVehicleLOD,cachedVehicleLOD} from '../scripts/webgl-vehicle-lod.js';
import {batchRigidParts} from '../scripts/webgl-field-finish.js';
import {loadGeometryGLB} from '../scripts/animation/offline-building-export.mjs';

test('instancing preserves transforms, per-team paint, rig visibility and the original meshes',()=>{
 const scene=new THREE.Scene(),camera=new THREE.OrthographicCamera(-800,800,600,-600,1,3000);
 camera.position.z=700;
 camera.updateMatrixWorld();
 const instances=new UnitInstances(scene),units=new Map();
 const geometry=new THREE.BoxGeometry(1,2,3);
 const paint=new THREE.MeshStandardMaterial({color:'#be8a62'});
 for(let id=0;id<5;id++){
  const node=new THREE.Group(),joint=new THREE.Group();
  const part=new THREE.Mesh(geometry,paint.clone());
  if(id===2)part.material.color.set('#224578');
  if(id===3)part.material.transparent=true;
  if(id===4)node.visible=false;
  node.position.x=12*id;
  joint.rotation.y=id*.35;
  joint.add(part);node.add(joint);scene.add(node);
  units.set(id,{node,part});
 }
 const renderer={getPixelRatio:()=>1,render(){
  const batches=instances.root.children.filter(o=>o.visible);
  assert.equal(batches.length,1);
  assert.equal(batches[0].count,2);
  assert.equal(batches[0].material.color.getHex(),paint.color.getHex());
  for(let i=0;i<2;i++){
   const matrix=new THREE.Matrix4();
   batches[0].getMatrixAt(i,matrix);
   assert.deepEqual(matrix.elements,units.get(i).part.matrixWorld.elements.map(Math.fround));
   assert.equal(units.get(i).part.visible,false);
  }
  assert.ok(units.get(2).part.visible&&units.get(3).part.visible);
 }};
 instances.render(renderer,scene,camera,units);
 assert.ok([...units.values()].every(e=>e.part.visible));
 assert.equal(instances.root.visible,false);
 assert.equal(scene.matrixWorldAutoUpdate,true);
 const batch=instances.root.children[0];
 units.get(1).node.rotation.x=.8;
 instances.render(renderer,scene,camera,units);
 assert.equal(instances.root.children[0],batch);
 assert.throws(()=>instances.render({...renderer,render(){throw Error('interrupted');}},scene,camera,units),/interrupted/);
 assert.ok([...units.values()].every(e=>e.part.visible));
 assert.equal(scene.matrixWorldAutoUpdate,true);
 let released=false;
 batch.addEventListener('dispose',()=>{released=true;});
 units.clear();
 for(let i=0;i<62;i++)instances.render({getPixelRatio:()=>1,render(){}},scene,camera,units);
 assert.ok(released);
 assert.equal(instances.root.children.length,0);
});

test('rover tread LOD retains full detail for close zoom and uses valid textured triangles',async()=>{
 const gltf=await loadGeometryGLB(new URL('../src/assets/reborn/animation/rover-0.glb',import.meta.url));
 const model=batchRigidParts(gltf).scene;
 model.scale.setScalar(21);
 prepareVehicleLOD(model);
 const wheels=[];
 model.traverse(o=>{if(o.name.startsWith('StaggeredTreadLug_'))wheels.push(o);});
 assert.equal(wheels.length,4);
 for(const wheel of wheels){
  const source=wheel.geometry,variant=cachedVehicleLOD(source);
  assert.notEqual(variant,source);
  assert.equal(source.attributes.position.count,64800);
  assert.ok(variant.index.count<source.attributes.position.count*.5);
  assert.equal(variant.attributes.uv.count,variant.attributes.position.count);
  assert.equal(variant.attributes.normal.count,variant.attributes.position.count);
  for(const a of Object.values(variant.attributes))assert.ok(a.array.every(Number.isFinite));
  assert.ok(variant.index.array.every(i=>i<variant.attributes.position.count));
  source.computeBoundingBox();variant.computeBoundingBox();
  for(const k of ['min','max'])for(const axis of ['x','y','z'])
   assert.ok(Math.abs(source.boundingBox[k][axis]-variant.boundingBox[k][axis])*21<.8);
 }
});
