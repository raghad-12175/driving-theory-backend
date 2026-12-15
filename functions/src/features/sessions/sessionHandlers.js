const {onRequest} = require("firebase-functions/v2/https");
const {onSchedule} = require("firebase-functions/v2/scheduler");
const {db, FieldValue} = require("../../config/firebase");
const {calculateScoreInTransaction} = require("../../shared/scoring");
const {Timestamp} = require("firebase-admin/firestore");
const {calculateTimeTakenSeconds} = require("../../shared/examDuration");
const {withCandidate} = require("../../shared/auth");
const {notificationData, notificationReference} =
  require("../../shared/examNotifications");

const startExam = onRequest(withCandidate(async (request, response) => {
  if (request.method !== "POST") {
    return response.status(405).json({
      success: false,
      message: "Method not allowed. Use POST.",
    });
  }

  try {
    const {examId} = request.body || {};
    const candidateId = request.auth.uid;

    if (typeof examId !== "string" || !examId.trim()) {
      return response.status(400).json({
        success: false,
        message: "Exam ID is required.",
      });
    }
    const validatedExamId = examId.trim();

    const examRef = db.collection("exams").doc(validatedExamId);
    const attemptRef = db.collection("examAttempts")
        .doc(`${validatedExamId}_${candidateId}`);
    const capacityRef = db.collection("examCapacity").doc(validatedExamId);
    const sessionRef = db.collection("examSessions").doc();

    const result = await db.runTransaction(async (transaction) => {
      const [attemptDoc, examDoc] = await Promise.all([
        transaction.get(attemptRef),
        transaction.get(examRef),
      ]);
      await transaction.get(capacityRef);

      if (!examDoc.exists) {
        return {error: "Exam not found.", status: 404};
      }

      if (attemptDoc.exists) {
        return {error: "You have already attempted this exam.", status: 400};
      }

      const sessionsQuery = db.collection("examSessions")
          .where("examId", "==", validatedExamId)
          .where("status", "==", "active");
      const sessionsSnapshot = await transaction.get(sessionsQuery);

      if (sessionsSnapshot.size >= 2) {
        return {
          error: "Exam is full. Maximum 2 candidates allowed.",
          status: 400,
        };
      }

      const exam = examDoc.data();
      const durationMinutes = exam.durationMinutes;
      if (!Number.isInteger(durationMinutes) || durationMinutes <= 0) {
        return {error: "Exam duration is invalid.", status: 400};
      }
      const questions = await transaction.get(
          examRef.collection("questions"),
      );

      if (questions.empty) {
        return {
          error: "Cannot start an exam without questions.",
          status: 400,
        };
      }

      const startedAt = Timestamp.now();
      const deadline = new Date(
          startedAt.toMillis() + durationMinutes * 60 * 1000,
      );

      transaction.set(capacityRef, {
        activeCount: sessionsSnapshot.size + 1,
        updatedAt: FieldValue.serverTimestamp(),
      });
      transaction.create(attemptRef, {
        examId: validatedExamId,
        candidateId,
        startedAt,
        status: "inProgress",
      });

      transaction.create(sessionRef, {
        examId: validatedExamId,
        candidateId,
        status: "active",
        currentQuestion: 1,
        lastAnsweredQuestionId: null,
        answeredCount: 0,
        totalQuestions: questions.size,
        startedAt,
        deadline: Timestamp.fromDate(deadline),
        lastActivityAt: FieldValue.serverTimestamp(),
      });

      const startedNotification = notificationReference(
          db, validatedExamId, sessionRef.id, "exam_started");
      if (startedNotification) {
        transaction.create(startedNotification, notificationData({
          notificationId: startedNotification.id,
          candidateId,
          candidateName: request.candidate && request.candidate.name,
          examId: validatedExamId,
          sessionId: sessionRef.id,
          type: "exam_started",
        }));
      }

      return {
        sessionId: sessionRef.id,
        deadline: deadline.toISOString(),
      };
    });

    if (result.error) {
      return response.status(result.status || 400).json({
        success: false,
        message: result.error,
      });
    }

    return response.status(201).json({
      success: true,
      message: "Exam started successfully.",
      sessionId: result.sessionId,
      deadline: result.deadline,
    });
  } catch (error) {
    console.error("Start Exam Error:", error);
    return response.status(500).json({
      success: false,
      message: "Something went wrong while starting the exam.",
    });
  }
}));

/**
 * Get the Firestore REST documents API base for user-authorized writes.
 * @return {string} Documents API URL.
 */
function firestoreDocumentsUrl() {
  const firebaseConfig = process.env.FIREBASE_CONFIG ?
    JSON.parse(process.env.FIREBASE_CONFIG) : {};
  const projectId = process.env.GCLOUD_PROJECT ||
    process.env.GOOGLE_CLOUD_PROJECT || firebaseConfig.projectId;
  if (!projectId) throw new Error("Firebase project ID is not configured.");

  const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;
  const apiRoot = emulatorHost ?
    `http://${emulatorHost}/v1` : "https://firestore.googleapis.com/v1";
  return `${apiRoot}/projects/${encodeURIComponent(projectId)}` +
    "/databases/(default)/documents";
}

