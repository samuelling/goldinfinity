# GoldInfinity

A photochemical camera in the browser. Spectral light from a path-traced scene falls on a simulated colour-negative emulsion, forms a latent image grain by grain, and is developed in simulated C-41 chemistry, then printed optically on simulated colour paper.

Live: https://linglab.org/goldinfinity/

## The site

The front page is a film lab for photos people already have, camera RAW files first (`index.html`, `js/lab.js`):

- **Lab** (the default): any number of photos, instantly, through the films' colour tables (below).
- **Grain by grain**: one photo through the whole simulation. "Develop this one grain by grain" in the Lab hands the current photo and film over. RAWs go in as linear light, highlights above white included.
- **Live camera**: the phone or laptop camera.

The walk-and-shoot back yard and the workshop are at `yard/` (`yard/index.html`, `js/app.js`). Films are named as in the GOLD ∞ app (G 200, G 400, G 800, HL-145, HL-IIE, HL-968), with a gold star on Hans G. Ling's; `js/config.js` lists them for both pages. RAW decoding is shared in `js/raw.js`.

## The back yard (yard/)

Walk around a back yard (drag to look, WASD / arrow keys or an on-screen joystick to walk, Q/E to crouch and stand, tap to focus, scroll or the lens buttons for 28/35/50/85 mm). The viewfinder is the spectral path tracer running live. The shutter holds the camera still while light accumulates, then either:

- **Lab (automatic):** exposes at the metered shutter speed (aperture priority, with exposure compensation), develops in standard C-41, prints balanced on the chart's grey patch (or the whole frame if the chart isn't in shot), and adds the frame to a 36-exposure roll while you keep walking; or
- **Darkroom:** takes you through exposure, development, printing and the grain loupe step by step.

## Lab (instant film)

