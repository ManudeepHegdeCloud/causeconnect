const crypto = require("node:crypto");
const env = require("../config/env");
const AdminUser = require("../models/AdminUser");
const db = require("../config/db");
const { createLogger } = require("../utils/logger");

const log = createLogger("auth");
const PLACEHOLDER_SECRETS = new Set(["", "change-this-to-a-long-random-secret"]);
const TOKEN_TTL_SECONDS = 24 * 60 * 60;
const DEFAULT_DEV_OWNER_EMAIL = "manudeephegde8@gmail.com";

// Ephemeral fallback secret when ADMIN_JWT_SECRET isn't configured in .env.
const runtimeSecret = !PLACEHOLDER_SECRETS.has((env.adminJwtSecret || "").trim())
  ? env.adminJwtSecret.trim()
  : null;
const ephemeralSecret = runtimeSecret ? null : crypto.randomBytes(32).toString("hex");
if (!runtimeSecret) {
  log.warn("ADMIN_JWT_SECRET not customized; using ephemeral per-process signing secret.");
}

function getDevOwnerEmail() {
  return (env.devOwnerEmail || DEFAULT_DEV_OWNER_EMAIL).trim().toLowerCase();
}

function isDevOwnerEmail(email) {
  return String(email || "").trim().toLowerCase() === getDevOwnerEmail();
}

function getSigningSecret() {
  return runtimeSecret || ephemeralSecret;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== "string") return false;
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, hashHex] = parts;
  const expected = Buffer.from(hashHex, "hex");
  const actual = crypto.scryptSync(String(password), salt, expected.length);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function base64UrlEncode(input) {
  return Buffer.from(input).toString("base64url");
}

function base64UrlDecode(segment) {
  return Buffer.from(segment, "base64url").toString("utf8");
}

function signAuthToken(user) {
  const nowSec = Math.floor(Date.now() / 1000);
  const owner = isDevOwnerEmail(user.email);
  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64UrlEncode(
    JSON.stringify({
      sub: String(user._id),
      email: user.email,
      name: user.name || user.email.split("@")[0],
      role: owner ? "admin" : "user",
      iat: nowSec,
      exp: nowSec + TOKEN_TTL_SECONDS,
    })
  );
  const signature = crypto
    .createHmac("sha256", getSigningSecret())
    .update(`${header}.${payload}`)
    .digest("base64url");
  return `${header}.${payload}.${signature}`;
}

function verifyAuthToken(token) {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts;
  const expectedSig = crypto
    .createHmac("sha256", getSigningSecret())
    .update(`${header}.${payload}`)
    .digest("base64url");
  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const decoded = JSON.parse(base64UrlDecode(payload));
    if (!decoded || typeof decoded.exp !== "number" || decoded.exp * 1000 <= Date.now()) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

async function ensureBootstrapAdmin() {
  if (!db.isDbConnected()) return;
  const email = (env.adminBootstrapEmail || "").trim().toLowerCase();
  const password = env.adminBootstrapPassword || "";
  if (!email || !password || password === "change-me" || !isDevOwnerEmail(email)) return;
  const exists = await AdminUser.findOne({ email }).lean();
  if (!exists) {
    await AdminUser.create({
      name: "TrustAid Developer",
      email,
      passwordHash: hashPassword(password),
      role: "admin",
      active: true,
    });
    log.info(`Seeded bootstrap developer account for ${email}`);
  }
}

async function requireAuth(req, res, next) {
  if (!db.isDbConnected()) {
    return res.status(503).json({ error: "Database unavailable" });
  }
  const authHeader = req.headers.authorization || "";
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return res.status(401).json({ error: "Sign in required." });
  }

  const decoded = verifyAuthToken(match[1].trim());
  if (!decoded?.sub) {
    return res.status(401).json({ error: "Session expired or invalid. Please sign in again." });
  }

  const user = await AdminUser.findById(decoded.sub)
    .select("name email role active authProviders avatarUrl usernameConfirmed createdAt lastLoginAt")
    .lean();
  if (!user || !user.active) {
    return res.status(401).json({ error: "Account inactive or not found." });
  }

  const canAccessDevDashboard = isDevOwnerEmail(user.email);
  req.user = {
    id: String(user._id),
    name: user.name || user.email.split("@")[0],
    email: user.email,
    role: canAccessDevDashboard ? "admin" : "user",
    canAccessDevDashboard,
    needsUsername: user.usernameConfirmed === false,
    authProviders: Array.isArray(user.authProviders) && user.authProviders.length ? user.authProviders : ["password"],
    avatarUrl: user.avatarUrl || "",
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt,
  };
  next();
}

