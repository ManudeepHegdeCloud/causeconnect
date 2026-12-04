/**
 * Shared NGO grid card renderer used by Discover and Crisis Relief pages.
 */

import {
  createEl,
  createExternalLink,
  detectSocialPlatform,
  safeHttpUrl,
} from "./dom.js";

export const TRUST_TIER_LABEL = {
  high:       "✦ High Trust",
  moderate:   "● Moderate",
  low:        "▲ Low Trust",
  unverified: "? Unverified",
  enriching:  "⟳ Analysing…",
};

export const TRUST_BREAKDOWN_LABELS = {
  legal:        "Legal Reg.",
  transparency: "Transparency",
  digital:      "Digital",
  reputation:   "Google Rating",
  aiAuth:       "AI Review",
};

export const TRUST_MAX = { legal: 30, transparency: 25, digital: 20, reputation: 15, aiAuth: 10 };

export const CRISIS_NAMES = {
  FL: "Flood Relief",
  TC: "Cyclone Relief",
  EQ: "Earthquake Relief",
  WF: "Fire / Heat Relief",
  DR: "Drought Relief",
};

export function buildCardDescription(ngo) {
  if (ngo.aiSummary) return { text: ngo.aiSummary, isFallback: false };
  if (ngo.metaDescription) return { text: ngo.metaDescription, isFallback: false };
  if (ngo.missionStatement) return { text: ngo.missionStatement, isFallback: false };
  if (ngo.description) return { text: ngo.description, isFallback: false };

  const bits = [];
  if (ngo.rating != null && ngo.userRatingCount > 0) {
    bits.push(`Rated ${Number(ngo.rating).toFixed(1)}★ on Google across ${ngo.userRatingCount} review${ngo.userRatingCount === 1 ? "" : "s"}.`);
  }
  if (ngo.address) {
    bits.push(`Community organisation operating near ${ngo.address}.`);
  } else {
    bits.push("Community & social welfare organisation listed on Google Maps.");
  }
  if (!ngo.website) {
    bits.push("No official website listed on Maps.");
  } else if (ngo.refreshPending || !ngo.enrichmentStatus || ngo.enrichmentStatus === "pending" || ngo.enrichmentStatus === "queued") {
    bits.push("Website analysis in progress…");
  }
  return { text: bits.join(" "), isFallback: true };
}

