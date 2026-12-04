/**
 * Discover NGOs page — fully client-side logic.
 *
 * Search modes:
 *   A. Current location (browser geolocation) + radius
 *   B. Location name  + radius
 *   C. Location name  only  → all NGOs in that town/city (50 km, city-wide)
 *
 * Map is secondary: collapsible, loaded lazily after the first search.
 */

import { renderNav, renderFooter } from "../nav.js";
import { getCategories } from "../api.js";
import { requestBrowserLocation } from "../geolocation.js";
import {
  initMap,
  focusCoordinates,
  addNgoMarker,
  clearMarkers,
  addUserLocationMarker,
} from "../map/map.js";
import {
  createEl,
  createExternalLink,
  detectSocialPlatform,
  safeHttpUrl,
} from "../utils/dom.js";

renderNav();
renderFooter();

// ─── DOM refs ────────────────────────────────────────────────────────────────
const authGate         = document.getElementById("search-auth-gate");
const form             = document.getElementById("search-form");
const geoBtn           = document.getElementById("geolocate-btn");
const locationInput    = document.getElementById("location-input");
const searchBtn        = document.getElementById("search-btn");
const radiusRow        = document.getElementById("radius-row");
const radiusFilters    = document.querySelector("[data-radius-filters]");
const categoryFilters  = document.querySelector("[data-category-filters]");
const cityWideToggle   = document.getElementById("city-wide-toggle");
const togglePill       = document.querySelector(".toggle-pill");
const statusEl         = document.getElementById("search-status");
const resultsSection   = document.getElementById("results-section");
const resultsTitle     = document.getElementById("results-title");
const resultsSub       = document.getElementById("results-sub");
const mapToggleBtn     = document.getElementById("map-toggle-btn");
const mapContainer     = document.getElementById("map-container");
const ngoGrid          = document.getElementById("ngo-grid");
const crisisContainer  = document.getElementById("crisis-container");
const trustFilterRow   = document.getElementById("trust-filter-row");
const trustTierFilters = document.getElementById("trust-tier-filters");
const sortSelect       = document.getElementById("sort-select");

const TOKEN_STORAGE_KEY = "trustaid_dev_token";
let _isAuthenticated = false;

function getToken() {
  try { return localStorage.getItem(TOKEN_STORAGE_KEY) || ""; } catch { return ""; }
}

function clearToken() {
  try { localStorage.removeItem(TOKEN_STORAGE_KEY); } catch { /* ignore */ }
}

function showSearchAuthGate(message = "") {
  _isAuthenticated = false;
  if (authGate) authGate.hidden = false;
  if (form) form.hidden = true;
  if (resultsSection) resultsSection.hidden = true;
  if (message) setStatus(message, "error");
}

function showSearchForm() {
  _isAuthenticated = true;
  if (authGate) authGate.hidden = true;
  if (form) form.hidden = false;
}

