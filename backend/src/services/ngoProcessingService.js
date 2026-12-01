/**
 * Normalization and validation of discovered NGO records (Stage 6).
 */
function processRecord(raw) {
  throw Object.assign(new Error("NGO processing is not enabled yet"), {
    statusCode: 501,
    publicMessage: "Data processing arrives in Stage 6",
    context: { hasRaw: Boolean(raw) },
  });
}

module.exports = { processRecord };
