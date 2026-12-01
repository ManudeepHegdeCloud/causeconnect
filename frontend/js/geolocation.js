/**
 * Browser geolocation utilities.
 */

export function parseManualLocation(latText, lngText) {
  const lat = Number(latText);
  const lng = Number(lngText);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    throw new Error("Enter a latitude between -90 and 90.");
  }
  if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
    throw new Error("Enter a longitude between -180 and 180.");
  }
  return { lat, lng, source: "manual" };
}

/**
 * Request the user's current position via the browser Geolocation API.
 * @returns {Promise<{ lat: number, lng: number, source: string, accuracy: number }>}
 */
export function requestBrowserLocation() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("Your browser doesn't support geolocation."));
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) =>
        resolve({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          source: "browser",
          accuracy: pos.coords.accuracy,
        }),
      (err) => {
        const messages = {
          1: "Location access was denied. Allow location access or enter a place name.",
          2: "Your location couldn't be determined. Try entering a place name.",
          3: "Location request timed out. Try entering a place name.",
        };
        reject(new Error(messages[err.code] || "Geolocation failed."));
      },
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 }
    );
  });
}