async function ensureDiscoverAuth() {
  const token = getToken();
  if (!token) {
    showSearchAuthGate();
    return false;
  }
  try {
    const res = await fetch("/api/admin/auth/me", {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      clearToken();
      showSearchAuthGate();
      return false;
    }
    showSearchForm();
    return true;
  } catch {
    showSearchAuthGate("Unable to verify session. Please sign in again.");
    return false;
  }
}

// ─── State ───────────────────────────────────────────────────────────────────
const state = {
  radiusKm: 15,
  category: "all",
  coords: null,
  locationName: "",
  cityWide: false,
  mapReady: false,
  mapOpen: false,
};

let _activeCrisisCodes = [];
let _activeCrisisFilter = null;
let _lastResults = null;
let _lastCenter  = null;
let _activeTierFilter = "all";

const TIER_FILTER_OPTIONS = [
  { value: "all",        label: "All" },
  { value: "high",       label: "✦ High Trust" },
  { value: "moderate",   label: "● Moderate" },
  { value: "low",        label: "▲ Low Trust" },
  { value: "unverified", label: "? Unverified" },
];

const TRUST_TIER_LABEL = {
  high:       "✦ High Trust",
  moderate:   "● Moderate",
  low:        "▲ Low Trust",
  unverified: "? Unverified",
  enriching:  "⟳ Analysing…",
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
  FL: "Flood Relief",
  TC: "Cyclone Relief",
  EQ: "Earthquake Relief",
  WF: "Fire / Heat Relief",
  DR: "Drought Relief",
};

// ─── Filter + Sort ───────────────────────────────────────────────────────────

function renderTierFilters() {
  trustTierFilters.innerHTML = "";
  TIER_FILTER_OPTIONS.forEach(({ value, label }) => {
    const btn = createEl("button", "chip" + (value !== "all" ? ` tier-chip tier-chip-${value}` : ""), label);
    btn.type = "button";
    btn.setAttribute("aria-pressed", String(_activeTierFilter === value));
    btn.addEventListener("click", () => {
      _activeTierFilter = value;
      renderTierFilters();
      applyFilterAndSort();
    });
    trustTierFilters.appendChild(btn);
  });
}

function getEffectiveTier(ngo) {
  if (ngo.trustTier) return ngo.trustTier;
  if (ngo.website && (ngo.refreshPending || !ngo.enrichmentStatus || ngo.enrichmentStatus === "pending" || ngo.enrichmentStatus === "queued")) {
    return "enriching";
  }
  return "unverified";
}

function applyFilterAndSort() {
  if (!_lastResults) return;
  let ngos = [..._lastResults];

  if (_activeTierFilter !== "all") {
    ngos = ngos.filter((n) => getEffectiveTier(n) === _activeTierFilter);
  }

  if (_activeCrisisFilter) {
    const targetType = _activeCrisisFilter.type;
    const targetCats = new Set(_activeCrisisFilter.categories || []);
    ngos = ngos.filter((n) => {
      const caps = Array.isArray(n.crisisCapabilities) ? n.crisisCapabilities : [];
      const causes = Array.isArray(n.causes) ? n.causes : (Array.isArray(n.categories) ? n.categories : []);
      return caps.includes(targetType) || causes.some((c) => targetCats.has(c) || c === "disaster_relief");
    });
  }

  const sortVal = sortSelect ? sortSelect.value : "distance";
  if (sortVal === "trust_desc") {
    ngos.sort((a, b) => (b.trustScore ?? -1) - (a.trustScore ?? -1));
  } else if (sortVal === "trust_asc") {
    ngos.sort((a, b) => (a.trustScore ?? 999) - (b.trustScore ?? 999));
  } else if (sortVal === "rating_desc") {
    ngos.sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1) || (b.userRatingCount || 0) - (a.userRatingCount || 0));
  } else if (sortVal === "name") {
    ngos.sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  }

  ngoGrid.innerHTML = "";
  if (ngos.length === 0) {
    const empty = createEl("div", "empty-state");
    empty.appendChild(createEl("p", "", 'No NGOs match this filter. Try "All" or a different trust tier.'));
    ngoGrid.appendChild(empty);
  } else {
    ngos.forEach((ngo) => ngoGrid.appendChild(buildNgoCard(ngo)));
  }
}

if (sortSelect) {
  sortSelect.addEventListener("change", () => applyFilterAndSort());
}

// ─── Status helpers ───────────────────────────────────────────────────────────
function setStatus(msg, type = "") {
  statusEl.textContent = msg;
  statusEl.className = "search-status" + (type ? " " + type : "");
}
function clearStatus() { statusEl.textContent = ""; statusEl.className = "search-status"; }

function updateSearchBtn() {
  const hasInput = locationInput.value.trim().length > 0 || state.coords !== null;
  searchBtn.disabled = !hasInput;
}

function showRadiusRow() {
  radiusRow.hidden = false;
}

locationInput.addEventListener("input", () => {
  if (locationInput.value.trim()) {
    state.coords = null;
    showRadiusRow();
  }
  updateSearchBtn();
});