/**
 * Make a Firestore REST request using the Candidate's verified ID token.
 * @param {string} url Firestore REST URL.
 * @param {string} idToken Verified Firebase ID token.
 * @param {string} method HTTP method.
 * @param {?Object} body JSON request body.
 * @return {Promise<{status: number, data: Object}>} REST response.
 */
async function firestoreRestRequest(url, idToken, method, body) {
  const result = await fetch(url, {
    method,
    headers: {
      "Authorization": `Bearer ${idToken}`,
      "Content-Type": "application/json",
    },
    body: body === null ? undefined : JSON.stringify(body),
  });
  const text = await result.text();
  return {
    status: result.status,
    data: text ? JSON.parse(text) : {},
  };
}

/**
 * Format a Firestore timestamp for REST update-time preconditions.
 * @param {FirebaseFirestore.Timestamp} value Firestore timestamp.
 * @return {string} RFC 3339 timestamp with nanosecond precision.
 */
function firestoreTimestamp(value) {
  const date = new Date(value.seconds * 1000).toISOString().slice(0, 19);
  return `${date}.${String(value.nanoseconds).padStart(9, "0")}Z`;
}

/**
 * Submit an answer through Firestore rules so request.time enforces the
 * deadline at atomic commit time, not only when a Function handler starts.
 * @param {Object} request Authenticated Candidate request.
 * @param {Object} input Submitted answer data.
 * @return {Promise<Object>} Transaction outcome.
 */
async function submitAnswerWithRules(request, input) {
  const documentsUrl = firestoreDocumentsUrl();
  const documentNameRoot =
    documentsUrl.slice(documentsUrl.indexOf("/projects/") + 1);
  const idToken = request.idToken;
  const sessionRef = db.collection("examSessions").doc(input.sessionId);
  for (let attempt = 0; attempt < 3; attempt++) {
    const sessionDoc = await sessionRef.get();
    if (!sessionDoc.exists) return {error: "notFound"};

    const session = sessionDoc.data();
    if (session.candidateId !== request.auth.uid) {
      return {error: "forbidden"};
    }
    if (session.status !== "active") return {error: "notActive"};
    if (session.deadline &&
        Timestamp.now().toMillis() >= session.deadline.toMillis()) {
      return {error: "expired"};
    }

    const questionRef = db.collection("exams").doc(session.examId)
        .collection("questions").doc(input.questionId);
    const answerRef = sessionRef.collection("answers").doc(input.questionId);
    const [questionDoc, answerDoc] = await Promise.all([
      questionRef.get(),
      answerRef.get(),
    ]);
    if (!questionDoc.exists) return {error: "questionNotFound"};

    const answeredCount = (session.answeredCount || 0) +
      (answerDoc.exists ? 0 : 1);
    if (answeredCount > (session.totalQuestions || 0)) {
      return {error: "invalidProgress"};
    }
    const questionOrder = questionDoc.data().order;
    const currentQuestion = input.currentQuestion === undefined ?
      (Number.isInteger(questionOrder) ? questionOrder :
        session.currentQuestion) : input.currentQuestion;
    if (!Number.isInteger(currentQuestion) || currentQuestion < 1) {
      return {error: "invalidProgress"};
    }

    const sessionPath = `examSessions/${encodeURIComponent(input.sessionId)}`;
    const answerPath = `${sessionPath}/answers/` +
      encodeURIComponent(input.questionId);
    const writes = [
      {
        update: {
          name: `${documentNameRoot}/${answerPath}`,
          fields: {
            questionId: {stringValue: input.questionId},
            answer: {booleanValue: input.answer},
          },
        },
        updateMask: {fieldPaths: ["questionId", "answer"]},
        updateTransforms: [{
          fieldPath: "answeredAt",
          setToServerValue: "REQUEST_TIME",
        }],
      },
      {
        update: {
          name: `${documentNameRoot}/${sessionPath}`,
          fields: {
            answeredCount: {integerValue: String(answeredCount)},
            currentQuestion: {integerValue: String(currentQuestion)},
            lastAnsweredQuestionId: {stringValue: input.questionId},
          },
        },
        updateMask: {
          fieldPaths: [
            "answeredCount",
            "currentQuestion",
            "lastAnsweredQuestionId",
          ],
        },
        updateTransforms: [{
          fieldPath: "lastActivityAt",
          setToServerValue: "REQUEST_TIME",
        }],
        currentDocument: {
          updateTime: firestoreTimestamp(sessionDoc.updateTime),
        },
      },
    ];
    if (answerDoc.exists) {
      writes[0].currentDocument = {
        updateTime: firestoreTimestamp(answerDoc.updateTime),
      };
    } else {
      writes[0].currentDocument = {exists: false};
    }

    const committedAnswer = await firestoreRestRequest(
        `${documentsUrl}:commit`, idToken, "POST", {writes});
    if (committedAnswer.status === 200) return {};

    const errorStatus = committedAnswer.data.error &&
      committedAnswer.data.error.status;
    if (committedAnswer.status === 403) {
      const currentSession = await sessionRef.get();
      if (currentSession.exists) {
        const latest = currentSession.data();
        if (latest.status !== "active") return {error: "notActive"};
        if (latest.deadline &&
            Timestamp.now().toMillis() >= latest.deadline.toMillis()) {
          return {error: "expired"};
        }
      }
      return {error: "forbidden"};
    }
    if (errorStatus === "FAILED_PRECONDITION" ||
        errorStatus === "ABORTED" || committedAnswer.status === 409) {
      continue;
    }
    throw new Error("The answer write could not be committed: " +
      `${committedAnswer.status} ${errorStatus || "unknown"}: ` +
      `${committedAnswer.data.error &&
        committedAnswer.data.error.message || "no error detail"}`);
  }
  return {error: "conflict"};
}

