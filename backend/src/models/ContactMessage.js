const mongoose = require("mongoose");

const contactMessageSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    email: { type: String, required: true, trim: true, lowercase: true, maxlength: 180 },
    topic: {
      type: String,
      enum: ["general", "ngo_correction", "bug_report", "partnership", "data_source"],
      default: "general",
    },
    ngoName: { type: String, trim: true, maxlength: 160, default: "" },
    message: { type: String, required: true, trim: true, maxlength: 3000 },
    status: {
      type: String,
      enum: ["new", "in_review", "resolved"],
      default: "new",
      index: true,
    },
    devNotes: { type: String, trim: true, maxlength: 1500, default: "" },
    reviewedBy: { type: String, trim: true, default: "" },
    reviewedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

contactMessageSchema.index({ createdAt: -1 });

module.exports = mongoose.model("ContactMessage", contactMessageSchema);
