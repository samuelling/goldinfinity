# Slides

Two Kodak colour reversal films, modelled with the same grain engine as the negatives. The app and the site sell them as **K 64** (Kodachrome 64) and **E 100** (Ektachrome E100VS).

## What is different from the negatives

- **The dye follows what is left.** A slide's first developer is a black-and-white one. It develops the exposed grains to silver and makes no dye. The film is then fogged (chemically in E-6; by light, layer by layer, in K-14) and a colour developer develops every grain the first one left, to completion, making dye where it lies. So the dye is densest where least light fell, and the film is a positive. In `js/develop.js` (`film.reversal`), the steps of development are the first developer's; the dye at the end comes from each sub-layer's grains minus what the first developer took (`ta − a`). `tools/granularity.mjs` counts the grain of what is left the same way (1 − f of each grain). The GPU lab does the same (`LabShaders.metal`, uniform 29).
- **Iodide instead of DIR couplers.** In the first developer, the inhibitor is released with the silver itself (the iodide the grains set free), not with dye. It holds back development nearby and in the other layers: edge effects and the interimage effects that separate colours.
- **Where the coupler is.** In E-6 the couplers are coated in each sub-layer, so each can make only so much dye (`dyeCap`, fitted). In K-14 they are in three colour developers, one per layer: the film carries silver halide and nothing else, so its dye is set by the silver alone (the cap is out of reach) and its layers are thin. K-14's first developer is also a strong one: half again the activity of C-41's colour developer, or Kodachrome's highlights never clear in its time.
- **Status A, then dye amounts.** The sheets' curves are densitometer readings through narrow red, green and blue filters (Status A). Each step's three readings are turned into the three dye amounts that read that way (in the units of the sheet's dye plot, where equal amounts make a visual neutral), and the wedge is fitted to those. The first try, taking the readings as amounts, gave both films a cyan-blue cast.
- **Granularity.** The sheets give one number, the diffuse rms at a visual density of 1.0 (Kodachrome 64: 10; E100VS: 11). The fit aims the visual mix of the three records (each weighted by how much its dye adds to a visual density under 5000 K) at it, with the records split as in VISION3 50D.
- **No print.** A slide is the picture. `js/print.js` `prepSlideModel` shows it on a 5000 K light box (D50) in a dim room: the clearest film (the sheet's D-min) is the display's white, and the eye adapts six tenths of the way to the slide's own mid-grey (von Kries, in XYZ), as it does to a picture filling the view. Without that, E100VS's sheet puts a mid-grey card a little blue (0.2 less yellow dye than cyan), which the eye would mostly discount. A "reprint" is a denser or thinner duplicate. In the GPU lab the slide's own dyes are its "print stock" (`slide_<film>` in the labpack), through an identity curve.
- **Sharpness.** From each sheet's MTF, the high-frequency end as a Gaussian: Kodachrome 64 4.9 µm (one curve); E100VS 5.4, 4.0 and 2.9 µm for red, green and blue.

## Fits

| | curves rms (dye amounts) | visual rms granularity (sheet) | dye per unit of silver |
| --- | --- | --- | --- |
| K 64 | 0.008 | 10.0 (10) | 2.1, 2.0, 2.5 |
| E 100 | 0.006 | 11.0 (11) | 2.9, 2.2, 2.9 |

## Running

The PDFs go in `tools/sheets/` (from Kodak; not in the repo).

```
python3 tools/slides/build_slide_film.py kodachrome64      # data/film_kodachrome64.json (curves, sensitivity, dyes, MTF)
node tools/slides/calibrate_slide.mjs kodachrome64         # data/calib_kodachrome64.json (FRESH=1 to start over; ROUNDS, ITERS)
ONLY=kodachrome64,e100vs node tools/make_luts.mjs          # their viewfinder tables in data/filters.json
```