const submitAnswer = onRequest(withCandidate(async (request, response) => {
  if (request.method !== "POST") {
    return response.status(405).json({
      success: false,
      message: "Method not allowed. Use POST.",
    });
  }

  try {
    const {sessionId, questionId, answer, currentQuestion} = request.body || {};

    if (typeof sessionId !== "string" || !sessionId.trim() ||
        typeof questionId !== "string" || !questionId.trim() ||
        typeof answer !== "boolean") {
      return response.status(400).json({
        success: false,
        message: "Session ID, Question ID and a true/false answer " +
          "are required.",
      });
    }

    if (currentQuestion !== undefined &&
        (!Number.isInteger(currentQuestion) || currentQuestion < 1)) {
      return response.status(400).json({
        success: false,
        message: "Current question must be a positive integer.",
      });
    }

    const result = await submitAnswerWithRules(request, {
      sessionId,
      questionId,
      answer,
      currentQuestion,
    });

    if (result.error === "expired") {
      await expireSession(db.collection("examSessions").doc(sessionId));
      return response.status(400).json({
        success: false,
        message: "Exam time has expired.",
      });
    }
    if (result.error === "notFound") {
      return response.status(404).json({
        success: false,
        message: "Exam session not found.",
      });
    }
    if (result.error === "forbidden") {
      return response.status(403).json({
        success: false,
        message: "You are not authorized to access this exam session.",
      });
    }
    if (result.error === "questionNotFound") {
      return response.status(404).json({
        success: false,
        message: "Question not found in this exam.",
      });
    }
    if (result.error === "notActive") {
      return response.status(400).json({
        success: false,
        message: "This exam session is not active.",
      });
    }
    if (result.error === "conflict") {
      return response.status(409).json({
        success: false,
        message: "The exam session changed; submit the answer again.",
      });
    }
    if (result.error === "invalidProgress") {
      return response.status(400).json({
        success: false,
        message: "The answer would exceed the exam question count.",
      });
    }

    return response.status(200).json({
      success: true,
      message: "Answer submitted successfully.",
    });
  } catch (error) {
    console.error("Submit Answer Error:", error);
    return response.status(500).json({
      success: false,
      message: "Something went wrong while submitting the answer.",
    });
  }
}));

/**
 * Decrement the active-session counter within a terminal transition.
 * @param {FirebaseFirestore.Transaction} transaction Firestore transaction.
 * @param {FirebaseFirestore.DocumentReference} capacityRef Counter reference.
 * @param {FirebaseFirestore.DocumentSnapshot} capacityDoc Counter snapshot.
 */
function releaseActiveSlot(transaction, capacityRef, capacityDoc) {
  const activeCount = capacityDoc.exists ?
    Math.max(0, Number(capacityDoc.data().activeCount) - 1) : 0;
  transaction.set(capacityRef, {
    activeCount,
    updatedAt: FieldValue.serverTimestamp(),
  });
}

/**
 * Atomically expire an active session after its server-side deadline.
 * @param {FirebaseFirestore.DocumentReference} sessionRef Session reference.
 * @return {Promise<boolean>} Whether this call performed the transition.
 */
