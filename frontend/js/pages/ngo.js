/**
 * NGO Profile page — loads deep scraped data, trust breakdown, and Google reviews
 * for a single NGO by placeId.
 *
 * URL format: /pages/ngo.html?id=<placeId>&name=<ngoName>&website=<url>
 */

import { renderNav, renderFooter } from "../nav.js";
import {
  createEl,
  createExternalLink,
  detectSocialPlatform,
  safeHttpUrl,
} from "../utils/dom.js";

renderNav();
renderFooter();

// ─── DOM refs ─────────────────────────────────────────────────────────────────
const loadingEl        = document.getElementById("profile-loading");
const errorEl          = document.getElementById("profile-error");
const errorMsgEl       = document.getElementById("profile-error-msg");
const contentEl        = document.getElementById("profile-content");

const heroEl           = document.getElementById("profile-hero");
const bodyEl           = document.getElementById("profile-body");
const leftColEl        = document.getElementById("profile-left");
const rightColEl       = document.getElementById("profile-right");
const aboutCard        = document.getElementById("sec-about");
const breakdownCard    = document.getElementById("profile-breakdown-card");
const imgEl            = document.getElementById("profile-img");
const nameEl           = document.getElementById("profile-name");
const subtitleEl       = document.getElementById("profile-subtitle");
const badgeEl          = document.getElementById("profile-badge");
const barWrapEl        = document.getElementById("profile-bar-wrap");
const barFillEl        = document.getElementById("profile-bar-fill");
const barLabelEl       = document.getElementById("profile-bar-label");
const pillsEl          = document.getElementById("profile-pills");

const summaryEl        = document.getElementById("profile-summary");
const missionEl        = document.getElementById("profile-mission");
const beneficiariesEl  = document.getElementById("profile-beneficiaries");
const causesEl         = document.getElementById("profile-causes");

const programsCard     = document.getElementById("sec-programs");
const impactStatsEl    = document.getElementById("profile-impact-stats");
const programsEl       = document.getElementById("profile-programs");

const scrapedCard      = document.getElementById("sec-scraped");
const aboutExcerptEl   = document.getElementById("profile-about-excerpt");
const legalGridEl      = document.getElementById("profile-legal-grid");
const leadershipWrapEl = document.getElementById("profile-leadership-wrap");
const leadershipEl     = document.getElementById("profile-leadership");
const pagesWrapEl      = document.getElementById("profile-pages-wrap");
const pagesEl          = document.getElementById("profile-pages");

const reviewsCard      = document.getElementById("sec-reviews");
const ratingPillEl     = document.getElementById("profile-rating-pill");
const reviewSentEl     = document.getElementById("profile-review-sentiment");
const reviewsListEl    = document.getElementById("profile-reviews-list");
const reviewsFooterEl  = document.getElementById("profile-reviews-footer");

const breakdownEl      = document.getElementById("profile-breakdown");
const aiInsightEl      = document.getElementById("profile-ai-insight");
const reasonsCard      = document.getElementById("profile-reasons-card");
const reasonsEl        = document.getElementById("profile-reasons");
const crisisCard       = document.getElementById("profile-crisis-card");
const crisisTagsEl     = document.getElementById("profile-crisis-tags");
const contactCard      = document.getElementById("profile-contact-card");
const contactListEl    = document.getElementById("profile-contact-list");
const socialCard       = document.getElementById("profile-social-card");
const socialEl         = document.getElementById("profile-social");
const actionsEl        = document.getElementById("profile-actions");

// ─── Constants ────────────────────────────────────────────────────────────────

const TRUST_TIER_LABEL = {
  high:       "✦ High Trust",
  moderate:   "● Moderate",
  low:        "▲ Low Trust",
  unverified: "? Unverified",
};

const TRUST_BREAKDOWN_LABELS = {
  legal:        "Legal Reg.",
  transparency: "Transparency",
  digital:      "Digital",
  reputation:   "Google Rating",
  aiAuth:       "AI Review",
};

const TRUST_MAX = { legal: 30, transparency: 25, digital: 20, reputation: 15, aiAuth: 10 };

const CRISIS_NAMES = {
  FL: "🌊 Flood Relief",
  TC: "🌀 Cyclone Relief",
  EQ: "🏔 Earthquake Relief",
  WF: "🔥 Fire / Heat Relief",
  DR: "🌵 Drought Relief",
};

// ─── Render ───────────────────────────────────────────────────────────────────

