const nodemailer = require("nodemailer");
const crypto = require("node:crypto");
const env = require("../config/env");

let cachedTransporter = null;

function getTransporter() {
  if (!env.emailUser || !env.emailPass) {
    throw new Error("Email service is not configured (missing EMAIL_USER or EMAIL_PASSWORD).");
  }
  if (!cachedTransporter) {
    cachedTransporter = nodemailer.createTransport({
      service: "gmail",
      auth: {
        user: env.emailUser,
        pass: env.emailPass,
      },
    });
  }
  return cachedTransporter;
}

function hashOtp(email, otp) {
  return crypto
    .createHash("sha256")
    .update(`${String(email).trim().toLowerCase()}:${String(otp).trim()}`)
    .digest("hex");
}

function verifyOtpHash(email, otp, storedHash) {
  if (!storedHash || !otp) return false;
  const actual = Buffer.from(hashOtp(email, otp), "hex");
  const expected = Buffer.from(String(storedHash), "hex");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

async function sendOTP(email) {
  const otp = crypto.randomInt(100000, 1000000).toString();
  const transporter = getTransporter();

  await transporter.sendMail({
    from: `"CauseConnect" <${env.emailUser}>`,
    to: email,
    subject: "Verify your CauseConnect account",
    html: `
      <div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;border:1px solid #e5e7eb;border-radius:12px">
        <h2 style="margin:0 0 12px;color:#0f5132">Email Verification</h2>
        <p style="margin:0 0 12px;color:#374151">Your CauseConnect verification code is:</p>
        <h1 style="margin:0 0 16px;letter-spacing:4px;font-size:32px;color:#111827">${otp}</h1>
        <p style="margin:0 0 6px;color:#4b5563">This code expires in 5 minutes.</p>
        <p style="margin:0;color:#6b7280;font-size:13px">Do not share this code with anyone.</p>
      </div>
    `,
  });

  return otp;
}

module.exports = {
  sendOTP,
  hashOtp,
  verifyOtpHash,
};
