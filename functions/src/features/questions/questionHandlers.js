const {onRequest} = require("firebase-functions/v2/https");
const {db, FieldValue} = require("../../config/firebase");

const addQuestion = onRequest(async (request, response) => {
  if (request.method !== "POST") {
    return response.status(405).json({
      success: false,
      message: "Method not allowed. Use POST.",
    });
  }

  try {
    const {examId, questionText, correctAnswer, order} = request.body;

    if (!examId || !questionText || typeof questionText !== "string") {
      return response.status(400).json({
        success: false,
        message: "Exam ID and question text are required.",
      });
    }

    if (typeof correctAnswer !== "boolean") {
      return response.status(400).json({
        success: false,
        message: "Correct answer must be true or false.",
      });
    }

    if (!Number.isInteger(order) || order < 1) {
      return response.status(400).json({
        success: false,
        message: "Order must be a positive integer.",
      });
    }

    const examRef = db.collection("exams").doc(examId);
    const examDoc = await examRef.get();

    if (!examDoc.exists) {
      return response.status(404).json({
        success: false,
        message: "Exam not found.",
      });
    }

    const questionRef = examRef.collection("questions").doc();

    await db.runTransaction(async (transaction) => {
      transaction.set(questionRef, {
        questionText: questionText.trim(),
        order: order,
        createdAt: FieldValue.serverTimestamp(),
      });

      transaction.set(
          examRef.collection("answerKeys").doc(questionRef.id),
          {correctAnswer: correctAnswer},
      );
    });

    return response.status(201).json({
      success: true,
      message: "Question added successfully.",
      questionId: questionRef.id,
    });
  } catch (error) {
    console.error("Add Question Error:", error);
    return response.status(500).json({
      success: false,
      message: "Something went wrong while adding the question.",
    });
  }
});

const getQuestions = onRequest(async (request, response) => {
  if (request.method !== "GET") {
    return response.status(405).json({
      success: false,
      message: "Method not allowed. Use GET.",
    });
  }

  try {
    const {examId} = request.query;

    if (!examId) {
      return response.status(400).json({
        success: false,
        message: "Exam ID is required.",
      });
    }

    const examRef = db.collection("exams").doc(examId);
    const examDoc = await examRef.get();

    if (!examDoc.exists) {
      return response.status(404).json({
        success: false,
        message: "Exam not found.",
      });
    }

    const snapshot = await examRef
        .collection("questions")
        .orderBy("order")
        .get();

    const questions = snapshot.docs.map((doc) => ({
      id: doc.id,
      questionText: doc.data().questionText,
      order: doc.data().order,
    }));

    return response.status(200).json({
      success: true,
      count: questions.length,
      questions: questions,
    });
  } catch (error) {
    console.error("Get Questions Error:", error);
    return response.status(500).json({
      success: false,
      message: "Something went wrong while getting questions.",
    });
  }
});

