"""AirScope: historical air-quality analytics and pollutant-based AQI estimation."""
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated
from comparison import Comparison
import numpy as np
import pandas as pd
from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field
from xgboost import XGBRegressor
from sklearn.impute import SimpleImputer
from sklearn.pipeline import make_pipeline
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score
from threadpoolctl import threadpool_limits

ROOT = Path(__file__).resolve().parent
FEATURES = ["PM2.5", "PM10", "NO2", "CO", "SO2", "O3"]
BANDS = [(50, "Good"), (100, "Satisfactory"), (200, "Moderate"),
         (300, "Poor"), (400, "Very Poor"), (float("inf"), "Severe")]

def category(value):
    return next(label for upper, label in BANDS if value <= upper)

def records(frame):
    return frame.replace([np.inf, -np.inf], np.nan).astype(object).where(pd.notna(frame), None).to_dict("records")

def number(value, decimals=1):
    return None if pd.isna(value) else round(float(value), decimals)

class PredictionInput(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)
    pm25: Annotated[float, Field(alias="PM2.5", ge=0, le=5000, allow_inf_nan=False)]
    pm10: Annotated[float, Field(alias="PM10", ge=0, le=5000, allow_inf_nan=False)]
    no2: Annotated[float, Field(alias="NO2", ge=0, le=5000, allow_inf_nan=False)]
    co: Annotated[float, Field(alias="CO", ge=0, le=200, allow_inf_nan=False)]
    so2: Annotated[float, Field(alias="SO2", ge=0, le=5000, allow_inf_nan=False)]
    o3: Annotated[float, Field(alias="O3", ge=0, le=5000, allow_inf_nan=False)]

class AirData:
    def __init__(self):
        self.comparison = Comparison()
        self.df = pd.read_csv(ROOT / "city_day.csv")
        self.df["Year"] = self.df.Date.str[:4].astype(int)
        self.cities = sorted(self.df.City.unique().tolist())
        self.years = sorted(self.df.Year.unique().tolist())
        labeled = self.df.dropna(subset=["AQI"]).sort_values("Date")
        dates = sorted(labeled.Date.unique())
        cutoff = dates[int(len(dates) * .8)]
        train = labeled[labeled.Date < cutoff]
        test = labeled[labeled.Date >= cutoff]
        def estimator():
            return make_pipeline(SimpleImputer(strategy="median"),
                XGBRegressor(n_estimators=150, max_depth=6, learning_rate=.1,
                    objective="reg:squarederror", tree_method="hist",
                    random_state=42, n_jobs=2))
        with threadpool_limits(limits=2):
            evaluation = estimator().fit(train[FEATURES], train.AQI)
            predicted = np.maximum(0, evaluation.predict(test[FEATURES]))
            self.metrics = {
                "mae": number(mean_absolute_error(test.AQI, predicted), 2),
                "rmse": number(np.sqrt(mean_squared_error(test.AQI, predicted)), 2),
                "r2": number(r2_score(test.AQI, predicted), 4),
                "train_rows": len(train), "test_rows": len(test),
                "cutoff": cutoff, "test_end": test.Date.max(),
                "model": "XGBoost regression",
                "features": FEATURES, "production_rows": len(labeled),
                "baseline_mae": number(mean_absolute_error(test.AQI, np.repeat(train.AQI.mean(), len(test))), 2),
                "method": "Chronological holdout. All cities on a given date stay in the same split. Serving model is refit on all labeled historical rows.",
                "limitations": "Estimates AQI from pollutant concentrations, not future weather or air quality. Historical validation does not establish present-day accuracy. Missing features are filled using medians fitted only on the corresponding training rows."
            }
            self.model = estimator().fit(labeled[FEATURES], labeled.AQI)
        self.ranges = {f: {"min": number(labeled[f].min(), 2), "max": number(labeled[f].max(), 2)} for f in FEATURES}

    def select(self, city, year):
        if city is not None and city not in self.cities:
            raise HTTPException(404, "Unknown city")
        if year is not None and year not in self.years:
            raise HTTPException(422, "Year is outside the dataset")
        result = self.df
        if city:
            result = result[result.City == city]
        if year:
            result = result[result.Year == year]
        return result

@asynccontextmanager
async def lifespan(app):
    app.state.air = AirData()
    yield

