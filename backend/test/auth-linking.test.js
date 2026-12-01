const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const env = require("../src/config/env");
const db = require("../src/config/db");
const AdminUser = require("../src/models/AdminUser");
const EmailOtp = require("../src/models/EmailOtp");
const emailOtpService = require("../src/services/emailOtpService");
const adminController = require("../src/controllers/adminController");
const { verifyGoogleIdToken } = require("../src/utils/adminAuth");

function makeMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

function makeSignedGoogleJwt({ clientId, sub, email, name, privateKey, kid = "test-kid" }) {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      iss: "https://accounts.google.com",
      aud: clientId,
      sub,
      email,
      email_verified: true,
      name,
      picture: "https://example.com/avatar.png",
      iat: now,
      exp: now + 300,
    })
  ).toString("base64url");
  const sig = crypto.sign("RSA-SHA256", Buffer.from(`${header}.${payload}`), privateKey).toString("base64url");
  return `${header}.${payload}.${sig}`;
}

test("Google login links to existing email/password DB user and vice versa", async (t) => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = publicKey.export({ format: "jwk" });
  jwk.kid = "test-kid";
  jwk.use = "sig";
  jwk.alg = "RS256";

  const origClientId = env.googleClientId;
  env.googleClientId = "test-google-client-id.apps.googleusercontent.com";
  t.after(() => { env.googleClientId = origClientId; });

  t.mock.method(db, "isDbConnected", () => true);
  t.mock.method(global, "fetch", async (url) => {
    assert.equal(url, "https://www.googleapis.com/oauth2/v3/certs");
    return Response.json({ keys: [jwk] });
  });

  // In-memory store simulating MongoDB AdminUser & EmailOtp collections
  const store = new Map();
  const otpStore = new Map();
  let lastSentOtp = "";
  t.mock.method(emailOtpService, "sendOTP", async (email) => {
    lastSentOtp = email === "alice@example.com" ? "123456" : "654321";
    return lastSentOtp;
  });
  t.mock.method(EmailOtp, "findOneAndUpdate", async ({ email }, update) => {
    const doc = { _id: `otp_${email}`, ...update.$set };
    otpStore.set(email, doc);
    return doc;
  });
  t.mock.method(EmailOtp, "findOne", async ({ email }) => {
    const hit = otpStore.get(email);
    if (!hit) return null;
    return {
      ...hit,
      async save() {
        otpStore.set(email, { ...this });
      },
    };
  });
  t.mock.method(EmailOtp, "deleteOne", async ({ _id }) => {
    for (const [k, v] of otpStore.entries()) {
      if (v._id === _id) otpStore.delete(k);
    }
  });

  function wrapRecord(doc) {
    return {
      ...doc,
      async save() {
        store.set(this.email, { ...this });
      },
    };
  }
  t.mock.method(AdminUser, "findOne", async (query) => {
    if (query.email) {
      const hit = store.get(query.email);
      return hit ? wrapRecord(hit) : null;
    }
    if (query.googleSub) {
      for (const doc of store.values()) {
        if (doc.googleSub === query.googleSub) return wrapRecord(doc);
      }
    }
    return null;
  });
  t.mock.method(AdminUser, "create", async (data) => {
    const doc = {
      _id: `user_${store.size + 1}`,
      createdAt: new Date(),
      ...data,
    };
    store.set(doc.email, doc);
    return wrapRecord(doc);
  });

  // 1. Register via Email + Password -> sends OTP, then verify-otp creates user
  const regRes = makeMockRes();
  await adminController.registerDev(
    { body: { name: "Alice Donor", email: "alice@example.com", password: "password123" } },
    regRes
  );
  assert.equal(regRes.statusCode, 200);
  assert.equal(regRes.body.otpRequired, true);
  assert.equal(store.has("alice@example.com"), false);

  // Wrong OTP is rejected
  const badOtpRes = makeMockRes();
  await adminController.verifyRegisterOtp(
    { body: { email: "alice@example.com", otp: "000000" } },
    badOtpRes
  );
  assert.equal(badOtpRes.statusCode, 400);

  // Correct OTP creates user
  const verifyRes = makeMockRes();
  await adminController.verifyRegisterOtp(
    { body: { email: "alice@example.com", otp: lastSentOtp } },
    verifyRes
  );
  assert.equal(verifyRes.statusCode, 201);
  const originalUserId = verifyRes.body.user.id;
  assert.deepEqual(verifyRes.body.user.authProviders, ["password"]);

  // 2. Sign in with Google using the SAME email -> must retrieve exact same DB record
  const jwtAlice = makeSignedGoogleJwt({
    clientId: env.googleClientId,
    sub: "google-sub-alice",
    email: "alice@example.com",
    name: "Alice Google",
    privateKey,
  });
  const googleRes = makeMockRes();
  await adminController.loginWithGoogle({ body: { credential: jwtAlice } }, googleRes);
  assert.equal(googleRes.statusCode, 200);
  assert.equal(googleRes.body.user.id, originalUserId);
  assert.deepEqual(googleRes.body.user.authProviders.sort(), ["google", "password"]);

  // 3. New user signs in via Google FIRST, then adds Email + Password via register + OTP
  const jwtBob = makeSignedGoogleJwt({
    clientId: env.googleClientId,
    sub: "google-sub-bob",
    email: "bob@example.com",
    name: "Bob Volunteer",
    privateKey,
  });
  const bobGoogleRes = makeMockRes();
  await adminController.loginWithGoogle({ body: { credential: jwtBob } }, bobGoogleRes);
  assert.equal(bobGoogleRes.statusCode, 200);
  const bobId = bobGoogleRes.body.user.id;
  assert.equal(bobGoogleRes.body.user.needsUsername, true);
  assert.deepEqual(bobGoogleRes.body.user.authProviders, ["google"]);

  // Confirming username via updateMyProfile clears needsUsername
  t.mock.method(AdminUser, "findByIdAndUpdate", async (id, update) => {
    const existingBob = store.get("bob@example.com");
    if (!existingBob || existingBob._id !== id) return null;
    Object.assign(existingBob, update.$set);
    return existingBob;
  });
  const bobProfileRes = makeMockRes();
  await adminController.updateMyProfile(
    { user: { id: bobId }, body: { name: "Bob CustomName" } },
    bobProfileRes
  );
  assert.equal(bobProfileRes.statusCode, 200);
  assert.equal(bobProfileRes.body.user.name, "Bob CustomName");
  assert.equal(bobProfileRes.body.user.needsUsername, false);

  // Trying password login before setting a password fails cleanly
  const bobPwAttempt = makeMockRes();
  await adminController.loginDev({ body: { email: "bob@example.com", password: "newpassword123" } }, bobPwAttempt);
  assert.equal(bobPwAttempt.statusCode, 401);
  assert.match(bobPwAttempt.body.error, /Google Sign-In/i);

  // Registering with same email sends OTP, then verify-otp sets password on the SAME DB user record
  const bobLinkReqRes = makeMockRes();
  await adminController.registerDev(
    { body: { name: "Bob Volunteer", email: "bob@example.com", password: "newpassword123" } },
    bobLinkReqRes
  );
  assert.equal(bobLinkReqRes.statusCode, 200);
  assert.equal(bobLinkReqRes.body.otpRequired, true);

  const bobLinkVerifyRes = makeMockRes();
  await adminController.verifyRegisterOtp(
    { body: { email: "bob@example.com", otp: lastSentOtp } },
    bobLinkVerifyRes
  );
  assert.equal(bobLinkVerifyRes.statusCode, 201);
  assert.equal(bobLinkVerifyRes.body.user.id, bobId);
  assert.deepEqual(bobLinkVerifyRes.body.user.authProviders.sort(), ["google", "password"]);

  // Now password login succeeds on that same user
  const bobLoginRes = makeMockRes();
  await adminController.loginDev({ body: { email: "bob@example.com", password: "newpassword123" } }, bobLoginRes);
  assert.equal(bobLoginRes.statusCode, 200);
  assert.equal(bobLoginRes.body.user.id, bobId);

  // Also sanity-check verifyGoogleIdToken rejects wrong audience
  await assert.rejects(
    verifyGoogleIdToken(jwtBob, "wrong-client-id"),
    /audience mismatch/i
  );
});