const deleteQuestion = onRequest(async (request, response) => {
  if (request.method !== "DELETE") {
    return response.status(405).json({
      success: false,
      message: "Method not allowed. Use DELETE.",
    });
  }

  try {
    const {examId, questionId} = request.query;

    if (!examId || !questionId) {
      return response.status(400).json({
        success: false,
        message: "Exam ID and Question ID are required.",
      });
    }

    const examRef = db.collection("exams").doc(examId);
    const examDoc = await examRef.get();

    if (!examDoc.exists) {
      return response.status(404).json({
        success: false,
        message: "Exam not found.",
      });
    }

    const questionRef = examRef.collection("questions").doc(questionId);
    const questionDoc = await questionRef.get();

    if (!questionDoc.exists) {
      return response.status(404).json({
        success: false,
        message: "Question not found.",
      });
    }

    await db.runTransaction(async (transaction) => {
      transaction.delete(questionRef);
      transaction.delete(
          examRef.collection("answerKeys").doc(questionId),
      );
    });

    return response.status(200).json({
      success: true,
      message: "Question deleted successfully.",
    });
  } catch (error) {
    console.error("Delete Question Error:", error);
    return response.status(500).json({
      success: false,
      message: "Something went wrong while deleting the question.",
    });
  }
});
const getQuestionsWithAnswers = onRequest(async (request, response) => {
  if (request.method !== "GET") {
    return response.status(405).json({
      success: false,
      message: "Method not allowed. Use GET.",
    });
  }

  try {
    const {examId} = request.query;

    if (!examId) {
      return response.status(400).json({
        success: false,
        message: "Exam ID is required.",
      });
    }

    const examRef = db.collection("exams").doc(examId);
    const examDoc = await examRef.get();

    if (!examDoc.exists) {
      return response.status(404).json({
        success: false,
        message: "Exam not found.",
      });
    }

    const [questionsSnap, answersSnap] = await Promise.all([
      examRef.collection("questions").orderBy("order").get(),
      examRef.collection("answerKeys").get(),
    ]);

    const answers = {};
    answersSnap.docs.forEach((doc) => {
      answers[doc.id] = doc.data().correctAnswer;
    });

    const questions = questionsSnap.docs.map((doc) => ({
      id: doc.id,
      questionText: doc.data().questionText,
      order: doc.data().order,
      correctAnswer: answers[doc.id],
    }));

    return response.status(200).json({
      success: true,
      count: questions.length,
      questions: questions,
    });
  } catch (error) {
    console.error("Get Questions With Answers Error:", error);
    return response.status(500).json({
      success: false,
      message: "Something went wrong while getting questions.",
    });
  }
});

const updateQuestion = onRequest(async (request, response) => {
  if (request.method !== "PATCH") {
    return response.status(405).json({
      success: false,
      message: "Method not allowed. Use PATCH.",
    });
  }

  try {
    const {
      examId,
      questionId,
      questionText,
      correctAnswer,
      order,
    } = request.body || {};

    // Validate IDs
    if (
      typeof examId !== "string" ||
      !examId.trim() ||
      examId.includes("/") ||
      typeof questionId !== "string" ||
      !questionId.trim() ||
      questionId.includes("/")
    ) {
      return response.status(400).json({
        success: false,
        message: "Valid Exam ID and Question ID are required.",
      });
    }

    // Validate question text
    if (
      typeof questionText !== "string" ||
      !questionText.trim()
    ) {
      return response.status(400).json({
        success: false,
        message: "Question text is required.",
      });
    }

    // Validate correct answer
    if (typeof correctAnswer !== "boolean") {
      return response.status(400).json({
        success: false,
        message: "Correct answer must be true or false.",
      });
    }

    // Validate order
    if (!Number.isInteger(order) || order < 1) {
      return response.status(400).json({
        success: false,
        message: "Order must be a positive integer.",
      });
    }

    const examRef = db.collection("exams").doc(examId);
    const questionRef = examRef
        .collection("questions")
        .doc(questionId);

    const answerRef = examRef
        .collection("answerKeys")
        .doc(questionId);

    const result = await db.runTransaction(async (transaction) => {
      const examDoc = await transaction.get(examRef);
      const questionDoc = await transaction.get(questionRef);

      if (!examDoc.exists) {
        return "EXAM_NOT_FOUND";
      }

      if (!questionDoc.exists) {
        return "QUESTION_NOT_FOUND";
      }

      transaction.update(questionRef, {
        questionText: questionText.trim(),
        order: order,
      });

      transaction.set(
          answerRef,
          {correctAnswer: correctAnswer},
          {merge: true},
      );

      return "SUCCESS";
    });

    if (result === "EXAM_NOT_FOUND") {
      return response.status(404).json({
        success: false,
        message: "Exam not found.",
      });
    }

    if (result === "QUESTION_NOT_FOUND") {
      return response.status(404).json({
        success: false,
        message: "Question not found.",
      });
    }

    return response.status(200).json({
      success: true,
      message: "Question updated successfully.",
      questionId: questionId,
    });
  } catch (error) {
    console.error("Update Question Error:", error);

    return response.status(500).json({
      success: false,
      message: "Something went wrong while updating the question.",
    });
  }
});

module.exports = {addQuestion, getQuestions, deleteQuestion, getQuestionsWithAnswers,updateQuestion};
