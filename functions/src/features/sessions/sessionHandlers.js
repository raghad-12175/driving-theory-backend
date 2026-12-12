const {onRequest} = require("firebase-functions/v2/https");
const {onSchedule} = require("firebase-functions/v2/scheduler");
const {db, FieldValue} = require("../../config/firebase");
const {calculateScore} = require("../../shared/scoring");
const {Timestamp} = require("firebase-admin/firestore");
const {calculateTimeTakenSeconds} = require("../../shared/examDuration");
const {withAuth} = require("../../shared/auth");
const {notificationData, notificationReference} =
  require("../../shared/examNotifications");

const startExam = onRequest(withAuth(async (request, response) => {
  if (request.method !== "POST") {
    return response.status(405).json({
      success: false,
      message: "Method not allowed. Use POST.",
    });
  }

  try {
    const {examId} = request.body || {};
    const candidateId = request.auth.uid;

    if (!examId) {
      return response.status(400).json({
        success: false,
        message: "Exam ID is required.",
      });
    }

    const examRef = db.collection("exams").doc(examId);
    const candidateRef = db.collection("candidates").doc(candidateId);
    const [examDoc, candidateDoc] = await Promise.all([
      examRef.get(),
      candidateRef.get(),
    ]);

    if (!examDoc.exists) {
      return response.status(404).json({
        success: false,
        message: "Exam not found.",
      });
    }

    if (!candidateDoc.exists) {
      return response.status(404).json({
        success: false,
        message: "Candidate not found.",
      });
    }

    const attemptRef = db.collection("examAttempts")
        .doc(`${examId}_${candidateId}`);
    const sessionRef = db.collection("examSessions").doc();

    const result = await db.runTransaction(async (transaction) => {
      const attemptDoc = await transaction.get(attemptRef);

      if (attemptDoc.exists) {
        return {error: "You have already attempted this exam."};
      }

      const sessionsQuery = db.collection("examSessions")
          .where("examId", "==", examId)
          .where("status", "==", "active");
      const sessionsSnapshot = await transaction.get(sessionsQuery);

      if (sessionsSnapshot.size >= 2) {
        return {error: "Exam is full. Maximum 2 candidates allowed."};
      }

      const durationMinutes = examDoc.data().durationMinutes;
      const questions = await transaction.get(
    examRef.collection("questions"),
);

if (questions.empty) {
  return {error: "Cannot start an exam without questions."};
}

const startedAt = new Date();
      const deadline = new Date(
          startedAt.getTime() + durationMinutes * 60 * 1000,
      );

      transaction.create(attemptRef, {
        examId,
        candidateId,
        startedAt: FieldValue.serverTimestamp(),
        status: "inProgress",
      });

      transaction.create(sessionRef, {
        examId,
        candidateId,
        status: "active",
        currentQuestion: 1,
        answeredCount: 0,
        totalQuestions: questions.size,
        startedAt: FieldValue.serverTimestamp(),
        deadline: deadline,
        lastActivityAt: FieldValue.serverTimestamp(),
      });

      return {
        sessionId: sessionRef.id,
        deadline: deadline.toISOString(),
      };
    });

    if (result.error) {
      return response.status(400).json({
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

const submitAnswer = onRequest(withAuth(async (request, response) => {
  if (request.method !== "POST") {
    return response.status(405).json({
      success: false,
      message: "Method not allowed. Use POST.",
    });
  }

  try {
    const {sessionId, questionId, answer, currentQuestion} = request.body || {};

    if (!sessionId || !questionId || typeof answer !== "boolean") {
      return response.status(400).json({
        success: false,
        message: "Session ID, Question ID and a true/false answer " +
          "are required.",
      });
    }

    const sessionRef = db.collection("examSessions").doc(sessionId);
    const sessionDoc = await sessionRef.get();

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
        message: "You are not authorized to access this exam session.",
      });
    }

    if (session.status !== "active") {
      return response.status(400).json({
        success: false,
        message: "This exam session is not active.",
      });
    }

    const deadline = session.deadline.toDate();

    if (new Date() >= deadline) {
      return response.status(400).json({
        success: false,
        message: "Exam time has expired.",
      });
    }

    const questionRef = db.collection("exams")
        .doc(session.examId)
        .collection("questions")
        .doc(questionId);
    const questionDoc = await questionRef.get();

    if (!questionDoc.exists) {
      return response.status(404).json({
        success: false,
        message: "Question not found in this exam.",
      });
    }

    if (currentQuestion !== undefined &&
        (!Number.isInteger(currentQuestion) || currentQuestion < 1)) {
      return response.status(400).json({
        success: false,
        message: "Current question must be a positive integer.",
      });
    }

    const answerRef = sessionRef.collection("answers").doc(questionId);
    await db.runTransaction(async (transaction) => {
      const [existingAnswer, currentSession] = await Promise.all([
        transaction.get(answerRef),
        transaction.get(sessionRef),
      ]);
      if (!currentSession.exists || currentSession.data().status !== "active") {
        throw new Error("Exam session is no longer active.");
      }
      const updates = {
        answeredCount: (currentSession.data().answeredCount || 0) +
          (existingAnswer.exists ? 0 : 1),
        lastActivityAt: FieldValue.serverTimestamp(),
      };
      if (currentQuestion !== undefined) {
        updates.currentQuestion = currentQuestion;
      } else if (questionDoc.data().order) {
        updates.currentQuestion = questionDoc.data().order;
      }
      transaction.set(answerRef, {
        questionId,
        answer,
        answeredAt: FieldValue.serverTimestamp(),
      });
      transaction.update(sessionRef, updates);
    });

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

const finishExam = onRequest(withAuth(async (request, response) => {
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
    const sessionDoc = await sessionRef.get();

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
        message: "You are not authorized to access this exam session.",
      });
    }

    if (session.status !== "active") {
      return response.status(400).json({
        success: false,
        message: "Exam session is not active.",
      });
    }

    const examRef = db.collection("exams").doc(session.examId);
    const {score, totalQuestions} =
      await calculateScore(sessionRef, examRef);
    const [examDoc, candidateDoc] = await Promise.all([
      examRef.get(),
      db.collection("candidates").doc(session.candidateId).get(),
    ]);
    if (!examDoc.exists) {
      return response.status(404).json({
        success: false,
        message: "Exam not found.",
      });
    }
    const exam = examDoc.data();
    const candidate = candidateDoc.exists ? candidateDoc.data() : {};
    const attemptRef = db.collection("examAttempts")
        .doc(`${session.examId}_${session.candidateId}`);
    const notificationRef = notificationReference(db, exam, sessionId,
        "exam_completed");

    const transitioned = await db.runTransaction(async (transaction) => {
      const [currentSession, attemptDoc] = await Promise.all([
        transaction.get(sessionRef),
        transaction.get(attemptRef),
      ]);

      if (
        !currentSession.exists ||
        currentSession.data().status !== "active"
      ) return null;
      if (!attemptDoc.exists) {
        throw new Error("Exam attempt record is missing.");
      }

      let notificationDoc;
      if (notificationRef) {
        notificationDoc = await transaction.get(notificationRef);
      }
      const terminalSession = currentSession.data();
      const completedAt = Timestamp.now();
      const timeTakenSeconds = calculateTimeTakenSeconds(
          terminalSession, completedAt, exam.durationMinutes);

      transaction.update(sessionRef, {
        status: "completed",
        score,
        totalQuestions,
        completedAt,
        finishedAt: FieldValue.serverTimestamp(),
        timeTakenSeconds,
      });

      transaction.update(attemptRef, {
        status: "completed",
        score,
        totalQuestions,
        completedAt,
        finishedAt: FieldValue.serverTimestamp(),
        timeTakenSeconds,
      });
      if (notificationRef && !notificationDoc.exists) {
        const notificationId = notificationRef.id;
        transaction.create(notificationRef, notificationData({
          notificationId,
          examinerId: exam.examinerId,
          candidateId: session.candidateId,
          candidateName: candidate.name,
          examId: session.examId,
          sessionId,
          type: "exam_completed",
          finalScore: score,
          totalQuestions,
          timeTakenSeconds,
        }));
      }
      return {timeTakenSeconds};
    });

    if (!transitioned) {
      return response.status(409).json({
        success: false,
        message: "Exam session is no longer active.",
      });
    }
    if (!notificationRef) {
      console.warn(`Exam ${session.examId} has no examiner assignment; ` +
        "completion notification skipped.");
    }

    return response.status(200).json({
      success: true,
      message: "Exam finished successfully.",
      score: exam.showFinalScore ? score : null,
      totalQuestions: exam.showFinalScore ? totalQuestions : null,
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

const leaveExam = onRequest(withAuth(async (request, response) => {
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
      if (session.deadline && session.deadline.toDate() <= new Date()) {
        return {error: "expired"};
      }

      const attemptRef = db.collection("examAttempts")
          .doc(`${session.examId}_${request.auth.uid}`);
      const examRef = db.collection("exams").doc(session.examId);
      const candidateRef = db.collection("candidates")
          .doc(request.auth.uid);
      const [attemptDoc, examDoc, candidateDoc] = await Promise.all([
        transaction.get(attemptRef),
        transaction.get(examRef),
        transaction.get(candidateRef),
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
      const notificationRef = notificationReference(db, exam, sessionId,
          "exam_abandoned");
      let notificationDoc;
      if (notificationRef) {
        notificationDoc = await transaction.get(notificationRef);
      }

      const completedAt = Timestamp.now();
      const timeTakenSeconds = calculateTimeTakenSeconds(
          session, completedAt, exam.durationMinutes);
      transaction.update(sessionRef, {
        status: "abandoned",
        score: 0,
        completedAt,
        finishedAt: FieldValue.serverTimestamp(),
        terminationAt: completedAt,
        terminationReason: "candidate_left",
        timeTakenSeconds,
      });
      if (notificationRef && !notificationDoc.exists) {
        transaction.create(notificationRef, notificationData({
          notificationId: notificationRef.id,
          examinerId: exam.examinerId,
          candidateId: request.auth.uid,
          candidateName: candidate.name,
          examId: session.examId,
          sessionId,
          type: "exam_abandoned",
          finalScore: 0,
          totalQuestions: session.totalQuestions,
          timeTakenSeconds,
        }));
      }
      transaction.update(attemptRef, {
        status: "abandoned",
        score: 0,
        completedAt,
        finishedAt: FieldValue.serverTimestamp(),
        terminationAt: completedAt,
        terminationReason: "candidate_left",
        timeTakenSeconds,
      });
      return {
        success: true,
        notificationSkipped: !notificationRef,
        timeTakenSeconds,
      };
    });

    if (result.error) {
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
    if (result.notificationSkipped) {
      console.warn("Examiner notification skipped for session " +
        `${sessionId}: exam assignment is missing.`);
    }
    return response.status(200).json({
      success: true,
      message: "Exam abandoned successfully.",
      sessionId,
      status: "abandoned",
      score: 0,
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
    score: session.status === "abandoned" ? 0 : undefined,
    terminationReason: session.terminationReason ||
      session.finishReason || null,
    currentQuestion: session.currentQuestion || 1,
    answeredCount: session.answeredCount || 0,
    totalQuestions: session.totalQuestions || 0,
    timeTakenSeconds: Number.isInteger(session.timeTakenSeconds) ?
      session.timeTakenSeconds : null,
    startedAt: session.startedAt && session.startedAt.toDate().toISOString(),
    deadline: deadline && deadline.toISOString(),
    remainingSeconds: deadline ? Math.max(0,
        Math.ceil((deadline.getTime() - Date.now()) / 1000)) : 0,
    lastActivityAt: session.lastActivityAt &&
      session.lastActivityAt.toDate().toISOString(),
    completedAt: session.completedAt &&
      session.completedAt.toDate().toISOString(),
    terminationAt: session.terminationAt &&
      session.terminationAt.toDate().toISOString(),
  };
}

const getExamMonitoringSessions = onRequest(
    async (request, response) => {
      if (request.method !== "GET") {
        return response.status(405).json({
          success: false,
          message: "Method not allowed. Use GET.",
        });
      }
      try {
        const pageSize = Math.min(100, Math.max(1,
            Number.parseInt(request.query.pageSize, 10) || 50));
        const examId = request.query.examId;
        let query = db.collection("examSessions")
            .where("status", "==", "active");
        if (examId) query = query.where("examId", "==", examId);
        query = query.orderBy("deadline").limit(pageSize);
        if (request.query.cursor) {
          const cursor = await db.collection("examSessions")
              .doc(request.query.cursor).get();
          if (!cursor.exists) {
            return response.status(400).json({
              success: false,
              message: "Invalid pagination cursor.",
            });
          }
          query = query.startAfter(cursor);
        }
        const snapshot = await query.get();
        const sessions = await Promise.all(snapshot.docs.map(async (doc) => {
          const data = doc.data();
          const [candidateDoc, examDoc] = await Promise.all([
            db.collection("candidates").doc(data.candidateId).get(),
            db.collection("exams").doc(data.examId).get(),
          ]);
          return monitoringSession(doc.id, data,
              candidateDoc.exists ? candidateDoc.data() : {},
              examDoc.exists ? examDoc.data() : {});
        }));
        return response.status(200).json({
          success: true,
          sessions,
          nextCursor: snapshot.size === pageSize ?
            snapshot.docs[snapshot.docs.length - 1].id : null,
        });
      } catch (error) {
        console.error("Get Exam Monitoring Sessions Error:", error);
        return response.status(500).json({
          success: false,
          message: "Unable to retrieve monitoring sessions.",
        });
      }
    },
);
async function getMonitoringAnswers(sessionRef) {
  const snapshot = await sessionRef.collection("answers")
      .orderBy("answeredAt")
      .get();

  return snapshot.docs.map((doc) => {
    const data = doc.data();

    return {
      questionId: doc.id,
      answer: data.answer,
      answeredAt: data.answeredAt ?
        data.answeredAt.toDate().toISOString() : null,
    };
  });
}
const getExamMonitoringSession = onRequest(
    async (request, response) => {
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
  getMonitoringAnswers(sessionDoc.ref),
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
    },
);

const autoFinishExpiredExams = onSchedule(
    "every 1 minutes",
    async () => {
      try {
        const now = new Date();
        const sessionsSnapshot = await db.collection("examSessions")
            .where("status", "==", "active")
            .get();

        for (const sessionDoc of sessionsSnapshot.docs) {
          const session = sessionDoc.data();

          if (!session.deadline || session.deadline.toDate() > now) {
            continue;
          }

          const sessionRef = sessionDoc.ref;
          const examRef = db.collection("exams").doc(session.examId);
          const {score, totalQuestions} =
          await calculateScore(sessionRef, examRef);
          const [examDoc, candidateDoc] = await Promise.all([
            examRef.get(),
            db.collection("candidates").doc(session.candidateId).get(),
          ]);
          const exam = examDoc.exists ? examDoc.data() : {};
          const candidate = candidateDoc.exists ? candidateDoc.data() : {};
          const attemptRef = db.collection("examAttempts")
              .doc(`${session.examId}_${session.candidateId}`);
          const notificationRef = notificationReference(db, exam, sessionDoc.id,
              "exam_expired");
          const transitioned = await db.runTransaction(async (transaction) => {
            const [currentSession, attemptDoc] = await Promise.all([
              transaction.get(sessionRef),
              transaction.get(attemptRef),
            ]);

            if (
              !currentSession.exists ||
            currentSession.data().status !== "active"
            ) return false;
            if (!attemptDoc.exists) {
              throw new Error("Exam attempt record is missing.");
            }
            let notificationDoc;
            if (notificationRef) {
              notificationDoc = await transaction.get(notificationRef);
            }
            const terminalSession = currentSession.data();
            const completedAt = Timestamp.now();
            const timeTakenSeconds = calculateTimeTakenSeconds(
                terminalSession, completedAt, exam.durationMinutes);

            transaction.update(sessionRef, {
              status: "expired",
              score,
              totalQuestions,
              completedAt,
              finishedAt: FieldValue.serverTimestamp(),
              finishReason: "timeExpired",
              timeTakenSeconds,
            });

            transaction.update(attemptRef, {
              status: "completed",
              score,
              totalQuestions,
              completedAt,
              finishedAt: FieldValue.serverTimestamp(),
              finishReason: "timeExpired",
              timeTakenSeconds,
            });
            if (notificationRef && !notificationDoc.exists) {
              transaction.create(notificationRef, notificationData({
                notificationId: notificationRef.id,
                examinerId: exam.examinerId,
                candidateId: session.candidateId,
                candidateName: candidate.name,
                examId: session.examId,
                sessionId: sessionDoc.id,
                type: "exam_expired",
                finalScore: score,
                totalQuestions,
                timeTakenSeconds,
              }));
            }
            return true;
          });

          if (transitioned && !notificationRef) {
            console.warn(`Exam ${session.examId} has no examiner assignment; ` +
              `expiration notification skipped for ${sessionDoc.id}.`);
          }
          if (transitioned) {
            console.log(`Session ${sessionDoc.id} auto-finished.`);
          }
        }
      } catch (error) {
        console.error("Auto Finish Error:", error);
      }
    },
);

module.exports = {
  startExam,
  submitAnswer,
  finishExam,
  leaveExam,
  getExamMonitoringSessions,
  getExamMonitoringSession,
  autoFinishExpiredExams,
};
