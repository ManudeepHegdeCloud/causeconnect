const express = require("express");
const contactController = require("../controllers/contactController");
const { rateLimit } = require("../middleware/rateLimit");

const router = express.Router();
const contactLimiter = rateLimit({ windowMs: 60_000, max: 15 });

function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

router.post("/contact", contactLimiter, asyncHandler(contactController.submitContactMessage));

module.exports = router;
