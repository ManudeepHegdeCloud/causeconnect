const express = require("express");
const adminController = require("../controllers/adminController");
const { requireAuth, requireDevOwner } = require("../utils/adminAuth");
const { rateLimit } = require("../middleware/rateLimit");

const router = express.Router();
const authLimiter = rateLimit({ windowMs: 60_000, max: 20 });

function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

router.get("/status", adminController.getAdminStatus);

// Public user / developer registration & sign in
router.post("/auth/register", authLimiter, asyncHandler(adminController.registerDev));
router.post("/auth/verify-otp", authLimiter, asyncHandler(adminController.verifyRegisterOtp));
router.post("/auth/resend-otp", authLimiter, asyncHandler(adminController.resendRegisterOtp));
router.post("/auth/login", authLimiter, asyncHandler(adminController.loginDev));
router.post("/auth/google", authLimiter, asyncHandler(adminController.loginWithGoogle));
router.get("/auth/me", requireAuth, asyncHandler(adminController.getMe));
router.patch("/auth/profile", requireAuth, asyncHandler(adminController.updateMyProfile));

// Developer-only routes (owner email required — 403 for ordinary users)
router.get("/dashboard", requireDevOwner, asyncHandler(adminController.getDashboard));
router.get("/messages", requireDevOwner, asyncHandler(adminController.listMessages));
router.patch("/messages/:id", requireDevOwner, asyncHandler(adminController.updateMessage));
router.delete("/messages/:id", requireDevOwner, asyncHandler(adminController.deleteMessage));

module.exports = router;
