"""Blender -b --factory-startup --python scripts/bake-field-surfaces.py"""
from pathlib import Path
import bpy
import numpy as np

OUT = Path(__file__).resolve().parent / "field-surfaces"
OUT.mkdir(exist_ok=True)
N = 128
y, x = np.indices((N, N))
rng = np.random.default_rng(2074)


def save(name, rgb):
    # Raw bytes. glTF assigns sRGB to baseColor and linear to normal/ORM.
    image = bpy.data.images.new(name, N, N, alpha=False, is_data=True)
    pixels = np.dstack((*rgb, np.ones_like(x))).astype('f')
    image.pixels.foreach_set(np.clip(pixels, 0, 1).ravel())
    image.file_format = 'PNG'
    image.filepath_raw = str(OUT / (name + '.png'))
    image.save()
    bpy.data.images.remove(image)


def noise(scale):
    # Periodic Gaussian spectrum, identical slopes on opposing tile edges.
    f = np.fft.fftfreq(N)
    weight = np.exp(-scale ** 2 * (f[:, None] ** 2 + f ** 2))
    n = np.fft.ifft2(np.fft.fft2(rng.standard_normal(x.shape)) * weight).real
    return n / n.std()


for surface in ('steel', 'canvas', 'stone', 'polymer'):
    grain, patches, wear = noise(2), noise(13), noise(38)
    relief = grain * .021 + patches * .055
    pigment = .965 + wear * .012 + grain * .014
    rough = .959 - .019 * wear + .018 * patches
    if surface == 'canvas':
        weave = np.sin(x * np.pi / 2) * np.sin(y * np.pi / 2)
        relief += weave * .11
        pigment += .028 * weave
    elif surface == 'steel':
        scuff = np.maximum(0, noise(6) - 1.35) * (y % 3 == 0)
        rough -= .13 * scuff
        relief -= .07 * scuff
        pigment += .04 * scuff
    elif surface == 'stone':
        pores = np.maximum(0, grain + patches * .4 - 1.15)
        relief -= .12 * pores
        pigment -= .061 * pores
    else:
        relief *= .4
        pigment = .5 + pigment * .5
    slopes = [(np.roll(relief, 1, i) - np.roll(relief, -1, i)) * .5 for i in (1, 0)]
    nz = (1 + sum(s ** 2 for s in slopes)) ** -.5
    save(surface + '-albedo', (pigment, pigment, pigment * .995))
    save(surface + '-normal', [v * nz * .5 + .5 for v in (*slopes, 1)])
    save(surface + '-orm', (np.ones_like(x), rough, np.ones_like(y)))
