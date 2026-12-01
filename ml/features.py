"""Shared feature engineering for TrustAid ML training and FastAPI inference.

Keeping text normalization and structural feature extraction in a single module
prevents train/serve skew between ml/train.py and ml/service.py.
"""

from __future__ import annotations

import math
import re
from typing import Any, Mapping

import pandas as pd

CAUSE_CLASSES = [
    "education",
    "healthcare",
    "food",
    "environment",
    "animal_welfare",
    "women_empowerment",
    "child_welfare",
    "other",
]

CRISIS_CODES = ["FL", "TC", "EQ", "WF", "DR"]

NUMERIC_FEATURE_COLUMNS = [
    "combined_text_len",
    "site_title_len",
    "meta_desc_len",
    "mission_len",
    "about_excerpt_len",
    "leadership_len",
    "impact_stats_count",
    "discovered_pages_count",
    "ngo_keyword_count",
    "commercial_keyword_count",
    "is_https",
    "has_founded_year",
    "has_annual_report",
    "has_team_page",
    "has_financial_page",
    "has_donate_url",
    "has_volunteer_url",
    "has_annual_report_url",
    "has_team_url",
    "has_email",
    "phone_count",
    "has_contact_address",
    "social_count",
    "reg_count",
    "has_google_rating",
    "google_rating",
    "google_review_count_log",
]

_WHITESPACE_RE = re.compile(r"\s+")
_NON_WORD_SPACE_RE = re.compile(r"[^\w\s&/+.-]")
_NGO_DOMAIN_TERMS = re.compile(
    r"\b(ngo|non[- ]?profit|charity|charitable|trust|foundation|society|seva|"
    r"ashram|welfare|orphan|underprivileged|donate|donation|volunteer|"
    r"80g|12a|fcra|csr|darpan|beneficiaries|relief|empowerment|humanitarian|"
    r"rehabilitation|mid-day meal|shelter|community development)\b"
)
_COMMERCIAL_TERMS = re.compile(
    r"\b(casino|rummy|slots|betting|jackpot|forex|crypto|law firm|divorce lawyer|"
    r"real estate|buy now|add to cart|pricing|subscription|vip players|promo code)\b"
)


def clean_text(value: Any, max_len: int = 4000) -> str:
    """Normalize arbitrary string/list field into clean single-spaced text."""
    if value is None:
        return ""
    if isinstance(value, (list, tuple)):
        text = " ".join(str(item or "") for item in value)
    else:
        text = str(value)
    text = _WHITESPACE_RE.sub(" ", text).strip()
    return text[:max_len]


def build_text_document(record: Mapping[str, Any]) -> str:
    """Build combined pre-AI website text representation from a record dict.

    Weight high-signal fields (name, site title, mission) slightly via clean
    concatenation and fall back to rawText only when scraped narrative sections
    are sparse.
    """
    ngo_name = clean_text(record.get("ngoName"), 200)
    site_title = clean_text(record.get("siteTitle"), 250)
    meta_desc = clean_text(record.get("metaDescription"), 600)
    mission = clean_text(record.get("missionStatement"), 1200)
    about = clean_text(record.get("aboutExcerpt"), 3000)
    leadership = clean_text(record.get("leadershipNotes"), 1200)
    impact_stats = clean_text(record.get("impactStats"), 600)
    page_labels = clean_text(record.get("discoveredPageLabels"), 300)

    # At live inference time rawText is available; use it as fallback only when
    # structured narrative extraction missed content so train/serve stay aligned.
    if len(about) < 40 and len(mission) < 20:
        raw_fallback = clean_text(record.get("rawText"), 1800)
    else:
        raw_fallback = ""

    parts = [
        ngo_name,
        ngo_name,
        site_title,
        meta_desc,
        mission,
        about,
        leadership,
        impact_stats,
        page_labels,
        raw_fallback,
    ]
    joined = _WHITESPACE_RE.sub(" ", " ".join(p for p in parts if p)).strip()
    return _NON_WORD_SPACE_RE.sub(" ", joined).lower()


