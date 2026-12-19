# Black-and-white films

Five Kodak black-and-white negatives, modelled with the same grain engine as the colour films. The app sells them as **X 400** (Tri-X 400), **X 125** (Plus-X 125), **T 400** (T-MAX 400), **TP 25** (Technical Pan) and **P 3200** (T-MAX P3200).

## What is different from the colour films

- **One record.** A black-and-white film has a single panchromatic silver record (the engine's record 0), with up to three emulsions in it (fast, medium, slow). Records 1 and 2 are empty.
- **The picture is the silver.** There is no coupler and no dye. Density is developed silver times the film's covering power (optical density per g/m² of silver), which falls a little as the grains get bigger. Nothing caps it but the silver coated.
- **Grain shape.** Tri-X and Plus-X have three-dimensional crystals about as thick as they are wide, so a grain's silver grows as its area to the power 3/2. T-MAX's T-GRAIN crystals are tablets 0.14 µm thick whatever their area: a big area to catch light with, little silver. The fit gives T-MAX a covering power of 1.65 D per g/m², against 1.12 for Tri-X. That is the reason it has Tri-X's speed with Plus-X's granularity.
- **Own latent-image kinetics** (`fit_kinetics.mjs`). The Gurney–Mott grain model has two clocks that make reciprocity failure:
  - how long a lone silver atom lasts (tau1);
  - the ionic step (tauIon).

  Both are fitted to each sheet's reciprocity table, then re-aimed until the whole film, not just one grain, matches. Tri-X's lone atom lasts about 0.12 s and T-MAX's about 2 s. So T-MAX barely loses speed in long exposures (+0.5 stop at 10 s, against Kodak's +1/3) while Tri-X loses +1.7 (Kodak: +2).
- **Development at 20 °C** (`calibrate_bw.mjs`). These are fitted to Kodak's family of D-76 curves at three or four development times, which pins down how contrast grows with time:
  - each grain class's induction time;
  - the growth of silver;
  - fog;
  - the developer used up and the bromide released by the silver.

  The contrast index at each time comes out within 0.05 of the sheet's. Kodak's small-tank D-76 time then gives a contrast index of 0.54 to 0.58 without being fitted (the sheets aim at 0.56).
- **Developers.** These are metol–hydroquinone (D-76) and its 1+1 dilution, ascorbate (XTOL) and its 1+1 dilution, and a liquid concentrate at dilution B (HC-110). Each gets the activity that reaches the D-76 contrast index in Kodak's time for it. The dilutions also use up their developer twice as fast where silver develops, which brings edge effects and softer highlights. Ascorbate develops weaker latent specks a little sooner, for about a third of a stop of shadow speed. The concentrate fogs a little more.
- **Variable-contrast paper** (`data/paper_vc.json`, built by `make_profiles.py`). It has two silver emulsions in one coat:
  - a hard one that sees only blue;
  - a softer, slower one sensitised to green.

  Each emulsion's silver density rises as a cumulative normal in log exposure. The print reflects that light plus the 0.45 % the glossy surface reflects first, which caps the black near 2.3. With no filter, the mid-tone gradient is 2.0 (grade 2). Filtration moves one emulsion against the other, and the app's labpack holds the shifts for grades 0 to 5 by mid-tone gradient. The eye takes the paper white as white (von Kries), so neutral silver prints neutral.
- **Sharpness.** The Gaussian spread of light in the emulsion comes from the high-frequency end of each sheet's MTF curve: 3.9 µm for Tri-X and 2.5 µm for T-MAX (Plus-X, with no curve on its sheet, is set to 3.0 µm). The rise above 100 % at low frequencies is the development's own adjacency effect, which the chemistry already makes.

## Data

The figures were digitised from the vector graphics of Kodak's data sheets:

| Sheet | Film |
| --- | --- |
| F-4017 | Tri-X |
| F-4018 | Plus-X |
| F-4043 | T-MAX 400 |
| P-255 (2003) | Technical Pan |
| F-4001 (2018) | T-MAX P3200 |

Two of these needed a decision:

- **Technical Pan** was made for high contrast. Kodak gives D-76 curves at 6 to 12 minutes (contrast index 1.1 to 2.0) and its pictorial results needed TECHNIDOL, a special low-contrast developer the app doesn't have; so it is fitted to the D-76 family and comes out stark. It is rated at 25, the sheet's trial exposure index (its speed point in D-76 at 6 minutes is about 20). Its granularity target is the sheet's 8 in HC-110 at dilution D, about the contrast of D-76 at 8 minutes. It sees red out to 690 nm.
- **T-MAX P3200**: the 2018 sheet's curves sit a decade to the right of the same film's curves in F-4016 (2002, page 26), which would make it slower than T-MAX 400. Kodak's nominal speed is EI 1000, as the 2002 placement gives, so its log H axis is moved one decade lower (`digitise_more.py`). It is rated at EI 3200 and developed for it (the sheet's times at EI 3200; D-76 1+1, not given, gets XTOL 1+1's).

For each film the inputs are:

- the spectral sensitivity (D = 0.3 above D-min curve);
- the D-76 characteristic curves at several times;
- the MTF;
- the reciprocity tables;
- the diffuse rms granularity: 17 for Tri-X, 10 for Plus-X and 10 for T-MAX.

| | curves rms | granularity (sheet) | silver | speed point (net 0.1, D-76) |
| --- | --- | --- | --- | --- |
| Tri-X 400 | 0.030 D | 16.8 (17) | 5.8 g/m² | 321 |
| Plus-X 125 | 0.032 D | 9.9 (10) | 4.0 g/m² | 139 |
| T-MAX 400 | 0.032 D | 10.2 (10) | 4.9 g/m² | 315 |
| Technical Pan | 0.034 D | 8.0 (8) | 3.8 g/m² | 19 |
| T-MAX P3200 | 0.025 D | 17.9 (18) | 4.8 g/m² | 1123 (D-76, 14 min) |

## Running

`digitise_spectral.py` and `digitise_curves.py` (and `digitise_more.py`, for Technical Pan and P3200) read the curves out of the sheets' PDFs (put them in `tools/bw/pdf/`, from Kodak Alaris; they are not in this repo) into `digitised/`. `make_profiles.py` turns those into `data/film_*.json` and `data/paper_vc.json`.

```
python3 tools/bw/make_profiles.py               # film and paper profiles
node tools/bw/fit_kinetics.mjs trix400          # data/kin_trix400.json (Plus-X shares Tri-X's table)
node tools/bw/calibrate_bw.mjs trix400          # data/calib_trix400.json (FRESH=1 to start over; ROUNDS, ITERS)
node tools/make_luts.mjs                        # the viewfinder tables (data/filters.json)
```

The app's `tools/make_labpack.mjs` then builds the GPU lab's tables, including each film's own kinetics and developers and the paper's grades.
