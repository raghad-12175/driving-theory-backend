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
const auth = getAuth();
const db = getFirestore();
const functionsBase = process.env.FUNCTIONS_EMULATOR_BASE_URL ||
  "http://127.0.0.1:5101/demo-driving-theory-notifications/us-central1";
const authBase = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}` +
  "/identitytoolkit.googleapis.com/v1/accounts";
const firestoreBase = `http://${process.env.FIRESTORE_EMULATOR_HOST}` +
  `/v1/projects/${projectId}/databases/(default)/documents`;
const runId = Date.now().toString(36);

async function createActor(role, label) {
  const user = await auth.createUser({
    email: `${label}-${Date.now()}@example.test`,
    password: "StrongPassword123",
    displayName: label,
  });
  await auth.setCustomUserClaims(user.uid, {role});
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
  return {uid: user.uid, idToken: data.idToken, name: label};
}

async function callFunction(name, actor, method, body, query = "") {
  const response = await fetch(`${functionsBase}/${name}${query}`, {
    method,
    headers: {
      "Authorization": `Bearer ${actor.idToken}`,
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return {status: response.status, data: await response.json()};
}

function restDocument(path, actor) {
  return fetch(`${firestoreBase}/${path}`, {
    headers: {Authorization: `Bearer ${actor.idToken}`},
  });
}

async function createFixture(examiner, candidate, suffix, options = {}) {
  const examId = `exam-${suffix}`;
  const sessionId = `session-${suffix}`;
  const attemptId = `${examId}_${candidate.uid}`;
  const startedAt = new Date(Date.now() - 60000);
  const deadline = new Date(Date.now() + (options.expired ? -1000 : 600000));
  const exam = {
    title: `Exam ${suffix}`,
    showFinalScore: true,
    durationMinutes: 30,
  };
  if (!options.unassigned) exam.examinerId = examiner.uid;
  await db.collection("exams").doc(examId).set(exam);
  await db.collection("candidates").doc(candidate.uid).set({
    uid: candidate.uid,
    name: candidate.name,
    email: `${candidate.uid}@example.test`,
    role: "candidate",
  });
  await db.collection("examSessions").doc(sessionId).set({
    examId,
    candidateId: candidate.uid,
    status: "active",
    currentQuestion: 1,
    answeredCount: 1,
    totalQuestions: 1,
    startedAt: Timestamp.fromDate(startedAt),
    deadline: Timestamp.fromDate(deadline),
    lastActivityAt: FieldValue.serverTimestamp(),
  });
  await db.collection("examAttempts").doc(attemptId).set({
    examId,
    candidateId: candidate.uid,
    status: "inProgress",
  });
  await db.collection("exams").doc(examId).collection("questions")
      .doc("q1").set({questionText: "Question", order: 1});
  await db.collection("exams").doc(examId).collection("answerKeys")
      .doc("q1").set({correctAnswer: true});
  await db.collection("examSessions").doc(sessionId)
      .collection("answers").doc("q1").set({answer: true});
  return {examId, sessionId, attemptId, startedAt, deadline};
}

async function notificationCount(examinerId) {
  const snapshot = await db.collection("examinerNotifications")
      .doc(examinerId).collection("notifications").get();
  return snapshot.size;
}

function waitForNotification(examinerId, notificationId,
    predicate = () => true) {
  const notificationRef = db.collection("examinerNotifications")
      .doc(examinerId).collection("notifications").doc(notificationId);
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      unsubscribe();
      reject(new Error(`Timed out waiting for ${notificationId} snapshot`));
    }, 10000);
    const unsubscribe = notificationRef.onSnapshot((doc) => {
      if (doc.exists && predicate(doc.data())) {
        clearTimeout(timeout);
        unsubscribe();
        resolve(doc.data());
      }
    }, (error) => {
      clearTimeout(timeout);
      unsubscribe();
      reject(error);
    });
  });
}