async function expireSession(sessionRef) {
  return db.runTransaction(async (transaction) => {
    const sessionDoc = await transaction.get(sessionRef);
    if (!sessionDoc.exists || sessionDoc.data().status !== "active") {
      return false;
    }

    const session = sessionDoc.data();
    const deadline = session.deadline;
    if (!deadline || deadline.toMillis() > Timestamp.now().toMillis()) {
      return false;
    }

    const examRef = db.collection("exams").doc(session.examId);
    const attemptRef = db.collection("examAttempts")
        .doc(`${session.examId}_${session.candidateId}`);
    const capacityRef = db.collection("examCapacity").doc(session.examId);
    const candidateRef = db.collection("candidates").doc(session.candidateId);
    const [examDoc, attemptDoc, capacityDoc, candidateDoc] =
      await Promise.all([
        transaction.get(examRef),
        transaction.get(attemptRef),
        transaction.get(capacityRef),
        transaction.get(candidateRef),
      ]);
    const exam = examDoc.exists ? examDoc.data() : {};
    const attempt = attemptDoc.exists ? attemptDoc.data() : null;
    if (attempt && (attempt.candidateId !== session.candidateId ||
        attempt.examId !== session.examId ||
        attempt.status !== "inProgress")) {
      throw new Error("The exam attempt record is inconsistent.");
    }

    const {score, totalQuestions} = await calculateScoreInTransaction(
        transaction, sessionRef, examRef, session);
    const notificationRef = notificationReference(
        db, session.examId, sessionRef.id, "exam_expired");
    const notificationDoc = notificationRef ?
      await transaction.get(notificationRef) : null;
    if (Timestamp.now().toMillis() < deadline.toMillis()) return false;

    const completedAt = deadline;
    const timeTakenSeconds = calculateTimeTakenSeconds(
        session, completedAt, exam.durationMinutes);
    const scoreVisible = exam.showFinalScore === true;
    const terminalSession = {
      status: "expired",
      score,
      totalQuestions,
      scoreVisible,
      completedAt,
      finishedAt: FieldValue.serverTimestamp(),
      finishReason: "timeExpired",
      timeTakenSeconds,
    };
    const terminalAttempt = {
      examId: session.examId,
      candidateId: session.candidateId,
      status: "expired",
      score,
      totalQuestions,
      scoreVisible,
      completedAt,
      finishedAt: FieldValue.serverTimestamp(),
      finishReason: "timeExpired",
      timeTakenSeconds,
    };
    transaction.update(sessionRef, terminalSession);
    if (attemptDoc.exists) {
      transaction.update(attemptRef, terminalAttempt);
    } else {
      transaction.create(attemptRef, {
        ...terminalAttempt,
        startedAt: session.startedAt || null,
      });
    }
    releaseActiveSlot(transaction, capacityRef, capacityDoc);
    if (notificationRef && !notificationDoc.exists) {
      transaction.create(notificationRef, notificationData({
        notificationId: notificationRef.id,
        candidateId: session.candidateId,
        candidateName: candidateDoc.exists ?
          candidateDoc.data().name : undefined,
        examId: session.examId,
        sessionId: sessionRef.id,
        type: "exam_expired",
        finalScore: exam.showFinalScore === true ? score : undefined,
        totalQuestions: exam.showFinalScore === true ?
          totalQuestions : undefined,
        timeTakenSeconds,
      }));
    }
    return true;
  });
}

