const { createLogger } = require("./logger");

const log = createLogger("key-pool");

function redactKey(key) {
  if (!key || key.length < 10) return "***";
  return `...${key.slice(-6)}`;
}

/**
 * Compute how long to pause a failing API key/slot based on HTTP status & response body.
 */
function computeCooldownMs(status, bodyText = "") {
  const lower = String(bodyText).toLowerCase();

  // Invalid/revoked/unbilled keys should be skipped for several hours
  if (status === 401 || status === 403) {
    return 6 * 60 * 60 * 1000;
  }

  if (status === 429) {
    // Respect explicit daily limits
    if (lower.includes("perday") || lower.includes("per day") || lower.includes("daily")) {
      return 6 * 60 * 60 * 1000;
    }
    const retryMatch = String(bodyText).match(/"retryDelay":\s*"(\d+)s"/i);
    if (retryMatch) {
      return Math.min(Math.max(Number(retryMatch[1]) * 1000, 15_000), 6 * 60 * 60 * 1000);
    }
    // Transient per-minute RPM limit — cool down just over 1 minute
    return 65_000;
  }

  return 30_000;
}

/**
 * Reusable round-robin API key pool with automatic failover & cooldown tracking.
 * Supports multi-key rotation and optional (key, model) slot expansion for AI providers.
 */
class KeyPool {
  constructor(name, keys = []) {
    this.name = name;
    this.keys = [...new Set(keys.map((k) => String(k || "").trim()).filter(Boolean))];
    this.cooldowns = new Map();
    this.cursor = 0;
  }

  hasKeys() {
    return this.keys.length > 0;
  }

  size() {
    return this.keys.length;
  }

  isCooling(slotId) {
    return Date.now() < (this.cooldowns.get(slotId) || 0);
  }

  markCooldown(slotId, key, ms, reason = "") {
    this.cooldowns.set(slotId, Date.now() + ms);
    const mins = Math.round(ms / 60000);
    log.warn(
      `${this.name} key ${redactKey(key)} paused for ~${mins >= 1 ? `${mins}m` : `${Math.round(ms / 1000)}s`}` +
      (reason ? ` (${reason})` : "")
    );
  }

  /**
   * Build ordered list of active (key, model, slotId) candidates.
   * Iterates models outer, rotated keys inner so we exhaust cheap/fast model quota
   * across all accounts before stepping down to slower fallback models.
   */
  getOrderedSlots(models = [null]) {
    if (!this.keys.length) return [];

    const startIdx = this.cursor++ % this.keys.length;
    const rotatedKeys = [
      ...this.keys.slice(startIdx),
      ...this.keys.slice(0, startIdx),
    ];

    const slots = [];
    for (const model of models) {
      for (const key of rotatedKeys) {
        const slotId = model ? `${key}::${model}` : key;
        if (!this.isCooling(slotId)) {
          slots.push({ key, model, slotId });
        }
      }
    }
    return slots;
  }
}

module.exports = { KeyPool, computeCooldownMs, redactKey };
