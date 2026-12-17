# NightWalk NYC: A Night-Time Safety Score for Street Segments

An interactive map that gives every walkable street segment in New York City a **relative night-time safety score**, built from open city data and a Poisson gradient-boosting model.

**Live site:** https://trisha-mohite.github.io/NightWalk-Safety-NYC-/

> **Important:** the score is a ranking of *reported* night-time crime patterns across walkable segments. It is **not** a measure of personal safety.

---

## 1. Introduction

The goal of this project is to give every walkable street segment in New York City a relative night-time safety score. The analysis combines:

- NYPD complaint records from October to December 2025, filtered to 8 pm to 6 am
- 311 street-light complaints from the same period
- MTA subway station locations
- The OpenStreetMap walking network

Each segment receives a predicted crime rate and a percentile-based safety score based on reported crime patterns.

---

## 2. What I Planned and What I Used

### Data sources

| Source | What it contains | How it is used |
|---|---|---|
| NYPD complaint data (`9s4h-37hy`) | 45,814 night-time records, October to December 2025; 15,293 records remain after selecting the seven crime categories and cleaning coordinates. | Used to count selected crimes near each street segment. |
| 311 service requests (`erm2-nwe9`) | 9,606 street-light complaints; 9,213 have usable coordinates. | Counts all complaints within 100 ft of each segment, regardless of status. |
| MTA subway stations (`39hk-dx4f`) | 496 stations with usable coordinates. | Counts stations within 200 ft of each segment. |
| OpenStreetMap walking network | NYC walking-network edges, including roads, footways, steps and paths. | Provides the street-segment dataset, with one row per retained segment. |

### Plan

The outcome is a count of crimes, so the project uses a Poisson modelling approach. Specifically, the model is scikit-learn's `HistGradientBoostingRegressor` with Poisson loss. It builds a sequence of decision trees, where each new tree attempts to improve the predictions made by the previous ones. This allows the model to capture non-linear relationships between street-segment characteristics and crime rates.

The model predicts **crimes per 100 ft**. Segment length is used as an exposure weight during training and evaluation rather than as a predictor. A constant-rate baseline is also used for comparison, estimating the same average crime rate across segments and scaling it according to each segment's length.

### Features

- `highway`: the OpenStreetMap road type (residential, primary, footway, service, steps and so on). If a segment has several tags, the first is used. It is treated as a categorical feature.
- `light_complaints`: the number of 311 street-light complaints within 100 ft of the segment.
- `transit_ct`: the number of subway stations within 200 ft of the segment.
- `x` and `y`: the location of the middle of the segment, in feet.

Segment length is **not** a feature. It is used as the exposure weight.

---

## 3. What Happened

### Data problems found and fixed

- **Crime labels:** the final selection uses seven exact offense labels from the NYPD dataset: ROBBERY, FELONY ASSAULT, ASSAULT 3 & RELATED OFFENSES, GRAND LARCENY, GRAND LARCENY OF MOTOR VEHICLE, RAPE, and MURDER & NON-NEGL. MANSLAUGHTER. These produced 15,293 selected crime records. Assault 3 is a misdemeanor, so the selected categories are not exclusively felonies.
- **Duplicate segments:** the original OpenStreetMap network contained 846,944 eligible edges. Removing 423,548 duplicate pairs with the same endpoints and similar lengths left 423,396 unique street segments. This prevented duplicate street segments from being counted twice.
- **Street-light feature:** initially, only complaints that were still open were counted. This was changed to include all street-light complaints within 100 ft of each segment, regardless of complaint status. After removing records without usable coordinates, 9,213 complaints remained.
- **Segment length cap:** segments shorter than 10 ft or longer than the selected cap were excluded. At a 500 ft cap, 10,605 crimes were matched and 4,688 remained unmatched. At 1,000 ft, 14,144 were matched and 1,149 remained unmatched. Increasing the cap to 2,000 ft matched only 111 additional crimes. Therefore, the 1,000 ft cap was retained.
- **Crime-to-segment matching:** each selected crime was assigned to its nearest retained street segment only if it was within 50 ft. The final matching process assigned 14,144 crimes to street segments, leaving 1,149 unmatched.

