// Project the fixed Storage Health observation without private paths or history.
const object = x => x !== null && typeof x === "object" && !Array.isArray(x);
const integer = x => Number.isSafeInteger(x) && x >= 0 ? x : null;
const TEMPORARY_REVIEW_MAX_AGE_MS = 7 * 60 * 60 * 1000;
const TEMPORARY_REVIEW_REASONS = new Map([
  ['clear', ['no_threshold_hit', 'insufficient_history']],
  ['review_suggested', ['persistent_candidates']],
  ['partial', ['incomplete_scan']],
]);
const TEMPORARY_REVIEW_COVERAGE = ['var_tmp', 'user_publish_cache'];

export function projectTemporaryReview(value) {
  if (!object(value)) return null;
  const {status, reason, observed_at, allocated_bytes, persistent_allocated_bytes, candidate_count, coverage} = value;
  if (!TEMPORARY_REVIEW_REASONS.get(status)?.includes(reason)
      || typeof observed_at !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|\+00:00)$/.test(observed_at)
      || integer(allocated_bytes) === null || integer(persistent_allocated_bytes) === null
      || persistent_allocated_bytes > allocated_bytes || integer(candidate_count) === null || candidate_count > 48
      || !Array.isArray(coverage) || coverage.length > TEMPORARY_REVIEW_COVERAGE.length
      || new Set(coverage).size !== coverage.length || coverage.some(label => !TEMPORARY_REVIEW_COVERAGE.includes(label))) return null;
  const observed = Date.parse(observed_at);
  if (!Number.isFinite(observed) || new Date(observed).toISOString().slice(0, 19) !== observed_at.slice(0, 19)) return null;
  return {status, reason, observed_at, allocated_bytes, persistent_allocated_bytes, candidate_count, coverage: [...coverage]};
}

export function temporaryReviewEvidence(input, now = Date.now()) {
  const value = projectTemporaryReview(input);
  const source = 'existing_Storage_Health_report';
  if (!value) return {source, state: 'unknown', collection_error: 'temporary_review_missing_or_invalid', cleanup_authorized: false};
  const age = now - Date.parse(value.observed_at);
  if (age < 0) return {source, state: 'unknown', collection_error: 'source_clock_ahead', cleanup_authorized: false};
  const stale = age > TEMPORARY_REVIEW_MAX_AGE_MS;
  return {...value, source, state: stale ? 'stale' : value.status === 'partial' ? 'partial' : 'observed',
    age_seconds: age / 1000, collection_error: stale ? 'temporary_review_expired' : null,
    counts_are_lower_bounds: value.status === 'partial',
    suggested_next_step: !stale && value.status !== 'clear' ? 'request_targeted_read' : null,
    cleanup_authorized: false};
}
