const assert = require("node:assert/strict");
const test = require("node:test");
const {getAssignableExaminer} =
  require("../src/shared/examinerAssignment");

test("accepts a user with the trusted examiner claim", async () => {
  const user = {uid: "examiner-1", customClaims: {role: "examiner"}};
  const auth = {getUser: async () => user};
  assert.equal(await getAssignableExaminer(user.uid, auth), user);
});

test("accepts a user with the trusted admin claim", async () => {
  const auth = {
    getUser: async () => ({uid: "admin-1", customClaims: {role: "admin"}}),
  };
  const user = await getAssignableExaminer("admin-1", auth);
  assert.equal(user.uid, "admin-1");
});

test("rejects candidates and accounts without a trusted role", async () => {
  const auth = {
    getUser: async () => ({
      uid: "candidate-1",
      customClaims: {role: "candidate"},
    }),
  };
  await assert.rejects(getAssignableExaminer("candidate-1", auth), {
    status: 400,
  });
});

test("returns not found for an unknown Auth UID", async () => {
  const auth = {
    getUser: async () => {
      const error = new Error("missing");
      error.code = "auth/user-not-found";
      throw error;
    },
  };
  await assert.rejects(getAssignableExaminer("missing", auth), {
    status: 404,
  });
});