const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const GOOGLE_ISSUERS = new Set(["accounts.google.com", "https://accounts.google.com"]);
let cachedGoogleJwks = { keys: [], expiresAt: 0 };

async function fetchGoogleJwks(forceRefresh = false) {
  if (!forceRefresh && cachedGoogleJwks.keys.length && Date.now() < cachedGoogleJwks.expiresAt) {
    return cachedGoogleJwks.keys;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetch(GOOGLE_JWKS_URL, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`Google JWKS fetch failed (${res.status})`);
    const body = await res.json();
    const keys = Array.isArray(body?.keys) ? body.keys : [];
    cachedGoogleJwks = { keys, expiresAt: Date.now() + 60 * 60 * 1000 };
    return keys;
  } finally {
    clearTimeout(timer);
  }
}

async function verifyGoogleIdToken(idToken, expectedClientId) {
  if (!expectedClientId) {
    throw new Error("Google Sign-In is not configured on the server.");
  }
  if (!idToken || typeof idToken !== "string") {
    throw new Error("Missing Google credential token.");
  }
  const parts = idToken.split(".");
  if (parts.length !== 3) {
    throw new Error("Malformed Google ID token.");
  }
  const [headerB64, payloadB64, sigB64] = parts;
  let header;
  let payload;
  try {
    header = JSON.parse(base64UrlDecode(headerB64));
    payload = JSON.parse(base64UrlDecode(payloadB64));
  } catch {
    throw new Error("Invalid Google ID token encoding.");
  }

  if (header?.alg !== "RS256" || !header?.kid) {
    throw new Error("Unsupported Google ID token algorithm.");
  }
  if (!GOOGLE_ISSUERS.has(payload?.iss)) {
    throw new Error("Invalid Google token issuer.");
  }
  if (payload?.aud !== expectedClientId) {
    throw new Error("Google token audience mismatch.");
  }
  if (typeof payload?.exp !== "number" || payload.exp * 1000 <= Date.now()) {
    throw new Error("Google sign-in token has expired. Please try again.");
  }
  if (payload?.email_verified !== true || !payload?.email) {
    throw new Error("Google account email must be verified.");
  }

  let keys = await fetchGoogleJwks(false);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    keys = await fetchGoogleJwks(true);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) {
    throw new Error("Google signing key not found.");
  }

  const publicKey = crypto.createPublicKey({ key: jwk, format: "jwk" });
  const isValid = crypto.verify(
    "RSA-SHA256",
    Buffer.from(`${headerB64}.${payloadB64}`),
    publicKey,
    Buffer.from(sigB64, "base64url")
  );
  if (!isValid) {
    throw new Error("Invalid Google token signature.");
  }

  return {
    sub: String(payload.sub || ""),
    email: String(payload.email).trim().toLowerCase(),
    name: String(payload.name || "").trim(),
    picture: String(payload.picture || "").trim(),
  };
}

function requireDevOwner(req, res, next) {
  requireAuth(req, res, () => {
    if (!req.user?.canAccessDevDashboard) {
      return res.status(403).json({
        error: "Developer dashboard access is restricted to the project owner account.",
      });
    }
    next();
  });
}

module.exports = {
  getDevOwnerEmail,
  isDevOwnerEmail,
  hashPassword,
  verifyPassword,
  signAuthToken,
  verifyAuthToken,
  verifyGoogleIdToken,
  ensureBootstrapAdmin,
  requireAuth,
  requireDevOwner,
};
