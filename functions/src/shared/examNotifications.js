const {FieldValue} = require("../config/firebase");

/**
 * Return a stable notification reference for one event on one session.
 * @param {Object} db Firestore Admin client.
 * @param {Object} exam Exam document data.
 * @param {string} sessionId Exam session ID.
 * @param {string} type Notification event type.
 * @return {?Object} Notification document reference, or null if unassigned.
 */
function notificationReference(db, exam, sessionId, type) {
  if (!exam.examinerId) return null;
  const notificationId = `${sessionId}_${type}`;
  return db.collection("examinerNotifications").doc(exam.examinerId)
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
    examinerId,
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
    exam_completed: "Exam completed",
    exam_expired: "Exam expired",
    exam_abandoned: "Exam abandoned",
  };
  const title = labels[type];
  const message = candidateName ?
    `${candidateName} ${title.toLowerCase()}.` :
    `A candidate ${title.toLowerCase()}.`;
  const result = {
    notificationId,
    examinerId,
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
