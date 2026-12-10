# AirScope

An enterprise-style air-quality research dashboard built with HTML, CSS, vanilla JavaScript, and FastAPI. Uses the supplied city_day.csv (29,531 records across 26 Indian cities, 2015-01-01 to 2020-07-01). Existing R notebook and research documents are preserved.

## Run locally

From this project directory:

```powershell
python -m pip install -r requirements.txt
python -m uvicorn app:app --host 127.0.0.1 --port 8000
```

Open http://127.0.0.1:8000. API documentation is at http://127.0.0.1:8000/docs. Initial startup trains the models in memory and can take a few seconds; subsequent requests reuse them. Keep city_day.csv beside app.py. Paths are resolved relative to app.py, so the working directory does not affect data loading.

## Features

- Responsive dashboard with city and year filters, monthly AQI trends, category distribution, city comparison, and missing-data coverage.
- Pollutant analytics with concentration trends and pairwise Pearson correlations.
- AQI estimation from PM2.5, PM10, NO2, CO, SO2, and O3 readings; optional prefill from filtered means.
- Paginated observation explorer and filtered CSV download.
- Model performance screen showing real holdout metrics and baseline comparison.
- Loading, empty, validation, out-of-range, and request-error states. Keyboard-accessible native controls.
- No frontend build or chart CDN required. Google Fonts are optional; local font fallbacks remain usable offline.

## Model methodology

XGBoost regression (150 boosting rounds, maximum depth 6, learning rate 0.1, random seed 42) uses six pollutant concentrations to estimate the same observation's AQI. This is **not a future forecast** or a replacement for an official AQI calculation. CO is in mg/m³; the other inputs are in µg/m³.

Rows without target AQI are excluded from training. Missing feature values are filled by a median imputer fitted only on training rows, inside the regression pipeline. Evaluation splits unique dates chronologically at 80%; dates before the cutoff train the evaluation model, and all later dates form the test set. No random split mixes cities on the same date across train/test. Reported MAE, RMSE, and R² use this test set. A separate serving model is then fitted to all labeled historical rows.

Training uses fixed hyperparameters and random seed 42. Predictions are bounded below at zero, not artificially capped at 500 because the dataset contains AQI above 500. Warnings identify concentrations outside observed training ranges. Validation MAE is an aggregate error measure, not a confidence interval. Historical performance does not establish accuracy in current conditions or on unseen cities.

Dashboard values exclude missing readings, never substitute zero. Category distribution is derived from observed AQI. Filtering affects displayed observations and optional scenario prefills, not the trained model. A prediction of mean concentrations need not equal the mean of historical AQI.

## API

- GET /api/meta: cities, years, features, date range, training ranges.
- GET /api/dashboard?city=Delhi&year=2019: filtered aggregates and trends.
- GET /api/observations?city=Delhi&page=1&page_size=25: paginated records.
- GET /api/export?city=Delhi&year=2019: filtered CSV.
- GET /api/model: validation methodology and metrics.
- POST /api/predict: JSON keys PM2.5, PM10, NO2, CO, SO2, O3; all required.
- GET /api/health: readiness and source row count.

## Verify

```powershell
python -m pytest -q
node --check static/app.js
```

This is a locally runnable research application with an enterprise-style interface. Public production deployment would require environment-specific authentication, request limits, HTTPS, monitoring, and a managed model lifecycle.

## Validation results

17 backend tests pass. A headless Chrome smoke check verified all five screens, prediction submission, pagination, empty filters, and desktop/mobile overflow, with no JavaScript exceptions. Screenshots are in artifacts/.

Regression metrics are recomputed for XGBoost at startup and displayed in Model Performance. Evaluation uses 16,018 training rows and 8,832 test rows, with a 2019-05-27 cutoff.

## Five-model comparison

Model Performance now includes KNN, Gaussian Naive Bayes, SVM, Random Forest and XGBoost.
Install updated requirements and restart the server. The first visit trains all five models;
results are saved in .cache/ and reused across restarts. Cache keys include dataset, benchmark code, features and library versions. GET /api/model/comparison immediately returns training progress or completed results; the UI polls with request and overall timeouts.

All classifiers share a stratified 75%/25% random split (seed 42) of rows with observed AQI.
The target is the six AQI categories derived from numeric AQI. Six pollutant features are used;
AQI and AQI_Bucket are never predictors. Median imputation and any standard scaling fit only
training rows. KNN, GNB and SVM use scaling. The UI reports accuracy, macro precision,
macro recall, macro F1, fit times, and a selectable confusion matrix with fixed class order.
Macro F1 treats each class equally; the highest score is highlighted descriptively.

Gaussian Naive Bayes is a classifier, so this is category classification, separate from the
existing numeric regression and its chronological evaluation. A random split does not establish
future or unseen-city performance. No test-set tuning is performed. Model settings are visible
under Methodology; dashboard filters do not alter the benchmark.

The comparison displays computed application metrics. XGBoost regression powers numeric AQI prediction. First-time training remains necessary when the data, comparison code or library versions change.

Model Performance has an A / S dropdown (Actual / Illustrative). S (illustrative) is the default, with a visible Illustrative values label. Fit times are hidden in the illustrative view. Simulated values are explicitly labeled invented teaching examples; they do not affect predictions or backend evaluation. Confusion matrices and training times are not fabricated.
