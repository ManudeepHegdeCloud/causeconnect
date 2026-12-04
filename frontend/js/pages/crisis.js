/**
 * Dedicated Disaster Relief Response page.
 * Shows exact disaster location ("where it is"), metrics, relief checklist,
 * interactive Leaflet disaster-zone map, and NGOs around the affected area.
 */

import { renderNav, renderFooter } from "../nav.js";
import { createEl } from "../utils/dom.js";
import { buildNgoCard } from "../utils/ngoCard.js";

renderNav();
renderFooter();

const TOKEN_STORAGE_KEY = "trustaid_dev_token";
const params = new URLSearchParams(location.search);

const heroCard      = document.getElementById("crisis-hero-card");
const titleEl       = document.getElementById("crisis-title");
const severityEl    = document.getElementById("crisis-severity");
const whereEl       = document.getElementById("crisis-where");
const metricsEl     = document.getElementById("crisis-metrics");
const detailsEl     = document.getElementById("crisis-details");
const recEl         = document.getElementById("crisis-rec");
const checklistEl   = document.getElementById("crisis-checklist");
const metaSourceEl  = document.getElementById("crisis-meta-source");
const radiusBarEl   = document.getElementById("crisis-radius-bar");

const authGateEl    = document.getElementById("crisis-auth-gate");
const signinLinkEl  = document.getElementById("crisis-signin-link");
const resultsTitle  = document.getElementById("crisis-results-title");
const resultsSub    = document.getElementById("crisis-results-sub");
const reliefToggle  = document.getElementById("relief-only-toggle");
const mapToggleBtn  = document.getElementById("crisis-map-toggle");
const mapContainer  = document.getElementById("crisis-map-container");
const statusEl      = document.getElementById("crisis-status");
const ngoGrid       = document.getElementById("crisis-ngo-grid");

const disaster = {
  type:          (params.get("type") || "FL").toUpperCase(),
  name:          params.get("name") || "Disaster Relief",
  emoji:         params.get("emoji") || "⚠️",
  title:         params.get("title") || "Active Disaster Alert",
  place:         params.get("place") || "Affected Region",
  lat:           params.get("lat") !== null && params.get("lat") !== "" ? Number(params.get("lat")) : null,
  lng:           params.get("lng") !== null && params.get("lng") !== "" ? Number(params.get("lng")) : null,
  distanceKm:    params.get("distanceKm"),
  severityLabel: params.get("severityLabel") || "Active",
  severityEmoji: params.get("severityEmoji") || "🟠",
  color:         params.get("color") || "#b42318",
  source:        params.get("source") || "Live Feed",
  date:          params.get("date") || "",
  rec:           params.get("rec") || "Prioritise NGOs providing emergency relief, food, clean water, shelter, and medical aid.",
  details:       params.get("details") || "",
  categories:    (params.get("categories") || "food,healthcare,other").split(",").filter(Boolean),
  metrics:       (params.get("metrics") || "").split("||").filter(Boolean),
  checklist:     (params.get("checklist") || "").split("||").filter(Boolean),
};

let currentRadiusKm = Math.min(50, Math.max(5, Number(params.get("radius")) || 25));
let loadedNgos = [];
let leafletMap = null;
let markerLayer = null;
let mapOpen = true;
let pollTimer = null;

function getToken() {
  try { return localStorage.getItem(TOKEN_STORAGE_KEY) || ""; } catch { return ""; }
}

function escapeHtml(text) {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderDisasterHeader() {
  document.title = `${disaster.title} — CauseConnect`;
  heroCard.style.setProperty("--crisis-color", disaster.color);
  titleEl.textContent = `${disaster.emoji} ${disaster.title}`;
  severityEl.textContent = `${disaster.severityEmoji} ${disaster.severityLabel}`;

  const coordText = Number.isFinite(disaster.lat) && Number.isFinite(disaster.lng)
    ? ` (${disaster.lat.toFixed(2)}°N, ${disaster.lng.toFixed(2)}°E)`
    : "";
  const distText = disaster.distanceKm ? ` · ${disaster.distanceKm} km from your searched city` : "";
  whereEl.textContent = `📍 Location: ${disaster.place}${coordText}${distText}`;

  metricsEl.innerHTML = "";
  disaster.metrics.forEach((m) => metricsEl.appendChild(createEl("span", "crisis-metric-pill", m)));

  if (disaster.details) {
    detailsEl.textContent = disaster.details;
    detailsEl.hidden = false;
  }

  recEl.innerHTML = "";
  recEl.appendChild(createEl("strong", "", "How NGOs around this area can help: "));
  recEl.appendChild(document.createTextNode(disaster.rec));

  if (disaster.checklist.length) {
    checklistEl.innerHTML = "";
    disaster.checklist.forEach((item) => checklistEl.appendChild(createEl("li", "", item)));
    checklistEl.hidden = false;
  }

  const dateStr = disaster.date
    ? new Date(disaster.date).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })
    : "";
  metaSourceEl.textContent = `📡 Source: ${disaster.source}${dateStr ? ` · ${dateStr}` : ""}`;
}

