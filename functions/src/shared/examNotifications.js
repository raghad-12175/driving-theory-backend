const {FieldValue} = require("../config/firebase");

/**
 * Return a stable notification reference scoped to the exam.
 * @param {Object} db Firestore Admin client.
 * @param {string} examId Exam document ID.
 * @param {string} sessionId Exam session ID.
 * @param {string} type Notification event type.
 * @return {?Object} Notification reference, or null for an invalid exam ID.
 */
function notificationReference(db, examId, sessionId, type) {
  if (
    typeof examId !== "string" ||
    !examId ||
    examId.trim() !== examId ||
    examId.length > 128 ||
    examId.includes("/")
  ) return null;
  const notificationId = `${sessionId}_${type}`;
  return db.collection("examNotifications").doc(examId)
      .collection("notifications").doc(notificationId);
}

/**
 * Build the event document stored with the session state transition.
 * @param {Object} values Notification data.
 * @return {Object} Firestore notification data.
 */
function notificationData(values) {
  const {
    notificationId,
    candidateId,
    candidateName,
    examId,
    sessionId,
    type,
    finalScore,
    totalQuestions,
    timeTakenSeconds,
  } = values;
  const labels = {
    exam_started: "Exam started",
    exam_completed: "Exam completed",
    exam_expired: "Exam expired",
    exam_abandoned: "Exam abandoned",
  };
  const title = labels[type];
  const message = type === "exam_started" ?
    `${candidateName || "A candidate"} started the exam.` :
    candidateName ?
      `${candidateName} ${title.toLowerCase()}.` :
      `A candidate ${title.toLowerCase()}.`;
  const result = {
    notificationId,
    candidateId,
    examId,
    sessionId,
    type,
    title,
    message,
    isRead: false,
    createdAt: FieldValue.serverTimestamp(),
    readAt: null,
  };
  if (candidateName) result.candidateName = candidateName;
  if (finalScore !== undefined) result.finalScore = finalScore;
  if (totalQuestions !== undefined) result.totalQuestions = totalQuestions;
  if (timeTakenSeconds !== undefined) {
    result.timeTakenSeconds = timeTakenSeconds;
  }
  return result;
}

module.exports = {notificationReference, notificationData};