### Why the target is crimes per 100 ft

Street segments have different lengths, so comparing raw crime counts would give longer segments more opportunity to accumulate crimes. To address this, the target was converted into crimes per 100 ft using the formula:

```
crimes_per_100ft = crime_count / (length_ft / 100)
```

Segment length was then used as the sample weight (exposure) during model training and evaluation. This allows the model to learn crime rates while accounting for differences in segment length, without allowing length itself to dominate the predictions.

### Final numbers

| Metric | Final value |
|---|---:|
| Total street segments | 423,396 |
| Selected crimes | 15,293 |
| Crimes matched within 50 ft | 14,144 |
| Crimes unmatched | 1,149 |
| Segments with zero crimes | 97.76% |
| Training rows | 338,716 |
| Testing rows | 84,680 |
| Model Poisson deviance | 0.1871 |
| Baseline Poisson deviance | 0.2233 |
| Improvement over baseline | 16.2% |
| Model MAE | 0.0580 |
| Baseline MAE | 0.0623 |
| Always-zero prediction MAE | 0.0318 |

---

## 4. Figures and What They Show

### Crime histogram

The final dataset contains 423,396 street segments. Of these, 413,907 (97.76%) have zero matched crimes, while a relatively small number have higher crime counts. This shows that the crime distribution is highly concentrated around zero, which is important when interpreting the model's predictions and evaluation results.

### Crime by road type

Busways have the highest observed crime rate at 0.1025 crimes per 100 ft, followed by secondary roads at 0.0923 and primary roads at 0.0763. However, busways account for only 35 segments and 6 matched crimes, so this result should be interpreted cautiously. Footways have a lower rate of 0.0168 crimes per 100 ft but account for the largest number of matched crimes (7,832), representing approximately 55.4% of all matched crimes. This reflects their much greater representation and total length in the dataset.

| Road type | Street segments | Matched crimes | Crime rate (per 100 ft) |
|---|---:|---:|---:|
| Busway | 35 | 6 | 0.102452 |
| Secondary | 7,038 | 940 | 0.092269 |
| Primary | 5,409 | 556 | 0.076318 |
| Tertiary | 6,254 | 561 | 0.058455 |
| Secondary link | 284 | 17 | 0.056485 |
| Living street | 165 | 8 | 0.041226 |
| Residential | 53,665 | 3,649 | 0.040341 |
| Trunk | 385 | 24 | 0.031093 |
| Pedestrian | 1,215 | 56 | 0.029501 |
| Unclassified | 1,450 | 64 | 0.024242 |
| Tertiary link | 155 | 3 | 0.019753 |
| Primary link | 337 | 10 | 0.019344 |
| Footway | 291,020 | 7,832 | 0.016801 |
| Steps | 2,690 | 17 | 0.006986 |
| Service | 51,382 | 393 | 0.006710 |
| Path | 1,323 | 8 | 0.002943 |
| Elevator | 9 | 0 | 0.000000 |
| Demolished | 1 | 0 | 0.000000 |
| Track | 321 | 0 | 0.000000 |
| Corridor | 44 | 0 | 0.000000 |
| Trunk link | 59 | 0 | 0.000000 |
| Bridleway | 155 | 0 | 0.000000 |

### Permutation importance

Permutation importance measures how much the model's performance worsens when an individual feature is shuffled.

| Feature | Importance |
|---|---:|
| `x` (location) | 0.029688 |
| `highway` (road type) | 0.022181 |
| `y` (location) | 0.012079 |
| `transit_ct` (subway stations) | 0.001461 |
| `light_complaints` (street-light complaints) | 0.000389 |

Location and road type contribute most strongly to the model's predictions, while subway station counts and street-light complaints contribute comparatively little. These results describe the model's reliance on the available features, rather than proving that lighting or public transport have no relationship with crime.

---

## 5. Conclusion

### What the results mean

The model achieves a Poisson deviance of 0.1871 on the held-out test dataset, compared with 0.2233 for the constant-rate baseline, representing a **16.2% improvement**. The permutation importance results show that location (x and y) and road type (highway) contribute most strongly to the predictions, while street-light complaints and subway station counts contribute comparatively little.