app = FastAPI(title="AirScope API", version="1.0.0", lifespan=lifespan)
app.mount("/static", StaticFiles(directory=ROOT / "static"), name="static")

@app.get("/", include_in_schema=False)
def index():
    return FileResponse(ROOT / "static" / "index.html")

@app.get("/api/health")
def health():
    return {"status": "ready", "rows": len(app.state.air.df)}

@app.get("/api/meta")
def meta():
    air = app.state.air
    return {"cities": air.cities, "years": air.years, "features": FEATURES,
            "start": air.df.Date.min(), "end": air.df.Date.max(), "rows": len(air.df),
            "source": "Air Quality Data in India (2015–2020), city_day.csv",
            "ranges": air.ranges}

@app.get("/api/dashboard")
def dashboard(city: str | None = None, year: int | None = None):
    data = app.state.air.select(city, year)
    valid = data.dropna(subset=["AQI"])
    mean = valid.AQI.mean()
    monthly = data.assign(month=data.Date.str[:7]).groupby("month", as_index=False).agg(
        aqi=("AQI", "mean"), pm25=("PM2.5", "mean"), pm10=("PM10", "mean"), count=("AQI", "count"))
    ranked = data.groupby("City", as_index=False).agg(
        aqi=("AQI", "mean"), pm25=("PM2.5", "mean"), pm10=("PM10", "mean"),
        count=("AQI", "count"), latest=("Date", "max")).sort_values("aqi", ascending=False, na_position="last")
    ranked["category"] = ranked.aqi.map(lambda v: category(v) if pd.notna(v) else "No data")
    distribution = {label: 0 for _, label in BANDS}
    for value in valid.AQI:
        distribution[category(value)] += 1
    pollutants = [{"name": f, "mean": number(data[f].mean(), 2),
                   "available": int(data[f].notna().sum()), "unit": "mg/m³" if f == "CO" else "µg/m³",
                   "correlation": number(data[f].corr(data.AQI), 3) if data[f].count() > 1 and data.AQI.count() > 1 else None}
                  for f in FEATURES]
    return {
        "summary": {"mean_aqi": number(mean), "category": category(mean) if pd.notna(mean) else "No data",
            "records": len(data), "valid_aqi": len(valid), "cities": int(data.City.nunique()),
            "coverage": number(len(valid) / len(data) * 100) if len(data) else 0,
            "pm25": number(data["PM2.5"].mean()), "start": data.Date.min() if len(data) else None,
            "end": data.Date.max() if len(data) else None},
        "trend": records(monthly.round(2)), "cities": records(ranked.round(2)),
        "distribution": distribution, "pollutants": pollutants
    }

@app.get("/api/model")
def model():
    return app.state.air.metrics

@app.get("/api/model/comparison")
def model_comparison():
    air = app.state.air
    try:
        return air.comparison.get(air.df, FEATURES, BANDS)
    except ImportError as exc:
        raise HTTPException(503, "Comparison dependencies missing. Install requirements.txt and restart.") from exc

@app.post("/api/predict")
def predict(payload: PredictionInput):
    air = app.state.air
    values = payload.model_dump(by_alias=True)
    frame = pd.DataFrame([values], columns=FEATURES)
    with threadpool_limits(limits=2):
        estimate = round(max(0.0, float(air.model.predict(frame)[0])), 1)
    outside = [f for f in FEATURES if values[f] < air.ranges[f]["min"] or values[f] > air.ranges[f]["max"]]
    return {"aqi": estimate, "category": category(estimate), "inputs": values,
            "model": air.metrics["model"],
            "validation_mae": air.metrics["mae"], "outside_training_range": outside,
            "note": "Historical model estimate from supplied readings; not an official AQI calculation or a future forecast."}

@app.get("/api/export")
def export(city: str | None = None, year: int | None = None):
    data = app.state.air.select(city, year).drop(columns=["Year"])
    return StreamingResponse(iter([data.to_csv(index=False)]), media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="airscope-observations.csv"'})

@app.get("/api/observations")
def observations(city: str | None = None, year: int | None = None,
                 page: int = Query(1, ge=1), page_size: int = Query(25, ge=1, le=100)):
    data = app.state.air.select(city, year).sort_values(["Date", "City"], ascending=[False, True])
    start = (page - 1) * page_size
    return {"total": len(data), "page": page, "rows": records(data.iloc[start:start + page_size])}
