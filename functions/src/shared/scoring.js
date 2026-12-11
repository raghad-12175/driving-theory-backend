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

module.exports = {calculateScore};
