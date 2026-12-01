const mongoose = require("mongoose");

const adminUserSchema = new mongoose.Schema(
  {
    name: { type: String, trim: true, maxlength: 120, default: "" },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: false, default: null },
    googleSub: { type: String, default: null, index: true },
    authProviders: { type: [String], default: ["password"] },
    avatarUrl: { type: String, default: "" },
    usernameConfirmed: { type: Boolean, default: true },
    role: { type: String, enum: ["admin", "reviewer", "developer", "user"], default: "user" },
    active: { type: Boolean, default: true },
    lastLoginAt: { type: Date, default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.model("AdminUser", adminUserSchema);