def extract_numeric_row(record: Mapping[str, Any]) -> dict[str, float]:
    """Extract fixed numeric/boolean structural features for one NGO record."""
    site_title = clean_text(record.get("siteTitle"), 250)
    meta_desc = clean_text(record.get("metaDescription"), 600)
    mission = clean_text(record.get("missionStatement"), 1200)
    about = clean_text(record.get("aboutExcerpt"), 3000)
    leadership = clean_text(record.get("leadershipNotes"), 1200)
    impact_stats = record.get("impactStats") or []
    discovered_pages_count = int(record.get("discoveredPagesCount") or 0)

    reg_count = sum(
        1
        for key in (
            "has80G",
            "has12A",
            "hasFcra",
            "hasCsr1",
            "hasDarpan",
            "hasEntityReg",
        )
        if bool(record.get(key))
    )

    rating_val = record.get("googleRating")
    has_google_rating = 1.0 if isinstance(rating_val, (int, float)) and rating_val > 0 else 0.0
    google_rating = float(rating_val) if has_google_rating else 0.0
    review_count = max(0, int(record.get("googleReviewCount") or 0))

    doc_text = build_text_document(record)
    ngo_kw_count = len(set(_NGO_DOMAIN_TERMS.findall(doc_text)))
    commercial_kw_count = len(set(_COMMERCIAL_TERMS.findall(doc_text)))

    return {
        "combined_text_len": float(len(doc_text)),
        "site_title_len": float(len(site_title)),
        "meta_desc_len": float(len(meta_desc)),
        "mission_len": float(len(mission)),
        "about_excerpt_len": float(len(about)),
        "leadership_len": float(len(leadership)),
        "impact_stats_count": float(len(impact_stats) if isinstance(impact_stats, list) else 0),
        "discovered_pages_count": float(discovered_pages_count),
        "ngo_keyword_count": float(ngo_kw_count),
        "commercial_keyword_count": float(commercial_kw_count),
        "is_https": 1.0 if bool(record.get("isHttps")) else 0.0,
        "has_founded_year": 1.0 if bool(record.get("foundedYear")) else 0.0,
        "has_annual_report": 1.0 if bool(record.get("hasAnnualReport")) else 0.0,
        "has_team_page": 1.0 if bool(record.get("hasTeamPage")) else 0.0,
        "has_financial_page": 1.0 if bool(record.get("hasFinancialPage")) else 0.0,
        "has_donate_url": 1.0 if bool(record.get("hasDonateUrl")) else 0.0,
        "has_volunteer_url": 1.0 if bool(record.get("hasVolunteerUrl")) else 0.0,
        "has_annual_report_url": 1.0 if bool(record.get("hasAnnualReportUrl")) else 0.0,
        "has_team_url": 1.0 if bool(record.get("hasTeamUrl")) else 0.0,
        "has_email": 1.0 if bool(record.get("hasEmail")) else 0.0,
        "phone_count": float(max(0, int(record.get("phoneCount") or 0))),
        "has_contact_address": 1.0 if bool(record.get("hasContactAddress")) else 0.0,
        "social_count": float(max(0, int(record.get("socialCount") or 0))),
        "reg_count": float(reg_count),
        "has_google_rating": has_google_rating,
        "google_rating": google_rating,
        "google_review_count_log": math.log1p(review_count),
    }


def records_to_dataframe(records: list[Mapping[str, Any]]) -> pd.DataFrame:
    """Convert NGO record dicts into a pandas DataFrame for ColumnTransformer pipelines."""
    rows: list[dict[str, Any]] = []
    for rec in records:
        row: dict[str, Any] = {"text": build_text_document(rec)}
        row.update(extract_numeric_row(rec))
        rows.append(row)
    return pd.DataFrame(rows, columns=["text", *NUMERIC_FEATURE_COLUMNS])
