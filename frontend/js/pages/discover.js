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
import { createEl } from "../utils/dom.js";
import { buildNgoCard } from "../utils/ngoCard.js";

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
    ngos.forEach((ngo) => ngoGrid.appendChild(buildNgoCard(ngo, { activeCrisisCodes: _activeCrisisCodes })));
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

// NGO cards are rendered by ../utils/ngoCard.js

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
        const next = buildNgoCard(ngo, { activeCrisisCodes: _activeCrisisCodes });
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
    const res = await fetch(`/api/crisis/alerts?lat=${lat}&lng=${lng}&radius=450${qParam}`);
    if (!res.ok) return [];
    const data = await res.json();
    return data.alerts || [];
  } catch {
    return [];
  }
}

function buildCrisisResponseUrl(alert) {
  const targetLat = alert.lat != null ? alert.lat : _lastCenter?.lat;
  const targetLng = alert.lng != null ? alert.lng : _lastCenter?.lng;
  const qs = new URLSearchParams({
    type: alert.type || "FL",
    name: alert.name || "Disaster Relief",
    emoji: alert.emoji || "⚠️",
    title: alert.title || "Active Disaster Alert",
    place: alert.locationName || alert.region || "Affected Area",
    severityLabel: alert.severityLabel || "Active",
    severityEmoji: alert.severityEmoji || "🟠",
    color: alert.severityColor || "#b42318",
    source: alert.source || "Live Feed",
    rec: alert.recommendation || "",
    categories: (alert.ngoCategories || []).join(","),
  });
  if (targetLat != null && targetLng != null) {
    qs.set("lat", String(targetLat));
    qs.set("lng", String(targetLng));
  }
  if (alert.distanceKm != null) qs.set("distanceKm", String(alert.distanceKm));
  if (alert.startDate) qs.set("date", alert.startDate);
  if (alert.details) qs.set("details", alert.details);
  if (Array.isArray(alert.metrics) && alert.metrics.length) {
    qs.set("metrics", alert.metrics.join("||"));
  }
  if (Array.isArray(alert.actionChecklist) && alert.actionChecklist.length) {
    qs.set("checklist", alert.actionChecklist.join("||"));
  }
  return `/pages/crisis.html?${qs}`;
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

  const wherePlace = alert.locationName || alert.region || "Affected region";
  const whereDist = alert.distanceKm != null
    ? (alert.distanceKm === 0 ? " (At searched location)" : ` (${alert.distanceKm} km from searched location)`)
    : "";
  banner.appendChild(createEl("p", "crisis-banner-body", `📍 Where: ${wherePlace}${whereDist}`));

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

  const footer = createEl("div", "crisis-footer-row");

  const reliefLink = createEl("a", "btn btn-primary crisis-filter-btn", `🛟 Find Relief NGOs Around ${wherePlace} →`);
  reliefLink.href = buildCrisisResponseUrl(alert);
  footer.appendChild(reliefLink);

  const src = createEl("div", "crisis-source");
  src.appendChild(createEl("span", "", `📡 Source: ${alert.source || "Live Feed"}`));
  if (dateStr) src.appendChild(createEl("span", "", `· ${dateStr}`));
  footer.appendChild(src);

  banner.appendChild(footer);
  return banner;
}

function renderCrisisAlerts(alerts, container) {
  container.innerHTML = "";
  if (!alerts.length) {
    const clear = createEl(
      "p",
      "crisis-clear-status",
      "🛡 Live regional monitor (450 km / state-wide): No active flood, cyclone, heatwave, or earthquake alerts right now."
    );
    container.appendChild(clear);
    return;
  }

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
      ngos.forEach((ngo) => ngoGrid.appendChild(buildNgoCard(ngo, { activeCrisisCodes: _activeCrisisCodes })));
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
              cardEl.replaceWith(buildNgoCard(ngo, { activeCrisisCodes: _activeCrisisCodes }));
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
