const mongoose = require("mongoose");

const duplicateReviewSchema = new mongoose.Schema(
  {
    primaryNgoId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Ngo",
      required: true,
    },
    candidateNgoId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Ngo",
      required: true,
    },
    score: { type: Number, min: 0, max: 1, required: true },
    reasons: { type: [String], default: [] },
    status: {
      type: String,
      enum: ["pending", "merged", "kept_separate", "dismissed"],
      default: "pending",
      index: true,
    },
    resolvedBy: { type: String, default: "" },
    resolvedAt: { type: Date },
  },
  { timestamps: true }
);

module.exports = mongoose.model("DuplicateReview", duplicateReviewSchema);
