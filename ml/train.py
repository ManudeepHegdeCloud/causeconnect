"""Train lightweight scikit-learn models on exported TrustAid NGO data.

Produces three CPU-friendly .joblib artifacts under ml/artifacts/ plus a transparent
cross-validation report in ml/artifacts/metrics.json:
  1. cause_model.joblib        — multi-label NGO cause classifier (TF-IDF + LogisticRegression)
  2. authenticity_model.joblib — website content authenticity regressor (TF-IDF SVD + numeric signals)
  3. crisis_model.joblib       — crisis relief capability classifier (for well-supported crisis codes)
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import joblib
import numpy as np
from sklearn.compose import ColumnTransformer
from sklearn.decomposition import TruncatedSVD
from sklearn.ensemble import GradientBoostingRegressor, RandomForestRegressor
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression, Ridge
from sklearn.metrics import (
    f1_score,
    hamming_loss,
    mean_absolute_error,
    precision_score,
    r2_score,
    recall_score,
)
from sklearn.model_selection import KFold, cross_val_predict
from sklearn.multiclass import OneVsRestClassifier
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import MultiLabelBinarizer, StandardScaler

from features import (
    CAUSE_CLASSES,
    CRISIS_CODES,
    NUMERIC_FEATURE_COLUMNS,
    build_text_document,
    records_to_dataframe,
)

BASE_DIR = Path(__file__).resolve().parent
DATA_PATH = BASE_DIR / "data" / "ngo_dataset.json"
ARTIFACTS_DIR = BASE_DIR / "artifacts"


def load_dataset(path: Path = DATA_PATH) -> list[dict[str, Any]]:
    with path.open("r", encoding="utf-8") as handle:
        payload = json.load(handle)
    return list(payload.get("records") or [])


def extract_top_cause_terms(
    vectorizer: TfidfVectorizer,
    ovr_classifier: OneVsRestClassifier,
    classes: list[str],
    top_n: int = 8,
) -> dict[str, list[str]]:
    """Extract top weighted n-grams per cause for explainability and reporting."""
    feature_names = vectorizer.get_feature_names_out()
    top_terms: dict[str, list[str]] = {}
    for idx, label in enumerate(classes):
        est = ovr_classifier.estimators_[idx]
        if not hasattr(est, "coef_"):
            continue
        coef = est.coef_.ravel()
        top_indices = np.argsort(coef)[-top_n:][::-1]
        top_terms[label] = [str(feature_names[i]) for i in top_indices if coef[i] > 0]
    return top_terms


def train_cause_model(records: list[dict[str, Any]]) -> tuple[dict[str, Any], dict[str, Any]]:
    """Train multi-label cause classifier on records with scraped text & verified causes."""
    train_rows = [
        r for r in records
        if len(build_text_document(r)) >= 40 and len(r.get("causes") or []) > 0
    ]

    mlb = MultiLabelBinarizer(classes=CAUSE_CLASSES)
    y = mlb.fit_transform([r["causes"] for r in train_rows])
    texts = [build_text_document(r) for r in train_rows]

    active_indices = [i for i in range(len(CAUSE_CLASSES)) if int(y[:, i].sum()) >= 3]
    active_classes = [CAUSE_CLASSES[i] for i in active_indices]
    y_active = y[:, active_indices]

    pipeline = Pipeline(
        [
            (
                "tfidf",
                TfidfVectorizer(
                    ngram_range=(1, 2),
                    max_features=3500,
                    min_df=2,
                    sublinear_tf=True,
                    stop_words="english",
                ),
            ),
            (
                "clf",
                OneVsRestClassifier(
                    LogisticRegression(C=2.0, class_weight="balanced", max_iter=1000, random_state=42)
                ),
            ),
        ]
    )

    n_splits = min(5, max(2, len(train_rows) // 10))
    kf = KFold(n_splits=n_splits, shuffle=True, random_state=42)
    oof_probs = cross_val_predict(pipeline, texts, y_active, cv=kf, method="predict_proba")
    oof_preds = (oof_probs >= 0.50).astype(int)

    per_class_metrics: dict[str, dict[str, Any]] = {}
    for idx, label in enumerate(active_classes):
        per_class_metrics[label] = {
            "support": int(y_active[:, idx].sum()),
            "precision": round(float(precision_score(y_active[:, idx], oof_preds[:, idx], zero_division=0)), 4),
            "recall": round(float(recall_score(y_active[:, idx], oof_preds[:, idx], zero_division=0)), 4),
            "f1": round(float(f1_score(y_active[:, idx], oof_preds[:, idx], zero_division=0)), 4),
        }

    # Fit final production artifact on all eligible records
    pipeline.fit(texts, y_active)

    artifact = {
        "pipeline": pipeline,
        "classes": active_classes,
        "default_threshold": 0.50,
    }
    metrics = {
        "modelType": "TfidfVectorizer(1-2gram) + OneVsRest(LogisticRegression)",
        "samples": len(train_rows),
        "cvFolds": n_splits,
        "microPrecision": round(float(precision_score(y_active, oof_preds, average="micro", zero_division=0)), 4),
        "microRecall": round(float(recall_score(y_active, oof_preds, average="micro", zero_division=0)), 4),
        "microF1": round(float(f1_score(y_active, oof_preds, average="micro", zero_division=0)), 4),
        "macroF1": round(float(f1_score(y_active, oof_preds, average="macro", zero_division=0)), 4),
        "hammingLoss": round(float(hamming_loss(y_active, oof_preds)), 4),
        "perClass": per_class_metrics,
        "topTerms": extract_top_cause_terms(
            pipeline.named_steps["tfidf"],
            pipeline.named_steps["clf"],
            active_classes,
        ),
    }
    return artifact, metrics


def train_authenticity_model(records: list[dict[str, Any]]) -> tuple[dict[str, Any], dict[str, Any]]:
    """Train website authenticity & content depth regressor (0–10 target).

    Only includes AI-evaluated rows (excluding outage rows where Gemini returned 503
    and left aiAuth=0), while assigning 0.0 to confirmed non-NGO websites.
    """
    train_rows: list[dict[str, Any]] = []
    targets: list[float] = []

    for r in records:
        if not r.get("aiEvaluated"):
            continue
        if len(build_text_document(r)) < 30:
            continue
        if r.get("isRealNgoSite") is False:
            score = r.get("aiAuthenticityScore")
            targets.append(float(min(2.0, score) if score is not None else 0.0))
            train_rows.append(r)
        elif r.get("aiAuthenticityScore") is not None:
            targets.append(float(r["aiAuthenticityScore"]))
            train_rows.append(r)

    x_df = records_to_dataframe(train_rows)
    y = np.asarray(targets, dtype=float)

    n_splits = min(5, max(2, len(train_rows) // 12))
    kf = KFold(n_splits=n_splits, shuffle=True, random_state=42)

    def make_preprocessor() -> ColumnTransformer:
        return ColumnTransformer(
            transformers=[
                (
                    "text_svd",
                    Pipeline(
                        [
                            (
                                "tfidf",
                                TfidfVectorizer(
                                    ngram_range=(1, 2),
                                    max_features=2000,
                                    min_df=2,
                                    sublinear_tf=True,
                                    stop_words="english",
                                ),
                            ),
                            ("svd", TruncatedSVD(n_components=12, random_state=42)),
                        ]
                    ),
                    "text",
                ),
                ("num", StandardScaler(), NUMERIC_FEATURE_COLUMNS),
            ],
            remainder="drop",
        )

    candidates = {
        "RidgeRegressor": lambda: Pipeline(
            [("prep", make_preprocessor()), ("reg", Ridge(alpha=12.0))]
        ),
        "RandomForestRegressor": lambda: Pipeline(
            [
                ("prep", make_preprocessor()),
                (
                    "reg",
                    RandomForestRegressor(
                        n_estimators=160,
                        max_depth=6,
                        min_samples_leaf=2,
                        random_state=42,
                    ),
                ),
            ]
        ),
        "GradientBoostingRegressor": lambda: Pipeline(
            [
                ("prep", make_preprocessor()),
                (
                    "reg",
                    GradientBoostingRegressor(
                        n_estimators=100,
                        learning_rate=0.06,
                        max_depth=3,
                        random_state=42,
                    ),
                ),
            ]
        ),
    }

    candidate_scores: dict[str, dict[str, float]] = {}
    best_name = ""
    best_rmse = float("inf")

    for name, builder in candidates.items():
        oof_pred = np.clip(cross_val_predict(builder(), x_df, y, cv=kf), 0.0, 10.0)
        mae = float(mean_absolute_error(y, oof_pred))
        rmse = float(np.sqrt(np.mean((y - oof_pred) ** 2)))
        r2 = float(r2_score(y, oof_pred))
        candidate_scores[name] = {
            "cvMae": round(mae, 4),
            "cvRmse": round(rmse, 4),
            "cvR2": round(r2, 4),
        }
        # RMSE weights large errors on confirmed non-NGOs much better than MAE
        if rmse < best_rmse:
            best_rmse = rmse
            best_name = name

    best_pipeline = candidates[best_name]()
    best_pipeline.fit(x_df, y)

    artifact = {
        "pipeline": best_pipeline,
        "selectedModel": best_name,
        "numericColumns": NUMERIC_FEATURE_COLUMNS,
    }
    metrics = {
        "selectedModel": best_name,
        "samples": len(train_rows),
        "nonNgoNegatives": sum(1 for r in train_rows if r.get("isRealNgoSite") is False),
        "cvFolds": n_splits,
        "targetRange": [0.0, 10.0],
        "bestCvMae": candidate_scores[best_name]["cvMae"],
        "bestCvRmse": candidate_scores[best_name]["cvRmse"],
        "bestCvR2": candidate_scores[best_name]["cvR2"],
        "candidates": candidate_scores,
    }
    return artifact, metrics


def train_crisis_model(records: list[dict[str, Any]]) -> tuple[dict[str, Any], dict[str, Any]]:
    """Train multi-label crisis relief classifier for well-supported crisis codes."""
    eligible = [
        r for r in records
        if len(build_text_document(r)) >= 20 and (r.get("aiEvaluated") or len(r.get("crisisCapabilities") or []) > 0)
    ]

    mlb = MultiLabelBinarizer(classes=CRISIS_CODES)
    y_all = mlb.fit_transform([r.get("crisisCapabilities") or [] for r in eligible])

    active_indices = [i for i in range(len(CRISIS_CODES)) if int(y_all[:, i].sum()) >= 3]
    active_codes = [CRISIS_CODES[i] for i in active_indices]
    y_active = y_all[:, active_indices]
    texts = [build_text_document(r) for r in eligible]

    if not active_codes:
        artifact = {"pipeline": None, "classes": [], "default_threshold": 0.55}
        return artifact, {"samples": len(eligible), "activeCodes": [], "note": "Insufficient crisis positives"}

    pipeline = Pipeline(
        [
            (
                "tfidf",
                TfidfVectorizer(
                    ngram_range=(1, 1),
                    max_features=2000,
                    min_df=1,
                    sublinear_tf=True,
                    stop_words="english",
                ),
            ),
            (
                "clf",
                OneVsRestClassifier(
                    LogisticRegression(C=2.5, class_weight="balanced", max_iter=1000, random_state=42)
                ),
            ),
        ]
    )

    n_splits = min(5, max(2, len(eligible) // 15))
    kf = KFold(n_splits=n_splits, shuffle=True, random_state=42)
    oof_probs = cross_val_predict(pipeline, texts, y_active, cv=kf, method="predict_proba")
    oof_preds = (oof_probs >= 0.45).astype(int)

    per_code: dict[str, dict[str, Any]] = {}
    for idx, code in enumerate(active_codes):
        per_code[code] = {
            "support": int(y_active[:, idx].sum()),
            "precision": round(float(precision_score(y_active[:, idx], oof_preds[:, idx], zero_division=0)), 4),
            "recall": round(float(recall_score(y_active[:, idx], oof_preds[:, idx], zero_division=0)), 4),
            "f1": round(float(f1_score(y_active[:, idx], oof_preds[:, idx], zero_division=0)), 4),
        }

    pipeline.fit(texts, y_active)

    crisis_micro_f1 = round(float(f1_score(y_active, oof_preds, average="micro", zero_division=0)), 4)
    crisis_macro_f1 = round(float(f1_score(y_active, oof_preds, average="macro", zero_division=0)), 4)

    artifact = {
        "pipeline": pipeline,
        "classes": active_codes,
        "default_threshold": 0.45,
        "reliable": crisis_micro_f1 >= 0.20,
    }
    metrics = {
        "modelType": "TfidfVectorizer(1-gram) + OneVsRest(LogisticRegression)",
        "samples": len(eligible),
        "cvFolds": n_splits,
        "activeCodes": active_codes,
        "reliable": crisis_micro_f1 >= 0.20,
        "microF1": crisis_micro_f1,
        "macroF1": crisis_macro_f1,
        "perCode": per_code,
    }
    return artifact, metrics


def main() -> None:
    ARTIFACTS_DIR.mkdir(parents=True, exist_ok=True)
    records = load_dataset()
    if len(records) < 15:
        raise RuntimeError(f"Expected at least 15 exported NGO records, found {len(records)}")

    cause_artifact, cause_metrics = train_cause_model(records)
    auth_artifact, auth_metrics = train_authenticity_model(records)
    crisis_artifact, crisis_metrics = train_crisis_model(records)

    joblib.dump(cause_artifact, ARTIFACTS_DIR / "cause_model.joblib")
    joblib.dump(auth_artifact, ARTIFACTS_DIR / "authenticity_model.joblib")
    joblib.dump(crisis_artifact, ARTIFACTS_DIR / "crisis_model.joblib")

    report = {
        "trainedAt": datetime.now(timezone.utc).isoformat(),
        "totalExportedRecords": len(records),
        "models": {
            "causeClassifier": cause_metrics,
            "authenticityRegressor": auth_metrics,
            "crisisClassifier": crisis_metrics,
        },
    }
    with (ARTIFACTS_DIR / "metrics.json").open("w", encoding="utf-8") as handle:
        json.dump(report, handle, indent=2)

    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
