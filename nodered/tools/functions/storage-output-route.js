const s = msg.storage;
const alert = msg.storage_selected_alert;
const review = s.input.external_temporary_review;
const positiveInt = (value) => Number.isSafeInteger(value) && value > 0;
const observed = typeof review?.observed_at === "string" && /^\d{4}-\d{2}-\d{2}T/.test(review.observed_at)
    ? Date.parse(review.observed_at) : NaN;
// Home Assistant already applies the producer's freshness window to review_suggested.
const reviewBytes = s.external_review_due && positiveInt(review?.allocated_bytes) && positiveInt(review.candidate_count) &&
    Number.isFinite(observed) && observed <= s.now + 60000 ? review.allocated_bytes : null;
// Attach the current observation only to this delivery, so a pending alert can
// be retried without repeating a recommendation that is no longer supported.
const selectedAlert = alert && {
    ...alert, test_mode: s.testMode,
    storage_external_review_bytes: alert.storage_notification_kind === "capacity" &&
        alert.payload?.severity === "critical" ? reviewBytes : null
};
const event = { ...msg, payload: {
    event: "health_check", severity: s.severity, previous: s.previous, used: s.used, freeGiB: s.free,
    growth24h: s.growth24h, growth7d: s.growth7d, growthCause: s.growth_cause,
    growthCauseBytes: s.growth_cause_bytes, remediationRequested: msg.storage_remediation !== null,
    at: new Date(s.now).toISOString()
} };
return [
    msg.test_mode === true ? [] : msg.storage_mqtt,
    selectedAlert,
    event,
    msg.storage_remediation
];
