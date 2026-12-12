/* eslint-disable require-jsdoc */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT ||
  "demo-driving-theory-notifications";
process.env.FIREBASE_AUTH_EMULATOR_HOST =
  process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9199";
process.env.FIRESTORE_EMULATOR_HOST =
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8181";

const assert = require("node:assert/strict");
const {getAuth} = require("firebase-admin/auth");
const {FieldValue, Timestamp, getFirestore} =
  require("firebase-admin/firestore");
const functions = require("../index");

const projectId = process.env.GCLOUD_PROJECT;
if (projectId !== "demo-driving-theory-notifications") {
  throw new Error("Emulator tests require demo-driving-theory-notifications.");
}
const auth = getAuth();
const db = getFirestore();
const functionsBase = process.env.FUNCTIONS_EMULATOR_BASE_URL ||
  "http://127.0.0.1:5101/demo-driving-theory-notifications/us-central1";
const authBase = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}` +
  "/identitytoolkit.googleapis.com/v1/accounts";
const firestoreBase = `http://${process.env.FIRESTORE_EMULATOR_HOST}` +
  `/v1/projects/${projectId}/databases/(default)/documents`;
const runId = Date.now().toString(36);
let actorIndex = 0;

async function createCandidate(label) {
  actorIndex++;
  const user = await auth.createUser({
    email: `${label}-${runId}-${actorIndex}@example.test`,
    password: "StrongPassword123",
    displayName: label,
  });
  await db.collection("candidates").doc(user.uid).set({
    uid: user.uid,
    name: label,
    email: user.email,
    role: "candidate",
  });
  const response = await fetch(`${authBase}:signInWithPassword?key=demo-key`, {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({
      email: user.email,
      password: "StrongPassword123",
      returnSecureToken: true,
    }),
  });
  const data = await response.json();
  assert.equal(response.status, 200, JSON.stringify(data));
  return {uid: user.uid, idToken: data.idToken, name: label, email: user.email};
}