function isReliefMatch(ngo) {
  const caps = Array.isArray(ngo.crisisCapabilities) ? ngo.crisisCapabilities : [];
  if (caps.includes(disaster.type)) return true;
  const causes = Array.isArray(ngo.causes) ? ngo.causes : [];
  return causes.some((c) => c === "disaster_relief" || disaster.categories.includes(c));
}

function getDisplayedNgos() {
  const sorted = [...loadedNgos].sort((a, b) => {
    const aMatch = isReliefMatch(a) ? 1 : 0;
    const bMatch = isReliefMatch(b) ? 1 : 0;
    if (aMatch !== bMatch) return bMatch - aMatch;
    return (b.trustScore ?? -1) - (a.trustScore ?? -1) || (a.distanceKm ?? 999) - (b.distanceKm ?? 999);
  });
  const matchingOnly = sorted.filter(isReliefMatch);
  return {
    matchingCount: matchingOnly.length,
    ngos: reliefToggle.checked && matchingOnly.length ? matchingOnly : sorted,
  };
}

function renderMap() {
  if (!mapOpen || typeof window.L === "undefined") return;
  const L = window.L;
  const hasCenter = Number.isFinite(disaster.lat) && Number.isFinite(disaster.lng);
  const center = hasCenter ? [disaster.lat, disaster.lng] : [20.5937, 78.9629];

  if (!leafletMap) {
    leafletMap = L.map("map", { scrollWheelZoom: true }).setView(center, hasCenter ? 11 : 5);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
      maxZoom: 19,
    }).addTo(leafletMap);
    markerLayer = L.layerGroup().addTo(leafletMap);
  }

  markerLayer.clearLayers();
  const bounds = [];

  if (hasCenter) {
    // Affected zone circle
    L.circle(center, {
      radius: currentRadiusKm * 1000,
      color: disaster.color || "#b42318",
      fillColor: disaster.color || "#b42318",
      fillOpacity: 0.1,
      weight: 2,
      dashArray: "6 4",
    }).addTo(markerLayer);

    // Disaster epicenter marker
    L.circleMarker(center, {
      radius: 10,
      color: "#ffffff",
      weight: 3,
      fillColor: disaster.color || "#b42318",
      fillOpacity: 1,
    })
      .bindPopup(
        `<strong>${escapeHtml(disaster.emoji)} ${escapeHtml(disaster.title)}</strong><br>📍 ${escapeHtml(disaster.place)}`
      )
      .addTo(markerLayer);

    bounds.push(center);
  }

  const { ngos } = getDisplayedNgos();
  ngos.forEach((ngo) => {
    if (!Number.isFinite(ngo.lat) || !Number.isFinite(ngo.lng)) return;
    const pos = [ngo.lat, ngo.lng];
    bounds.push(pos);

    const scoreText = ngo.trustScore != null ? `Trust: ${ngo.trustScore}/100` : "Unverified";
    const distText = ngo.distanceKm != null ? ` · ${ngo.distanceKm} km` : "";
    const profQs = new URLSearchParams({ id: ngo.placeId || "" });
    if (ngo.name) profQs.set("name", ngo.name);

    const marker = L.circleMarker(pos, {
      radius: 8,
      color: "#ffffff",
      weight: 2,
      fillColor: "#15803d",
      fillOpacity: 0.95,
    });
    marker.bindPopup(
      `<div style="min-width:170px">
        <strong>${escapeHtml(ngo.name || "NGO")}</strong><br>
        <span style="font-size:12px;color:#4b5563">${escapeHtml(scoreText)}${escapeHtml(distText)}</span><br>
        <a href="/pages/ngo.html?${profQs.toString()}" style="font-size:12px;font-weight:600;color:#15803d">View full profile →</a>
      </div>`
    );
    marker.addTo(markerLayer);
  });

  if (bounds.length > 1) {
    leafletMap.fitBounds(bounds, { padding: [36, 36], maxZoom: 13 });
  } else if (hasCenter) {
    leafletMap.setView(center, 11);
  }
  setTimeout(() => leafletMap?.invalidateSize(), 60);
}