The always-zero prediction achieves a lower MAE than the model, partly because 97.76% of the street segments have zero matched crimes. This demonstrates why MAE alone is not sufficient to evaluate the model's ability to distinguish between segments with different crime patterns.

Overall, the model identifies relative patterns in reported night-time crime across walkable street segments rather than measuring actual personal safety.

### Limitations

- 55.4% of matched crimes fall on footway segments, so scores are per walkable segment and not per street.
- 1,149 selected crimes were not within 50 ft of a retained street segment and were not matched.
- 311 complaints reflect reporting behavior, not actual light conditions.
- Only 3 months of data (October to December 2025).
- Random train/test split: neighbouring segments can appear in both sets, so the score may be optimistic.
- The safety score is a percentile rank, not a personal safety measure.

### Horizons

- Test on a held-out future month. Train on Oct-Nov and test on Dec. This is a fairer check than a random split, which lets neighbouring segments leak between train and test.
- Evaluate by neighborhood or borough. Hold out whole areas to see whether the model works in places it has never seen.
- Compare other model types.

---

## 6. From model to score

1. The trained model predicts a crime rate for every segment (`predicted_rate`).
2. All 423,396 segments are ranked by that rate, giving a risk percentile from 0 to 100.
3. The **safety score** is `100 - risk percentile`.

A score of 30 means the segment is riskier than 70% of all segments. On the map, **green is the lowest risk, then yellow and orange, and red is the highest risk**.

---

## 7. The website

The map is a static site (no server code) hosted on GitHub Pages. It has two tabs, **Map** and **Process**, in a single page.

- **Map tab:** all 423,396 segments coloured by safety score. Hover a street for its name and score, rest on it for a few seconds to highlight the whole street, and click a segment for its length, crimes, light complaints, nearby stations, predicted rate and score. Search by street name; results show the neighbourhood.
- **Process tab:** a step-by-step explanation of the data, cleaning, model and evaluation.
- **Street names:** most footways have no name in OpenStreetMap, so unnamed segments take the name of the parallel named street within about 30 metres (for example "Footway along West 34th Street").

### Repository structure

```
index.html              the whole site (Map and Process tabs)
ref-empire-state.png    skyline drawing in the header
css/main.css            styles
js/main.js              map, search and interaction code
lib/                    MapLibre GL and PMTiles libraries
tiles/segments.pmtiles  vector tiles for all 423,396 segments
data/results.json       model results shown on the page
data/street_index.json  search index (street stretches and neighbourhoods)
data/segment_names.json derived names for unnamed segments
data/places.json        neighbourhood, park and water labels
*.ipynb                 analysis notebooks
```

### Run it locally

The tile file needs a server that supports range requests, so use `http-server` rather than opening the file directly or using `python -m http.server`:

```bash
npx http-server -p 8000
```

Then open http://localhost:8000. An internet connection is needed for the base map and fonts.

---

## Data and credits

- NYPD Complaint Data (`9s4h-37hy`), NYC Open Data
- NYC 311 Street Light Conditions (`erm2-nwe9`), NYC Open Data
- MTA Subway Stations (`39hk-dx4f`), NYC Open Data
- OpenStreetMap contributors (ODbL)
- Base map: OpenFreeMap. Mapping libraries: MapLibre GL JS and PMTiles
- Neighbourhood boundaries: public NYC neighbourhood polygons from GitHub (`HodgesWardElliott/custom-nyc-neighborhoods`)
- Fonts: Archivo, Inter and IBM Plex Mono (Google Fonts)

---

## AI Use and Methodology

Since Poisson regression was a modelling approach that had not been covered in class, I used an LLM as a learning and development aid to understand the methodology and establish an initial structure for the notebook and model. The AI assistance helped me understand how the modelling approach could be applied to count-based crime data and how the different stages of the analysis could be organised.

The initial structure was then developed using the actual NYC datasets, with the data-cleaning process, spatial joins, feature construction, model training and evaluation carried out through the project workflow. I reviewed the outputs and refined the methodology and analytical decisions based on the results. The final reported figures, model performance metrics and interpretations are based on the final executed notebook.
