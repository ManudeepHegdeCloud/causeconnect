const express = require("express");
const { asyncHandler } = require("../utils/asyncHandler");
const { rateLimit } = require("../middleware/rateLimit");
const ngoController = require("../controllers/ngoController");

const router = express.Router();

router.get("/health", ngoController.getHealth);
router.get("/ml/metrics", asyncHandler(ngoController.getMlStatus));
router.get("/ngos/categories", ngoController.getCategories);
router.get(
  "/ngos/nearby",
  rateLimit({ windowMs: 60_000, max: 30 }),
  asyncHandler(ngoController.getNearby)
);
router.get(
  "/ngos/search",
  rateLimit({ windowMs: 60_000, max: 30 }),
  asyncHandler(ngoController.searchNgos)
);
router.get(
  "/ngos/enrichment",
  rateLimit({ windowMs: 60_000, max: 60 }),
  asyncHandler(ngoController.getEnrichment)
);
router.post(
  "/ngos/discover",
  rateLimit({ windowMs: 60_000, max: 5 }),
  asyncHandler(ngoController.startDiscovery)
);
router.get("/ngos/:id", asyncHandler(ngoController.getNgoById));

module.exports = router;
