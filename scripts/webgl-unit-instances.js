import * as THREE from 'three';
import {cachedVehicleLOD} from './webgl-vehicle-lod.js';

// Each actor still owns its rig, sockets, hit testing and animation. Only
// opaque, rigid leaves with compatible render state participate in a batch.
const keys=new WeakMap();
const geometryKeys=new WeakMap();
function geometryKey(g){
 if(geometryKeys.has(g))return geometryKeys.get(g);
 // Procedural drones and pods construct identical, unmodified primitives.
 // Their individual geometries still belong to the actor for disposal.
 const key=['BoxGeometry','CylinderGeometry','ConeGeometry','TorusGeometry','SphereGeometry'].includes(g.type)
  ?g.type+JSON.stringify(g.parameters):g.id;
 geometryKeys.set(g,key);
 return key;
}
function materialKey(m){
 if(keys.has(m))return keys.get(m);
 // Actor-owned paint may be a clone of the same PBR material. Keep different
 // texture transforms, faction colours and shader variants in separate groups.
 const key=[m.type,m.customProgramCacheKey(),m.color?.getHex(),m.emissive?.getHex(),
  m.emissiveIntensity,m.metalness,m.roughness,m.opacity,m.side,m.shadowSide,
  m.depthTest,m.depthWrite,m.colorWrite,m.vertexColors,m.flatShading,m.fog,
  m.normalScale?.x,m.normalScale?.y,m.envMapIntensity,m.aoMapIntensity,
  m.alphaTest,m.polygonOffset,m.polygonOffsetFactor,m.polygonOffsetUnits,
  m.map?.userData?.scoutPodKey??m.map?.id,m.normalMap?.id,m.roughnessMap?.id,m.metalnessMap?.id,
  m.aoMap?.id,m.envMap?.id,m.emissiveMap?.id,m.alphaMap?.id,m.bumpMap?.id,
  m.bumpScale,m.lightMap?.id,m.lightMapIntensity,m.userData?.role].join('|');
 keys.set(m,key);
 return key;
}
function eligible(o){
 const m=o.material;
 return o.isMesh&&!o.isInstancedMesh&&!o.isSkinnedMesh&&!o.children.length&&
  !o.morphTargetInfluences&&!o.customDepthMaterial&&!o.customDistanceMaterial&&
  !Array.isArray(m)&&m?.isMeshStandardMaterial&&!m.isMeshPhysicalMaterial&&
  !m.transparent&&!m.clippingPlanes&&!m.stencilWrite&&!m.displacementMap&&
  !m.wireframe&&m.blending===THREE.NormalBlending&&
  o.onBeforeRender===THREE.Object3D.prototype.onBeforeRender&&
  o.onAfterRender===THREE.Object3D.prototype.onAfterRender;
}

export class UnitInstances{
 constructor(scene){
  this.root=new THREE.Group();
  this.root.name='SandforgeUnitInstances';
  this.root.userData.visualOnly=true;
  this.root.matrixAutoUpdate=false;
  scene.add(this.root);
  this.groups=new Map();
  this.hidden=[];
  this.frame=0;
  this.identities=new WeakMap();
  this.cameraFrustum=new THREE.Frustum();
  this.project=new THREE.Matrix4();
  this.unitBounds=new THREE.Sphere();
  this.visibleGroups=[];
  this.collect=o=>{
   if(!eligible(o)||o.matrixWorld.determinant()<=0)return;
   let identity=this.identities.get(o);
   if(!identity||identity.material!==o.material||identity.geometry!==o.geometry||
      identity.cast!==o.castShadow||identity.receive!==o.receiveShadow||
      identity.order!==o.renderOrder||identity.layers!==o.layers.mask){
    const key=geometryKey(o.geometry)+'|'+o.layers.mask+'|'+o.renderOrder+'|'+
     Number(o.castShadow)+Number(o.receiveShadow)+'|'+materialKey(o.material);
    identity={key,geometry:o.geometry,material:o.material,cast:o.castShadow,
     receive:o.receiveShadow,order:o.renderOrder,layers:o.layers.mask};
    this.identities.set(o,identity);
   }
   const key=identity.key;
   let group=this.groups.get(key);
   if(!group){
    group={members:[],batch:null,capacity:0,last:0};
    this.groups.set(key,group);
   }
   if(group.members.length===0)this.visibleGroups.push(group);
   group.members.push(o);
  };
 }
 render(renderer,scene,camera,units,visualPost=renderer){
  this.frame++;
  const hidden=this.hidden;
  const useLOD=camera.zoom*renderer.getPixelRatio()<=.65;
  this.root.visible=true;
  scene.updateMatrixWorld();
  const auto=scene.matrixWorldAutoUpdate;
  const frustum=this.cameraFrustum;
  frustum.setFromProjectionMatrix(this.project.multiplyMatrices(
   camera.projectionMatrix,camera.matrixWorldInverse));
  try{
   for(const entry of units.values()){
    if(!entry.node.visible)continue;
    // Large margins cover aircraft altitude, muzzle flashes and shadows
    // reaching into the view. Three still clips each pass independently.
    const bounds=this.unitBounds;
    bounds.center.setFromMatrixPosition(entry.node.matrixWorld);
    bounds.radius=Math.max(360,(entry.modelFootprint??0)*2.5);
    if(frustum.intersectsSphere(bounds))entry.node.traverseVisible(this.collect);
   }
   for(const group of this.visibleGroups){
    const members=group.members,n=members.length;
    let batch=group.batch;
    if(n<2){
     if(batch)batch.visible=false;

     members.length=0;
     continue;
    }
    const first=members[0];
    const geometry=useLOD?cachedVehicleLOD(first.geometry):first.geometry;
    if(n>group.capacity||batch.geometry!==geometry){
     if(batch){batch.removeFromParent();batch.dispose();}
     group.capacity=Math.max(group.capacity,2**Math.ceil(Math.log2(n)));
     batch=new THREE.InstancedMesh(geometry,first.material,group.capacity);
     batch.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
     batch.name='UnitBatch_'+first.name;
     batch.layers.mask=first.layers.mask;
     batch.renderOrder=first.renderOrder;
     batch.castShadow=first.castShadow;
     batch.receiveShadow=first.receiveShadow;
     batch.frustumCulled=false;
     batch.raycast=()=>{};
     batch.updateMatrixWorld();
     this.root.add(batch);
     group.batch=batch;
    }
    group.last=this.frame;
    batch.material=first.material;
    batch.count=n;
    batch.visible=true;
    for(let i=0;i<n;i++){
     const mesh=members[i];
     batch.setMatrixAt(i,mesh.matrixWorld);
     hidden.push(mesh);
     mesh.visible=false;
    }
    batch.instanceMatrix.needsUpdate=true;
    members.length=0;
   }
   for(const [key,group] of this.groups){
    if(group.last===this.frame)continue;
    const batch=group.batch;
    if(batch)batch.visible=false;
    if(this.frame-group.last>60){
     if(batch){batch.removeFromParent();batch.dispose();}
     this.groups.delete(key);
    }
   }
   scene.matrixWorldAutoUpdate=false;
   visualPost.render(scene,camera);
  }finally{
   for(const mesh of hidden)mesh.visible=true;
   hidden.length=0;
   for(const group of this.visibleGroups)group.members.length=0;
   this.visibleGroups.length=0;
   scene.matrixWorldAutoUpdate=auto;
   this.root.visible=false;
  }
 }
}
