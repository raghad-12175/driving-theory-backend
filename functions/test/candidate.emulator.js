/* eslint-disable require-jsdoc */
process.env.GCLOUD_PROJECT = "demo-driving-theory-notifications";
process.env.FIREBASE_AUTH_EMULATOR_HOST = "127.0.0.1:9199";
process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8181";

const assert = require("node:assert/strict");
const {getAuth} = require("firebase-admin/auth");
const {FieldValue, Timestamp, getFirestore} =
  require("firebase-admin/firestore");
const functions = require("../index");

const projectId = "demo-driving-theory-notifications";
const functionsBase =
  "http://127.0.0.1:5101/demo-driving-theory-notifications/us-central1";
const authBase = "http://127.0.0.1:9199/" +
  "identitytoolkit.googleapis.com/v1/accounts";
const firestoreBase =
  "http://127.0.0.1:8181/v1/projects/demo-driving-theory-notifications/" +
  "databases/(default)/documents";
const auth = getAuth();
const db = getFirestore();
const runId = Date.now().toString(36);
let actorIndex = 0;

async function createActor(label, profileRole = "candidate") {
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
    role: profileRole,
    createdAt: FieldValue.serverTimestamp(),
  });

  const response = await fetch(
      `${authBase}:signInWithPassword?key=demo-key`, {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({
          email: user.email,
          password: "StrongPassword123",
          returnSecureToken: true,
        }),
      });
  const data = await response.json();
  assert.equal(response.status, 200);
  return {uid: user.uid, email: user.email, idToken: data.idToken, name: label};
}

async function createUnprofiledActor(label) {
  actorIndex++;
  const user = await auth.createUser({
    email: `${label}-${runId}-${actorIndex}@example.test`,
    password: "StrongPassword123",
  });
  const response = await fetch(
      `${authBase}:signInWithPassword?key=demo-key`, {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({
          email: user.email,
          password: "StrongPassword123",
          returnSecureToken: true,
        }),
      });
  const data = await response.json();
  assert.equal(response.status, 200);
  return {uid: user.uid, idToken: data.idToken, name: label};
}