// ─── Chip factory ────────────────────────────────────────────────────────────
function chip(label, pressed, onClick) {
  const btn = createEl("button", "chip", label);
  btn.type = "button";
  btn.setAttribute("aria-pressed", String(pressed));
  btn.addEventListener("click", onClick);
  return btn;
}

// ─── Radius chips ─────────────────────────────────────────────────────────────
let _radiusPresets = [5, 10, 15, 25];

function renderRadius(presets, active) {
  _radiusPresets = presets;
  state.radiusKm = active;
  radiusFilters.innerHTML = "";
  presets.forEach((km) => {
    radiusFilters.appendChild(
      chip(`${km} km`, km === state.radiusKm && !state.cityWide, () => {
        state.radiusKm = km;
        state.cityWide = false;
        cityWideToggle.checked = false;
        togglePill.setAttribute("aria-checked", "false");
        renderRadius(presets, km);
      })
    );
  });
}

cityWideToggle.addEventListener("change", () => {
  state.cityWide = cityWideToggle.checked;
  togglePill.setAttribute("aria-checked", String(state.cityWide));
  renderRadius(_radiusPresets, state.radiusKm);
});

// ─── Category chips ───────────────────────────────────────────────────────────
function renderCategories(categories) {
  categoryFilters.innerHTML = "";
  categoryFilters.appendChild(
    chip("All causes", state.category === "all", () => {
      state.category = "all";
      renderCategories(categories);
    })
  );
  categories.forEach((cat) => {
    categoryFilters.appendChild(
      chip(cat.label, state.category === cat.id, () => {
        state.category = cat.id;
        renderCategories(categories);
      })
    );
  });
}

// ─── Browser geolocation ──────────────────────────────────────────────────────
geoBtn.addEventListener("click", async () => {
  geoBtn.disabled = true;
  setStatus("Detecting your location…", "loading");
  try {
    const loc = await requestBrowserLocation();
    state.coords = loc;
    locationInput.value = "";
    state.locationName = "";
    geoBtn.textContent = `📍 ${loc.lat.toFixed(4)}, ${loc.lng.toFixed(4)}`;
    showRadiusRow();
    updateSearchBtn();
    setStatus("Location detected. Choose a radius and click Find NGOs.");
  } catch (err) {
    setStatus(err.message, "error");
  } finally {
    geoBtn.disabled = false;
  }
});

// ─── Skeleton loading ─────────────────────────────────────────────────────────
function showSkeletons(n = 6) {
  ngoGrid.innerHTML = "";
  for (let i = 0; i < n; i++) {
    const sk = createEl("div", "skeleton-card");
    sk.setAttribute("aria-hidden", "true");
    sk.appendChild(createEl("div", "skeleton-line w-80"));
    sk.appendChild(createEl("div", "skeleton-line w-60"));
    sk.appendChild(createEl("div", "skeleton-line w-40"));
    ngoGrid.appendChild(sk);
  }
}

