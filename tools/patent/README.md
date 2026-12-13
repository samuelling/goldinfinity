# A film from a patent's recipe

`patent_film.mjs` builds a colour negative from the layer recipe in US 5,763,145 (Hans G. Ling, Eastman Kodak,
filed 27 November 1996, granted 9 June 1998) instead of inferring its emulsions from a data sheet's curves.

The patent gives a complete 13-layer film twice: the "Multilayer Used in Examples" (`ref`) and Example 7 (`ex7`).
For every emulsion it states grain diameter × thickness (µm), iodide and silver laydown (g/m²); for every layer
its couplers (g/m², structures drawn in columns 19 to 28). The sibling patent US 5,853,968 (English, Link, Ling,
filed the same day) describes the same fast yellow emulsion as "octahedral, 1.03 micron", so the 3-D grain's
"1.02 radius" is taken as a diameter.

| | red record | green record | blue record |
| --- | --- | --- | --- |
| silver, `ref` (g/m²) | 2.86 | 2.93 | 1.71 |
| fast emulsion | 1.87 × 0.13 tabular | 2.67 × 0.137 tabular | 1.02 µm 3-D, 9 % iodide |
| mid | 1.144 × 0.12 + 0.997 × 0.114 | 1.144 × 0.12 + 0.779 × 0.144 | 0.54 × 0.08 + 0.77 × 0.14 + 1.67 × 0.135 (the slow yellow layer) |
| slow | 0.532 × 0.122 + 0.53 × 0.08 | 0.671 × 0.12 | |

What goes into the model as written: grain area, thickness, silver coverage, layer; each layer's most dye from its
coupler's moles (molar masses from the drawn structures; molar absorptions are textbook values, ±25 %).
What the patent does not state and the fit supplies (LEVEL=5): each layer's light efficiency (eta), the spread of
it, and the share of the silver's stoichiometric dye that is actually made.

    LEVEL=5 ROUNDS=6 ITERS=500 W_GRAIN=0.06 node tools/patent/patent_film.mjs <ref|ex7> <ultramax400|maxv400|maxzoom800|ultramax800>

Results (`fit_*_5g.json`; curves rms over the range the sheets cover, to +2.2 log H above mid-grey; grain as the
Print Grain Index the predicted granularity corresponds to):

| recipe | data sheet | curves rms (D) | free calibration | grain R / G / B | sheet's PGI |
| --- | --- | --- | --- | --- | --- |
| ref | G 400 (E-7023) | 0.020 | 0.007 | 57 / 51 / 50 | 46 |
| ex7 | G 400 (E-7023) | 0.022 | 0.007 | 58 / 51 / 47 | 46 |
| ref | GM 400 (E-2330) | 0.036 | 0.020 | 62 / 60 / 54 | 48 |
| ex7 | GM 400 (E-2330) | 0.041 | 0.020 | 65 / 63 / 52 | 48 |
| ex7 | MZ 800 (E-2452) | 0.047 | 0.016 | 66 / 59 / 53 | 48 |
| ex7 | G 800 (E-7024) | 0.043 | 0.015 | 64 / 62 / 52 | 48 |

What it shows about the model, not yet fixed:

- With one light efficiency per colour record (LEVEL 1, 3, 4) the recipe film's whole response spans about 2 log H;
  the sheets' span 3.5 or more. The fits above get the range by making the slow layers 13 to 20 times less
  efficient per area than the fast ones, and the fast layers turn 0.3 to 3 % of their silver's stoichiometric dye.
- The calibrated films had inferred fast grains of 1.0 to 1.75 µm where the recipe has 1.87 and 2.67 µm, and
  spaced fast and slow layers 2 to 3 log units apart in sensitivity where the recipe's grain areas differ by 1.1.
- The recipe has five DIR couplers and fast layers starved of coupler (fast magenta: about 31 silver atoms per
  coupler molecule). The model's inhibitor changes a wedge by about 1 %, and its coupler is used first come, first
  served across a layer, not locally around each grain. Those are the two places to work on.

## HL-145

`config.js` and the app already had a film on this recipe: HL-145 (`tools/build_homages.mjs`), fitted to the modelled
G 400 with its grain left to fall where it would. Measured against the data sheet it stood at 0.010 D rms on the curves,
with grain equal to a Print Grain Index of 63 / 48 / 49 (red, green, blue) against the sheet's 46.

