# GoldInfinity

A photochemical camera in the browser. Spectral light from a path-traced scene falls on a simulated colour-negative emulsion, forms a latent image grain by grain, and is developed in simulated C-41 chemistry, then printed optically on simulated colour paper.

Live: https://linglab.org/goldinfinity/

## Shooting

Walk around a back yard (drag to look, WASD / arrow keys or an on-screen joystick to walk, Q/E to crouch and stand, tap to focus, scroll or the lens buttons for 28/35/50/85 mm). The viewfinder is the spectral path tracer running live. The shutter holds the camera still while light accumulates, then either:

- **Lab (automatic):** exposes at the metered shutter speed (aperture priority, with exposure compensation), develops in standard C-41, prints balanced on the chart's grey patch (or the whole frame if the chart isn't in shot), and adds the frame to a 36-exposure roll while you keep walking; or
- **Darkroom:** takes you through exposure, development, printing and the grain loupe step by step.

## Filter

The **Filter** tab applies Gold 200 / 400 / 800 to any photo instantly on the GPU, at up to 8192 px. `tools/make_luts.mjs` bakes the physical chain (smooth-spectrum uplift → emulsion → standard C-41 → spectral print, balanced on grey) into a 33³ colour table per stock, and measures grain from the grain-level simulation as noise in log exposure; the filter adds that grain (scaled to the photo's resolution as a 35 mm frame) and halation before the table. The tables are also in `luts/` as .cube files for other apps (colour and tone only).

## Live camera

The **Live camera** tab uses your phone or laptop camera (video only; the camera stops when you leave the tab). The viewfinder shows a grain-free preview of the film and print, from a 21³ table computed with the same emulsion, development and paper models. The shutter takes a centred 3:2 frame, which goes through the full grain-level simulation onto a 36-exposure roll.

## Your photo

The **Your photo** tab puts a real JPEG/PNG through the same film. Each pixel's colour is rebuilt as a smooth spectrum (three smooth reflectance bands under a black-body light of chosen colour temperature, mixed to match the pixel's colour exactly for a standard observer, with the camera's white balance undone), which then exposes the emulsion through its real spectral sensitivities. The centre-weighted mean is metered to the film's mid-grey.

## Films

| | Stock | Data |
|---|---|---|
| GI-200 | Kodak Gold 200 | spektrafilm profile of E-7022 |
| GI-400 | Kodak "GC": Gold 400 line, sold today as UltraMax 400 | spektrafilm profile of E-7023 |
| GI-800 | Kodak Ultra Max 800, the 800-speed Gold line | curves extracted from the vector graphics of E-7024 (2007) by `tools/build_ultramax800.py`; dye spectra from the UltraMax 400 profile (they reproduce E-7024's midscale-neutral density to 0.012 RMS) |
| HL-145 | homage: the example film of US 5,763,145 (H. G. Ling, Eastman Kodak, 1998) | `tools/build_homages.mjs`: each sub-layer's grain size, silver laydown and coupler-to-silver ratio from the patent's Example 1; spectral data and per-grain efficiency from GI-400. Comes out near ISO 410, warmer, with lighter shadows |
| HL-IIE | homage: GI-400 with the interimage effect of US 5,286,613 (W. J. Begley & H. G. Ling, Eastman Kodak, 1994) | `tools/build_homages.mjs`: DIR release and cross-layer inhibition raised until the green record's interimage ratio rises by the patent's Table VI factor (wash-out DIR chemistry of US 5,272,043); neutral contrast held. More saturated colour |

The two homages are available in the Filter tab and as .cube LUTs.

## Pipeline

1. **Light** (`js/tracer.js`, `js/spectra.js`, `js/scene.js`): WebGL2 spectral path tracer (hero-wavelength sampling, four wavelengths per path). The Sun is a 5778 K black body behind a Rayleigh + aerosol atmosphere; the sky is the scattered light. Absolute radiometric units throughout.
2. **Exposure** (`js/emulsion.js`): camera equation → photons per µm² per colour record; irradiation and halation; per-pixel grain counts per sub-layer and size bin, with Poisson photon statistics.
3. **Latent image** (`js/kinetics.js`): event-by-event Monte Carlo of Gurney–Mott nucleation and growth (hole trapping, recombination, unstable single atoms, dispersity). Reciprocity failure at both ends emerges from it. Tabulated as a LUT over mean absorbed photons and exposure time.
4. **Development** (`js/develop.js`): reaction–diffusion of developer, bromide and DIR inhibitor, Arrhenius temperature dependence, agitation-controlled exchange with the bath, bromide drag; speck-size-dependent induction then silver growth; dye formation limited by coupler.
5. **Print** (`js/print.js`): spectral enlarger (3200 K lamp, dichroic filters) through the negative onto paper; paper dyes viewed under D50.
6. **Calibration** (`tools/calibrate.mjs`): fits grain sensitivity, size spread and silver coverage of fast/medium/slow sub-layers so a simulated step wedge developed in standard C-41 reproduces published characteristic curves.

Run `node tools/calibrate.mjs ultramax400` (or `gold200`, `ultramax800`) to refit; `REBUILD=1` also rebuilds the kinetics LUT.

## Data

`data/film_*.json` and `data/paper_*.json` are subsets of profiles from the [spektrafilm](https://github.com/andreavolpato/spektrafilm) project by Andrea Volpato, derived from Kodak datasheets, licensed CC BY-SA 4.0 (see `data/SPEKTRAFILM_LICENSE.txt` and `data/CHANGELOG.txt`). The calibration files `data/calib_*.json` are derived from them and are shared under the same licence. GI-400 is calibrated to Kodak UltraMax 400; GI-200 to Kodak Gold 200.