export function buildNgoCard(ngo, { activeCrisisCodes = [] } = {}) {
  const card = createEl("article", "ngo-card");
  card.dataset.placeId = ngo.placeId || "";

  const status     = ngo.enrichmentStatus || "pending";
  const isEnriched = status === "success" || status === "no_website" || ngo.trustScore != null;
  const isPending  = Boolean(ngo.refreshPending) || (!isEnriched && (status === "pending" || status === "queued"));
  const hasScore   = ngo.trustScore != null;
  const tier       = hasScore ? (ngo.trustTier || "unverified") : (isPending && ngo.website ? "enriching" : "unverified");
  const score      = hasScore ? Number(ngo.trustScore) : null;

  // ── 1. Media region ──────────────────────────────────────────────────────
  const thumbUrl = safeHttpUrl(ngo.ogImage);
  if (thumbUrl) {
    const img = createEl("img", "card-thumb");
    img.src = thumbUrl;
    img.alt = `${ngo.name || "NGO"} banner`;
    img.width = 640;
    img.height = 360;
    img.loading = "lazy";
    img.addEventListener("error", () => img.remove());
    card.appendChild(img);
  }

  // ── 2. Header region ─────────────────────────────────────────────────────
  const header = createEl("header", "card-header");

  const trustHeader = createEl("div", "trust-header");
  trustHeader.appendChild(createEl("h3", "card-name", ngo.name || "NGO"));

  const badge = createEl(
    "span",
    `trust-badge tier-${tier}`,
    score != null ? `${score}/100 · ${TRUST_TIER_LABEL[tier] || tier}` : (TRUST_TIER_LABEL[tier] || "?")
  );
  trustHeader.appendChild(badge);
  header.appendChild(trustHeader);

  const ratingRow = createEl("div", "card-rating-row");
  if (ngo.rating != null && Number(ngo.userRatingCount || 0) > 0) {
    const pill = createEl("span", "google-rating-pill");
    pill.appendChild(createEl("span", "google-star", "★"));
    pill.appendChild(document.createTextNode(` ${Number(ngo.rating).toFixed(1)} · ${ngo.userRatingCount} Google review${ngo.userRatingCount === 1 ? "" : "s"}`));
    ratingRow.appendChild(pill);
  } else if (ngo.rating != null) {
    const pill = createEl("span", "google-rating-pill");
    pill.appendChild(createEl("span", "google-star", "★"));
    pill.appendChild(document.createTextNode(` ${Number(ngo.rating).toFixed(1)} on Google`));
    ratingRow.appendChild(pill);
  } else {
    ratingRow.appendChild(createEl("span", "google-rating-pill unrated", "No Google reviews yet"));
  }

  if (ngo.distanceKm != null) {
    ratingRow.appendChild(createEl("span", "badge badge-distance", `📍 ${ngo.distanceKm} km`));
  }
  header.appendChild(ratingRow);

  if (score != null) {
    const barWrap = createEl("div", "trust-score-bar-wrap");
    const bar = createEl("div", "trust-score-bar");
    const fill = createEl("div", `trust-score-fill tier-${tier}`);
    fill.style.width = `${Math.max(4, Math.min(100, score))}%`;
    bar.appendChild(fill);
    barWrap.appendChild(bar);
    barWrap.appendChild(createEl("span", "", `Trust ${score}/100`));
    header.appendChild(barWrap);
  } else if (isPending && ngo.website) {
    const enriching = createEl("div", "enriching-label");
    enriching.appendChild(createEl("span", "enriching-dot"));
    enriching.appendChild(document.createTextNode("Scraping website & analysing trust score…"));
    header.appendChild(enriching);
  }

  card.appendChild(header);

  // ── 3. Content region ────────────────────────────────────────────────────
  const content = createEl("div", "card-content");

  const descObj = buildCardDescription(ngo);
  content.appendChild(
    createEl("p", "card-ai-summary" + (descObj.isFallback ? " is-fallback" : ""), descObj.text)
  );

  if (ngo.trustBreakdown) {
    const details = createEl("details", "trust-details");
    details.appendChild(createEl("summary", "trust-details-summary", "Trust score breakdown & AI check"));
    const drawerBody = createEl("div", "trust-drawer-body");
    for (const [key, max] of Object.entries(TRUST_MAX)) {
      const val = Number(ngo.trustBreakdown[key] || 0);
      const row = createEl("div", "trust-row");
      row.appendChild(createEl("span", "trust-row-label", TRUST_BREAKDOWN_LABELS[key]));
      const rBar = createEl("div", "trust-row-bar");
      const rFill = createEl("div", "trust-row-fill");
      rFill.style.width = `${Math.round((val / max) * 100)}%`;
      rBar.appendChild(rFill);
      row.appendChild(rBar);
      row.appendChild(createEl("span", "trust-row-score", `${val}/${max}`));
      drawerBody.appendChild(row);
    }
    if (ngo.aiInsight) {
      drawerBody.appendChild(createEl("p", "trust-ai-insight", `🤖 ${ngo.aiInsight}`));
    }
    details.appendChild(drawerBody);
    content.appendChild(details);
  }

  const reg = ngo.registrations || {};
  const pills = [];
  if (reg.has80G)        pills.push("✓ 80G");
  if (reg.has12A)        pills.push("✓ 12A");
  if (reg.hasDarpan)     pills.push("✓ Darpan");
  if (reg.hasFcra)       pills.push("✓ FCRA");
  if (reg.hasCsr1)       pills.push("✓ CSR-1");
  if (reg.hasEntityReg || reg.regNumber) pills.push("✓ Registered NGO");
  if (ngo.foundedYear)   pills.push(`Est. ${ngo.foundedYear}`);
  if (ngo.hasAnnualReport) pills.push("✓ Annual Report");
  if (ngo.isHttps)       pills.push("✓ HTTPS");

  if (pills.length) {
    const pillRow = createEl("div", "verify-pills");
    pills.forEach((p) => pillRow.appendChild(createEl("span", "verify-pill", p)));
    content.appendChild(pillRow);
  }

  const chipsList = [
    ...(ngo.impactStats || []).slice(0, 1),
    ...(ngo.programs || []).slice(0, 3),
  ].slice(0, 4);
  if (chipsList.length) {
    const chips = createEl("div", "card-programs");
    chipsList.forEach((p) => chips.appendChild(createEl("span", "program-chip", p)));
    content.appendChild(chips);
  }

  if (Array.isArray(ngo.reviews) && ngo.reviews.length) {
    const topReview = ngo.reviews.find((r) => r.text && r.text.length > 15) || ngo.reviews[0];
    if (topReview && topReview.text) {
      const bq = createEl("blockquote", "card-review-quote");
      const trimmed = topReview.text.length > 135 ? `${topReview.text.slice(0, 132)}…` : topReview.text;
      bq.appendChild(document.createTextNode(`“${trimmed}”`));
      const metaAuthor = `— ${topReview.author || "Google Reviewer"}${topReview.rating ? ` · ${topReview.rating}★` : ""}`;
      bq.appendChild(createEl("span", "card-review-author", metaAuthor));
      content.appendChild(bq);
    }
  }

  if (ngo.crisisCapabilities && ngo.crisisCapabilities.length) {
    const matchingCodes = activeCrisisCodes.length
      ? ngo.crisisCapabilities.filter((c) => activeCrisisCodes.includes(c))
      : ngo.crisisCapabilities;
    if (matchingCodes.length) {
      const names = matchingCodes.map((c) => CRISIS_NAMES[c] || c).join(", ");
      const prefix = activeCrisisCodes.length ? "⚠️ Active crisis match:" : "🛡 Crisis-ready:";
      content.appendChild(createEl("div", "card-crisis-match", `${prefix} ${names}`));
    }
  }

  if (ngo.socialLinks && ngo.socialLinks.length) {
    const socialRow = createEl("div", "card-social-links");
    ngo.socialLinks.slice(0, 5).forEach((url) => {
      const meta = detectSocialPlatform(url);
      const a = createExternalLink(url, "card-social-link", meta.icon, meta.label);
      if (a) {
        a.style.setProperty("--social-color", meta.color);
        socialRow.appendChild(a);
      }
    });
    if (socialRow.children.length) content.appendChild(socialRow);
  }

  if (ngo.locationUnresolved) {
    const meta = createEl("div", "card-meta");
    meta.appendChild(createEl("span", "badge badge-unresolved", "📌 Location approximate"));
    content.appendChild(meta);
  }

  if (ngo.address) {
    content.appendChild(createEl("p", "card-address", ngo.address));
  }

  const displayPhone = ngo.phone || (ngo.phoneNumbers && ngo.phoneNumbers[0]) || "";
  if (displayPhone || ngo.contactEmail) {
    const parts = [];
    if (displayPhone) parts.push(`📞 ${displayPhone}`);
    if (ngo.contactEmail) parts.push(`✉ ${ngo.contactEmail}`);
    content.appendChild(createEl("p", "card-phone", parts.join("  ·  ")));
  }

  card.appendChild(content);

  // ── 4. Footer actions region ─────────────────────────────────────────────
  const actions = createEl("footer", "card-actions");

  const donateBtn = createExternalLink(ngo.donateUrl, "card-action-btn primary", "💚 Donate");
  if (donateBtn) actions.appendChild(donateBtn);

  const volBtn = createExternalLink(ngo.volunteerUrl, "card-action-btn secondary", "🙌 Volunteer");
  if (volBtn) actions.appendChild(volBtn);

  const reportBtn = createExternalLink(ngo.annualReportUrl, "card-action-btn ghost", "📄 Report");
  if (reportBtn) actions.appendChild(reportBtn);

  const webBtn = createExternalLink(ngo.website, "card-action-btn ghost", "🌐 Website");
  if (webBtn) actions.appendChild(webBtn);

  const mapBtn = createExternalLink(ngo.googleMapsUrl, "card-action-btn ghost", "🗺 Maps");
  if (mapBtn) actions.appendChild(mapBtn);

  if (ngo.placeId) {
    const profileParams = new URLSearchParams({ id: ngo.placeId });
    if (ngo.name) profileParams.set("name", ngo.name);
    if (ngo.website) profileParams.set("website", ngo.website);
    if (ngo.address) profileParams.set("address", ngo.address);
    const profA = createEl("a", "card-action-btn ghost", "📋 Full Profile");
    profA.href = `/pages/ngo.html?${profileParams}`;
    actions.appendChild(profA);
  }

  if (actions.children.length) card.appendChild(actions);
  return card;
}
