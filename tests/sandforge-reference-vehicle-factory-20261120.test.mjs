import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FACTION_BLUE,FACTION_RED} from '../scripts/sandforge-faction-palette.js';

function glb(owner){
 const buffer=readFileSync('src/assets/reborn/buildings-3d/factory-'+owner+'.glb');
 assert.equal(buffer.toString('ascii',0,4),'glTF');
 const length=buffer.readUInt32LE(12),doc=JSON.parse(buffer.toString('utf8',20,20+length));
 return {buffer,doc,offset:28+length};
}
function pngResolution(asset,idx){
 const tex=asset.doc.textures[idx],img=asset.doc.images[tex.source];
 assert.ok(img?.mimeType==='image/png');
 const view=asset.doc.bufferViews[img.bufferView];
 const bytes=asset.buffer.subarray(asset.offset+view.byteOffset,asset.offset+view.byteOffset+view.byteLength);
 assert.equal(bytes.toString('hex',1,4),'504e47');
 return {width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20)};
}
function positionBounds(asset,name){
 const n=asset.doc.nodes.find(n=>n.name===name);
 assert.ok(n?.mesh!==undefined,name+' must contain actual triangles');
 const m=asset.doc.meshes[n.mesh],a=asset.doc.accessors[m.primitives[0].attributes.POSITION];
 return {min:a.min,max:a.max,count:a.count};
}
test('factory reference has three sloping bays with clerestories, vents and warning panels',()=>{
 for(const owner of [0,1]){
  const asset=glb(owner),{doc,buffer}=asset;
  assert.equal(doc.asset.generator,'factory-three-bay-sawtooth-pbr-20261121');
  assert.ok(buffer.length<18_000_000,'a game asset must stay compact');
  const nodeNames=new Set(doc.nodes.map(n=>n.name));
  for(const part of ['Root','roof','roof_metal','roof_glass','roof_trim','steel_dark','steel_light','camo',
   'sand','khaki','warning','white','concrete','stone','steel','vent','team'])
    assert.ok(nodeNames.has('SF_Factory_PBR_'+part),part);
  assert.equal(doc.nodes.filter(n=>n.name==='FactoryRollupDoor').length,1);
  const roof=positionBounds(asset,'SF_Factory_PBR_roof_metal');
  const trim=positionBounds(asset,'SF_Factory_PBR_roof_trim');
  assert.equal(roof.count,18);
  assert.ok(roof.max[1]>=3.25&&roof.min[1]===2.64);
  assert.ok(trim.count>=720&&trim.max[1]>3.75);
  assert.equal(positionBounds(asset,'SF_Factory_PBR_roof_glass').count,108);
  const vents=positionBounds(asset,'SF_Factory_PBR_vent');
  assert.ok(vents.max[1]>3.8&&vents.count>=216);
  assert.equal(positionBounds(asset,'SF_Factory_PBR_white').count,60);
  assert.equal(positionBounds(asset,'SF_Factory_PBR_warning').count,72);
  assert.ok(doc.meshes.length<=38,'static architecture merged by PBR material, no tiny-mesh drawcall explosion');
 }
});
test('factory embeds authored 1024 roof PBR and proper normal/metallic roughness maps rather than painted placeholders',()=>{
 for(const owner of [0,1]){
  const asset=glb(owner),{doc}=asset;
  const names=doc.materials.map(m=>m.name.replace(/^Sandforge_Factory_/,''));
  assert.equal(new Set(names).size,17);
  for(const name of names){
   const mat=doc.materials.find(m=>m.name==='Sandforge_Factory_'+name);
   assert.ok(mat,name+' exists');
   const pbr=mat.pbrMetallicRoughness;
   assert.ok(pbr.baseColorTexture,'colored albedo '+name);
   assert.ok(pbr.metallicRoughnessTexture,'gltf ORM '+name);
   assert.ok(mat.normalTexture,'real baked high-frequency relief '+name);
   const albedo=pngResolution(asset,pbr.baseColorTexture.index);
   const normal=pngResolution(asset,mat.normalTexture.index);
   const rough=pngResolution(asset,pbr.metallicRoughnessTexture.index);
   if(name==='roof')assert.deepEqual(albedo,{width:1024,height:1024});
   if(name==='camo'||name==='concrete'||name==='steel')
    assert.ok(albedo.width>=512,'main external PBR must be at least 512px');
   assert.ok(normal.width>=256&&rough.width>=256);
  }
  const team=doc.materials.find(m=>m.name==='Sandforge_Factory_team');
  assert.ok(team.extensions?.KHR_materials_unlit,'crisp color-coded roof bands');
  const bands=positionBounds(asset,'SF_Factory_PBR_team');
  assert.ok(bands.max[1]>2.88&&bands.min[1]<1.17,'roof and facade share the same team paint');
  assert.deepEqual([FACTION_BLUE,FACTION_RED],['#2c6799','#a64b43']);
 }
});
test('hall exit stays physically open for vehicles, facade star plates stay beside the doorway',()=>{
 const src=readFileSync('scripts/generate-factory-pbr.mjs','utf8');
 const gate=readFileSync('scripts/webgl-production-gates.js','utf8');
 const battle=readFileSync('scripts/webgl-battlefield.js','utf8');
 const portraits=readFileSync('scripts/webgl-portraits.js','utf8');
 assert.match(src,/buildSawtoothRoof\(\);/);
 assert.match(src,/for\(const x of \[-1\.35,1\.69\]\)\{[\s\S]*?star\(x,1\.46,2\.381,\.13\)/);
 assert.match(src,/box\('door',\[\.18,\.86,2\.24\],\[1\.91,FACTORY_GATE_OPEN_HEIGHT,\.15\]\)/);
 assert.match(gate,/if\(gate\.openBay\)return/);
 assert.match(gate,/const driveStart=gate\.openBay\?0/);
 assert.match(battle,/!model\.getObjectByName\('SF_Factory_PBR_ReferenceHangar_v3'\)/,
  'runtime must not overwrite the authored albedo/normal/ORM');
 assert.match(portraits,/!referenceFactory/,'HUD portrait must preserve new authored PBR too');
});