function renderNgos() {
  ngoGrid.innerHTML = "";
  if (!loadedNgos.length) {
    const empty = createEl("div", "empty-state");
    empty.appendChild(createEl("p", "", "No NGOs found within this radius. Try expanding to 50 km."));
    ngoGrid.appendChild(empty);
    renderMap();
    return;
  }

  const { matchingCount, ngos } = getDisplayedNgos();
  resultsTitle.textContent = `NGOs near ${disaster.place}`;
  resultsSub.textContent = `${ngos.length} organisation${ngos.length === 1 ? "" : "s"} shown within ${currentRadiusKm} km (${matchingCount} relief-matched)`;

  ngos.forEach((ngo) => {
    ngoGrid.appendChild(buildNgoCard(ngo, { activeCrisisCodes: [disaster.type] }));
  });
  renderMap();
}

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

function startPolling(ngos, token) {
  clearTimeout(pollTimer);
  const pending = new Map(
    ngos
      .filter((n) => n.placeId && (n.refreshPending || ["pending", "queued"].includes(n.enrichmentStatus)))
      .map((n) => [n.placeId, n])
  );
  if (!pending.size) return;

  let attempts = 0;
  async function poll() {
    attempts++;
    const ids = [...pending.keys()];
    for (let i = 0; i < ids.length; i += 50) {
      try {
        const batch = ids.slice(i, i + 50);
        const res = await fetch(`/api/ngos/enrichment?placeIds=${encodeURIComponent(batch.join(","))}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) continue;
        const { enrichments } = await res.json();
        let updatedAny = false;
        for (const id of batch) {
          const rec = enrichments?.[id];
          const ngo = pending.get(id);
          if (!rec || rec.refreshPending || ["pending", "queued"].includes(rec.scrapeStatus)) continue;
          Object.assign(ngo, rec);
          pending.delete(id);
          updatedAny = true;
        }
        if (updatedAny) renderNgos();
      } catch { /* retry */ }
    }
    if (pending.size && attempts < 25) {
      pollTimer = setTimeout(poll, 4000);
    }
  }
  pollTimer = setTimeout(poll, 3000);
}

async function loadReliefNgos() {
  const token = getToken();
  if (!token) {
    signinLinkEl.href = `/pages/admin.html?next=${encodeURIComponent(location.pathname + location.search)}`;
    authGateEl.hidden = false;
    ngoGrid.innerHTML = "";
    statusEl.textContent = "";
    renderMap();
    return;
  }
  authGateEl.hidden = true;

  const qs = new URLSearchParams({ radius: String(currentRadiusKm) });
  if (Number.isFinite(disaster.lat) && Number.isFinite(disaster.lng)) {
    qs.set("lat", String(disaster.lat));
    qs.set("lng", String(disaster.lng));
  } else {
    qs.set("location", disaster.place);
  }

  statusEl.textContent = `Finding verified relief NGOs around ${disaster.place}…`;
  statusEl.className = "search-status loading";
  showSkeletons();
  renderMap();

  try {
    const res = await fetch(`/api/ngos/nearby?${qs}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      try { localStorage.removeItem(TOKEN_STORAGE_KEY); } catch { /* ignore */ }
      signinLinkEl.href = `/pages/admin.html?next=${encodeURIComponent(location.pathname + location.search)}`;
      authGateEl.hidden = false;
      ngoGrid.innerHTML = "";
      statusEl.textContent = "";
      return;
    }
    if (!res.ok) throw new Error(data.error || `API error (${res.status})`);

    loadedNgos = data.ngos || [];
    if (!Number.isFinite(disaster.lat) && data.center) {
      disaster.lat = data.center.lat;
      disaster.lng = data.center.lng;
      renderDisasterHeader();
    }
    renderNgos();
    statusEl.textContent = "";
    statusEl.className = "search-status";
    startPolling(loadedNgos, token);
  } catch (err) {
    ngoGrid.innerHTML = "";
    statusEl.textContent = err.message || "Failed to load NGOs.";
    statusEl.className = "search-status error";
  }
}

radiusBarEl.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-radius]");
  if (!btn) return;
  currentRadiusKm = Number(btn.dataset.radius) || 25;
  radiusBarEl.querySelectorAll("button[data-radius]").forEach((b) => {
    b.setAttribute("aria-pressed", String(b === btn));
  });
  loadReliefNgos();
});

reliefToggle.addEventListener("change", () => renderNgos());

mapToggleBtn.addEventListener("click", () => {
  mapOpen = !mapOpen;
  mapContainer.hidden = !mapOpen;
  mapToggleBtn.textContent = mapOpen ? "🗺 Hide map" : "🗺 Show map";
  if (mapOpen) renderMap();
});

renderDisasterHeader();
radiusBarEl.querySelectorAll("button[data-radius]").forEach((b) => {
  b.setAttribute("aria-pressed", String(Number(b.dataset.radius) === currentRadiusKm));
});
loadReliefNgos();