const finishExam = onRequest(withCandidate(async (request, response) => {
  if (request.method !== "POST") {
    return response.status(405).json({
      success: false,
      message: "Method not allowed. Use POST.",
    });
  }

  try {
    const {sessionId} = request.body || {};

    if (!sessionId) {
      return response.status(400).json({
        success: false,
        message: "Session ID is required.",
      });
    }

    const sessionRef = db.collection("examSessions").doc(sessionId);
    const transitioned = await db.runTransaction(async (transaction) => {
      const currentSession = await transaction.get(sessionRef);
      if (!currentSession.exists) return {error: "notFound"};

      const session = currentSession.data();
      if (session.candidateId !== request.auth.uid) {
        return {error: "forbidden"};
      }
      if (session.status !== "active") return {error: "notActive"};

      const examRef = db.collection("exams").doc(session.examId);
      const attemptRef = db.collection("examAttempts")
          .doc(`${session.examId}_${session.candidateId}`);
      const capacityRef = db.collection("examCapacity").doc(session.examId);
      const candidateRef = db.collection("candidates")
          .doc(session.candidateId);
      const [examDoc, attemptDoc, capacityDoc, candidateDoc] =
        await Promise.all([
          transaction.get(examRef),
          transaction.get(attemptRef),
          transaction.get(capacityRef),
          transaction.get(candidateRef),
        ]);
      if (!examDoc.exists) return {error: "examNotFound"};

      const exam = examDoc.data();
      const attempt = attemptDoc.exists ? attemptDoc.data() : null;
      if (attempt && (attempt.candidateId !== session.candidateId ||
          attempt.examId !== session.examId ||
          attempt.status !== "inProgress")) {
        return {error: "attemptInconsistent"};
      }

      const {score, totalQuestions} = await calculateScoreInTransaction(
          transaction, sessionRef, examRef, session);
      const notificationRef = notificationReference(
          db, session.examId, sessionId, "exam_completed");
      const notificationDoc = notificationRef ?
        await transaction.get(notificationRef) : null;
      if (session.deadline &&
          Timestamp.now().toMillis() >= session.deadline.toMillis()) {
        return {error: "expired"};
      }

      const completedAt = Timestamp.now();
      const timeTakenSeconds = calculateTimeTakenSeconds(
          session, completedAt, exam.durationMinutes);
      const scoreVisible = exam.showFinalScore === true;
      const terminalData = {
        status: "completed",
        score,
        totalQuestions,
        scoreVisible,
        completedAt,
        finishedAt: FieldValue.serverTimestamp(),
        timeTakenSeconds,
      };
      transaction.update(sessionRef, terminalData);
      if (attemptDoc.exists) {
        transaction.update(attemptRef, terminalData);
      } else {
        transaction.create(attemptRef, {
          ...terminalData,
          examId: session.examId,
          candidateId: session.candidateId,
          startedAt: session.startedAt || null,
        });
      }
      releaseActiveSlot(transaction, capacityRef, capacityDoc);
      if (notificationRef && !notificationDoc.exists) {
        transaction.create(notificationRef, notificationData({
          notificationId: notificationRef.id,
          candidateId: session.candidateId,
          candidateName: candidateDoc.exists ?
            candidateDoc.data().name : undefined,
          examId: session.examId,
          sessionId,
          type: "exam_completed",
          finalScore: scoreVisible ? score : undefined,
          totalQuestions: scoreVisible ? totalQuestions : undefined,
          timeTakenSeconds,
        }));
      }
      return {
        score,
        totalQuestions,
        scoreVisible,
        timeTakenSeconds,
      };
    });

    if (transitioned.error === "expired") {
      await expireSession(sessionRef);
      return response.status(409).json({
        success: false,
        message: "Exam time has expired.",
      });
    }
    if (transitioned.error) {
      const errors = {
        notFound: [404, "Exam session not found."],
        forbidden: [403, "You are not authorized to access this exam session."],
        notActive: [409, "Exam session is no longer active."],
        examNotFound: [404, "Exam not found."],
        attemptInconsistent: [409, "The exam attempt record is inconsistent."],
      };
      const [status, message] = errors[transitioned.error];
      return response.status(status).json({success: false, message});
    }
    return response.status(200).json({
      success: true,
      message: "Exam finished successfully.",
      score: transitioned.scoreVisible ? transitioned.score : null,
      totalQuestions: transitioned.scoreVisible ?
        transitioned.totalQuestions : null,
      timeTakenSeconds: transitioned.timeTakenSeconds,
    });
  } catch (error) {
    console.error("Finish Exam Error:", error);
    return response.status(500).json({
      success: false,
      message: "Something went wrong while finishing the exam.",
    });
  }
}));

const getMyExamResult = onRequest(withCandidate(async (request, response) => {
  if (request.method !== "GET") {
    return response.status(405).json({
      success: false,
      message: "Method not allowed. Use GET.",
    });
  }

  const sessionId = request.query.sessionId;
  if (typeof sessionId !== "string" || !sessionId.trim()) {
    return response.status(400).json({
      success: false,
      message: "Session ID is required.",
    });
  }

  try {
    const sessionDoc = await db.collection("examSessions")
        .doc(sessionId).get();
    if (!sessionDoc.exists) {
      return response.status(404).json({
        success: false,
        message: "Exam session not found.",
      });
    }

    const session = sessionDoc.data();
    if (session.candidateId !== request.auth.uid) {
      return response.status(403).json({
        success: false,
        message: "You are not authorized to access this exam result.",
      });
    }
    if (session.status === "active") {
      return response.status(409).json({
        success: false,
        message: "The exam result is not available until the session ends.",
      });
    }

    const scoreAvailable = session.scoreVisible === true;
    return response.status(200).json({
      success: true,
      result: {
        sessionId,
        examId: session.examId,
        status: session.status,
        scoreAvailable,
        score: scoreAvailable ? session.score : null,
        totalQuestions: scoreAvailable ? session.totalQuestions : null,
        timeTakenSeconds: Number.isInteger(session.timeTakenSeconds) ?
          session.timeTakenSeconds : null,
        completedAt: session.completedAt &&
          session.completedAt.toDate().toISOString(),
        terminationReason: session.terminationReason ||
          session.finishReason || null,
      },
    });
  } catch (error) {
    console.error("Get Candidate Exam Result Error:", error);
    return response.status(500).json({
      success: false,
      message: "Something went wrong while getting the exam result.",
    });
  }
}));

