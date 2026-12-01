/**
 * Map module — Google Maps JavaScript API.
 *
 * Replaces Leaflet. The Maps JS API script is loaded dynamically using the
 * browser API key injected by the server into window.GOOGLE_MAPS_KEY.
 *
 * Geocoding API is NOT used anywhere in this module. Coordinates come
 * directly from Places API (New) responses or from the user's input.
 */

let map = null;
let markerCluster = null;
const markers = [];

/**
 * Load the Maps JS API script once and resolve when google.maps is ready.
 * @returns {Promise<void>}
 */
function loadMapsApi() {
  if (window.google && window.google.maps) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    const apiKey = window.GOOGLE_MAPS_KEY || "";
    if (!apiKey) {
      return reject(
        new Error(
          "Google Maps API key (window.GOOGLE_MAPS_KEY) is not set. " +
          "Set GOOGLE_MAPS_BROWSER_KEY in .env and ensure the server injects it."
        )
      );
    }

    const callbackName = "__gm_init_" + Date.now();
    window[callbackName] = () => {
      delete window[callbackName];
      resolve();
    };

    const script = document.createElement("script");
    script.src =
      `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}` +
      `&libraries=marker&callback=${callbackName}&loading=async`;
    script.async = true;
    script.onerror = () =>
      reject(new Error("Failed to load Google Maps JavaScript API script."));
    document.head.appendChild(script);
  });
}

/**
 * Initialise the map inside the given element.
 * @param {string} elementId  - id of the container element
 * @param {{ lat: number, lng: number }=} center  - initial centre (default world view)
 * @returns {Promise<google.maps.Map>}
 */
export async function initMap(elementId, center = { lat: 20, lng: 0 }) {
  await loadMapsApi();

  const el = document.getElementById(elementId);
  if (!el) throw new Error(`Map container #${elementId} not found.`);

  map = new window.google.maps.Map(el, {
    center,
    zoom: 3,
    mapId: "trustaid_map", // required for Advanced Markers
    zoomControl: true,
    mapTypeControl: false,
    streetViewControl: false,
    fullscreenControl: true,
  });

  return map;
}

/**
 * Return the active map instance, or null if not yet initialised.
 * @returns {google.maps.Map|null}
 */
export function getMap() {
  return map;
}

/**
 * Pan and zoom the map to the given coordinates.
 * @param {number} lat
 * @param {number} lng
 * @param {number} zoom
 */
export function focusCoordinates(lat, lng, zoom = 13) {
  if (!map) return;
  map.panTo({ lat, lng });
  map.setZoom(zoom);
}

/**
 * Add a marker for an NGO result.
 * If the record has locationUnresolved: true or no coordinates, no marker is placed.
 *
 * @param {object} ngo  - normalised NGO record
 * @param {{ onClick?: (ngo: object) => void }=} options
 * @returns {google.maps.marker.AdvancedMarkerElement|null}
 */
export function addNgoMarker(ngo, options = {}) {
  if (!map) return null;

  // Prefer location.coordinates [lng, lat] from GeoJSON; fall back to no marker
  const coords = ngo.location && ngo.location.coordinates;
  if (!coords || ngo.locationUnresolved) {
    return null; // coordinates not known — do not invent a position
  }

  const [lng, lat] = coords;

  const pinEl = document.createElement("div");
  pinEl.className = "map-pin";
  pinEl.setAttribute("aria-label", ngo.name);
  pinEl.title = ngo.name;

  const marker = new window.google.maps.marker.AdvancedMarkerElement({
    map,
    position: { lat, lng },
    content: pinEl,
    title: ngo.name,
  });

  if (options.onClick) {
    marker.addListener("click", () => options.onClick(ngo));
  }

  markers.push(marker);
  return marker;
}

/**
 * Remove all markers that were added via addNgoMarker.
 */
export function clearMarkers() {
  markers.forEach((m) => {
    m.map = null;
  });
  markers.length = 0;
}

/**
 * Add a blue "you are here" marker for the user's own location.
 * @param {number} lat
 * @param {number} lng
 * @returns {google.maps.marker.AdvancedMarkerElement|null}
 */
export function addUserLocationMarker(lat, lng) {
  if (!map) return null;

  const dot = document.createElement("div");
  dot.className = "map-user-dot";
  dot.title = "Your location";

  return new window.google.maps.marker.AdvancedMarkerElement({
    map,
    position: { lat, lng },
    content: dot,
    title: "Your location",
    zIndex: 1000,
  });
}
