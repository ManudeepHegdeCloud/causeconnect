const express = require("express");
const { asyncHandler } = require("../utils/asyncHandler");
const { rateLimit } = require("../middleware/rateLimit");
const crisisController = require("../controllers/crisisController");

const router = express.Router();

router.get(
  "/crisis/alerts",
  rateLimit({ windowMs: 60_000, max: 20 }),
  asyncHandler(crisisController.getAlerts)
);

module.exports = router;