const leaveExam = onRequest(withCandidate(async (request, response) => {
  if (request.method !== "POST") {
    return response.status(405).json({
      success: false,
      message: "Method not allowed. Use POST.",
    });
  }
  const {sessionId} = request.body || {};
  if (typeof sessionId !== "string" || !sessionId.trim()) {
    return response.status(400).json({
      success: false,
      message: "Session ID is required.",
    });
  }

  try {
    const sessionRef = db.collection("examSessions").doc(sessionId);
    const result = await db.runTransaction(async (transaction) => {
      const sessionDoc = await transaction.get(sessionRef);
      if (!sessionDoc.exists) return {error: "notFound"};

      const session = sessionDoc.data();
      if (session.candidateId !== request.auth.uid) {
        return {error: "forbidden"};
      }
      if (session.status !== "active") {
        return {error: "notActive"};
      }
      if (session.deadline &&
          Timestamp.now().toMillis() >= session.deadline.toMillis()) {
        return {error: "expired"};
      }

      const attemptRef = db.collection("examAttempts")
          .doc(`${session.examId}_${request.auth.uid}`);
      const examRef = db.collection("exams").doc(session.examId);
      const capacityRef = db.collection("examCapacity").doc(session.examId);
      const candidateRef = db.collection("candidates")
          .doc(request.auth.uid);
      const [attemptDoc, examDoc, candidateDoc, capacityDoc] =
        await Promise.all([
          transaction.get(attemptRef),
          transaction.get(examRef),
          transaction.get(candidateRef),
          transaction.get(capacityRef),
        ]);
      if (!attemptDoc.exists) return {error: "attemptMissing"};

      const attempt = attemptDoc.data();
      if (attempt.candidateId !== request.auth.uid ||
          attempt.examId !== session.examId ||
          attempt.status !== "inProgress") {
        return {error: "attemptInconsistent"};
      }

      const exam = examDoc.exists ? examDoc.data() : {};
      const candidate = candidateDoc.exists ? candidateDoc.data() : {};
      const notificationRef = notificationReference(
          db, session.examId, sessionId, "exam_abandoned");
      let notificationDoc;
      if (notificationRef) {
        notificationDoc = await transaction.get(notificationRef);
      }

      const completedAt = Timestamp.now();
      const timeTakenSeconds = calculateTimeTakenSeconds(
          session, completedAt, exam.durationMinutes);
      const scoreVisible = exam.showFinalScore === true;
      transaction.update(sessionRef, {
        status: "abandoned",
        score: 0,
        scoreVisible,
        completedAt,
        finishedAt: FieldValue.serverTimestamp(),
        terminationAt: completedAt,
        terminationReason: "candidate_left",
        timeTakenSeconds,
      });
      if (notificationRef && !notificationDoc.exists) {
        transaction.create(notificationRef, notificationData({
          notificationId: notificationRef.id,
          candidateId: request.auth.uid,
          candidateName: candidate.name,
          examId: session.examId,
          sessionId,
          type: "exam_abandoned",
          finalScore: scoreVisible ? 0 : undefined,
          totalQuestions: scoreVisible ? session.totalQuestions : undefined,
          timeTakenSeconds,
        }));
      }
      transaction.update(attemptRef, {
        status: "abandoned",
        score: 0,
        scoreVisible,
        completedAt,
        finishedAt: FieldValue.serverTimestamp(),
        terminationAt: completedAt,
        terminationReason: "candidate_left",
        timeTakenSeconds,
      });
      releaseActiveSlot(transaction, capacityRef, capacityDoc);
      return {
        success: true,
        scoreVisible,
        timeTakenSeconds,
      };
    });

    if (result.error) {
      if (result.error === "expired") {
        await expireSession(sessionRef);
      }
      const responses = {
        notFound: [404, "Exam session not found."],
        forbidden: [403, "You are not authorized to access this session."],
        notActive: [409, "Only an active exam session can be left."],
        expired: [409, "Exam time has expired; the session cannot be left."],
        attemptMissing: [409, "The exam attempt record is missing."],
        attemptInconsistent: [409, "The exam attempt record is inconsistent."],
      };
      const [status, message] = responses[result.error];
      return response.status(status).json({success: false, message});
    }
    return response.status(200).json({
      success: true,
      message: "Exam abandoned successfully.",
      sessionId,
      status: "abandoned",
      score: result.scoreVisible ? 0 : null,
      terminationReason: "candidate_left",
      timeTakenSeconds: result.timeTakenSeconds,
    });
  } catch (error) {
    console.error("Leave Exam Error:", error);
    return response.status(500).json({
      success: false,
      message: "Something went wrong while leaving the exam.",
    });
  }
}));

/**
 * Build the safe session projection returned to examiner clients.
 * @param {string} sessionId Session document ID.
 * @param {Object} session Session document data.
 * @param {Object} candidate Candidate profile data.
 * @param {Object} exam Exam document data.
 * @return {Object} Monitoring-safe session data.
 */
