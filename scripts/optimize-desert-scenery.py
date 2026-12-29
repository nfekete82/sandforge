"""Blender -b --factory-startup --python scripts/optimize-desert-scenery.py -- INPUT OUTPUT
INPUT is the original desert-ecoregions folder. Always write to a separate directory.
"""
from pathlib import Path
import json
import struct
import sys
import tempfile
import bpy
from mathutils import Matrix, Vector

source, dest = [Path(p).resolve() for p in sys.argv[sys.argv.index('--') + 1:]]
assert source != dest
dest.mkdir(exist_ok=True, parents=True)


def read(path):
    data = path.read_bytes()
    end = 20 + struct.unpack_from('<I', data, 12)[0]
    return json.loads(data[20:end]), data[end + 8:]


def assemble(original, scratch, output):
    # Only use Blender's new geometry. Preserve all original compressed JPEG
    # bytes, samplers and glTF material settings without a lossy re-encode.
    doc, images = read(original)
    mesh, geometry = read(scratch)
    assert len(mesh['meshes']) == len(doc['meshes']) == 1
    assert len(mesh['meshes'][0]['primitives']) == 1
    part = mesh['meshes'][0]['primitives'][0]
    assert {'POSITION', 'NORMAL', 'TEXCOORD_0'} <= part['attributes'].keys()
    part['material'] = 0
    assert doc['nodes'] == [{'mesh': 0}]
    before = doc['meshes'][0]['primitives'][0]
    assert before['material'] == 0
    old = doc['accessors'][before['attributes']['POSITION']]
    new = mesh['accessors'][part['attributes']['POSITION']]
    for bound in ['min', 'max']:
        for a, b, low, high in zip(old[bound], new[bound], old['min'], old['max']):
            assert abs(a-b) < .001 * (high-low), (original.name, a, b)
    print(original.name, doc['accessors'][before['indices']]['count']//3,
          '->', mesh['accessors'][part['indices']]['count']//3)
    views = mesh['bufferViews']
    for image in doc['images']:
        v = doc['bufferViews'][image['bufferView']]
        off, size = v.get('byteOffset', 0), v['byteLength']
        image['bufferView'] = len(views)
        views.append(dict(buffer=0, byteLength=size, byteOffset=len(geometry)))
        geometry += images[off:off+size] + bytes(-size % 4)
    doc['meshes'][0]['primitives'] = [part]
    doc.update(accessors=mesh['accessors'], bufferViews=views, buffers=[dict(byteLength=len(geometry))])
    data = json.dumps(doc, separators=(',', ':')).encode()
    data += b' ' * (-len(data) % 4)
    header = struct.pack('<4sIII4s', b'glTF', 2, 28+len(geometry)+len(data), len(data), b'JSON')
    output.write_bytes(header + data + struct.pack('<I4s', len(geometry), b'BIN\0') + geometry)


with tempfile.TemporaryDirectory() as work:
    scratch = Path(work) / 'mesh.glb'
    for name, ratio in [('sandstone', .29), ('saguaro', .38), ('joshua-tree', .58)]:
        path = source / (name + '-pbr.glb')
        bpy.ops.wm.read_factory_settings(use_empty=True)
        bpy.ops.import_scene.gltf(filepath=str(path), merge_vertices=True)
        obj, = [o for o in bpy.context.scene.objects if o.type == 'MESH']
        bpy.context.view_layer.objects.active = obj
        assert len(obj.data.polygons) > 25000, 'Use the full-resolution original'
        lo, hi = Vector(obj.bound_box[0]), Vector(obj.bound_box[6])
        modifier = obj.modifiers.new('RTS silhouette', 'DECIMATE')
        modifier.ratio = ratio
        modifier.use_collapse_triangulate = True
        bpy.ops.object.modifier_apply(modifier=modifier.name)
        # Keep normalization, ground contact and all placement envelopes stable.
        bpy.context.view_layer.update()
        points = [obj.data.vertices[loop.vertex_index].co for loop in obj.data.loops]
        bottom = Vector([min(p[i] for p in points) for i in range(3)])
        top = Vector([max(p[i] for p in points) for i in range(3)])
        scale = [(hi[i]-lo[i])/(top[i]-bottom[i]) for i in range(3)]
        assert all(.94 < s < 1.06 for s in scale)
        obj.data.transform(Matrix.Translation(lo) @ Matrix.Diagonal(scale+[1]) @ Matrix.Translation(-bottom))
        obj.data.update()
        bpy.ops.export_scene.gltf(filepath=str(scratch), export_format='GLB', export_materials='NONE',
                                  export_texcoords=True, export_normals=True, export_animations=False)
        assemble(path, scratch, dest / path.name)
