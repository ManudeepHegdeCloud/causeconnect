"""Lightweight FastAPI microservice serving TrustAid's trained scikit-learn models.

Run from ml/:
  uvicorn service:app --host 127.0.0.1 --port 8001
"""

from __future__ import annotations

import json
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import joblib
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from features import build_text_document, extract_numeric_row, records_to_dataframe

BASE_DIR = Path(__file__).resolve().parent
ARTIFACTS_DIR = BASE_DIR / "artifacts"


class PredictRequest(BaseModel):
    ngoName: str = ""
    address: str = ""
    siteTitle: str = ""
    metaDescription: str = ""
    missionStatement: str = ""
    aboutExcerpt: str = ""
    leadershipNotes: str = ""
    rawText: str = ""
    impactStats: list[str] = Field(default_factory=list)
    discoveredPageLabels: list[str] = Field(default_factory=list)
    isHttps: bool = False
    foundedYear: int | None = None
    hasAnnualReport: bool = False
    hasTeamPage: bool = False
    hasFinancialPage: bool = False
    hasDonateUrl: bool = False
    hasVolunteerUrl: bool = False
    hasAnnualReportUrl: bool = False
    hasTeamUrl: bool = False
    hasEmail: bool = False
    phoneCount: int = 0
    hasContactAddress: bool = False
    socialCount: int = 0
    discoveredPagesCount: int = 0
    has80G: bool = False
    has12A: bool = False
    hasFcra: bool = False
    hasCsr1: bool = False
    hasDarpan: bool = False
    hasEntityReg: bool = False
    googleRating: float | None = None
    googleReviewCount: int = 0


class ModelRegistry:
    def __init__(self) -> None:
        self.cause_bundle: dict[str, Any] | None = None
        self.auth_bundle: dict[str, Any] | None = None
        self.crisis_bundle: dict[str, Any] | None = None
        self.metrics: dict[str, Any] = {}

    def load(self) -> None:
        cause_path = ARTIFACTS_DIR / "cause_model.joblib"
        auth_path = ARTIFACTS_DIR / "authenticity_model.joblib"
        crisis_path = ARTIFACTS_DIR / "crisis_model.joblib"
        metrics_path = ARTIFACTS_DIR / "metrics.json"

        self.cause_bundle = joblib.load(cause_path) if cause_path.exists() else None
        self.auth_bundle = joblib.load(auth_path) if auth_path.exists() else None
        self.crisis_bundle = joblib.load(crisis_path) if crisis_path.exists() else None
        if metrics_path.exists():
            with metrics_path.open("r", encoding="utf-8") as handle:
                self.metrics = json.load(handle)
        else:
            self.metrics = {}

    @property
    def is_ready(self) -> bool:
        return bool(self.cause_bundle and self.auth_bundle)


registry = ModelRegistry()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    registry.load()
    yield


app = FastAPI(
    title="TrustAid Python ML Service",
    version="1.0.0",
    description="Lightweight CPU scikit-learn microservice for NGO cause classification, crisis relief tagging, and authenticity scoring.",
    lifespan=lifespan,
)


@app.get("/health")
def health() -> dict[str, Any]:
    loaded = sum(
        1 for b in (registry.cause_bundle, registry.auth_bundle, registry.crisis_bundle) if b is not None
    )
    return {
        "status": "ok" if registry.is_ready else "degraded",
        "service": "trustaid-ml",
        "modelsLoaded": registry.is_ready,
        "artifactCount": loaded,
        "trainedAt": registry.metrics.get("trainedAt"),
    }


@app.get("/metrics")
def get_metrics() -> dict[str, Any]:
    if not registry.metrics:
        raise HTTPException(status_code=404, detail="ML training metrics not found. Run ml/train.py first.")
    return registry.metrics


@app.post("/reload")
def reload_models() -> dict[str, Any]:
    registry.load()
    return health()


@app.post("/predict")
def predict(payload: PredictRequest) -> dict[str, Any]:
    if not registry.is_ready:
        raise HTTPException(status_code=503, detail="ML model artifacts not loaded.")

    record = payload.model_dump()
    doc_text = build_text_document(record)
    numeric = extract_numeric_row(record)
    has_commercial_only = (
        numeric["commercial_keyword_count"] > 0 and numeric["ngo_keyword_count"] == 0
    )

    # 1. Cause classification
    cause_probs_map: dict[str, float] = {}
    predicted_causes: list[str] = []
    if registry.cause_bundle and doc_text:
        classes: list[str] = registry.cause_bundle["classes"]
        threshold = float(registry.cause_bundle.get("default_threshold", 0.50))
        tfidf = registry.cause_bundle["pipeline"].named_steps["tfidf"]
        vocab_hits = int(tfidf.transform([doc_text]).nnz)
        probs = registry.cause_bundle["pipeline"].predict_proba([doc_text])[0]
        scored = sorted(zip(classes, probs), key=lambda pair: float(pair[1]), reverse=True)
        cause_probs_map = {label: round(float(prob), 4) for label, prob in scored}
        if not has_commercial_only and vocab_hits >= 4:
            predicted_causes = [label for label, prob in scored if float(prob) >= threshold][:4]
            if not predicted_causes and scored and float(scored[0][1]) >= 0.45:
                predicted_causes = [scored[0][0]]

    # 2. Authenticity score regression (0–10)
    auth_score = 0.0
    if registry.auth_bundle:
        df = records_to_dataframe([record])
        raw_pred = float(registry.auth_bundle["pipeline"].predict(df)[0])
        if has_commercial_only:
            raw_pred = min(raw_pred, 2.5)
        auth_score = round(max(0.0, min(10.0, raw_pred)), 2)

    # 3. Crisis relief capabilities (emitted only when CV checks confirm signal)
    crisis_probs_map: dict[str, float] = {}
    predicted_crisis: list[str] = []
    if registry.crisis_bundle and registry.crisis_bundle.get("pipeline") and doc_text:
        crisis_classes: list[str] = registry.crisis_bundle["classes"]
        crisis_thresh = float(registry.crisis_bundle.get("default_threshold", 0.45))
        c_probs = registry.crisis_bundle["pipeline"].predict_proba([doc_text])[0]
        c_scored = sorted(zip(crisis_classes, c_probs), key=lambda pair: float(pair[1]), reverse=True)
        crisis_probs_map = {code: round(float(prob), 4) for code, prob in c_scored}
        if (
            registry.crisis_bundle.get("reliable")
            and not has_commercial_only
            and numeric["ngo_keyword_count"] >= 1
        ):
            predicted_crisis = [code for code, prob in c_scored if float(prob) >= crisis_thresh]

    return {
        "causes": predicted_causes,
        "causeProbabilities": cause_probs_map,
        "crisisCapabilities": predicted_crisis,
        "crisisProbabilities": crisis_probs_map,
        "authenticityScore": auth_score,
        "isLikelyRealNgo": auth_score >= 3.5 and not has_commercial_only,
        "textLength": len(doc_text),
        "modelVersion": registry.metrics.get("trainedAt") or "local",
    }
