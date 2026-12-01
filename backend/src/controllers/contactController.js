const ContactMessage = require("../models/ContactMessage");
const { isDbConnected } = require("../config/db");

const VALID_TOPICS = new Set(["general", "ngo_correction", "bug_report", "partnership", "data_source"]);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

async function submitContactMessage(req, res) {
  if (!isDbConnected()) {
    return res.status(503).json({ error: "Database is currently offline. Please try again shortly." });
  }

  const name = String(req.body?.name || "").replace(/\s+/g, " ").trim();
  const email = String(req.body?.email || "").trim().toLowerCase();
  const topicRaw = String(req.body?.topic || "general").trim();
  const topic = VALID_TOPICS.has(topicRaw) ? topicRaw : "general";
  const ngoName = String(req.body?.ngoName || "").replace(/\s+/g, " ").trim().slice(0, 160);
  const message = String(req.body?.message || "").trim();

  if (name.length < 2 || name.length > 120) {
    return res.status(400).json({ error: "Please enter your name (2–120 characters).", field: "name" });
  }
  if (!EMAIL_RE.test(email) || email.length > 180) {
    return res.status(400).json({ error: "Please enter a valid email address.", field: "email" });
  }
  if (message.length < 10 || message.length > 3000) {
    return res.status(400).json({ error: "Please write a message between 10 and 3000 characters.", field: "message" });
  }

  const doc = await ContactMessage.create({
    name,
    email,
    topic,
    ngoName,
    message,
    status: "new",
  });

  res.status(201).json({
    ok: true,
    id: String(doc._id),
    status: doc.status,
    createdAt: doc.createdAt,
    message: "Your message was received by the TrustAid developer team.",
  });
}

module.exports = { submitContactMessage };