`build_hl145.mjs` rebuilds it: the same grains and silver, each layer's most dye from its image coupler's moles (one
scale per record on the dyes' absorption: 0.44, 0.70, 0.72 of the textbook values), one dye yield per record, and the
data sheet's curves and grain as the target. Result: 0.015 D rms, grain 50 / 49 / 48. Two things tried and reported
as they came out: counting the masking couplers as image dye made the curves worse (0.019), so they are left out; and
letting each layer's own DIR couplers cut its dye yield did nothing in the red and blue records (the fit turns it off)
and a little in the green. The engine's inhibitor is unchanged.

    ROUNDS=5 ITERS=500 W_GRAIN=0.15 node tools/patent/build_hl145.mjs ref write

## Other Kodak recipes, and which data sheet each could belong to (12 Dec 2026)

`recipe_test.mjs` holds every complete multilayer recipe found so far in Kodak patents (grain diameter × thickness
and silver for every emulsion, image coupler per layer) and fits each to a data sheet the same way: grains and silver
as printed; each layer's light efficiency, its spread, its dye per silver and one coupler-to-density scale per record
fitted; Print Grain Index weighted 0.06. Results are in `tests/`. Patents were read from the USPTO's page images
(OCR, tables checked by eye).

| recipe | patent, filed | what the patent says it is | red / green / blue silver (g/m²) |
| --- | --- | --- | --- |
| `singer95` | US 5,563,026 ML-1 (Singer), Apr 1995 | sibling US 5,723,263: "an ISO 200 speed multilayer film" | 1.50 / 2.04 / 1.30 |
| `ref145`, `ex7_145` | US 5,763,145 (Ling), Nov 1996 | (see above) | 2.86 / 2.93 / 1.71 |
| `mlA99` | US 6,319,660 ML-A, Jul 1999 | slowest of three formats; fast grains 1.33 µm | 1.79 / 1.46 / 1.40 |
| `mlB99` | US 6,319,660 ML-B, Jul 1999 | fastest C-41 format; fast grains 4 µm | 3.05 / 3.14 / 2.03 |
| `sl2000` | US 6,316,174 = 6,447,986 Ex. 5 (Sawyer & Lunt), Aug 2000 | sold as ISO 400, measures 535; lower slope, more latitude; five emulsions per record | 2.20 / 1.87 / 1.51 |
| `link03` | US 6,787,297 sample 4-1 (Link, Harrison et al.), May 2003 | green speed 393; dye-layered fast green emulsion | 3.06 / 2.33 / 1.98 |
| `singer05` | US 7,175,975 ML-1 (Singer), Aug 2005 | C-41; the 2000 recipe's emulsions, rearranged | 1.88 / 1.94 / 1.85 |
| not fitted | US 6,815,153 sample 100 (Friday et al.), Jan 2003 | Rem-Jet, ECN-2, tungsten, "high speed"; claims ISO 800 or more | 2.80 / 2.50 / 2.76 |
| not fitted | US 7,632,632 CML-1 (Zengerle et al.), Jun 2008 | Rem-Jet, ECN-2; fast red 1.64 µm, fast blue 3.51 × 0.25 µm; green silver not printed | 2.30 / ? / 2.10 |

Readings that are not as printed: `singer95` prints its fast cyan silver as 0.086 (`singer95b` reads it as 0.861);
`link03` gives its fast yellow emulsion as octahedral, 9.7 % iodide, with no size, and `singer05` prints "5 micron":
both use 1.22 µm, the 9.7 % iodide 3-D emulsion of the 2000 recipe.

Fits (curves rms to +2.2 log H; grain as the PGI the predicted granularity corresponds to, R/G/B):

| data sheet (PGI) | recipe | curves (D) | grain |
| --- | --- | --- | --- |
| G 200, E-7022 (44) | `mlA99` | 0.006 | 45/45/44 |
| | `singer95b` / `singer95` | 0.012 / 0.028 | 56/44/45 / 59/44/44 |
| | `ref145` | 0.013 | 47/44/44 |
| G 400, E-7023 (46) | `ref145` | 0.014 | 48/47/48 |
| | `sl2000` | 0.013 | 53/47/48 |
| | `singer05` | 0.014 | 52/52/47 |
| | `link03` | 0.017 | 62/51/51 |
| | `mlA99` (wrong speed, as a control) | 0.010 | 48/48/48 |
| GM 400, E-2330 (48) | `sl2000` / `ref145` / `singer05` | 0.031 / 0.032 / 0.032 | 67/57/61 / 60/57/56 / 65/64/58 |
| | `link03` | 0.061 | 61/60/59 |
| G 100, E-7022 (42) | `mlA99` / `ref145` / `singer95b` | 0.032 / 0.044 / 0.046 | 52/52/52 / 55/49/52 / 62/48/53 |
| G 800, E-7024 (48) | `mlB99` / `link03` / `ex7_145` | 0.027 / 0.034 / 0.040 | 75/66/58 / 71/60/61 / 64/58/57 |
| MZ 800, E-2452 (48) | `sl2000` / `ex7_145` / `mlB99` | 0.030 / 0.039 / 0.043 | 68/58/62 / 65/60/59 / 73/69/62 |

What it shows:

- G 200 has a recipe: `mlA99` fits its sheet to 0.006 D with grain within a point of the sheet's.
- G 400: four recipes fit the curves to 0.013–0.017 D; the 1996 one (already HL-145) is nearest on grain.
- The test can rule a recipe out but not pick one: the ISO 200 recipe also fits the G 400 sheet, by running its
  light efficiency at the allowed ceiling (0.16). `mlA99` on G 200 and `ref145` on G 400 need the same efficiencies
  (fast 0.06–0.10, mid 0.02–0.03, slow 0.004–0.007), which is the consistent pairing. Dates carry more weight than fit.
- GM 400, G 100, G 800 and MZ 800: no recipe found fits (0.03 D or worse, grain 6 to 27 PGI units coarse). No ISO 100
  recipe was found; the 2000 recipe matches GM 400's date and description but not its curves in this model.
- The two motion-picture recipes are not fitted (the tool has no tungsten or ECN-2 path). No recipe was found for
  the black-and-white films or for VISION3 50D.

## G 200 rebuilt on the 1999 recipe (12 Dec 2026)

`build_recipe_film.mjs mlA99 gold200 write` replaces `data/calib_gold200.json`: the grains, silver and image couplers
of US 6,319,660 format ML-A as printed, fitted to the Gold 200 sheet (E-7022) and its PGI of 44. The sheet-fitted
calibration it starts from is kept in `tools/patent/base/calib_gold200_sheetfit.json`.

- Curves 0.008 D rms (0.009 / 0.008 / 0.006; the sheet fit had 0.005); grain as PGI 44.7 / 44.6 / 43.6.
- Fitted: the light each speed class absorbs and its spread, a density per gram of coupler per record (2.45 / 5.00 /
  3.14), and each layer's dye yield. The couplers' molar masses were not worked out for this patent, so dye capacity
  goes by weight, a step short of HL-145.
- A first version with one yield per record and the DIR-coupler term of HL-145 fitted to 0.013 D and crossed the grey
  scale (192,192,201 at three-quarter tone); a yield per layer removes that.
- Viewfinder grey scale now 37,33,35 | 135,135,135 | 194,194,199 | 220,217,222 (was 39,37,38 | 138,136,136 |
  199,200,203 | 220,219,223); the table differs from the old one by 3.2 of 255 on average, 25 at most.
- Starred: Sam's family recalls Hans G. Ling working on Gold 200. He is not an inventor on US 6,319,660.

## Dev films: the recipes with nothing fitted (12 Dec 2026)

`build_raw_films.mjs write` makes `data/calib_raw_*.json` for six recipes (`ref145`, `mlA99`, `sl2000`, `link03`,
`singer05`, `mlB99`) with one set of constants and no data sheet in the loop: every grain the same light
efficiency (0.0015) and spread (0.5); all the dye the chemistry allows per silver (cyan four-equivalent, magenta and
yellow two); each layer's most dye from its coupler's weight at 5.0 / 5.3 / 2.8 density per g/m² (textbook molar
absorptions, the molar masses of US 5,763,145's couplers). The efficiency is the one number set: so the 1996
recipe's green record matches E-7023 at mid-grey. Spectral data still comes from the nearest data sheet.

| film | density at mid-grey R/G/B (sheet) | slope (sheet) | grain as PGI (sheet) |
| --- | --- | --- | --- |
| HL-145 raw | 0.13 / 0.76 / 0.06 (0.72 / 0.76 / 0.77) | 0.79 / 1.16 / 0.71 (0.52 / 0.49 / 0.54) | 92 / 100 / 69 (46) |
| G 200 raw | 0.11 / 0.32 / 0.31 (0.72 / 0.73 / 0.81) | 0.75 / 0.87 / 0.79 (0.54 / 0.50 / 0.57) | 81 / 84 / 61 (44) |
| P-2000 raw | 0.54 / 0.28 / 0.17 (0.75 / 0.78 / 0.86) | 0.89 / 0.53 / 0.64 (0.56 / 0.57 / 0.64) | 99 / 73 / 64 (48) |
| P-2003 raw | 0.60 / 0.40 / 0.12 (0.72 / 0.76 / 0.77) | 0.92 / 0.52 / 0.90 (0.52 / 0.49 / 0.54) | 98 / 85 / 76 (46) |
| P-2005 raw | 0.20 / 0.39 / 0.29 (0.72 / 0.76 / 0.77) | 0.37 / 0.73 / 0.68 (0.52 / 0.49 / 0.54) | 75 / 92 / 63 (46) |
| P-1999 raw | 0.59 / 0.62 / 0.08 (0.61 / 0.69 / 0.71) | 1.06 / 0.65 / 0.49 (0.50 / 0.53 / 0.58) | 110 / 90 / 65 (48) |

The records are one to three stops apart in speed, most slopes are well over the sheets', and grain is 15 to 60 PGI
units coarse: with full stoichiometric dye, few grains make the density. In `filters.json` they carry `dev: true`;
the app offers them only with Dev films on. The website does not list them.