async function main() {
  assert.equal(process.env.FIREBASE_CONFIG, undefined,
      "Use emulator-injected Firebase config, not production config.");
  console.log(`Using project ${projectId} at ${functionsBase}`);

  const examinerA = await createActor("examiner", "examiner-a");
  const examinerB = await createActor("examiner", "examiner-b");
  const candidate = await createActor("candidate", "candidate");
  const candidateB = await createActor("candidate", "candidate-b");
  const examinerABaseline = await notificationCount(examinerA.uid);
  const notificationCollection = db.collection("examinerNotifications")
      .doc(examinerA.uid).collection("notifications");

  const completion = await createFixture(examinerA, candidate,
      `${runId}-completed`);
  const completionId = `${completion.sessionId}_exam_completed`;
  const liveAdded = waitForNotification(examinerA.uid, completionId);
  const concurrentFinish = await Promise.all([
    callFunction("finishExam", candidate, "POST", {
      sessionId: completion.sessionId,
      timeTakenSeconds: 1,
    }),
    callFunction("finishExam", candidate, "POST", {
      sessionId: completion.sessionId,
    }),
  ]);
  assert.equal(concurrentFinish.filter((r) => r.status === 200).length, 1);
  assert.equal(concurrentFinish.filter((r) =>
    r.status === 400 || r.status === 409).length, 1);
  assert.equal(await notificationCount(examinerA.uid), examinerABaseline + 1);
  const completedData = await liveAdded;
  assert.equal(completedData.type, "exam_completed");
  assert.equal(completedData.examinerId, examinerA.uid);
  assert.equal(completedData.finalScore, 1);
  const completedSession = await db.collection("examSessions")
      .doc(completion.sessionId).get();
  const completedAttempt = await db.collection("examAttempts")
      .doc(completion.attemptId).get();
  const elapsedFromStoredTimestamps = Math.floor((
    completedSession.data().completedAt.toMillis() -
    completion.startedAt.getTime()) / 1000);
  assert.equal(completedSession.data().timeTakenSeconds,
      elapsedFromStoredTimestamps);
  assert.equal(completedAttempt.data().timeTakenSeconds,
      completedSession.data().timeTakenSeconds);
  assert.notEqual(completedSession.data().timeTakenSeconds, 1);
  assert.ok(completedSession.data().timeTakenSeconds < 1800);
  assert.equal(concurrentFinish.find((r) => r.status === 200)
      .data.timeTakenSeconds, completedSession.data().timeTakenSeconds);
  assert.equal(await notificationCount(examinerB.uid), 0);
  console.log("PASS completion transaction, recipient, listener, idempotency");

  const listResponse = await callFunction("getExaminerNotifications",
      examinerA, "GET", undefined, "?isRead=false&pageSize=10");
  assert.equal(listResponse.status, 200);
  assert.equal(listResponse.data.notifications.length, 1);
  const markResponse = await callFunction("markNotificationAsRead", examinerA,
      "PATCH", {notificationId: completionId});
  assert.equal(markResponse.status, 200);
  const liveRead = await waitForNotification(examinerA.uid, completionId,
      (data) => data.isRead === true);
  assert.ok(liveRead.readAt);
  console.log("PASS GET/PATCH endpoints and read-status listener");

  const expiry = await createFixture(examinerA, candidateB, `${runId}-expired`,
      {expired: true});
  await functions.autoFinishExpiredExams.run();
  const expiredNotificationId = `${expiry.sessionId}_exam_expired`;
  const expiryDoc = await notificationCollection
      .doc(expiredNotificationId).get();
  assert.equal(expiryDoc.exists, true);
  assert.equal(expiryDoc.data().type, "exam_expired");
  const expiredSession = await db.collection("examSessions")
      .doc(expiry.sessionId).get();
  const expiredAttempt = await db.collection("examAttempts")
      .doc(expiry.attemptId).get();
  const expectedExpirySeconds = Math.floor((expiry.deadline.getTime() -
    expiry.startedAt.getTime()) / 1000);
  assert.equal(expiredSession.data().timeTakenSeconds, expectedExpirySeconds);
  assert.equal(expiredAttempt.data().timeTakenSeconds, expectedExpirySeconds);
  assert.equal(expiryDoc.data().timeTakenSeconds, expectedExpirySeconds);
  assert.equal(await notificationCount(examinerA.uid), examinerABaseline + 2);
  await functions.autoFinishExpiredExams.run();
  assert.equal(await notificationCount(examinerA.uid), examinerABaseline + 2);
  console.log("PASS automatic expiry and duplicate scheduler invocation");

  const abandonCandidate = await createActor("candidate", "abandon-candidate");
  const abandonment = await createFixture(examinerB, abandonCandidate,
      `${runId}-left`);
  const leaveResponses = await Promise.all([
    callFunction("leaveExam", abandonCandidate, "POST",
        {sessionId: abandonment.sessionId, timeTakenSeconds: 1}),
    callFunction("leaveExam", abandonCandidate, "POST",
        {sessionId: abandonment.sessionId, timeTakenSeconds: 1}),
  ]);
  assert.equal(leaveResponses.filter((r) => r.status === 200).length, 1);
  assert.equal(leaveResponses.filter((r) => r.status === 409).length, 1);
  const abandonedNotif = await db.collection("examinerNotifications")
      .doc(examinerB.uid).collection("notifications")
      .doc(`${abandonment.sessionId}_exam_abandoned`).get();
  assert.equal(abandonedNotif.exists, true);
  assert.equal(abandonedNotif.data().type, "exam_abandoned");
  const abandonedSession = await db.collection("examSessions")
      .doc(abandonment.sessionId).get();
  const abandonedAttempt = await db.collection("examAttempts")
      .doc(abandonment.attemptId).get();
  assert.equal(abandonedSession.data().timeTakenSeconds,
      abandonedAttempt.data().timeTakenSeconds);
  assert.equal(abandonedNotif.data().timeTakenSeconds,
      abandonedSession.data().timeTakenSeconds);
  assert.notEqual(abandonedSession.data().timeTakenSeconds, 1);
  assert.equal(await notificationCount(examinerB.uid), 1);
  console.log("PASS concurrent explicit abandonment and duplicate prevention");

  const legacy = await createFixture(examinerA, candidate, `${runId}-legacy`, {
    unassigned: true,
  });
  const legacyFinish = await callFunction("finishExam", candidate, "POST",
      {sessionId: legacy.sessionId});
  assert.equal(legacyFinish.status, 200);
  assert.equal((await db.collection("examSessions").doc(legacy.sessionId).get())
      .data().status, "completed");
  assert.equal(await notificationCount(examinerA.uid), examinerABaseline + 2);
  console.log("PASS unassigned legacy completion without notification");

  await db.collection("examSessions").doc(legacy.sessionId).update({
    timeTakenSeconds: FieldValue.delete(),
  });
  const legacyDetail = await callFunction("getExamMonitoringSession",
      examinerA, "GET", undefined, `?sessionId=${legacy.sessionId}`);
  assert.equal(legacyDetail.status, 200);
  assert.equal(legacyDetail.data.session.timeTakenSeconds, null);

  const raceCandidate = await createActor("candidate", "race-candidate");
  const terminalRace = await createFixture(examinerA, raceCandidate,
      `${runId}-terminal-race`);
  const raceResults = await Promise.all([
    callFunction("finishExam", raceCandidate, "POST",
        {sessionId: terminalRace.sessionId}),
    callFunction("leaveExam", raceCandidate, "POST",
        {sessionId: terminalRace.sessionId}),
  ]);
  assert.equal(raceResults.filter((r) => r.status === 200).length, 1);
  const raceSession = await db.collection("examSessions")
      .doc(terminalRace.sessionId).get();
  const raceAttempt = await db.collection("examAttempts")
      .doc(terminalRace.attemptId).get();
  assert.equal(raceSession.data().timeTakenSeconds,
      raceAttempt.data().timeTakenSeconds);
  assert.ok(Number.isInteger(raceSession.data().timeTakenSeconds));
  console.log("PASS concurrent finish/leave duration consistency");

  const legacyExpired = await createFixture(examinerA, candidateB,
      `${runId}-legacy-expired`, {unassigned: true, expired: true});
  await functions.autoFinishExpiredExams.run();
  assert.equal((await db.collection("examSessions")
      .doc(legacyExpired.sessionId).get()).data().status, "expired");
  const legacyLeftCandidate = await createActor("candidate",
      "legacy-left-candidate");
  const legacyLeft = await createFixture(examinerA, legacyLeftCandidate,
      `${runId}-legacy-left`, {unassigned: true});
  assert.equal((await callFunction("leaveExam", legacyLeftCandidate, "POST",
      {sessionId: legacyLeft.sessionId})).status, 200);
  assert.equal((await db.collection("examSessions")
      .doc(legacyLeft.sessionId).get()).data().status, "abandoned");
  assert.equal(await notificationCount(examinerA.uid), examinerABaseline + 3);
  console.log("PASS unassigned expiry and abandonment without notifications");

  const ownPath = `examinerNotifications/${examinerA.uid}/notifications/` +
    completionId;
  const otherPath = `examinerNotifications/${examinerB.uid}/notifications/` +
    `${abandonment.sessionId}_exam_abandoned`;
  assert.equal((await restDocument(ownPath, examinerA)).status, 200);
  assert.equal((await restDocument(otherPath, examinerA)).status, 403);
  assert.equal((await restDocument(ownPath, candidate)).status, 403);
  const createUrl = `${firestoreBase}/examinerNotifications/${examinerA.uid}` +
    "/notifications?documentId=client-write";
  const directCreate = await fetch(createUrl, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${examinerA.idToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({fields: {isRead: {booleanValue: true}}}),
  });
  assert.equal(directCreate.status, 403);
  const updateUrl = `${firestoreBase}/${ownPath}?updateMask.fieldPaths=isRead`;
  const directUpdate = await fetch(updateUrl, {
    method: "PATCH",
    headers: {
      "Authorization": `Bearer ${examinerA.idToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({fields: {isRead: {booleanValue: false}}}),
  });
  assert.equal(directUpdate.status, 403);
  const directDelete = await fetch(`${firestoreBase}/${ownPath}`, {
    method: "DELETE",
    headers: {Authorization: `Bearer ${examinerA.idToken}`},
  });
  assert.equal(directDelete.status, 403);
  console.log("PASS Firestore owner, candidate, and direct-write rules");

  const wrongOwnerPatch = await callFunction("markNotificationAsRead",
      examinerA, "PATCH", {
        notificationId: `${abandonment.sessionId}_exam_abandoned`,
      });
  assert.equal(wrongOwnerPatch.status, 404);
  console.log("PASS cross-examiner API ownership checks");
  await db.terminate();
}

main().catch(async (error) => {
  console.error(error);
  try {
    await db.terminate();
  } catch (shutdownError) {
    // Preserve the original integration failure.
  }
  process.exitCode = 1;
});