async function callFunction(name, actor, method, body, query = "") {
  const headers = {"Content-Type": "application/json"};
  if (actor) headers.Authorization = `Bearer ${actor.idToken}`;
  const response = await fetch(`${functionsBase}/${name}${query}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return {status: response.status, data: await response.json()};
}

function restDocument(path, actor) {
  return fetch(`${firestoreBase}/${path}`, {
    headers: {Authorization: `Bearer ${actor.idToken}`},
  });
}

function restTimestamp(value) {
  const date = new Date(value.seconds * 1000).toISOString().slice(0, 19);
  return `${date}.${String(value.nanoseconds).padStart(9, "0")}Z`;
}

async function seedExam(label, options = {}) {
  const examId = `candidate-${runId}-${label}`;
  const categoryId = `category-${runId}-${label}`;
  const questions = options.questions || [
    {id: "q1", questionText: "Question 1", order: 1, correctAnswer: true},
  ];
  await db.collection("categories").doc(categoryId).set({
    name: `Category ${label}`,
    imageUrl: "",
  });
  const examData = {
    title: `Exam ${label}`,
    categoryId,
    examDate: options.examDate || new Date("2026-06-11T12:00:00.000Z"),
    durationMinutes: options.durationMinutes || 30,
    showFinalScore: options.showFinalScore !== false,
  };
  await db.collection("exams").doc(examId).set(examData);
  for (const question of questions) {
    await db.collection("exams").doc(examId)
        .collection("questions").doc(question.id).set({
          questionText: question.questionText,
          order: question.order,
        });
    await db.collection("exams").doc(examId)
        .collection("answerKeys").doc(question.id).set({
          correctAnswer: question.correctAnswer,
        });
  }
  return {examId, categoryId, questions};
}

async function createActiveSession(exam, candidate, options = {}) {
  const sessionId = `session-${runId}-${options.label || actorIndex}`;
  const startedAt = options.startedAt ||
    new Date(Date.now() - 60000);
  const deadline = options.deadline ||
    new Date(Date.now() + 600000);
  const attemptId = `${exam.examId}_${candidate.uid}`;
  await db.collection("examSessions").doc(sessionId).set({
    examId: exam.examId,
    candidateId: candidate.uid,
    status: "active",
    currentQuestion: 1,
    lastAnsweredQuestionId: null,
    answeredCount: 0,
    totalQuestions: exam.questions.length,
    startedAt: Timestamp.fromDate(startedAt),
    deadline: Timestamp.fromDate(deadline),
    lastActivityAt: FieldValue.serverTimestamp(),
  });
  await db.collection("examAttempts").doc(attemptId).set({
    examId: exam.examId,
    candidateId: candidate.uid,
    startedAt: Timestamp.fromDate(startedAt),
    status: "inProgress",
  });
  for (const answer of options.answers || []) {
    await db.collection("examSessions").doc(sessionId)
        .collection("answers").doc(answer.questionId).set({
          questionId: answer.questionId,
          answer: answer.answer,
          answeredAt: Timestamp.fromDate(answer.answeredAt),
        });
  }
  return {sessionId, attemptId, startedAt, deadline};
}

async function main() {
  assert.equal(process.env.FIREBASE_CONFIG, undefined,
      "Candidate Emulator tests must not use a production Firebase config.");
  assert.equal(process.env.GCLOUD_PROJECT, projectId);
  console.log(`Using isolated project ${projectId} at ${functionsBase}`);

  const nonCandidate = await createActor(
      "role-mismatch", "not-a-candidate");
  const candidate = await createActor("candidate-main");
  const otherCandidate = await createActor("candidate-other");
  const noProfile = await createUnprofiledActor("no-candidate-profile");
  const roleExam = await seedExam("roles");
  const candidateStart = await callFunction("startExam", candidate, "POST", {
    examId: roleExam.examId,
    candidateId: otherCandidate.uid,
  });
  assert.equal(candidateStart.status, 201);
  assert.equal((await db.collection("examSessions")
      .doc(candidateStart.data.sessionId).get()).data().candidateId,
  candidate.uid);
  assert.equal((await callFunction("getCurrentCandidate", nonCandidate, "GET"))
      .status, 403);
  assert.equal((await callFunction("startExam", nonCandidate, "POST", {
    examId: roleExam.examId,
  })).status, 403);
  const roleChecks = await Promise.all([
    callFunction("submitAnswer", nonCandidate, "POST", {
      sessionId: candidateStart.data.sessionId,
      questionId: "q1",
      answer: true,
    }),
    callFunction("finishExam", nonCandidate, "POST", {
      sessionId: candidateStart.data.sessionId,
    }),
    callFunction("leaveExam", nonCandidate, "POST", {
      sessionId: candidateStart.data.sessionId,
    }),
    callFunction("getMyExamResult", nonCandidate, "GET", undefined,
        `?sessionId=${candidateStart.data.sessionId}`),
  ]);
  assert.ok(roleChecks.every((result) => result.status === 403));
  assert.equal((await callFunction("startExam", noProfile, "POST", {
    examId: roleExam.examId,
  })).status, 404);
  assert.equal((await callFunction("startExam", candidate, "POST", {
    examId: `missing-${runId}`,
  })).status, 404);
  assert.equal((await callFunction("startExam", null, "POST", {
    examId: roleExam.examId,
  })).status, 401);
  assert.equal((await callFunction("leaveExam", candidate, "POST", {
    sessionId: candidateStart.data.sessionId,
  })).status, 200);
  console.log("PASS Candidate-profile and role enforcement");

  const browseA = await seedExam("browse-a", {
    examDate: new Date("2026-06-11T00:00:00.000Z"),
  });
  const browseB = await seedExam("browse-b", {
    examDate: new Date("2026-06-11T23:59:59.999Z"),
  });
  const browseOtherDate = await seedExam("browse-other-date", {
    examDate: new Date("2026-06-12T00:00:00.000Z"),
  });
  const categoryResponse = await callFunction("getCategories", null, "GET");
  assert.equal(categoryResponse.status, 200);
  assert.ok(categoryResponse.data.categories.some(
      (category) => category.id === browseA.categoryId));
  const categoryExams = await callFunction("getExams", null, "GET",
      undefined, `?categoryId=${browseA.categoryId}`);
  assert.equal(categoryExams.status, 200);
  assert.deepEqual(categoryExams.data.exams.map((exam) => exam.id),
      [browseA.examId]);
  const dateExams = await callFunction("getExams", null, "GET", undefined,
      "?examDate=2026-06-11");
  assert.equal(dateExams.status, 200);
  assert.ok(dateExams.data.exams.some((exam) => exam.id === browseA.examId));
  assert.ok(dateExams.data.exams.some((exam) => exam.id === browseB.examId));
  assert.ok(!dateExams.data.exams.some(
      (exam) => exam.id === browseOtherDate.examId));
  const combinedExams = await callFunction("getExams", null, "GET", undefined,
      `?categoryId=${browseA.categoryId}&examDate=2026-06-11`);
  assert.deepEqual(combinedExams.data.exams.map((exam) => exam.id),
      [browseA.examId]);
  assert.equal((await callFunction("getExams", null, "GET", undefined,
      "?examDate=2026-02-30")).status, 400);
  assert.equal((await callFunction("getExams", null, "GET", undefined,
      "?examDate=2026-6-1")).status, 400);
  assert.equal((await callFunction("getExams", null, "GET", undefined,
      "?categoryId=")).status, 400);
  console.log("PASS category, category-filtered exam, and date browsing");

  const capacityExam = await seedExam("capacity");
  const capacityCandidates = await Promise.all([
    createActor("capacity-one"),
    createActor("capacity-two"),
    createActor("capacity-three"),
    createActor("capacity-four"),
  ]);
  const concurrentStarts = await Promise.all(capacityCandidates.slice(0, 3)
      .map((actor) => callFunction("startExam", actor, "POST", {
        examId: capacityExam.examId,
      })));
  const successfulEntries = concurrentStarts.map((result, index) => ({
    result,
    actor: capacityCandidates[index],
  })).filter((entry) => entry.result.status === 201);
  const successfulStarts = successfulEntries.map((entry) => entry.result);
  const fullStarts = concurrentStarts.filter((result) =>
    result.status === 400);
  assert.equal(successfulStarts.length, 2);
  assert.equal(fullStarts.length, 1);
  assert.equal(fullStarts[0].data.message,
      "Exam is full. Maximum 2 candidates allowed.");
  const activeSessions = await db.collection("examSessions")
      .where("examId", "==", capacityExam.examId)
      .where("status", "==", "active").get();
  assert.equal(activeSessions.size, 2);
  const blockedIndex = concurrentStarts.findIndex((result) =>
    result.status === 400);
  const blockedCandidate = capacityCandidates[blockedIndex];
  const firstSuccessful = successfulEntries[0];
  const secondSuccessful = successfulEntries[1];
  const firstSessionId = successfulStarts[0].data.sessionId;
  assert.equal((await callFunction("startExam", firstSuccessful.actor, "POST", {
    examId: capacityExam.examId,
  })).status, 400);
  assert.equal((await callFunction("leaveExam", firstSuccessful.actor, "POST", {
    sessionId: firstSessionId,
  })).status, 200);
  const replacementStart = await callFunction("startExam", blockedCandidate,
      "POST", {examId: capacityExam.examId});
  assert.equal(replacementStart.status, 201);
  assert.equal((await callFunction("finishExam", secondSuccessful.actor,
      "POST", {
        sessionId: secondSuccessful.result.data.sessionId,
      })).status, 200);
  assert.equal((await callFunction("startExam", capacityCandidates[3], "POST", {
    examId: capacityExam.examId,
  })).status, 201);

  const duplicateExam = await seedExam("duplicate-start");
  const duplicateCandidate = await createActor("duplicate-candidate");
  const duplicateStarts = await Promise.all([
    callFunction("startExam", duplicateCandidate, "POST", {
      examId: duplicateExam.examId,
    }),
    callFunction("startExam", duplicateCandidate, "POST", {
      examId: duplicateExam.examId,
    }),
  ]);
  assert.equal(duplicateStarts.filter((result) => result.status === 201).length,
      1);
  assert.equal(duplicateStarts.filter((result) => result.status === 400).length,
      1);
  console.log("PASS concurrent capacity, slot release, and one-attempt rule");

  const scoringExam = await seedExam("scoring", {
    questions: [
      {id: "q1", questionText: "One", order: 1, correctAnswer: false},
      {id: "q2", questionText: "Two", order: 2, correctAnswer: true},
      {id: "q3", questionText: "Three", order: 3, correctAnswer: true},
    ],
  });
  const scoringCandidate = await createActor("scoring-candidate");
  const questions = await callFunction("getQuestions", null, "GET", undefined,
      `?examId=${scoringExam.examId}`);
  assert.equal(questions.status, 200);
  assert.deepEqual(questions.data.questions.map((question) =>
    Object.keys(question).sort()), [
    ["id", "order", "questionText"],
    ["id", "order", "questionText"],
    ["id", "order", "questionText"],
  ]);
  const started = await callFunction("startExam", scoringCandidate, "POST", {
    examId: scoringExam.examId,
  });
  assert.equal(started.status, 201);
  assert.equal((await callFunction("finishExam", otherCandidate, "POST", {
    sessionId: started.data.sessionId,
  })).status, 403);
  assert.equal((await callFunction("leaveExam", otherCandidate, "POST", {
    sessionId: started.data.sessionId,
  })).status, 403);
  assert.equal((await callFunction("getMyExamResult", scoringCandidate, "GET",
      undefined, `?sessionId=${started.data.sessionId}`)).status, 409);
  assert.equal((await callFunction("submitAnswer", scoringCandidate, "POST", {
    sessionId: started.data.sessionId,
    questionId: "q1",
    answer: true,
  })).status, 200);
  assert.equal((await callFunction("submitAnswer", scoringCandidate, "POST", {
    sessionId: started.data.sessionId,
    questionId: "q1",
    answer: false,
  })).status, 200);
  assert.equal((await callFunction("submitAnswer", scoringCandidate, "POST", {
    sessionId: started.data.sessionId,
    questionId: "q2",
    answer: false,
  })).status, 200);
  assert.equal((await callFunction("submitAnswer", scoringCandidate, "POST", {
    sessionId: started.data.sessionId,
    questionId: "q3",
    answer: "true",
  })).status, 400);
  assert.equal((await callFunction("submitAnswer", scoringCandidate, "POST", {
    sessionId: started.data.sessionId,
    questionId: "missing-question",
    answer: true,
  })).status, 404);
  const otherExam = await seedExam("foreign-question", {
    questions: [{
      id: "q-other",
      questionText: "Question from another exam",
      order: 1,
      correctAnswer: true,
    }],
  });
  assert.equal((await callFunction("submitAnswer", scoringCandidate, "POST", {
    sessionId: started.data.sessionId,
    questionId: otherExam.questions[0].id,
    answer: true,
  })).status, 404);
  assert.equal((await callFunction("submitAnswer", otherCandidate, "POST", {
    sessionId: started.data.sessionId,
    questionId: "q1",
    answer: true,
  })).status, 403);
  const q1Answer = await db.collection("examSessions")
      .doc(started.data.sessionId).collection("answers").doc("q1").get();
  assert.equal(q1Answer.data().answer, false);
  assert.equal((await db.collection("examSessions")
      .doc(started.data.sessionId).collection("answers").doc("q3").get())
      .exists, false);
  const finished = await callFunction("finishExam", scoringCandidate, "POST", {
    sessionId: started.data.sessionId,
  });
  assert.equal(finished.status, 200);
  assert.equal(finished.data.score, 1);
  assert.equal(finished.data.totalQuestions, 3);
  assert.equal((await callFunction("finishExam", scoringCandidate, "POST", {
    sessionId: started.data.sessionId,
  })).status, 409);
  const result = await callFunction("getMyExamResult", scoringCandidate, "GET",
      undefined, `?sessionId=${started.data.sessionId}`);
  assert.equal(result.status, 200);
  assert.equal(result.data.result.score, 1);
  assert.equal(result.data.result.scoreAvailable, true);
  assert.equal((await callFunction("getMyExamResult", otherCandidate, "GET",
      undefined, `?sessionId=${started.data.sessionId}`)).status, 403);
  const sessionPath = `examSessions/${started.data.sessionId}`;
  const attemptPath =
    `examAttempts/${scoringExam.examId}_${scoringCandidate.uid}`;
  assert.equal((await restDocument(sessionPath, scoringCandidate)).status, 200);
  assert.equal((await restDocument(attemptPath, scoringCandidate)).status, 200);
  const answerKeyRead = await restDocument(
      `exams/${scoringExam.examId}/answerKeys/q1`, scoringCandidate);
  assert.equal(answerKeyRead.status, 403);
  assert.equal((await restDocument(sessionPath, otherCandidate)).status, 403);
  console.log("PASS safe questions, answer validation/overwrite, scoring, " +
      "and ownership");

  for (const scenario of [
    {
      label: "all-correct",
      questions: [
        {id: "q1", questionText: "One", order: 1, correctAnswer: true},
        {id: "q2", questionText: "Two", order: 2, correctAnswer: false},
      ],
      answers: [true, false],
      score: 2,
    },
    {
      label: "all-incorrect",
      questions: [
        {id: "q1", questionText: "One", order: 1, correctAnswer: true},
        {id: "q2", questionText: "Two", order: 2, correctAnswer: false},
      ],
      answers: [false, true],
      score: 0,
    },
  ]) {
    const exam = await seedExam(scenario.label, {
      questions: scenario.questions,
    });
    const actor = await createActor(`${scenario.label}-candidate`);
    const session = await callFunction("startExam", actor, "POST", {
      examId: exam.examId,
    });
    for (let index = 0; index < scenario.answers.length; index++) {
      const submitted = await callFunction("submitAnswer", actor, "POST", {
        sessionId: session.data.sessionId,
        questionId: scenario.questions[index].id,
        answer: scenario.answers[index],
      });
      assert.equal(submitted.status, 200);
    }
    const outcome = await callFunction("finishExam", actor, "POST", {
      sessionId: session.data.sessionId,
    });
    assert.equal(outcome.status, 200);
    assert.equal(outcome.data.score, scenario.score);
  }
  console.log("PASS all-correct and all-incorrect scoring");

  const hiddenExam = await seedExam("hidden-score", {
    showFinalScore: false,
  });
  const hiddenCandidate = await createActor("hidden-score-candidate");
  const hiddenStart = await callFunction("startExam", hiddenCandidate, "POST", {
    examId: hiddenExam.examId,
  });
  const hiddenAnswer = await callFunction("submitAnswer", hiddenCandidate,
      "POST", {
        sessionId: hiddenStart.data.sessionId,
        questionId: "q1",
        answer: true,
      });
  assert.equal(hiddenAnswer.status, 200);
  const hiddenFinish = await callFunction("finishExam", hiddenCandidate, "POST",
      {sessionId: hiddenStart.data.sessionId});
  assert.equal(hiddenFinish.status, 200);
  assert.equal(hiddenFinish.data.score, null);
  assert.equal(hiddenFinish.data.totalQuestions, null);
  const hiddenResult = await callFunction("getMyExamResult", hiddenCandidate,
      "GET", undefined, `?sessionId=${hiddenStart.data.sessionId}`);
  assert.equal(hiddenResult.status, 200);
  assert.equal(hiddenResult.data.result.scoreAvailable, false);
  assert.equal(hiddenResult.data.result.score, null);
  assert.equal(hiddenResult.data.result.totalQuestions, null);
  await db.collection("exams").doc(hiddenExam.examId)
      .update({showFinalScore: true});
  const hiddenAfterSettingChange = await callFunction("getMyExamResult",
      hiddenCandidate, "GET", undefined,
      `?sessionId=${hiddenStart.data.sessionId}`);
  assert.equal(hiddenAfterSettingChange.data.result.score, null);
  assert.equal((await restDocument(
      `examSessions/${hiddenStart.data.sessionId}`, hiddenCandidate)).status,
  403);
  assert.equal((await restDocument(
      `examAttempts/${hiddenExam.examId}_${hiddenCandidate.uid}`,
      hiddenCandidate)).status, 403);
  assert.equal((await restDocument(
      `examSessions/${hiddenStart.data.sessionId}`, nonCandidate)).status,
  403);

  const hiddenLeaveExam = await seedExam("hidden-abandonment", {
    showFinalScore: false,
  });
  const hiddenLeaveCandidate = await createActor("hidden-leave-candidate");
  const hiddenLeaveStart = await callFunction("startExam", hiddenLeaveCandidate,
      "POST", {examId: hiddenLeaveExam.examId});
  const hiddenLeave = await callFunction("leaveExam", hiddenLeaveCandidate,
      "POST", {sessionId: hiddenLeaveStart.data.sessionId});
  assert.equal(hiddenLeave.status, 200);
  assert.equal(hiddenLeave.data.score, null);
  assert.equal((await callFunction("getMyExamResult", hiddenLeaveCandidate,
      "GET", undefined,
      `?sessionId=${hiddenLeaveStart.data.sessionId}`))
      .data.result.score, null);
  console.log("PASS hidden score privacy through HTTP and Firestore rules");

  const lateSubmitExam = await seedExam("late-submit", {
    questions: [
      {id: "q1", questionText: "One", order: 1, correctAnswer: true},
      {id: "q2", questionText: "Two", order: 2, correctAnswer: true},
    ],
  });
  const lateSubmitCandidate = await createActor("late-submit-candidate");
  const expiredAt = new Date(Date.now() - 1000);
  const lateSubmitFixture = await createActiveSession(
      lateSubmitExam, lateSubmitCandidate, {
        label: "late-submit",
        deadline: expiredAt,
        answers: [{
          questionId: "q1",
          answer: true,
          answeredAt: new Date(expiredAt.getTime() - 2000),
        }, {
          questionId: "q2",
          answer: true,
          answeredAt: new Date(expiredAt.getTime() + 1),
        }],
      });
  const lateSessionDoc = await db.collection("examSessions")
      .doc(lateSubmitFixture.sessionId).get();
  const lateResourceRoot = `projects/${projectId}/databases/(default)/` +
    "documents";
  const lateAnswerName = `${lateResourceRoot}/examSessions/` +
    `${lateSubmitFixture.sessionId}/answers/q2`;
  const lateSessionName = `${lateResourceRoot}/examSessions/` +
    lateSubmitFixture.sessionId;
  const lateCommit = await fetch(`${firestoreBase}:commit`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${lateSubmitCandidate.idToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      writes: [
        {
          update: {
            name: lateAnswerName,
            fields: {
              questionId: {stringValue: "q2"},
              answer: {booleanValue: false},
            },
          },
          updateMask: {fieldPaths: ["questionId", "answer"]},
          updateTransforms: [{
            fieldPath: "answeredAt",
            setToServerValue: "REQUEST_TIME",
          }],
          currentDocument: {exists: false},
        },
        {
          update: {
            name: lateSessionName,
            fields: {
              answeredCount: {integerValue: "1"},
              currentQuestion: {integerValue: "2"},
              lastAnsweredQuestionId: {stringValue: "q2"},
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
            updateTime: restTimestamp(lateSessionDoc.updateTime),
          },
        },
      ],
    }),
  });
  assert.equal(lateCommit.status, 403);
  const lateSubmit = await callFunction("submitAnswer", lateSubmitCandidate,
      "POST", {
        sessionId: lateSubmitFixture.sessionId,
        questionId: "q2",
        answer: false,
      });
  assert.equal(lateSubmit.status, 400);
  assert.equal((await db.collection("examSessions")
      .doc(lateSubmitFixture.sessionId).collection("answers").doc("q2").get())
      .data().answer, true);
  const lateSubmitSession = await db.collection("examSessions")
      .doc(lateSubmitFixture.sessionId).get();
  const lateSubmitAttempt = await db.collection("examAttempts")
      .doc(lateSubmitFixture.attemptId).get();
  assert.equal(lateSubmitSession.data().status, "expired");
  assert.equal(lateSubmitSession.data().score, 1);
  assert.equal(lateSubmitAttempt.data().status, "expired");

  const lateFinishExam = await seedExam("late-finish");
  const lateFinishCandidate = await createActor("late-finish-candidate");
  const lateFinishFixture = await createActiveSession(
      lateFinishExam, lateFinishCandidate, {
        label: "late-finish",
        deadline: new Date(Date.now() - 1000),
      });
  const lateFinish = await callFunction("finishExam", lateFinishCandidate,
      "POST", {sessionId: lateFinishFixture.sessionId});
  assert.equal(lateFinish.status, 409);
  assert.equal((await db.collection("examSessions")
      .doc(lateFinishFixture.sessionId).get()).data().status, "expired");
  assert.equal((await db.collection("examAttempts")
      .doc(lateFinishFixture.attemptId).get()).data().status, "expired");
  const expiryNotificationId =
    `${lateFinishFixture.sessionId}_exam_expired`;
  const expiryNotification = await db.collection("examNotifications")
      .doc(lateFinishExam.examId).collection("notifications")
      .doc(expiryNotificationId).get();
  assert.equal(expiryNotification.exists, true);
  const replacementAfterExpiry = await callFunction("startExam",
      await createActor("post-expiry-candidate"), "POST", {
        examId: lateFinishExam.examId,
      });
  assert.equal(replacementAfterExpiry.status, 201);
  await functions.autoFinishExpiredExams.run();
  assert.equal((await db.collection("examNotifications")
      .doc(lateFinishExam.examId).collection("notifications")
      .doc(expiryNotificationId).get()).exists, true);
  console.log("PASS late submit/finish expiry, score cutoff, and idempotency");

  const raceExam = await seedExam("answer-finish-race");
  const raceCandidate = await createActor("answer-finish-race-candidate");
  const raceStart = await callFunction("startExam", raceCandidate, "POST", {
    examId: raceExam.examId,
  });
  const raceResults = await Promise.all([
    callFunction("submitAnswer", raceCandidate, "POST", {
      sessionId: raceStart.data.sessionId,
      questionId: "q1",
      answer: true,
    }),
    callFunction("finishExam", raceCandidate, "POST", {
      sessionId: raceStart.data.sessionId,
    }),
  ]);
  const answerResult = raceResults[0];
  const finishResult = raceResults[1];
  assert.equal(finishResult.status, 200);
  assert.ok([200, 400, 409].includes(answerResult.status));
  const raceSession = await db.collection("examSessions")
      .doc(raceStart.data.sessionId).get();
  const raceAnswer = await db.collection("examSessions")
      .doc(raceStart.data.sessionId).collection("answers").doc("q1").get();
  assert.equal(raceSession.data().status, "completed");
  assert.equal(raceSession.data().score,
      raceAnswer.exists && raceAnswer.data().answer === true ? 1 : 0);
  console.log("PASS concurrent answer and finish consistency");

  await db.terminate();
}

main().catch(async (error) => {
  console.error(error);
  try {
    await db.terminate();
  } catch (shutdownError) {
    console.error("Candidate Emulator database shutdown failed:",
        shutdownError.message);
  }
  process.exitCode = 1;
});
