const store = new Map();

function cacheKey(parts) {
  return parts.join(":");
}

function getCached(key) {
  const entry = store.get(key);
  if (!entry) {
    return null;
  }
  if (Date.now() > entry.expiresAt) {
    store.delete(key);
    return null;
  }
  return entry.value;
}

function setCached(key, value, ttlMs) {
  store.set(key, { value, expiresAt: Date.now() + ttlMs });
}

function clearCache() {
  store.clear();
}

module.exports = { cacheKey, getCached, setCached, clearCache };