function monitoringSession(sessionId, session, candidate, exam) {
  const deadline = session.deadline && session.deadline.toDate();
  return {
    sessionId,
    candidate: {uid: session.candidateId, name: candidate.name || null},
    exam: {id: session.examId, title: exam.title || null},
    status: session.status,
    score: Number.isInteger(session.score) ? session.score : null,
    terminationReason: session.terminationReason ||
      session.finishReason || null,
    currentQuestion: session.currentQuestion || 1,
    answeredCount: session.answeredCount || 0,
    totalQuestions: session.totalQuestions || 0,
    timeTakenSeconds: Number.isInteger(session.timeTakenSeconds) ?
      session.timeTakenSeconds : null,
    startedAt: session.startedAt && session.startedAt.toDate().toISOString(),
    deadline: deadline && deadline.toISOString(),
    remainingSeconds: deadline && session.status === "active" ?
      Math.max(0, Math.ceil((deadline.getTime() - Date.now()) / 1000)) : 0,
    lastActivityAt: session.lastActivityAt &&
      session.lastActivityAt.toDate().toISOString(),
    completedAt: session.completedAt &&
      session.completedAt.toDate().toISOString(),
    terminationAt: session.terminationAt &&
      session.terminationAt.toDate().toISOString(),
  };
}

const getExamMonitoringSessions = onRequest(async (request, response) => {
  if (request.method !== "GET") {
    return response.status(405).json({
      success: false,
      message: "Method not allowed. Use GET.",
    });
  }
  try {
    const examId = request.query.examId;
    let query = db.collection("examSessions");
    if (examId) query = query.where("examId", "==", examId);
    const snapshot = await query.get();

    const millis = (d) => (d.startedAt ? d.startedAt.toMillis() : 0);
    const docs = snapshot.docs
        .sort((a, b) => millis(b.data()) - millis(a.data()))
        .slice(0, 100);

    const examCache = new Map();
    const sessions = await Promise.all(docs.map(async (doc) => {
      const data = doc.data();
      if (!examCache.has(data.examId)) {
        examCache.set(data.examId,
            db.collection("exams").doc(data.examId).get());
      }
      const [candidateDoc, examDoc] = await Promise.all([
        db.collection("candidates").doc(data.candidateId).get(),
        examCache.get(data.examId),
      ]);
      return monitoringSession(doc.id, data,
          candidateDoc.exists ? candidateDoc.data() : {},
          examDoc.exists ? examDoc.data() : {});
    }));

    return response.status(200).json({
      success: true,
      sessions,
      nextCursor: null,
    });
  } catch (error) {
    console.error("Get Exam Monitoring Sessions Error:", error);
    return response.status(500).json({
      success: false,
      message: "Unable to retrieve monitoring sessions.",
    });
  }
});

/**
 * Get detailed answers for a monitoring session, in question order.
 * @param {Object} sessionRef Firestore session reference.
 * @param {Object} examRef Firestore exam reference.
 * @return {Promise<Array<Object>>} One record per exam question.
 */
async function getMonitoringAnswers(sessionRef, examRef) {
  const [answersSnap, questionsSnap, keysSnap] = await Promise.all([
    sessionRef.collection("answers").get(),
    examRef.collection("questions").orderBy("order").get(),
    examRef.collection("answerKeys").get(),
  ]);

  const given = new Map();
  answersSnap.docs.forEach((doc) => given.set(doc.id, doc.data()));
  const keys = new Map();
  keysSnap.docs.forEach((doc) =>
    keys.set(doc.id, doc.data().correctAnswer));

  return questionsSnap.docs.map((doc) => {
    const q = doc.data();
    const a = given.get(doc.id);
    const correct = keys.has(doc.id) ? keys.get(doc.id) : null;
    const answer = a && typeof a.answer === "boolean" ? a.answer : null;
    return {
      questionId: doc.id,
      order: q.order,
      questionText: q.questionText,
      answer,
      correctAnswer: correct,
      isCorrect: answer !== null && correct !== null ?
        answer === correct : null,
      answeredAt: a && a.answeredAt ?
        a.answeredAt.toDate().toISOString() : null,
    };
  });
}

const getExamMonitoringSession = onRequest(async (request, response) => {
  if (request.method !== "GET") {
    return response.status(405).json({
      success: false,
      message: "Method not allowed. Use GET.",
    });
  }
  const sessionId = request.query.sessionId;
  if (!sessionId) {
    return response.status(400).json({
      success: false,
      message: "Session ID is required.",
    });
  }
  try {
    const sessionDoc = await db.collection("examSessions")
        .doc(sessionId).get();
    if (!sessionDoc.exists) {
      return response.status(404).json({
        success: false,
        message: "Exam session not found.",
      });
    }
    const session = sessionDoc.data();
    const [candidateDoc, examDoc, answers] = await Promise.all([
      db.collection("candidates").doc(session.candidateId).get(),
      db.collection("exams").doc(session.examId).get(),
      getMonitoringAnswers(sessionDoc.ref,
          db.collection("exams").doc(session.examId)),
    ]);
    return response.status(200).json({
      success: true,
      session: {
        ...monitoringSession(
            sessionDoc.id,
            session,
            candidateDoc.exists ? candidateDoc.data() : {},
            examDoc.exists ? examDoc.data() : {},
        ),
        answers,
      },
    });
  } catch (error) {
    console.error("Get Exam Monitoring Session Error:", error);
    return response.status(500).json({
      success: false,
      message: "Unable to retrieve monitoring session.",
    });
  }
});

