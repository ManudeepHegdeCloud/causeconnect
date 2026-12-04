/**
 * Dedicated Disaster Relief Response page.
 * Shows exact disaster location ("where it is"), metrics, relief checklist,
 * and NGOs located right around the affected coordinates that can help.
 */

import { renderNav, renderFooter } from "../nav.js";
import { createEl } from "../utils/dom.js";
import { buildNgoCard } from "../utils/ngoCard.js";
import {
  initMap,
  focusCoordinates,
  addNgoMarker,
  clearMarkers,
  addUserLocationMarker,
} from "../map/map.js";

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
let mapReady = false;
let mapOpen = false;
let pollTimer = null;

function getToken() {
  try { return localStorage.getItem(TOKEN_STORAGE_KEY) || ""; } catch { return ""; }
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

function renderNgos() {
  ngoGrid.innerHTML = "";
  if (!loadedNgos.length) {
    const empty = createEl("div", "empty-state");
    empty.appendChild(createEl("p", "", "No NGOs found within this radius. Try expanding to 50 km."));
    ngoGrid.appendChild(empty);
    return;
  }

  // Always sort relief-matching NGOs to the top, then by trust score / distance
  const sorted = [...loadedNgos].sort((a, b) => {
    const aMatch = isReliefMatch(a) ? 1 : 0;
    const bMatch = isReliefMatch(b) ? 1 : 0;
    if (aMatch !== bMatch) return bMatch - aMatch;
    return (b.trustScore ?? -1) - (a.trustScore ?? -1) || (a.distanceKm ?? 999) - (b.distanceKm ?? 999);
  });

  const matchingOnly = sorted.filter(isReliefMatch);
  const displayList = reliefToggle.checked && matchingOnly.length ? sorted : sorted;
  const shown = reliefToggle.checked && matchingOnly.length
    ? sorted // show relief-capable first, or filter if user prefers strict
    : sorted;

  // If reliefToggle is checked AND we have matching NGOs, show matching NGOs first with a clear count
  const finalNgos = reliefToggle.checked && matchingOnly.length ? matchingOnly : shown;

  resultsTitle.textContent = `NGOs near ${disaster.place}`;
  resultsSub.textContent = `${finalNgos.length} organisation${finalNgos.length === 1 ? "" : "s"} shown within ${currentRadiusKm} km (${matchingOnly.length} relief-matched)`;

  finalNgos.forEach((ngo) => {
    ngoGrid.appendChild(buildNgoCard(ngo, { activeCrisisCodes: [disaster.type] }));
  });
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
    }
    renderNgos();
    statusEl.textContent = "";
    statusEl.className = "search-status";
    startPolling(loadedNgos, token);

    if (mapOpen && mapReady && Number.isFinite(disaster.lat) && Number.isFinite(disaster.lng)) {
      clearMarkers();
      addUserLocationMarker(disaster.lat, disaster.lng);
      focusCoordinates(disaster.lat, disaster.lng, 12);
      loadedNgos.forEach((ngo) => addNgoMarker(ngo));
    }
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

mapToggleBtn.addEventListener("click", async () => {
  mapOpen = !mapOpen;
  mapContainer.hidden = !mapOpen;
  mapToggleBtn.textContent = mapOpen ? "🗺 Hide map" : "🗺 Show map";
  if (mapOpen && !mapReady) {
    try {
      await initMap("crisis-map");
      mapReady = true;
      if (Number.isFinite(disaster.lat) && Number.isFinite(disaster.lng)) {
        clearMarkers();
        addUserLocationMarker(disaster.lat, disaster.lng);
        focusCoordinates(disaster.lat, disaster.lng, 12);
        loadedNgos.forEach((ngo) => addNgoMarker(ngo));
      }
    } catch (err) {
      mapContainer.textContent = `Map failed to load: ${err.message}`;
    }
  }
});

renderDisasterHeader();
radiusBarEl.querySelectorAll("button[data-radius]").forEach((b) => {
  b.setAttribute("aria-pressed", String(Number(b.dataset.radius) === currentRadiusKm));
});
loadReliefNgos();
