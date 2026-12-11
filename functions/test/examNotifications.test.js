const assert = require("node:assert/strict");
const test = require("node:test");
const {
  notificationData,
  notificationReference,
} = require("../src/shared/examNotifications");

test("notification IDs are deterministic per session and event", () => {
  const db = {
    collection: (name) => ({
      doc: (id) => ({
        collection: (child) => ({
          doc: (notificationId) => ({
            id: notificationId,
            path: [name, id, child, notificationId],
          }),
        }),
      }),
    }),
  };
  const first = notificationReference(db, {examinerId: "staff-1"},
      "session-1", "exam_completed");
  const second = notificationReference(db, {examinerId: "staff-1"},
      "session-1", "exam_completed");
  assert.equal(first.id, "session-1_exam_completed");
  assert.equal(second.id, first.id);
  assert.equal(notificationReference(db, {}, "session-1", "exam_completed"),
      null);
});

test("payload contains Flutter display and navigation fields", () => {
  const data = notificationData({
    notificationId: "session-1_exam_expired",
    examinerId: "staff-1",
    candidateId: "candidate-1",
    candidateName: "Candidate One",
    examId: "exam-1",
    sessionId: "session-1",
    type: "exam_expired",
    finalScore: 4,
    totalQuestions: 10,
    timeTakenSeconds: 600,
  });
  assert.equal(data.title, "Exam expired");
  assert.equal(data.message, "Candidate One exam expired.");
  assert.equal(data.isRead, false);
  assert.equal(data.readAt, null);
  assert.equal(data.examId, "exam-1");
  assert.equal(data.sessionId, "session-1");
});

test("all terminal event types have distinct display titles", () => {
  const events = [
    ["exam_completed", "Exam completed"],
    ["exam_expired", "Exam expired"],
    ["exam_abandoned", "Exam abandoned"],
  ];
  for (const [type, title] of events) {
    const data = notificationData({
      notificationId: `session-1_${type}`,
      examinerId: "staff-1",
      candidateId: "candidate-1",
      examId: "exam-1",
      sessionId: "session-1",
      type,
    });
    assert.equal(data.title, title);
  }
});