const autoFinishExpiredExams = onSchedule("every 1 minutes", async () => {
  try {
    const sessionsSnapshot = await db.collection("examSessions")
        .where("status", "==", "active")
        .where("deadline", "<=", Timestamp.now())
        .get();

    for (const sessionDoc of sessionsSnapshot.docs) {
      try {
        if (await expireSession(sessionDoc.ref)) {
          console.log(`Session ${sessionDoc.id} auto-finished.`);
        }
      } catch (error) {
        console.error(`Auto Finish Error for ${sessionDoc.id}:`, error);
      }
    }
  } catch (error) {
    console.error("Auto Finish Error:", error);
  }
});

const getCandidateExams = onRequest(withCandidate(async (request, response) => {
  if (request.method !== "GET") {
    return response.status(405).json({
      success: false,
      message: "Method not allowed. Use GET.",
    });
  }

  try {
    const candidateId = request.auth.uid;

    // Get all exams and this candidate's attempts.
    const [examsSnapshot, attemptsSnapshot, sessionsSnapshot] =
      await Promise.all([
        db.collection("exams").get(),
        db.collection("examAttempts")
            .where("candidateId", "==", candidateId)
            .get(),
        db.collection("examSessions")
            .where("candidateId", "==", candidateId)
            .get(),
      ]);

    // Map attempts by exam ID.
    const attemptsByExam = new Map(
        attemptsSnapshot.docs.map((doc) => {
          const attempt = doc.data();
          return [attempt.examId, {
            ...attempt,
            ref: doc.ref,
          }];
        }),
    );

    // Map active sessions by exam ID.
    const activeSessions = new Map();

    for (const doc of sessionsSnapshot.docs) {
      const session = doc.data();

      if (session.status === "active") {
        activeSessions.set(session.examId, {
          id: doc.id,
          ...session,
        });
      }
    }

    const exams = await Promise.all(
        examsSnapshot.docs.map(async (doc) => {
          const data = doc.data();
          const examId = doc.id;

          let attempt = attemptsByExam.get(examId);
          let candidateStatus = attempt ? attempt.status : "available";
          let session = activeSessions.get(examId) || null;

          // Handle inconsistent attempt/session records safely.
          if (!attempt && session) {
            candidateStatus = "unavailable";
          } else if (attempt && attempt.status === "inProgress" && !session) {
            candidateStatus = "unavailable";
          }

          // Automatically expire an overdue active session.
          if (
            candidateStatus === "inProgress" &&
            session &&
            session.deadline &&
            Timestamp.now().toMillis() >= session.deadline.toMillis()
          ) {
            await expireSession(
                db.collection("examSessions").doc(session.id),
            );

            const updatedAttempt = await db.collection("examAttempts")
                .doc(`${examId}_${candidateId}`)
                .get();

            attempt = updatedAttempt.exists ?
              updatedAttempt.data() : attempt;

            candidateStatus = attempt.status;
            session = null;
          }

          // Never allow unknown attempt statuses to become available.
          if (
            attempt &&
            !["inProgress", "completed", "abandoned", "expired"]
                .includes(attempt.status)
          ) {
            candidateStatus = "unavailable";
          }

          const questionCount = await doc.ref
              .collection("questions").count().get();

          const result = {
            id: examId,
            ...data,
            questionCount: questionCount.data().count,
            candidateStatus,
            available: candidateStatus === "available",
          };

          // Return session details only when the candidate has an
          // ongoing attempt, so Flutter can resume it.
          if (candidateStatus === "inProgress" && session) {
            result.session = {
              sessionId: session.id,
              currentQuestion: session.currentQuestion || 1,
              deadline: session.deadline ?
                session.deadline.toDate().toISOString() : null,
            };
          }

          return result;
        }),
    );

    return response.status(200).json({
      success: true,
      count: exams.length,
      exams,
    });
  } catch (error) {
    console.error("Get Candidate Exams Error:", error);

    return response.status(500).json({
      success: false,
      message: "Something went wrong while getting candidate exams.",
    });
  }
}));

module.exports = {
  startExam,
  submitAnswer,
  finishExam,
  leaveExam,
  getMyExamResult,
  getCandidateExams,
  getExamMonitoringSessions,
  getExamMonitoringSession,
  autoFinishExpiredExams,
};