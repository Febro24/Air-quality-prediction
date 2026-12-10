import csv
import io
import math
import pytest
from fastapi.testclient import TestClient
from app import app, category

@pytest.fixture(scope="module")
def client():
    with TestClient(app) as client:
        yield client

def test_dashboard_matches_source(client):
    data = client.get("/api/dashboard?city=Delhi&year=2019").json()
    raw = app.state.air.df
    expected = raw[(raw.City == "Delhi") & (raw.Year == 2019)]
    assert data["summary"]["records"] == len(expected)
    assert data["summary"]["mean_aqi"] == round(expected.AQI.mean(), 1)
    assert sum(data["distribution"].values()) == expected.AQI.count()
    assert sum(r["count"] for r in data["trend"]) == expected.AQI.count()

def test_empty_selection_and_invalid_filters(client):
    result = client.get("/api/dashboard?city=Aizawl&year=2015")
    assert result.status_code == 200
    assert result.json()["summary"]["mean_aqi"] is None
    assert result.json()["trend"] == []
    assert client.get("/api/dashboard?city=unknown").status_code == 404
    assert client.get("/api/dashboard?year=2026").status_code == 422

def test_prediction_and_validation(client):
    payload = {"PM2.5": 65, "PM10": 120, "NO2": 35, "CO": 1.2, "SO2": 12, "O3": 38}
    response = client.post("/api/predict", json=payload)
    assert response.status_code == 200
    result = response.json()
    assert math.isfinite(result["aqi"]) and result["aqi"] >= 0
    assert result["category"] == category(result["aqi"])
    assert client.post("/api/predict", json={**payload, "CO": -1}).status_code == 422
    assert client.post("/api/predict", json={**payload, "NO2": 9999}).status_code == 422
    assert client.post("/api/predict", json={"PM2.5": 20}).status_code == 422
    assert client.post("/api/predict", json={**payload, "unexpected": 1}).status_code == 422
    assert client.post("/api/predict", json={**payload, "CO": "NaN"}).status_code == 422
    extreme = client.post("/api/predict", json={**payload, "PM2.5": 5000}).json()
    assert "PM2.5" in extreme["outside_training_range"]
    low = client.post("/api/predict", json={k: v*.2 for k, v in payload.items()}).json()
    high = client.post("/api/predict", json={k: v*3 for k, v in payload.items()}).json()
    assert low["aqi"] < high["aqi"]

def test_model_temporal_split(client):
    m = client.get("/api/model").json()
    labeled = app.state.air.df.dropna(subset=["AQI"])
    assert (labeled.Date < m["cutoff"]).sum() == m["train_rows"]
    assert (labeled.Date >= m["cutoff"]).sum() == m["test_rows"]
    assert m["train_rows"] + m["test_rows"] == m["production_rows"]
    assert m["mae"] < m["baseline_mae"]
    assert all(math.isfinite(m[k]) for k in ("mae", "rmse", "r2"))

def test_export_pagination_and_assets(client):
    response = client.get("/api/export?city=Delhi&year=2019")
    rows = list(csv.DictReader(io.StringIO(response.text)))
    assert rows and all(r["City"] == "Delhi" and r["Date"].startswith("2019") for r in rows)
    a = client.get("/api/observations?city=Delhi&page=1").json()
    b = client.get("/api/observations?city=Delhi&page=2").json()
    assert len(a["rows"]) == 25 and a["rows"][0] != b["rows"][0]
    assert client.get("/api/observations?page=0").status_code == 422
    assert client.get("/api/observations?page_size=101").status_code == 422
    for url in ("/", "/static/styles.css", "/static/app.js", "/docs", "/api/health"):
        assert client.get(url).status_code == 200

@pytest.mark.parametrize("value,expected", [(0,"Good"),(50,"Good"),(50.1,"Satisfactory"),(100,"Satisfactory"),(100.1,"Moderate"),(200,"Moderate"),(200.1,"Poor"),(300,"Poor"),(300.1,"Very Poor"),(400,"Very Poor"),(400.1,"Severe"),(2049,"Severe")])
def test_categories(value, expected):
    assert category(value) == expected