function renderProfile(fallbackMeta, record) {
  // Prefer DB record metadata, falling back to URL query params when DB is blank
  const data = { ...fallbackMeta };
  for (const [k, v] of Object.entries(record || {})) {
    if (v !== undefined && v !== null && v !== "") data[k] = v;
  }

  const tier  = data.trustTier || "unverified";
  const score = data.trustScore;

  document.title = `${data.name || "NGO Profile"} — CauseConnect`;

  // Hero image — keep hidden until loaded and confirm non-tiny dimensions
  const heroImg = safeHttpUrl(data.ogImage);
  heroEl.hidden = true;
  if (heroImg) {
    imgEl.alt = `${data.name || "NGO"} banner`;
    imgEl.fetchPriority = "high";
    imgEl.addEventListener(
      "load",
      () => {
        if (imgEl.naturalWidth >= 220 && imgEl.naturalHeight >= 100) {
          heroEl.hidden = false;
        } else {
          heroEl.hidden = true;
        }
      },
      { once: true }
    );
    imgEl.addEventListener("error", () => { heroEl.hidden = true; }, { once: true });
    imgEl.src = heroImg;
    if (imgEl.complete && imgEl.naturalWidth >= 220 && imgEl.naturalHeight >= 100) {
      heroEl.hidden = false;
    }
  } else {
    imgEl.removeAttribute("src");
  }

  // Name + Subtitle + Trust badge
  nameEl.textContent = data.name || data.siteTitle || "NGO Profile";

  const subParts = [];
  if (data.rating != null) {
    subParts.push(`★ ${Number(data.rating).toFixed(1)} (${data.userRatingCount || 0} Google reviews)`);
  }
  if (data.foundedYear) subParts.push(`Est. ${data.foundedYear}`);
  if (data.address) subParts.push(data.address);
  if (subParts.length) {
    subtitleEl.textContent = subParts.join("  ·  ");
    subtitleEl.hidden = false;
  }

  badgeEl.className = `trust-badge tier-${tier}`;
  badgeEl.textContent = score != null
    ? `${score}/100 · ${TRUST_TIER_LABEL[tier] || tier}`
    : (TRUST_TIER_LABEL[tier] || "?");

  if (score != null) {
    barFillEl.className = `trust-score-fill tier-${tier}`;
    barFillEl.style.width = `${Math.max(4, Math.min(100, Number(score)))}%`;
    barLabelEl.textContent = `${score}/100 Trust Score`;
    barWrapEl.hidden = false;
  }

  // Verification pills
  const reg = data.registrations || {};
  const pills = [];
  if (reg.has80G)        pills.push("80G mentioned");
  if (reg.has12A)        pills.push("12A mentioned");
  if (reg.hasDarpan)     pills.push("Darpan mentioned");
  if (reg.hasFcra)       pills.push("FCRA mentioned");
  if (reg.hasCsr1)       pills.push("CSR-1 mentioned");
  if (reg.hasEntityReg || reg.regNumber) pills.push("Registration mentioned");
  if (data.foundedYear)  pills.push(`Est. ${data.foundedYear}`);
  if (data.hasAnnualReport) pills.push("✓ Annual Report");
  if (data.isHttps)      pills.push("✓ HTTPS");
  pillsEl.innerHTML = "";
  pills.forEach((p) => pillsEl.appendChild(createEl("span", "verify-pill", p)));
  pillsEl.hidden = pills.length === 0;

  // About & Mission — show only if real website/NGO narrative or causes exist
  const rawSummary =
    data.aiSummary ||
    data.metaDescription ||
    data.description ||
    data.aboutExcerpt ||
    "";
  summaryEl.textContent = rawSummary;
  summaryEl.hidden = !rawSummary;

  if (data.missionStatement && data.missionStatement !== rawSummary) {
    missionEl.textContent = `Mission: ${data.missionStatement}`;
    missionEl.hidden = false;
  } else {
    missionEl.hidden = true;
  }

  if (data.beneficiaries) {
    beneficiariesEl.textContent = `Serves: ${data.beneficiaries}`;
    beneficiariesEl.hidden = false;
  } else {
    beneficiariesEl.hidden = true;
  }

  causesEl.innerHTML = "";
  if (Array.isArray(data.causes) && data.causes.length) {
    data.causes.forEach((c) => causesEl.appendChild(createEl("span", "program-chip", String(c).replace(/_/g, " "))));
    causesEl.hidden = false;
  } else {
    causesEl.hidden = true;
  }

  const hasAboutContent = Boolean(
    rawSummary || !missionEl.hidden || !beneficiariesEl.hidden || !causesEl.hidden
  );
  aboutCard.hidden = !hasAboutContent;

  // Whether real scraped website data exists (gates AI-speculative fields)
  const hasScrapedSite = data.scrapeStatus === "success" || Boolean(data.website);

  // Programs & Impact
  const impactItems = [
    ...(data.impactHighlights || []),
    ...(data.impactStats || []),
  ].filter((s) => String(s).trim().length > 0);
  const uniqueImpact = [...new Set(impactItems.map(String))];
  if (uniqueImpact.length) {
    impactStatsEl.innerHTML = "";
    uniqueImpact.slice(0, 6).forEach((s) => impactStatsEl.appendChild(createEl("span", "impact-stat-pill", s)));
    impactStatsEl.hidden = false;
  }

  programsEl.innerHTML = "";
  const validPrograms = (Array.isArray(data.programs) ? data.programs : []).filter((p) => String(p).trim().length > 0);
  if (validPrograms.length) {
    validPrograms.forEach((p) => programsEl.appendChild(createEl("li", "", p)));
  }
  if ((uniqueImpact.length || validPrograms.length) && hasScrapedSite) {
    programsCard.hidden = false;
  }

  // Deep Scraped Website Details section
  let hasScrapedDetails = false;
  if (data.aboutExcerpt && data.aboutExcerpt !== summaryEl.textContent) {
    aboutExcerptEl.textContent = data.aboutExcerpt;
    aboutExcerptEl.hidden = false;
    hasScrapedDetails = true;
  }

  const legalItems = [
    { key: "has80G", label: "80G Tax Exemption",   val: reg.has80G ? "Mentioned on site" : "Not listed", ok: Boolean(reg.has80G) },
    { key: "has12A", label: "12A / 12AB Status",   val: reg.has12A ? "Mentioned on site" : "Not listed", ok: Boolean(reg.has12A) },
    { key: reg.darpanId ? "darpanId" : "hasDarpan", label: "NGO Darpan ID",       val: reg.darpanId || (reg.hasDarpan ? "Mentioned on site" : "Not listed"), ok: Boolean(reg.hasDarpan || reg.darpanId) },
    { key: "hasFcra", label: "FCRA Registration",   val: reg.hasFcra ? "Mentioned on site" : "Not listed", ok: Boolean(reg.hasFcra) },
    { key: "hasCsr1", label: "CSR-1 Eligibility",   val: reg.hasCsr1 ? "Mentioned on site" : "Not listed", ok: Boolean(reg.hasCsr1) },
    { key: reg.regNumber ? "regNumber" : "hasEntityReg", label: "Registration / Trust",val: reg.regNumber || (reg.hasEntityReg ? "Mentioned on site" : "Not listed"), ok: Boolean(reg.regNumber || reg.hasEntityReg) },
  ];

  // Only show legal grid if at least one registration is actually confirmed
  if (legalItems.some((i) => i.ok)) {
    legalGridEl.innerHTML = "";
    legalItems.forEach((item) => {
      if (!item.ok) return; // skip "Not listed" rows — no value showing all negatives
      const box = createEl("div", "legal-item is-verified");
      box.appendChild(createEl("span", "legal-label", item.label));
      box.appendChild(createEl("span", "legal-val", `✓ ${item.val}`));
      const source = createExternalLink(data.registrationSources?.[item.key], "legal-source", "View source");
      if (source) box.appendChild(source);
      legalGridEl.appendChild(box);
    });
    legalGridEl.hidden = false;
    hasScrapedDetails = true;
  }

  if (data.leadershipNotes) {
    leadershipEl.textContent = data.leadershipNotes;
    leadershipWrapEl.hidden = false;
    hasScrapedDetails = true;
  }

  if (Array.isArray(data.discoveredPages) && data.discoveredPages.length) {
    pagesEl.innerHTML = "";
    data.discoveredPages.forEach((pg) => {
      const safe = safeHttpUrl(pg.url);
      if (!safe) return;
      const li = document.createElement("li");
      const a = createExternalLink(safe, "profile-page-link", `${pg.label || pg.key} ↗`);
      if (a) {
        li.appendChild(a);
        pagesEl.appendChild(li);
      }
    });
    if (pagesEl.children.length) {
      pagesWrapEl.hidden = false;
      hasScrapedDetails = true;
    }
  }

  if (hasScrapedDetails) {
    scrapedCard.hidden = false;
  }

  // Google Reviews & Public Rating section
  const reviews = Array.isArray(data.reviews) ? data.reviews : [];
  if (data.rating != null || reviews.length || data.reviewSentiment) {
    if (data.rating != null) {
      ratingPillEl.textContent = `★ ${Number(data.rating).toFixed(1)} / 5 (${data.userRatingCount || 0} reviews)`;
      ratingPillEl.hidden = false;
    }
    if (data.reviewSentiment) {
      reviewSentEl.textContent = `🤖 Review summary: ${data.reviewSentiment}`;
      reviewSentEl.hidden = false;
    }

    reviewsListEl.innerHTML = "";
    if (reviews.length) {
      reviews.forEach((rev) => {
        const card = createEl("div", "review-card");
        const top = createEl("div", "review-top");
        top.appendChild(createEl("span", "review-author", rev.author || "Google User"));
        const starStr = rev.rating ? `${"★".repeat(Math.round(rev.rating))} ${rev.rating}/5` : "";
        const timeStr = rev.relativeTime ? ` · ${rev.relativeTime}` : "";
        top.appendChild(createEl("span", "review-meta", `${starStr}${timeStr}`));
        card.appendChild(top);
        if (rev.text) card.appendChild(createEl("p", "review-text", rev.text));
        reviewsListEl.appendChild(card);
      });
    } else if (data.rating != null) {
      reviewsListEl.appendChild(
        createEl("p", "profile-excerpt", `Rated ${Number(data.rating).toFixed(1)}★ across ${data.userRatingCount || 0} Google Maps ratings.`)
      );
    }

    const mapsReviewBtn = createExternalLink(data.googleMapsUrl, "card-action-btn ghost", "View all reviews on Google Maps ↗");
    if (mapsReviewBtn) {
      reviewsFooterEl.innerHTML = "";
      reviewsFooterEl.appendChild(mapsReviewBtn);
      reviewsFooterEl.hidden = false;
    }
    reviewsCard.hidden = false;
  }

  // Trust Breakdown — hide whole card when no breakdown or insight exists
  const hasBreakdown = Boolean(data.trustBreakdown && Object.keys(data.trustBreakdown).length);
  breakdownEl.innerHTML = "";
  if (hasBreakdown) {
    for (const [key, max] of Object.entries(TRUST_MAX)) {
      const val = Number(data.trustBreakdown[key] || 0);
      const row = createEl("div", "trust-row");
      row.appendChild(createEl("span", "trust-row-label", TRUST_BREAKDOWN_LABELS[key]));
      const rBar = createEl("div", "trust-row-bar");
      const rFill = createEl("div", "trust-row-fill");
      rFill.style.width = `${Math.round((val / max) * 100)}%`;
      rBar.appendChild(rFill);
      row.appendChild(rBar);
      row.appendChild(createEl("span", "trust-row-score", `${val}/${max}`));
      breakdownEl.appendChild(row);
    }
    breakdownEl.hidden = false;
    // Only show meta disclaimer when we have real breakdown rows
    const metaEl = document.getElementById("profile-breakdown-meta");
    if (metaEl) metaEl.hidden = false;
  } else {
    breakdownEl.hidden = true;
  }

  if (data.aiInsight) {
    aiInsightEl.textContent = `🤖 ${data.aiInsight}`;
    aiInsightEl.hidden = false;
  } else {
    aiInsightEl.hidden = true;
  }

  breakdownCard.hidden = (!hasBreakdown && !data.aiInsight) || (!hasScrapedSite && !data.aiInsight);

  // Reasons checklist — only show if scraped data backs it up, or NGO has a website
  if (hasScrapedSite && Array.isArray(data.trustReasons) && data.trustReasons.length) {
    reasonsEl.innerHTML = "";
    data.trustReasons.forEach((r) => reasonsEl.appendChild(createEl("li", "", r)));
    reasonsCard.hidden = false;
  }

  // Crisis capabilities — only meaningful when backed by a real scraped website
  if (hasScrapedSite && Array.isArray(data.crisisCapabilities) && data.crisisCapabilities.length) {
    crisisTagsEl.innerHTML = "";
    data.crisisCapabilities.forEach((code) => {
      crisisTagsEl.appendChild(createEl("span", "program-chip", CRISIS_NAMES[code] || code));
    });
    crisisCard.hidden = false;
  }

  // Action buttons
  actionsEl.innerHTML = "";
  [
    createExternalLink(data.donateUrl, "card-action-btn primary", "💚 Donate"),
    createExternalLink(data.volunteerUrl, "card-action-btn secondary", "🙌 Volunteer"),
    createExternalLink(data.annualReportUrl, "card-action-btn ghost", "📄 Annual Report"),
    createExternalLink(data.website, "card-action-btn ghost", "🌐 Official Website"),
    createExternalLink(data.googleMapsUrl, "card-action-btn ghost", "🗺 Open in Google Maps"),
  ].forEach((btn) => { if (btn) actionsEl.appendChild(btn); });
  actionsEl.hidden = actionsEl.children.length === 0;

  // Contact & Location
  contactListEl.innerHTML = "";
  if (data.contactEmail) {
    const p = createEl("p", "profile-contact-item", "✉ ");
    const mail = document.createElement("a");
    mail.href = `mailto:${data.contactEmail}`;
    mail.textContent = data.contactEmail;
    p.appendChild(mail);
    contactListEl.appendChild(p);
  }
  const phones = [...new Set([data.phone, ...(data.phoneNumbers || [])].filter(Boolean))];
  if (phones.length) {
    contactListEl.appendChild(createEl("p", "profile-contact-item", `📞 ${phones.join("  ·  ")}`));
  }
  const addrText = data.address || data.contactAddress || "";
  if (addrText) {
    contactListEl.appendChild(createEl("p", "profile-contact-item", `📍 ${addrText}`));
  }
  if (contactListEl.children.length) contactCard.hidden = false;

  // Social links
  if (Array.isArray(data.socialLinks) && data.socialLinks.length) {
    socialEl.innerHTML = "";
    data.socialLinks.forEach((url) => {
      const meta = detectSocialPlatform(url);
      const a = createExternalLink(url, "card-social-link", meta.icon, meta.label);
      if (a) {
        a.style.setProperty("--social-color", meta.color);
        socialEl.appendChild(a);
      }
    });
    if (socialEl.children.length) socialCard.hidden = false;
  }

  // Collapse empty columns so sparse NGO profiles don't show awkward blank space
  const hasVisibleChild = (col) => [...col.children].some((child) => !child.hidden);
  const leftVisible = hasVisibleChild(leftColEl);
  const rightVisible = hasVisibleChild(rightColEl);

  if (!leftVisible && !rightVisible) {
    summaryEl.textContent = "Limited public profile details are currently available for this organisation.";
    summaryEl.hidden = false;
    aboutCard.hidden = false;
  }

  const finalLeft = hasVisibleChild(leftColEl);
  leftColEl.hidden = !finalLeft;
  rightColEl.hidden = !rightVisible;
  bodyEl.classList.toggle("is-single-col", !(finalLeft && rightVisible));

  errorEl.hidden = true;
  loadingEl.hidden = true;
  contentEl.hidden = false;
}

