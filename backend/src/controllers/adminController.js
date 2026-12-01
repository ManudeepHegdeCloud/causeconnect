const mongoose = require("mongoose");
const env = require("../config/env");
const AdminUser = require("../models/AdminUser");
const EmailOtp = require("../models/EmailOtp");
const ContactMessage = require("../models/ContactMessage");
const NgoEnrichment = require("../models/NgoEnrichment");
const db = require("../config/db");
const emailOtpService = require("../services/emailOtpService");
const { queueStatus } = require("../services/enrichmentQueue");
const { getMlHealth } = require("../services/mlClient");
const {
  getDevOwnerEmail,
  isDevOwnerEmail,
  hashPassword,
  verifyPassword,
  signAuthToken,
  verifyGoogleIdToken,
  ensureBootstrapAdmin,
} = require("../utils/adminAuth");

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const VALID_MESSAGE_STATUSES = new Set(["new", "in_review", "resolved"]);

function sanitizeUser(user) {
  const canAccessDevDashboard = isDevOwnerEmail(user.email);
  const providers = Array.isArray(user.authProviders) && user.authProviders.length
    ? user.authProviders
    : [user.googleSub && !user.passwordHash ? "google" : "password"];
  return {
    id: String(user._id),
    name: user.name || user.email.split("@")[0],
    email: user.email,
    role: canAccessDevDashboard ? "admin" : "user",
    canAccessDevDashboard,
    needsUsername: user.usernameConfirmed === false,
    authProviders: providers,
    avatarUrl: user.avatarUrl || "",
    createdAt: user.createdAt || null,
    lastLoginAt: user.lastLoginAt || null,
  };
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getAdminStatus(_req, res) {
  res.json({
    stage: 2,
    authentication: "jwt_scrypt_enabled",
    googleSignInEnabled: Boolean(env.googleClientId),
    googleClientId: env.googleClientId || "",
    mongodb: db.isDbConnected() ? "connected" : "disconnected",
  });
}

const OTP_TTL_MS = 5 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;

async function registerDev(req, res) {
  if (!db.isDbConnected()) {
    return res.status(503).json({ error: "Database unavailable" });
  }

  const name = String(req.body?.name || "").replace(/\s+/g, " ").trim();
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");

  if (name.length < 2 || name.length > 120) {
    return res.status(400).json({ error: "Full name must be 2–120 characters.", field: "name" });
  }
  if (!EMAIL_RE.test(email) || email.length > 180) {
    return res.status(400).json({ error: "Enter a valid email address.", field: "email" });
  }
  if (password.length < 8 || password.length > 128) {
    return res.status(400).json({ error: "Password must be at least 8 characters.", field: "password" });
  }

  const existing = await AdminUser.findOne({ email });
  if (existing) {
    if (existing.passwordHash) {
      return res.status(409).json({ error: "An account with this email already exists. Please sign in instead.", field: "email" });
    }
    if (!existing.active) {
      return res.status(403).json({ error: "This account is disabled." });
    }
  }

  let otp;
  try {
    otp = await emailOtpService.sendOTP(email);
  } catch (err) {
    return res.status(502).json({ error: `Could not send verification email: ${err.message}` });
  }

  await EmailOtp.findOneAndUpdate(
    { email },
    {
      $set: {
        email,
        name,
        passwordHash: hashPassword(password),
        otpHash: emailOtpService.hashOtp(email, otp),
        attempts: 0,
        expiresAt: new Date(Date.now() + OTP_TTL_MS),
      },
    },
    { upsert: true, new: true }
  );

  res.status(200).json({
    otpRequired: true,
    email,
    expiresInSeconds: Math.floor(OTP_TTL_MS / 1000),
    message: `Verification code sent to ${email}. It expires in 5 minutes.`,
  });
}

async function verifyRegisterOtp(req, res) {
  if (!db.isDbConnected()) {
    return res.status(503).json({ error: "Database unavailable" });
  }

  const email = String(req.body?.email || "").trim().toLowerCase();
  const otp = String(req.body?.otp || "").trim();

  if (!EMAIL_RE.test(email) || !/^\d{6}$/.test(otp)) {
    return res.status(400).json({ error: "Enter a valid email and 6-digit verification code." });
  }

  const pending = await EmailOtp.findOne({ email });
  if (!pending) {
    return res.status(400).json({ error: "No pending verification found for this email. Please register again." });
  }
  if (pending.expiresAt.getTime() <= Date.now()) {
    await EmailOtp.deleteOne({ _id: pending._id });
    return res.status(400).json({ error: "Verification code has expired. Please request a new one." });
  }
  if (pending.attempts >= OTP_MAX_ATTEMPTS) {
    return res.status(429).json({ error: "Too many incorrect attempts. Please request a new verification code." });
  }

  if (!emailOtpService.verifyOtpHash(email, otp, pending.otpHash)) {
    pending.attempts += 1;
    await pending.save();
    const remaining = Math.max(0, OTP_MAX_ATTEMPTS - pending.attempts);
    return res.status(400).json({
      error: remaining > 0
        ? `Invalid verification code. ${remaining} attempt${remaining === 1 ? "" : "s"} remaining.`
        : "Too many incorrect attempts. Please request a new verification code.",
    });
  }

  let user = await AdminUser.findOne({ email });
  if (user) {
    if (user.passwordHash) {
      await EmailOtp.deleteOne({ _id: pending._id });
      return res.status(409).json({ error: "An account with this email already exists. Please sign in instead." });
    }
    if (!user.active) {
      return res.status(403).json({ error: "This account is disabled." });
    }
    // Existing Google-only user adding a password — link to the exact same DB record
    user.passwordHash = pending.passwordHash;
    if (!user.name) user.name = pending.name;
    const providers = new Set(Array.isArray(user.authProviders) ? user.authProviders : []);
    providers.add("password");
    if (user.googleSub) providers.add("google");
    user.authProviders = [...providers];
    user.role = isDevOwnerEmail(email) ? "admin" : "user";
    user.lastLoginAt = new Date();
    await user.save();
  } else {
    user = await AdminUser.create({
      name: pending.name,
      email,
      passwordHash: pending.passwordHash,
      authProviders: ["password"],
      role: isDevOwnerEmail(email) ? "admin" : "user",
      active: true,
      lastLoginAt: new Date(),
    });
  }

  await EmailOtp.deleteOne({ _id: pending._id });
  const token = signAuthToken(user);
  res.status(201).json({ token, user: sanitizeUser(user) });
}

async function resendRegisterOtp(req, res) {
  if (!db.isDbConnected()) {
    return res.status(503).json({ error: "Database unavailable" });
  }

  const email = String(req.body?.email || "").trim().toLowerCase();
  if (!EMAIL_RE.test(email)) {
    return res.status(400).json({ error: "Enter a valid email address." });
  }

  const pending = await EmailOtp.findOne({ email });
  if (!pending) {
    return res.status(404).json({ error: "No pending registration found. Please fill out the registration form again." });
  }

  let otp;
  try {
    otp = await emailOtpService.sendOTP(email);
  } catch (err) {
    return res.status(502).json({ error: `Could not resend verification email: ${err.message}` });
  }

  pending.otpHash = emailOtpService.hashOtp(email, otp);
  pending.attempts = 0;
  pending.expiresAt = new Date(Date.now() + OTP_TTL_MS);
  await pending.save();

  res.json({
    ok: true,
    email,
    expiresInSeconds: Math.floor(OTP_TTL_MS / 1000),
    message: `A new verification code was sent to ${email}.`,
  });
}

async function loginDev(req, res) {
  if (!db.isDbConnected()) {
    return res.status(503).json({ error: "Database unavailable" });
  }

  await ensureBootstrapAdmin();

  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");

  if (!EMAIL_RE.test(email) || !password) {
    return res.status(400).json({ error: "Enter both email and password." });
  }

  const user = await AdminUser.findOne({ email });
  if (!user) {
    return res.status(401).json({ error: "Invalid email or password." });
  }
  if (!user.passwordHash) {
    return res.status(401).json({
      error: "This account uses Google Sign-In. Click 'Continue with Google' or register with this email to set a password.",
    });
  }
  if (!verifyPassword(password, user.passwordHash)) {
    return res.status(401).json({ error: "Invalid email or password." });
  }
  if (!user.active) {
    return res.status(403).json({ error: "This account is disabled." });
  }

  const providers = new Set(Array.isArray(user.authProviders) ? user.authProviders : []);
  providers.add("password");
  if (user.googleSub) providers.add("google");
  user.authProviders = [...providers];
  user.role = isDevOwnerEmail(user.email) ? "admin" : "user";
  user.lastLoginAt = new Date();
  await user.save();

  const token = signAuthToken(user);
  res.json({ token, user: sanitizeUser(user) });
}

async function loginWithGoogle(req, res) {
  if (!db.isDbConnected()) {
    return res.status(503).json({ error: "Database unavailable" });
  }
  if (!env.googleClientId) {
    return res.status(503).json({ error: "Google Sign-In is not configured yet (missing GOOGLE_CLIENT_ID)." });
  }

  const credential = String(req.body?.credential || "").trim();
  let googleUser;
  try {
    googleUser = await verifyGoogleIdToken(credential, env.googleClientId);
  } catch (err) {
    return res.status(401).json({ error: err.message || "Google authentication failed." });
  }

  // Match by email first so an existing email+password account retrieves its exact DB record,
  // or fall back to googleSub if the email changed on Google's side.
  let user = await AdminUser.findOne({ email: googleUser.email });
  if (!user && googleUser.sub) {
    user = await AdminUser.findOne({ googleSub: googleUser.sub });
  }

  if (user) {
    if (!user.active) {
      return res.status(403).json({ error: "This account is disabled." });
    }
    user.googleSub = googleUser.sub || user.googleSub;
    if (!user.name && googleUser.name) user.name = googleUser.name;
    if (!user.avatarUrl && googleUser.picture) user.avatarUrl = googleUser.picture;
    const providers = new Set(Array.isArray(user.authProviders) ? user.authProviders : []);
    if (user.passwordHash) providers.add("password");
    providers.add("google");
    user.authProviders = [...providers];
    user.role = isDevOwnerEmail(user.email) ? "admin" : "user";
    user.lastLoginAt = new Date();
    await user.save();
  } else {
    user = await AdminUser.create({
      name: googleUser.name || googleUser.email.split("@")[0],
      email: googleUser.email,
      passwordHash: null,
      googleSub: googleUser.sub,
      authProviders: ["google"],
      avatarUrl: googleUser.picture || "",
      usernameConfirmed: false,
      role: isDevOwnerEmail(googleUser.email) ? "admin" : "user",
      active: true,
      lastLoginAt: new Date(),
    });
  }

  const token = signAuthToken(user);
  res.json({ token, user: sanitizeUser(user) });
}

async function updateMyProfile(req, res) {
  if (!db.isDbConnected()) {
    return res.status(503).json({ error: "Database unavailable" });
  }

  const name = String(req.body?.name || "").replace(/\s+/g, " ").trim();
  if (name.length < 2 || name.length > 120) {
    return res.status(400).json({ error: "Username / display name must be 2–120 characters." });
  }

  const user = await AdminUser.findByIdAndUpdate(
    req.user.id,
    { $set: { name, usernameConfirmed: true } },
    { new: true }
  );
  if (!user) {
    return res.status(404).json({ error: "Account not found." });
  }

  res.json({ user: sanitizeUser(user) });
}

async function getMe(req, res) {
  const myMessages = await ContactMessage.find({ email: req.user.email })
    .select("topic ngoName message status createdAt updatedAt")
    .sort({ createdAt: -1 })
    .limit(20)
    .lean();

  res.json({ user: req.user, myMessages });
}

async function getDashboard(req, res) {
  const ownerEmail = getDevOwnerEmail();
  const [
    statusCountsAgg,
    recentMessages,
    totalEnriched,
    scrapedSuccess,
    scrapedFailed,
    withHeroImage,
    avgTrustAgg,
    providerAgg,
    memberUsersCount,
    adminCount,
    mlHealth,
  ] = await Promise.all([
    ContactMessage.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
    ContactMessage.find({}).sort({ createdAt: -1 }).limit(50).lean(),
    NgoEnrichment.countDocuments(),
    NgoEnrichment.countDocuments({ scrapeStatus: "success" }),
    NgoEnrichment.countDocuments({ scrapeStatus: { $in: ["failed", "blocked"] } }),
    NgoEnrichment.countDocuments({ scrapeStatus: "success", ogImage: { $nin: ["", null] } }),
    NgoEnrichment.aggregate([
      { $match: { trustScore: { $ne: null } } },
      { $group: { _id: null, avg: { $avg: "$trustScore" } } },
    ]),
    NgoEnrichment.aggregate([
      { $match: { scoringProvider: { $nin: ["", null] } } },
      { $group: { _id: "$scoringProvider", count: { $sum: 1 } } },
    ]),
    AdminUser.countDocuments({ active: true, email: { $ne: ownerEmail } }),
    AdminUser.countDocuments({ active: true, email: ownerEmail }),
    getMlHealth(),
  ]);

  const messageStats = { total: 0, new: 0, in_review: 0, resolved: 0 };
  for (const row of statusCountsAgg) {
    if (VALID_MESSAGE_STATUSES.has(row._id)) {
      messageStats[row._id] = row.count;
    }
    messageStats.total += row.count;
  }

  const scoringProviders = {};
  for (const row of providerAgg) {
    scoringProviders[row._id] = row.count;
  }

  res.json({
    user: req.user,
    messageStats,
    messages: recentMessages,
    system: {
      mongodb: db.isDbConnected() ? "connected" : "disconnected",
      memberUsersCount,
      adminCount,
      usersCount: memberUsersCount + adminCount,
      queue: queueStatus(),
      pythonMl: mlHealth || { status: "unavailable", modelsLoaded: false },
      enrichment: {
        total: totalEnriched,
        scrapedSuccess,
        scrapedFailed,
        withHeroImage,
        avgTrustScore: avgTrustAgg[0]?.avg ? Math.round(avgTrustAgg[0].avg * 10) / 10 : null,
        scoringProviders,
      },
    },
  });
}

async function listMessages(req, res) {
  const filter = {};
  const status = String(req.query.status || "").trim();
  if (VALID_MESSAGE_STATUSES.has(status)) {
    filter.status = status;
  }
  const topic = String(req.query.topic || "").trim();
  if (topic) {
    filter.topic = topic;
  }
  const q = String(req.query.q || "").trim();
  if (q) {
    const rx = new RegExp(escapeRegExp(q), "i");
    filter.$or = [{ name: rx }, { email: rx }, { ngoName: rx }, { message: rx }];
  }

  const messages = await ContactMessage.find(filter).sort({ createdAt: -1 }).limit(100).lean();
  res.json({ count: messages.length, messages });
}

async function updateMessage(req, res) {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ error: "Invalid message id." });
  }

  const updates = {};
  if (req.body?.status !== undefined) {
    const nextStatus = String(req.body.status).trim();
    if (!VALID_MESSAGE_STATUSES.has(nextStatus)) {
      return res.status(400).json({ error: "Invalid status value." });
    }
    updates.status = nextStatus;
  }
  if (req.body?.devNotes !== undefined) {
    updates.devNotes = String(req.body.devNotes || "").trim().slice(0, 1500);
  }
  updates.reviewedBy = req.user.email;
  updates.reviewedAt = new Date();

  const updated = await ContactMessage.findByIdAndUpdate(id, { $set: updates }, { new: true }).lean();
  if (!updated) {
    return res.status(404).json({ error: "Contact message not found." });
  }
  res.json({ message: updated });
}

async function deleteMessage(req, res) {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ error: "Invalid message id." });
  }
  const deleted = await ContactMessage.findByIdAndDelete(id).lean();
  if (!deleted) {
    return res.status(404).json({ error: "Contact message not found." });
  }
  res.json({ ok: true, id });
}

module.exports = {
  getAdminStatus,
  registerDev,
  verifyRegisterOtp,
  resendRegisterOtp,
  loginDev,
  loginWithGoogle,
  updateMyProfile,
  getMe,
  getDashboard,
  listMessages,
  updateMessage,
  deleteMessage,
};
