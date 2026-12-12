const {timestampMillis} = require("./examDuration");

/**
 * Calculates a session score and the total number of exam questions.
 * @param {FirebaseFirestore.DocumentReference} sessionRef
 * @param {FirebaseFirestore.DocumentReference} examRef
 * @return {Promise<{score: number, totalQuestions: number}>}
 */
async function calculateScore(sessionRef, examRef) {
  const [answersSnapshot, questionsSnapshot, keysSnapshot] =
    await Promise.all([
      sessionRef.collection("answers").get(),
      examRef.collection("questions").get(),
      examRef.collection("answerKeys").get(),
    ]);

  const answers = {};
  answersSnapshot.docs.forEach((doc) => {
    answers[doc.id] = doc.data().answer;
  });

  const answerKeys = {};
  keysSnapshot.docs.forEach((doc) => {
    answerKeys[doc.id] = doc.data().correctAnswer;
  });

  let score = 0;

  questionsSnapshot.docs.forEach((doc) => {
    const questionId = doc.id;

    if (
      Object.prototype.hasOwnProperty.call(answers, questionId) &&
      Object.prototype.hasOwnProperty.call(answerKeys, questionId) &&
      answers[questionId] === answerKeys[questionId]
    ) {
      score++;
    }
  });

  return {
    score,
    totalQuestions: questionsSnapshot.size,
  };
}

/**
 * Calculate a score from the same transactional snapshot used to end a session.
 * @param {FirebaseFirestore.Transaction} transaction Firestore transaction.
 * @param {FirebaseFirestore.DocumentReference} sessionRef Session reference.
 * @param {FirebaseFirestore.DocumentReference} examRef Exam reference.
 * @param {Object} session Session document data.
 * @return {Promise<{score: number, totalQuestions: number}>}
 */
async function calculateScoreInTransaction(
    transaction, sessionRef, examRef, session) {
  const [answersSnapshot, questionsSnapshot, keysSnapshot] =
    await Promise.all([
      transaction.get(sessionRef.collection("answers")),
      transaction.get(examRef.collection("questions")),
      transaction.get(examRef.collection("answerKeys")),
    ]);

  const deadlineMillis = timestampMillis(session.deadline);
  const answers = new Map();
  answersSnapshot.docs.forEach((doc) => {
    const data = doc.data();
    const answeredAt = timestampMillis(data.answeredAt);
    if (Number.isFinite(deadlineMillis) &&
        (!Number.isFinite(answeredAt) || answeredAt >= deadlineMillis)) {
      return;
    }
    if (typeof data.answer === "boolean") {
      answers.set(doc.id, data.answer);
    }
  });

  const answerKeys = new Map();
  keysSnapshot.docs.forEach((doc) => {
    const answer = doc.data().correctAnswer;
    if (typeof answer === "boolean") answerKeys.set(doc.id, answer);
  });

  let score = 0;
  questionsSnapshot.docs.forEach((doc) => {
    if (answers.has(doc.id) && answerKeys.has(doc.id) &&
        answers.get(doc.id) === answerKeys.get(doc.id)) {
      score++;
    }
  });

  return {score, totalQuestions: questionsSnapshot.size};
}

module.exports = {calculateScore, calculateScoreInTransaction};
