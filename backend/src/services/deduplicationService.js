/**
 * Merge and review duplicate NGO identities (Stage 6).
 */
function deduplicate(records) {
  throw Object.assign(new Error("Deduplication is not enabled yet"), {
    statusCode: 501,
    publicMessage: "Deduplication arrives in Stage 6",
    context: { count: Array.isArray(records) ? records.length : 0 },
  });
}

module.exports = { deduplicate };