async function callFunction(name, method, body, query = "", idToken) {
  const headers = {"Content-Type": "application/json"};
  if (idToken) headers.Authorization = `Bearer ${idToken}`;
  const response = await fetch(`${functionsBase}/${name}${query}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return {status: response.status, data: await response.json()};
}

function notificationRef(examId, notificationId) {
  return db.collection("examNotifications").doc(examId)
      .collection("notifications").doc(notificationId);
}

async function notificationCount(examId) {
  const snapshot = await db.collection("examNotifications").doc(examId)
      .collection("notifications").get();
  return snapshot.size;
}

function waitForNotification(examId, notificationId, predicate = () => true) {
  const ref = notificationRef(examId, notificationId);
  return new Promise((resolve, reject) => {
    let unsubscribe = () => {};
    const timeout = setTimeout(() => {
      unsubscribe();
      reject(new Error(`Timed out waiting for ${notificationId} snapshot`));
    }, 10000);
    unsubscribe = ref.onSnapshot((snapshot) => {
      if (snapshot.exists && predicate(snapshot.data())) {
        clearTimeout(timeout);
        unsubscribe();
        resolve(snapshot.data());
      }
    }, (error) => {
      clearTimeout(timeout);
      unsubscribe();
      reject(error);
    });
  });
}

async function createExam(label, showFinalScore = true) {
  const category = await callFunction("createCategory", "POST", {
    name: `Category ${label}`,
  });
  assert.equal(category.status, 201, JSON.stringify(category.data));
  const created = await callFunction("createExam", "POST", {
    title: `Exam ${label}`,
    categoryId: category.data.categoryId,
    examDate: new Date(Date.now() + 60000).toISOString(),
    durationMinutes: 30,
    showFinalScore,
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  return created.data.examId;
}

async function seedExam(examId, showFinalScore = true) {
  await db.collection("exams").doc(examId).set({
    title: `Exam ${examId}`,
    showFinalScore,
    durationMinutes: 30,
  });
  await db.collection("exams").doc(examId).collection("questions")
      .doc("q1").set({questionText: "Question", order: 1});
  await db.collection("exams").doc(examId).collection("answerKeys")
      .doc("q1").set({correctAnswer: true});
}

async function seedActiveSession(examId, candidate, label, deadline) {
  const sessionId = `session-${runId}-${label}`;
  const attemptId = `${examId}_${candidate.uid}`;
  const startedAt = new Date(Date.now() - 60000);
  const sessionDeadline = deadline || new Date(Date.now() + 600000);
  await db.collection("examSessions").doc(sessionId).set({
    examId,
    candidateId: candidate.uid,
    status: "active",
    currentQuestion: 1,
    answeredCount: 1,
    totalQuestions: 1,
    startedAt: Timestamp.fromDate(startedAt),
    deadline: Timestamp.fromDate(sessionDeadline),
    lastActivityAt: FieldValue.serverTimestamp(),
  });
  await db.collection("examAttempts").doc(attemptId).set({
    examId,
    candidateId: candidate.uid,
    status: "inProgress",
  });
  await db.collection("examSessions").doc(sessionId)
      .collection("answers").doc("q1").set({
        questionId: "q1",
        answer: true,
        answeredAt: Timestamp.fromDate(
            new Date(startedAt.getTime() + 30000)),
      });
  return {sessionId, attemptId, startedAt, deadline: sessionDeadline};
}

function restDocument(path, idToken) {
  const headers = {};
  if (idToken) headers.Authorization = `Bearer ${idToken}`;
  return fetch(`${firestoreBase}/${path}`, {headers});
}

async function main() {
  assert.equal(process.env.FIREBASE_CONFIG, undefined,
      "Use emulator-injected Firebase config, not production config.");
  assert.equal(functions.loginExaminer, undefined);
  assert.equal(functions.provisionExaminer, undefined);
  console.log(`Using project ${projectId} at ${functionsBase}`);

  const category = await callFunction("createCategory", "POST", {
    name: `Public category ${runId}`,
  });
  assert.equal(category.status, 201);
  const examResponse = await callFunction("createExam", "POST", {
    title: `Public exam ${runId}`,
    categoryId: category.data.categoryId,
    examDate: new Date(Date.now() + 60000).toISOString(),
    durationMinutes: 30,
    showFinalScore: true,
    examinerId: "ignored-legacy-assignment",
  });
  assert.equal(examResponse.status, 201, JSON.stringify(examResponse.data));
  const examId = examResponse.data.examId;
  const examRef = db.collection("exams").doc(examId);
  assert.equal("examinerId" in (await examRef.get()).data(), false);
  await examRef.update({examinerId: "legacy-assignment"});
  const examList = await callFunction("getExams", "GET");
  assert.equal(examList.status, 200);
  const legacyExamView = examList.data.exams.find((exam) => exam.id === examId);
  assert.equal("examinerId" in legacyExamView, false);
  const updatedExam = await callFunction("updateExam", "PATCH", {
    examId,
    title: `Updated public exam ${runId}`,
    examinerId: "ignored-legacy-assignment",
  });
  assert.equal(updatedExam.status, 200, JSON.stringify(updatedExam.data));
  assert.equal("examinerId" in (await examRef.get()).data(), false);
  console.log("PASS exam creation and update without Examiner authentication");

  const registration = await callFunction("registerCandidate", "POST", {
    name: "Registered Candidate",
    email: `candidate-${runId}@example.test`,
    password: "StrongPassword123",
    role: "examiner",
  });
  assert.equal(registration.status, 201, JSON.stringify(registration.data));
  const candidateUid = registration.data.candidate.uid;
  assert.equal((await db.collection("candidates").doc(candidateUid).get())
      .data().role, "candidate");
  assert.equal((await auth.getUser(candidateUid)).customClaims, undefined);
  const login = await callFunction("loginCandidate", "POST", {
    email: registration.data.candidate.email,
    password: "StrongPassword123",
  });
  assert.equal(login.status, 200, JSON.stringify(login.data));
  const candidate = {
    uid: candidateUid,
    idToken: login.data.idToken,
    name: "Registered Candidate",
  };
  assert.equal((await callFunction("startExam", "POST", {examId})).status,
      401);
  const question = await callFunction("addQuestion", "POST", {
    examId,
    questionText: "Is the answer true?",
    correctAnswer: true,
    order: 1,
  });
  assert.equal(question.status, 201);
  const questions = await callFunction("getQuestions", "GET", undefined,
      `?examId=${examId}`);
  assert.equal(questions.status, 200);
  assert.equal("correctAnswer" in questions.data.questions[0], false);

  const started = await callFunction("startExam", "POST", {examId}, "",
      candidate.idToken);
  assert.equal(started.status, 201, JSON.stringify(started.data));
  const submitted = await callFunction("submitAnswer", "POST", {
    sessionId: started.data.sessionId,
    questionId: question.data.questionId,
    answer: true,
  }, "", candidate.idToken);
  assert.equal(submitted.status, 200, JSON.stringify(submitted.data));

  const completionId = `${started.data.sessionId}_exam_completed`;
  const liveNotification = waitForNotification(examId, completionId);
  const finishResponses = await Promise.all([
    callFunction("finishExam", "POST", {
      sessionId: started.data.sessionId,
    }, "", candidate.idToken),
    callFunction("finishExam", "POST", {
      sessionId: started.data.sessionId,
    }, "", candidate.idToken),
  ]);
  assert.equal(finishResponses.filter((result) => result.status === 200).length,
      1);
  assert.equal(await notificationCount(examId), 1);
  const completion = await liveNotification;
  assert.equal(completion.type, "exam_completed");
  assert.equal(completion.examId, examId);
  assert.equal(completion.finalScore, 1);
  assert.equal("examinerId" in completion, false);
  assert.equal(completion.timeTakenSeconds,
      (await db.collection("examSessions").doc(started.data.sessionId).get())
          .data().timeTakenSeconds);

  const notificationList = await callFunction("getExaminerNotifications",
      "GET", undefined, `?examId=${examId}`);
  assert.equal(notificationList.status, 200);
  assert.equal(notificationList.data.notifications.length, 1);
  const liveRead = waitForNotification(examId, completionId,
      (data) => data.isRead === true);
  const marked = await callFunction("markNotificationAsRead", "PATCH", {
    examId,
    notificationId: completionId,
  });
  assert.equal(marked.status, 200, JSON.stringify(marked.data));
  const readNotification = await liveRead;
  assert.ok(readNotification.readAt);
  assert.equal((await restDocument(
      `examNotifications/${examId}/notifications/${completionId}`)).status,
  200);
  assert.equal((await restDocument(
      `examNotifications/${examId}/notifications/${completionId}`,
      candidate.idToken)).status, 403);
  assert.equal((await callFunction("getExaminerNotifications", "GET"))
      .status, 400);
  assert.equal((await callFunction("getExaminerNotifications", "GET",
      undefined, `?examId=${examId}`, candidate.idToken)).status, 200);
  console.log("PASS public notifications, deterministic IDs, and read status");

  const monitorCandidate = await createCandidate("monitor-candidate");
  const monitorStart = await callFunction("startExam", "POST", {examId}, "",
      monitorCandidate.idToken);
  assert.equal(monitorStart.status, 201);
  const monitoringList = await callFunction("getExamMonitoringSessions", "GET",
      undefined, `?examId=${examId}`);
  assert.equal(monitoringList.status, 200);
  assert.ok(monitoringList.data.sessions.some((session) =>
    session.sessionId === monitorStart.data.sessionId));
  const monitoringDetail = await callFunction("getExamMonitoringSession",
      "GET", undefined, `?sessionId=${monitorStart.data.sessionId}`);
  assert.equal(monitoringDetail.status, 200);
  assert.equal(monitoringDetail.data.session.answers.length, 0);
  assert.equal((await restDocument(
      `examSessions/${monitorStart.data.sessionId}`)).status, 200);
  assert.equal((await restDocument(
      `examSessions/${monitorStart.data.sessionId}`, candidate.idToken)).status,
  403);
  const crossSessionAnswer = await callFunction("submitAnswer", "POST", {
    sessionId: monitorStart.data.sessionId,
    questionId: question.data.questionId,
    answer: true,
  }, "", candidate.idToken);
  assert.equal(crossSessionAnswer.status, 403);
  const crossSessionResult = await callFunction("getMyExamResult", "GET",
      undefined, `?sessionId=${monitorStart.data.sessionId}`,
      candidate.idToken);
  assert.equal(crossSessionResult.status, 403);
  const monitoredLeave = await callFunction("leaveExam", "POST", {
    sessionId: monitorStart.data.sessionId,
  }, "", monitorCandidate.idToken);
  assert.equal(monitoredLeave.status, 200);
  console.log("PASS public monitoring and Candidate session ownership");

  const hiddenExamId = await createExam(`hidden-${runId}`, false);
  const hiddenCandidate = await createCandidate("hidden-score-candidate");
  const hiddenQuestion = await callFunction("addQuestion", "POST", {
    examId: hiddenExamId,
    questionText: "Hidden score question",
    correctAnswer: true,
    order: 1,
  });
  assert.equal(hiddenQuestion.status, 201);
  const hiddenStart = await callFunction("startExam", "POST", {
    examId: hiddenExamId,
  }, "", hiddenCandidate.idToken);
  assert.equal(hiddenStart.status, 201);
  assert.equal((await callFunction("submitAnswer", "POST", {
    sessionId: hiddenStart.data.sessionId,
    questionId: hiddenQuestion.data.questionId,
    answer: true,
  }, "", hiddenCandidate.idToken)).status, 200);
  assert.equal((await callFunction("finishExam", "POST", {
    sessionId: hiddenStart.data.sessionId,
  }, "", hiddenCandidate.idToken)).status, 200);
  const hiddenResult = await callFunction("getMyExamResult", "GET",
      undefined, `?sessionId=${hiddenStart.data.sessionId}`,
      hiddenCandidate.idToken);
  assert.equal(hiddenResult.data.result.scoreAvailable, false);
  assert.equal(hiddenResult.data.result.score, null);
  const hiddenNotice = await notificationRef(hiddenExamId,
      `${hiddenStart.data.sessionId}_exam_completed`).get();
  assert.equal(hiddenNotice.exists, true);
  assert.equal("finalScore" in hiddenNotice.data(), false);
  assert.equal("totalQuestions" in hiddenNotice.data(), false);
  assert.equal((await restDocument(
      `examSessions/${hiddenStart.data.sessionId}`)).status, 403);
  console.log("PASS hidden-score privacy and public notification redaction");

  const expiryExamId = `expiry-${runId}`;
  await seedExam(expiryExamId);
  const expiryCandidate = await createCandidate("expiry-candidate");
  const expirySession = await seedActiveSession(expiryExamId, expiryCandidate,
      "expired", new Date(Date.now() - 1000));
  await Promise.all([
    functions.autoFinishExpiredExams.run(),
    functions.autoFinishExpiredExams.run(),
  ]);
  const expiredNoticeId = `${expirySession.sessionId}_exam_expired`;
  const expiredNotice = await notificationRef(
      expiryExamId, expiredNoticeId).get();
  assert.equal(expiredNotice.exists, true);
  assert.equal(expiredNotice.data().type, "exam_expired");
  assert.equal(await notificationCount(expiryExamId), 1);
  await functions.autoFinishExpiredExams.run();
  assert.equal(await notificationCount(expiryExamId), 1);
  console.log("PASS automatic expiry notification and duplicate prevention");

  const abandonmentExamId = `abandon-${runId}`;
  await seedExam(abandonmentExamId);
  const abandoningCandidate = await createCandidate("abandon-candidate");
  const abandonmentStart = await callFunction("startExam", "POST", {
    examId: abandonmentExamId,
  }, "", abandoningCandidate.idToken);
  assert.equal(abandonmentStart.status, 201);
  const abandonRequests = await Promise.all([
    callFunction("leaveExam", "POST", {
      sessionId: abandonmentStart.data.sessionId,
    }, "", abandoningCandidate.idToken),
    callFunction("leaveExam", "POST", {
      sessionId: abandonmentStart.data.sessionId,
    }, "", abandoningCandidate.idToken),
  ]);
  assert.equal(abandonRequests.filter((result) => result.status === 200).length,
      1);
  assert.equal(abandonRequests.filter((result) => result.status === 409).length,
      1);
  const abandonmentId =
    `${abandonmentStart.data.sessionId}_exam_abandoned`;
  const abandonmentNotice = await notificationRef(abandonmentExamId,
      abandonmentId).get();
  assert.equal(abandonmentNotice.exists, true);
  assert.equal(abandonmentNotice.data().type, "exam_abandoned");
  assert.equal(await notificationCount(abandonmentExamId), 1);
  console.log("PASS abandonment notification and duplicate prevention");

  const deniedWrite = await fetch(
      `${firestoreBase}/examNotifications/${examId}/notifications` +
      "?documentId=client-write", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${candidate.idToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({fields: {isRead: {booleanValue: true}}}),
      });
  assert.equal(deniedWrite.status, 403);
  const directUpdate = await fetch(
      `${firestoreBase}/examNotifications/${examId}/notifications/` +
      `${completionId}?updateMask.fieldPaths=isRead`, {
        method: "PATCH",
        headers: {
          "Authorization": `Bearer ${candidate.idToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({fields: {isRead: {booleanValue: false}}}),
      });
  assert.equal(directUpdate.status, 403);
  console.log("PASS Firestore keeps Candidate writes to notifications denied");

  await db.terminate();
}

main().catch(async (error) => {
  console.error(error);
  try {
    await db.terminate();
  } catch (shutdownError) {
    console.error("Emulator database shutdown failed:",
        shutdownError.message);
  }
  process.exitCode = 1;
});
