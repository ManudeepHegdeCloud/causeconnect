"""Pytest verification suite for TrustAid Python ML feature pipeline and FastAPI handlers."""

from __future__ import annotations

from features import build_text_document, extract_numeric_row
from service import PredictRequest, get_metrics, health, predict, registry


def _ensure_loaded() -> None:
    if not registry.is_ready:
        registry.load()


def test_feature_engineering_alignment() -> None:
    row = {
        "ngoName": "Asha Kiran Trust",
        "siteTitle": "Free Schooling & 80G Charity",
        "aboutExcerpt": "We support rural education and child nutrition with transparent annual reports.",
        "isHttps": True,
        "has80G": True,
        "googleRating": 4.6,
        "googleReviewCount": 32,
    }
    text = build_text_document(row)
    nums = extract_numeric_row(row)
    assert "asha kiran trust" in text
    assert nums["ngo_keyword_count"] >= 2.0
    assert nums["reg_count"] == 1.0
    assert nums["has_google_rating"] == 1.0


def test_health_and_metrics_handlers() -> None:
    _ensure_loaded()
    h = health()
    assert h["status"] == "ok"
    assert h["modelsLoaded"] is True
    assert h["artifactCount"] >= 2

    m = get_metrics()
    assert m["totalExportedRecords"] >= 20
    assert "causeClassifier" in m["models"]
    assert "authenticityRegressor" in m["models"]


def test_predict_real_education_and_food_ngo() -> None:
    _ensure_loaded()
    data = predict(
        PredictRequest(
            ngoName="Vidya Jyothi Charitable Trust",
            siteTitle="Vidya Jyothi | Free Schooling & Mid-Day Meals for Children",
            metaDescription="Supporting underprivileged children with primary education, scholarships, and nutrition programs across Karnataka.",
            missionStatement="Our mission is to empower rural youth and orphans with free education, books, uniforms, and daily meals.",
            aboutExcerpt="Founded in 2012, Vidya Jyothi operates learning centres, health camps, and women empowerment skill training programs.",
            isHttps=True,
            foundedYear=2012,
            hasAnnualReport=True,
            hasTeamPage=True,
            hasDonateUrl=True,
            hasEmail=True,
            has80G=True,
            has12A=True,
            socialCount=3,
            discoveredPagesCount=4,
            googleRating=4.7,
            googleReviewCount=85,
        )
    )
    assert "education" in data["causes"]
    assert data["authenticityScore"] >= 6.5
    assert data["isLikelyRealNgo"] is True


def test_predict_non_ngo_commercial_spam_rejected() -> None:
    _ensure_loaded()
    data = predict(
        PredictRequest(
            ngoName="BetWin Online Casino Club",
            siteTitle="Play Rummy & Slots Win Real Money Fast",
            metaDescription="Deposit cash and claim instant casino bonus rewards.",
            aboutExcerpt="24x7 online betting platform for VIP players.",
            isHttps=False,
            discoveredPagesCount=0,
            socialCount=0,
        )
    )
    assert data["causes"] == []
    assert data["authenticityScore"] < 4.5
    assert data["isLikelyRealNgo"] is False
