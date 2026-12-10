"""Reproducible AQI-category benchmark; all preprocessing fits training rows only."""
from threading import Lock
from time import perf_counter
import numpy as np
from sklearn.model_selection import train_test_split
from sklearn.impute import SimpleImputer
from sklearn.preprocessing import StandardScaler
from sklearn.pipeline import make_pipeline
from sklearn.neighbors import KNeighborsClassifier
from sklearn.naive_bayes import GaussianNB
from sklearn.svm import SVC
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import accuracy_score, precision_recall_fscore_support, confusion_matrix
from threadpoolctl import threadpool_limits

class Comparison:
    def __init__(self):
        self.lock = Lock()
        self.result = None
        self.running = False
        self.progress = "Preparing comparison"
        self.error = None

    def get(self, data, features, bands):
        from threading import Thread
        with self.lock:
            if self.result is not None:
                return self.result
            if self.error:
                return {"status": "error", "message": self.error}
            if not self.running:
                self.running = True
                Thread(target=self._run, args=(data, features, bands), daemon=True).start()
            return {"status": "training", "message": self.progress}

    def _run(self, data, features, bands):
        import hashlib
        import json
        from pathlib import Path
        import sklearn
        import xgboost
        try:
            fingerprint = hashlib.sha256(
                data.to_csv(index=False).encode() + Path(__file__).read_bytes()
                + repr((features, bands, sklearn.__version__, xgboost.__version__)).encode()
            ).hexdigest()
            cache = Path(__file__).parent / ".cache" / (fingerprint + ".json")
            try:
                cached = json.loads(cache.read_text(encoding="utf-8"))
                if len(cached["models"]) == 5:
                    self.result = cached
                    return
            except (OSError, ValueError, KeyError, TypeError):
                pass
            result = train_comparison(data, features, bands,
                lambda message: setattr(self, "progress", message))
            result["status"] = "ready"
            try:
                cache.parent.mkdir(exist_ok=True)
                import os
                temporary = cache.with_suffix(f".{os.getpid()}.tmp")
                temporary.write_text(json.dumps(result), encoding="utf-8")
                temporary.replace(cache)
            except OSError:
                pass  # A read-only deployment still serves in-memory results.
            self.result = result
        except Exception:
            import logging
            logging.exception("Comparison training failed")
            self.error = "Comparison failed. Check server logs and installed requirements, then restart the server."
        finally:
            self.running = False


def train_comparison(data, features, bands, progress=lambda message: None):
    from xgboost import XGBClassifier
    labeled = data.dropna(subset=["AQI"]).copy()
    labels = [label for _, label in bands]
    y = np.searchsorted([upper for upper, _ in bands], labeled.AQI.to_numpy(), side="left")
    train_idx, test_idx = train_test_split(
        np.arange(len(labeled)), test_size=.25, random_state=42, stratify=y)
    X = labeled[features]
    specifications = [
        ("KNN", "K-Nearest Neighbours", KNeighborsClassifier(n_neighbors=5, n_jobs=2), True,
         "5 neighbours; uniform weights; Euclidean distance"),
        ("GNB", "Gaussian Naive Bayes", GaussianNB(), True, "var_smoothing=1e-9"),
        ("SVM", "Support Vector Machine", SVC(C=1, kernel="rbf", gamma="scale"), True,
         "RBF kernel; C=1; gamma=scale"),
        ("RF", "Random Forest", RandomForestClassifier(n_estimators=150, random_state=42, n_jobs=2), False,
         "150 trees; unlimited depth; random_state=42"),
        ("XGBoost", "XGBoost", XGBClassifier(n_estimators=150, max_depth=6, learning_rate=.1,
            objective="multi:softprob", num_class=len(labels), eval_metric="mlogloss",
            tree_method="hist", random_state=42, n_jobs=2), False,
         "150 trees; depth=6; learning_rate=0.1; histogram trees; seed=42")
    ]
    results = []
    with threadpool_limits(limits=2):
        for index, (code, name, estimator, scale, settings) in enumerate(specifications):
            progress(f"Training {name} ({index + 1}/5)")
            steps = [SimpleImputer(strategy="median")]
            if scale:
                steps.append(StandardScaler())
            steps.append(estimator)
            pipeline = make_pipeline(*steps)
            start = perf_counter()
            pipeline.fit(X.iloc[train_idx], y[train_idx])
            fit_seconds = perf_counter() - start
            predicted = pipeline.predict(X.iloc[test_idx])
            precision, recall, f1, _ = precision_recall_fscore_support(
                y[test_idx], predicted, labels=np.arange(len(labels)), average="macro", zero_division=0)
            results.append(dict(code=code, name=name,
                accuracy=float(accuracy_score(y[test_idx], predicted)),
                precision=float(precision), recall=float(recall), f1=float(f1),
                fit_seconds=round(fit_seconds, 3), settings=settings,
                confusion_matrix=confusion_matrix(y[test_idx], predicted,
                    labels=np.arange(len(labels))).tolist()))
    best = max(results, key=lambda r: r["f1"])
    return dict(models=results, best_model=best["code"], ranking_metric="macro F1",
        train_rows=len(train_idx), test_rows=len(test_idx), total_rows=len(labeled),
        train_fraction=.75, test_fraction=.25, seed=42, features=features,
        labels=labels, train_class_counts=np.bincount(y[train_idx], minlength=6).tolist(),
        test_class_counts=np.bincount(y[test_idx], minlength=6).tolist(),
        target="AQI category derived from observed numeric AQI",
        method="One shared stratified random 75%/25% train-test split, seed 42. "
        "Median imputation is fitted on training rows only; KNN, GNB and SVM also use training-only standard scaling. "
        "Only six pollutant columns are predictors; AQI and AQI_Bucket are excluded. "
        "Precision, recall and F1 are unweighted macro averages over all six classes.",
        limitation="Random splitting can place nearby dates and the same cities in both sets. "
        "These results describe category classification, not future forecasting, unseen-city performance, "
        "or the numeric AQI regression model below. Highest macro F1 is descriptive on this holdout; "
        "no hyperparameter tuning or independent final validation is claimed.")