The **Lab** tab applies G 200 / 400 / 800 and the homages to any photo instantly on the GPU, at up to 8192 px. `tools/make_luts.mjs` bakes the physical chain (smooth-spectrum uplift → emulsion → standard C-41 → spectral print, balanced on grey) into a 33³ colour table per stock, and measures grain from the grain-level simulation as noise in log exposure; the filter adds that grain (scaled to the photo's resolution as a 35 mm frame) and halation before the table. The tables are also in `luts/` as .cube files for other apps (colour and tone only).

It takes camera RAW files too (DNG, CR2/CR3, NEF, ARW, RAF, ORF, RW2 and more), decoded in the browser by LibRaw compiled to WebAssembly (`js/vendor/libraw/`, loaded only when a RAW is opened). The RAW is demosaiced with the camera's white balance and colour matrix into linear light, brightened the way dcraw does by default (1 % of the picture at white) but not clipped, so highlights above white survive until Exposure brings them down. Several photos can be loaded at once and saved together as a zip, all through the same film and settings.

## Live camera

The **Live camera** tab uses your phone or laptop camera (video only; the camera stops when you leave the tab). The viewfinder shows a grain-free preview of the film and print, from a 21³ table computed with the same emulsion, development and paper models. The shutter takes a centred 3:2 frame, which goes through the full grain-level simulation onto a 36-exposure roll.

## Grain by grain

The **Grain by grain** tab puts a real photo (RAW, JPEG, PNG or HEIC) through the same film. Each pixel's colour is rebuilt as a smooth spectrum (three smooth reflectance bands under a black-body light of chosen colour temperature, mixed to match the pixel's colour exactly for a standard observer, with the camera's white balance undone), which then exposes the emulsion through its real spectral sensitivities. The centre-weighted mean is metered to the film's mid-grey.

## Films

| | Stock | Data |
|---|---|---|
| GI-200 | Kodak Gold 200 | spektrafilm profile of E-7022 |
| GI-400 | Kodak "GC": Gold 400 line, sold today as UltraMax 400 | spektrafilm profile of E-7023 |
| GI-800 | Kodak Ultra Max 800, the 800-speed Gold line | curves extracted from the vector graphics of E-7024 (2007) by `tools/build_ultramax800.py`; dye spectra from the UltraMax 400 profile (they reproduce E-7024's midscale-neutral density to 0.012 RMS) |
| HL-145 | homage: the example film of US 5,763,145 (H. G. Ling, Eastman Kodak, 1998) | `tools/build_homages.mjs`: every emulsion's grain size and thickness, silver laydown and coupler laydown, layer by layer (13 emulsions in 8 layers), from the patent's Example 1. What the patent does not give (light absorbed per grain, dye per gram of coupler and per unit of silver) is set so speed and tone curve match GI-400 (0.01 D rms); the grain is the patent film's own, about twice GI-400's in the shadows and in the red record |
| HL-IIE | homage: GI-400 with the interimage effect of US 5,286,613 (W. J. Begley & H. G. Ling, Eastman Kodak, 1994) | `tools/build_homages.mjs`: DIR release and cross-layer inhibition raised until the green record's interimage ratio rises by the patent's Table VI factor (wash-out DIR chemistry of US 5,272,043); neutral contrast held. More saturated colour |

The homages are in the Lab and Grain by grain tabs, and as .cube LUTs.

Also in the Lab (and the app), each from its own Kodak data sheet:

| | Stock | Data |
|---|---|---|
| X 400, X 125, T 400 | Tri-X 400, Plus-X 125, T-MAX 400 (black and white) | `tools/bw/`: F-4017, F-4018, F-4043 |
| TP 25 | Technical Pan (black and white: very fine grain, red sensitivity to 690 nm) | `tools/bw/`: P-255 (2003) |
| P 3200 | T-MAX P3200 (black and white, rated EI 3200) | `tools/bw/`: F-4001 (2018), its log H axis moved a decade to agree with F-4016 (2002) |
| K 64 | Kodachrome 64 (slide, Process K-14) | `tools/slides/`: E-55 (2009) |
| E 100 | Ektachrome E100VS (slide, Process E-6) | `tools/slides/`: E-163 (2001) |

Slides are colour reversal films: `js/develop.js` runs their black-and-white first developer (no dye; the silver it develops releases iodide that holds back development nearby and in the other layers), then makes dye from every grain it left, and `js/print.js` shows the slide on a light box instead of printing it. `tools/slides/README.md` has the details.

## Pipeline

1. **Light** (`js/tracer.js`, `js/spectra.js`, `js/scene.js`): WebGL2 spectral path tracer (hero-wavelength sampling, four wavelengths per path). The Sun is a 5778 K black body behind a Rayleigh + aerosol atmosphere; the sky is the scattered light. Absolute radiometric units throughout.
2. **Exposure** (`js/emulsion.js`): camera equation → photons per µm² per colour record; irradiation and halation; per-pixel grain counts per sub-layer and size bin: the grains under a pixel are a Poisson count (they lie at random in the gelatin), and so are the photons each one absorbs.
3. **Latent image** (`js/kinetics.js`): event-by-event Monte Carlo of Gurney–Mott nucleation and growth (hole trapping, recombination, unstable single atoms, dispersity). Reciprocity failure at both ends emerges from it. Tabulated as a LUT over mean absorbed photons and exposure time.
4. **Development** (`js/develop.js`): reaction–diffusion of developer, bromide and DIR inhibitor, Arrhenius temperature dependence, agitation-controlled exchange with the bath, bromide drag; speck-size-dependent induction then silver growth; dye formation limited by each sub-layer's own coupler (the fast layers are coupler-starved, which is what keeps their big grains out of the mid-tones).
5. **Print** (`js/print.js`): spectral enlarger (3200 K lamp, dichroic filters) through the negative onto paper; paper dyes viewed under D50.
6. **Calibration** (`tools/calibrate.mjs`, `tools/granularity.mjs`): fits, for the fast/medium/slow sub-layers of each record, the grains (size, spread, light absorbed per grain, silver) and the coupler, so a simulated step wedge developed in standard C-41 reproduces the published characteristic curves and a granularity target. The target is each data sheet's Print Grain Index (44, 46, 48) for the level, and the rms granularity curves of KODAK VISION3 500T (H-1-5219, digitised from the data sheet) for how grain is split between records and changes with density. Granularity is computed from the grain populations by formula; `node tools/granularity.mjs check` compares the formula with patches developed grain by grain.

Run `node tools/calibrate.mjs ultramax400` (or `gold200`, `ultramax800`) to refit (it continues from the last fit; `FRESH=1` starts over, `REBUILD=1` also rebuilds the kinetics LUT), then `node tools/build_homages.mjs` and `node tools/make_luts.mjs`.

Where the fits stand (December 2026):

| | curves, rms against the data sheet | granularity, rms against the target | fast grains (R / G / B), µm across |
|---|---|---|---|
| GI-200 | 0.005 D | 4 % | 1.2 / 1.7 / 3.4 |
| GI-400 | 0.006 D | 5 % | 1.3 / 1.8 / 3.1 |
| GI-800 | 0.017 D | 10 % | 1.4 / 1.5 / 2.4 |

The granularity target's level is the data sheet's Print Grain Index; its split between records and its shape against density are borrowed from VISION3 500T, so those are an assumption about the consumer films, not a measurement of them.

## Data

`data/film_*.json` and `data/paper_*.json` are subsets of profiles from the [spektrafilm](https://github.com/andreavolpato/spektrafilm) project by Andrea Volpato, derived from Kodak datasheets, licensed CC BY-SA 4.0 (see `data/SPEKTRAFILM_LICENSE.txt` and `data/CHANGELOG.txt`). The calibration files `data/calib_*.json` are derived from them and are shared under the same licence. GI-400 is calibrated to Kodak UltraMax 400; GI-200 to Kodak Gold 200.