// ─── NGO Description fallback builder ─────────────────────────────────────────
function buildCardDescription(ngo) {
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

// ─── NGO card (TrustAid standard grid card) ───────────────────────────────────

function buildNgoCard(ngo) {
  const card = createEl("article", "ngo-card");
  card.dataset.placeId = ngo.placeId || "";

  const status     = ngo.enrichmentStatus || "pending";
  const isEnriched = status === "success" || status === "no_website" || ngo.trustScore != null;
  const isPending  = Boolean(ngo.refreshPending) || (!isEnriched && (status === "pending" || status === "queued"));
  const hasScore   = ngo.trustScore != null;
  const tier       = hasScore ? (ngo.trustTier || "unverified") : (isPending && ngo.website ? "enriching" : "unverified");
  const score      = hasScore ? Number(ngo.trustScore) : null;

  // ── 1. Media region (only if safe absolute URL) ───────────────────────────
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

  // ── 2. Header region (Title + Trust Badge + Rating + Score Meter) ─────────
  const header = createEl("header", "card-header");

  const trustHeader = createEl("div", "trust-header");
  const h3 = createEl("h3", "card-name", ngo.name || "NGO");
  trustHeader.appendChild(h3);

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

  // ── 3. Content region ─────────────────────────────────────────────────────
  const content = createEl("div", "card-content");

  const descObj = buildCardDescription(ngo);
  const descEl = createEl(
    "p",
    "card-ai-summary" + (descObj.isFallback ? " is-fallback" : ""),
    descObj.text
  );
  content.appendChild(descEl);

  if (ngo.trustBreakdown) {
    const details = createEl("details", "trust-details");
    const summary = createEl("summary", "trust-details-summary", "Trust score breakdown & AI check");
    details.appendChild(summary);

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
    const matchingCodes = _activeCrisisCodes.length
      ? ngo.crisisCapabilities.filter((c) => _activeCrisisCodes.includes(c))
      : ngo.crisisCapabilities;
    if (matchingCodes.length) {
      const names = matchingCodes.map((c) => CRISIS_NAMES[c] || c).join(", ");
      const prefix = _activeCrisisCodes.length ? "⚠️ Active crisis match:" : "🛡 Crisis-ready:";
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

  // ── 4. Footer actions region ──────────────────────────────────────────────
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

// ─── Progressive enrichment polling ──────────────────────────────────────────
let _enrichmentPollTimer = null;

function startEnrichmentPolling(ngos) {
  clearTimeout(_enrichmentPollTimer);
  const pending = new Map(
    ngos
      .filter((n) => n.placeId && (n.refreshPending || ["pending", "queued"].includes(n.enrichmentStatus)))
      .map((n) => [n.placeId, n])
  );

  if (!pending.size) return;

  let attempts = 0;
  const MAX_ATTEMPTS = 30;
  const POLL_INTERVAL = 4000;
  setStatus(`Scraping NGO websites & trust scores in background (${pending.size} queued)…`, "loading");

  async function poll() {
    if (ngos !== _lastResults) return;
    attempts++;

    const ids = [...pending.keys()];
    const changed = [];
    let serverQueueActive = null;

    for (let i = 0; i < ids.length; i += 50) {
      try {
        const batch = ids.slice(i, i + 50);
        const params = new URLSearchParams({ placeIds: batch.join(",") });
        const token = getToken();
        const res = await fetch(`/api/ngos/enrichment?${params}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (res.status === 401) {
          clearToken();
          showSearchAuthGate("Your session expired. Please sign in to continue.");
          return;
        }
        if (!res.ok) continue;
        const { enrichments, queueStatus: qs } = await res.json();
        if (qs) serverQueueActive = (qs.activeWorkers || 0) + (qs.queued || 0);
        if (ngos !== _lastResults) return;

        for (const id of batch) {
          const record = enrichments[id];
          const ngo = pending.get(id);
          if (!record || record.refreshPending || ["pending", "queued"].includes(record.scrapeStatus) ||
              (ngo.website || "") !== (record.website || "")) {
            continue;
          }
          Object.assign(ngo, record);
          pending.delete(id);
          changed.push(ngo);
        }
      } catch { /* retry transient failures */ }
    }

    if (changed.length && (_activeTierFilter !== "all" || sortSelect?.value?.startsWith("trust_"))) {
      applyFilterAndSort();
    } else {
      for (const ngo of changed) {
        const cardEl = ngoGrid.querySelector(`[data-place-id="${CSS.escape(ngo.placeId)}"]`);
        if (!cardEl) continue;
        const next = buildNgoCard(ngo);
        if (cardEl.querySelector("details[open]")) next.querySelector("details")?.setAttribute("open", "");
        next.style.animation = "fadeIn 0.4s ease";
        cardEl.replaceWith(next);
      }
    }

    if (pending.size && attempts < MAX_ATTEMPTS && ngos === _lastResults && serverQueueActive !== 0) {
      setStatus(`Scraping NGO websites & trust scores in background (${pending.size} remaining)…`, "loading");
      _enrichmentPollTimer = setTimeout(poll, POLL_INTERVAL);
    } else if (ngos === _lastResults) {
      clearStatus();
    }
  }

  _enrichmentPollTimer = setTimeout(poll, 3000);
}

// ─── Map (lazy, collapsible) ──────────────────────────────────────────────────
mapToggleBtn.addEventListener("click", async () => {
  state.mapOpen = !state.mapOpen;
  mapContainer.hidden = !state.mapOpen;
  mapToggleBtn.textContent = state.mapOpen ? "🗺 Hide map" : "🗺 Show map";

  if (state.mapOpen && !state.mapReady) {
    try {
      await initMap("map");
      state.mapReady = true;
      if (_lastResults && _lastCenter) {
        placeMarkers(_lastResults, _lastCenter);
      }
    } catch (err) {
      mapContainer.textContent = `Map failed to load: ${err.message}`;
    }
  }
});

function placeMarkers(ngos, center) {
  if (!state.mapReady) return;
  clearMarkers();
  addUserLocationMarker(center.lat, center.lng);
  focusCoordinates(center.lat, center.lng, 13);
  ngos.forEach((ngo) => addNgoMarker(ngo));
}

// ─── Crisis alert banner ──────────────────────────────────────────────────────

async function fetchCrisisAlerts(lat, lng, query = "") {
  try {
    const qParam = query ? `&query=${encodeURIComponent(query)}` : "";
    const res = await fetch(`/api/crisis/alerts?lat=${lat}&lng=${lng}&radius=300${qParam}`);
    if (!res.ok) return [];
    const data = await res.json();
    return data.alerts || [];
  } catch {
    return [];
  }
}

function buildCrisisBannerEl(alert) {
  const dateStr = alert.startDate
    ? new Date(alert.startDate).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })
    : "";

  const banner = createEl("div", "crisis-banner");
  banner.style.setProperty("--crisis-color", alert.severityColor || "#b42318");

  const header = createEl("div", "crisis-banner-header");
  header.appendChild(createEl("h3", "crisis-banner-title", `${alert.emoji || "⚠️"} ${alert.title || "Alert"}`));
  header.appendChild(createEl("span", "crisis-severity-badge", `${alert.severityEmoji || ""} ${alert.severityLabel || ""}`));
  banner.appendChild(header);

  if (Array.isArray(alert.metrics) && alert.metrics.length) {
    const metricsRow = createEl("div", "crisis-metrics-row");
    alert.metrics.forEach((m) => metricsRow.appendChild(createEl("span", "crisis-metric-pill", String(m))));
    banner.appendChild(metricsRow);
  }

  if (alert.details) {
    banner.appendChild(createEl("p", "crisis-banner-body", alert.details));
  }

  const rec = createEl("p", "crisis-banner-rec");
  rec.appendChild(createEl("strong", "", "Relief guidance: "));
  rec.appendChild(document.createTextNode(alert.recommendation || ""));
  banner.appendChild(rec);

  if (Array.isArray(alert.actionChecklist) && alert.actionChecklist.length) {
    const details = createEl("details", "crisis-checklist");
    details.appendChild(createEl("summary", "", "In-app relief checklist"));
    const ul = createEl("ul", "crisis-checklist-list");
    alert.actionChecklist.forEach((item) => ul.appendChild(createEl("li", "", item)));
    details.appendChild(ul);
    banner.appendChild(details);
  }

  const footer = createEl("div", "crisis-footer-row");

  const filterBtn = createEl("button", "btn btn-ghost crisis-filter-btn");
  filterBtn.type = "button";
  const isThisActive = () => _activeCrisisFilter?.id === alert.id;
  const syncFilterBtn = () => {
    const active = isThisActive();
    filterBtn.textContent = active
      ? `✓ Showing ${alert.name || "Relief"} NGOs (Reset)`
      : `🛟 Show Matching ${alert.name || "Relief"} NGOs`;
    filterBtn.setAttribute("aria-pressed", String(active));
  };
  syncFilterBtn();
  filterBtn.addEventListener("click", () => {
    _activeCrisisFilter = isThisActive()
      ? null
      : { id: alert.id, type: alert.type, categories: alert.ngoCategories || [], label: alert.name };
    document.querySelectorAll(".crisis-filter-btn").forEach((btn) => {
      if (btn !== filterBtn) {
        btn.setAttribute("aria-pressed", "false");
        btn.textContent = btn.dataset.defaultLabel || btn.textContent;
      }
    });
    syncFilterBtn();
    applyFilterAndSort();
    ngoGrid?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  });
  filterBtn.dataset.defaultLabel = `🛟 Show Matching ${alert.name || "Relief"} NGOs`;
  footer.appendChild(filterBtn);

  const src = createEl("div", "crisis-source");
  src.appendChild(createEl("span", "", `📡 Source: ${alert.source || "Live Feed"}`));
  if (dateStr) src.appendChild(createEl("span", "", `· ${dateStr}`));
  footer.appendChild(src);

  banner.appendChild(footer);
  return banner;
}

function renderCrisisAlerts(alerts, container) {
  container.innerHTML = "";
  if (!alerts.length) return;

  const header = createEl("button", "crisis-toggle");
  header.type = "button";
  const labelText = document.createTextNode(
    `⚠️ ${alerts.length} active crisis alert${alerts.length > 1 ? "s" : ""} in this region `
  );
  const arrow = createEl("span", "", "▾");
  header.appendChild(labelText);
  header.appendChild(arrow);

  const banners = createEl("div");
  alerts.forEach((a) => banners.appendChild(buildCrisisBannerEl(a)));

  let open = true;
  header.addEventListener("click", () => {
    open = !open;
    banners.hidden = !open;
    arrow.textContent = open ? "▾" : "▸";
  });

  container.appendChild(header);
  container.appendChild(banners);
}

// ─── Main search ──────────────────────────────────────────────────────────────
async function runSearch() {
  const token = getToken();
  if (!token || !_isAuthenticated) {
    showSearchAuthGate("Please sign in to search NGOs.");
    return;
  }

  const locationText = locationInput.value.trim();
  const usingCoords  = state.coords && !locationText;
  const usingName    = locationText.length > 0;

  if (!usingCoords && !usingName) {
    setStatus("Enter a location name or use your current location.", "error");
    return;
  }

  const params = new URLSearchParams();
  if (usingCoords) {
    params.set("lat", String(state.coords.lat));
    params.set("lng", String(state.coords.lng));
    params.set("radius", String(state.cityWide ? 50 : state.radiusKm));
  } else {
    params.set("location", locationText);
    if (!state.cityWide) {
      params.set("radius", String(state.radiusKm));
    }
  }
  if (state.category !== "all") params.set("category", state.category);

  clearTimeout(_enrichmentPollTimer);
  _lastResults = null;
  _activeCrisisCodes = [];
  _activeCrisisFilter = null;
  setStatus("Searching…", "loading");
  resultsSection.hidden = false;
  showSkeletons();
  resultsTitle.textContent = "Searching…";
  resultsSub.textContent   = "";
  window.scrollTo({ top: resultsSection.offsetTop - 80, behavior: "smooth" });

  try {
    const res  = await fetch(`/api/ngos/nearby?${params}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json().catch(() => ({}));

    if (res.status === 401) {
      clearToken();
      showSearchAuthGate(data.error || "Sign in required to search NGOs.");
      return;
    }
    if (!res.ok) throw new Error(data.error || `API error (${res.status})`);

    const ngos   = data.ngos || [];
    const center = data.center;
    const loc    = data.resolvedLocation;

    _lastResults = ngos;
    _lastCenter  = center;

    if (loc) {
      resultsTitle.textContent = `NGOs in ${loc.displayName}`;
      resultsSub.textContent = `${ngos.length} result${ngos.length === 1 ? "" : "s"} within ${data.radiusKm} km · ${loc.formattedAddress}`;
    } else {
      resultsTitle.textContent = "Nearby NGOs";
      resultsSub.textContent = `${ngos.length} result${ngos.length === 1 ? "" : "s"} within ${data.radiusKm} km`;
    }

    ngoGrid.innerHTML = "";
    if (ngos.length === 0) {
      const empty = createEl("div", "empty-state");
      empty.appendChild(createEl("p", "", "No NGOs found in this area. Try a larger radius or different location."));
      ngoGrid.appendChild(empty);
    } else {
      ngos.forEach((ngo) => ngoGrid.appendChild(buildNgoCard(ngo)));
      trustFilterRow.hidden = false;
      if (sortSelect) sortSelect.hidden = false;
      _activeTierFilter = "all";
      renderTierFilters();
      startEnrichmentPolling(ngos);
    }

    if (crisisContainer && center) {
      const q = locationInput.value.trim();
      fetchCrisisAlerts(center.lat, center.lng, q).then((alerts) => {
        if (_lastResults !== ngos) return;
        renderCrisisAlerts(alerts, crisisContainer);

        _activeCrisisCodes = [...new Set(
          alerts.flatMap((a) => {
            const type = (a.eventType || a.type || "").toUpperCase();
            if (type.includes("FLOOD") || type === "FL") return ["FL"];
            if (type.includes("CYCLONE") || type.includes("STORM") || type === "TC") return ["TC"];
            if (type.includes("EARTH") || type === "EQ") return ["EQ"];
            if (type.includes("FIRE") || type.includes("HEAT") || type === "WF") return ["WF"];
            if (type.includes("DROUGHT") || type === "DR") return ["DR"];
            return [];
          })
        )];

        if (_activeCrisisCodes.length && _lastResults) {
          _lastResults.forEach((ngo) => {
            if (!ngo.crisisCapabilities || !ngo.crisisCapabilities.length || !ngo.placeId) return;
            const cardEl = ngoGrid.querySelector(`[data-place-id="${CSS.escape(ngo.placeId)}"]`);
            if (cardEl && (ngo.enrichmentStatus === "success" || ngo.trustScore != null)) {
              cardEl.replaceWith(buildNgoCard(ngo));
            }
          });
        }
      });
    }

    if (state.mapOpen && state.mapReady) {
      placeMarkers(ngos, center);
    }

    if (!ngos.some((n) => n.placeId && (n.refreshPending || ["pending", "queued"].includes(n.enrichmentStatus)))) {
      clearStatus();
    }
  } catch (err) {
    ngoGrid.innerHTML = "";
    const empty = createEl("div", "empty-state");
    empty.appendChild(createEl("p", "", `Error: ${err.message}`));
    ngoGrid.appendChild(empty);
    setStatus(err.message, "error");
    resultsTitle.textContent = "Search failed";
    resultsSub.textContent = "";
  }
}

form.addEventListener("submit", (e) => {
  e.preventDefault();
  runSearch();
});

getCategories()
  .then((data) => {
    renderRadius(data.radiusPresetsKm, data.defaultRadiusKm);
    renderCategories(data.categories);
  })
  .catch(() => {
    renderRadius([5, 10, 15, 25], 15);
    renderCategories([
      { id: "education",         label: "Education" },
      { id: "healthcare",        label: "Healthcare" },
      { id: "food",              label: "Food" },
      { id: "environment",       label: "Environment" },
      { id: "animal_welfare",    label: "Animal welfare" },
      { id: "women_empowerment", label: "Women empowerment" },
      { id: "child_welfare",     label: "Child welfare" },
      { id: "other",             label: "Other causes" },
    ]);
  });

ensureDiscoverAuth();
updateSearchBtn();
