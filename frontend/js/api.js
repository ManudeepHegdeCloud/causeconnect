const API_BASE = "/api";
const TOKEN_STORAGE_KEY = "trustaid_dev_token";

function getAuthHeaders() {
  try {
    const token = localStorage.getItem(TOKEN_STORAGE_KEY) || "";
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

async function request(path) {
  const response = await fetch(`${API_BASE}${path}`, {
    headers: getAuthHeaders(),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || `Request failed (${response.status})`);
    error.status = response.status;
    error.payload = data;
    throw error;
  }
  return data;
}

export function getHealth() {
  return request("/health");
}

export function getCategories() {
  return request("/ngos/categories");
}

/**
 * Fetch NGOs near coordinates from the Places API (New) backed endpoint.
 * Coordinates in results come directly from Places API — Geocoding API is not used.
 *
 * @param {{ lat: number, lng: number, radiusKm?: number, category?: string }} params
 */
export function getNearby({ lat, lng, radiusKm, category } = {}) {
  const params = new URLSearchParams({ lat: String(lat), lng: String(lng) });
  if (radiusKm) params.set("radius", String(radiusKm));
  if (category && category !== "all") params.set("category", category);
  return request(`/ngos/nearby?${params}`);
}

/**
 * Text search backed by Places API (New) Text Search.
 *
 * @param {{ q: string, lat?: number, lng?: number, radiusKm?: number }} params
 */
export function searchNgos({ q, lat, lng, radiusKm } = {}) {
  const params = new URLSearchParams({ q });
  if (lat != null) params.set("lat", String(lat));
  if (lng != null) params.set("lng", String(lng));
  if (radiusKm) params.set("radius", String(radiusKm));
  return request(`/ngos/search?${params}`);
}
