/**
 * Convert Firestore timestamps and Dates into milliseconds.
 * @param {Date|Object} value Firestore timestamp or Date value.
 * @return {?number} Epoch milliseconds or null when invalid.
 */
function timestampMillis(value) {
  if (value instanceof Date) return value.getTime();
  if (value && typeof value.toMillis === "function") return value.toMillis();
  if (value && typeof value.toDate === "function") {
    return value.toDate().getTime();
  }
  return null;
}

/**
 * Calculate elapsed seconds using trusted completion time and session data.
 * @param {Object} session Session document data.
 * @param {Date|Object} completedAt Trusted server-side completion timestamp.
 * @param {?number} durationMinutes Configured exam duration, when available.
 * @return {?number} Integer elapsed seconds or null if timestamps are invalid.
 */
function calculateTimeTakenSeconds(session, completedAt, durationMinutes) {
  const startedMillis = timestampMillis(session.startedAt);
  const completedMillis = timestampMillis(completedAt);
  if (!Number.isFinite(startedMillis) || !Number.isFinite(completedMillis) ||
      completedMillis < startedMillis) {
    return null;
  }

  let elapsedSeconds = Math.floor((completedMillis - startedMillis) / 1000);
  const deadlineMillis = timestampMillis(session.deadline);
  if (Number.isFinite(deadlineMillis) && deadlineMillis >= startedMillis) {
    elapsedSeconds = Math.min(elapsedSeconds,
        Math.floor((deadlineMillis - startedMillis) / 1000));
  }
  if (Number.isFinite(durationMinutes) && durationMinutes > 0) {
    elapsedSeconds = Math.min(elapsedSeconds,
        Math.floor(durationMinutes * 60));
  }
  return Math.max(0, elapsedSeconds);
}

module.exports = {calculateTimeTakenSeconds, timestampMillis};
