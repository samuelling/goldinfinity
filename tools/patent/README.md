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

The recipe films are not in `config.js` or the app.