// ─── Load data ────────────────────────────────────────────────────────────────

async function loadProfile() {
  const params  = new URLSearchParams(location.search);
  const placeId = params.get("id");
  const name    = params.get("name") || "";
  const website = params.get("website") || "";
  const address = params.get("address") || "";

  if (!placeId) {
    loadingEl.hidden = true;
    errorMsgEl.textContent = "No NGO id provided. Open a profile from the discover page.";
    errorEl.hidden = false;
    return;
  }

  try {
    let token = "";
    try { token = localStorage.getItem("trustaid_dev_token") || ""; } catch { /* ignore */ }
    if (!token) {
      loadingEl.hidden = true;
      errorMsgEl.textContent = "Please sign in to view NGO profiles.";
      errorEl.hidden = false;
      return;
    }

    const res = await fetch(`/api/ngos/${encodeURIComponent(placeId)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json();

    if (res.status === 401) {
      try { localStorage.removeItem("trustaid_dev_token"); } catch { /* ignore */ }
      throw new Error(data.error || "Please sign in to view NGO profiles.");
    }
    if (!res.ok) {
      throw new Error(data.error || `API error (${res.status})`);
    }

    renderProfile({ name, website, address, placeId }, data);
  } catch (err) {
    loadingEl.hidden = true;
    errorMsgEl.textContent = err.message || "Failed to load NGO profile.";
    errorEl.hidden = false;
  }
}

loadProfile();
