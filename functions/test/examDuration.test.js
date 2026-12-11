const assert = require("node:assert/strict");
const test = require("node:test");
const {calculateTimeTakenSeconds} = require("../src/shared/examDuration");

test("calculates exact integer seconds from controlled timestamps", () => {
  const start = new Date("2026-01-01T00:00:00.000Z");
  const completed = new Date("2026-01-01T00:02:03.999Z");
  assert.equal(calculateTimeTakenSeconds({startedAt: start}, completed), 123);
});

test("caps elapsed time at both deadline and configured exam duration", () => {
  const start = new Date("2026-01-01T00:00:00.000Z");
  const deadline = new Date("2026-01-01T00:10:00.000Z");
  const completed = new Date("2026-01-01T00:15:00.000Z");
  assert.equal(calculateTimeTakenSeconds({startedAt: start, deadline},
      completed, 30), 600);
  assert.equal(calculateTimeTakenSeconds({startedAt: start, deadline},
      completed, 5), 300);
});

test("returns null when reliable timestamps are unavailable", () => {
  const completed = new Date("2026-01-01T00:01:00.000Z");
  assert.equal(calculateTimeTakenSeconds({}, completed, 30), null);
  assert.equal(calculateTimeTakenSeconds({startedAt: new Date(NaN)},
      completed, 30), null);
});

test("rejects a completion timestamp before session start", () => {
  const start = new Date("2026-01-01T00:01:00.000Z");
  const completed = new Date("2026-01-01T00:00:00.000Z");
  assert.equal(calculateTimeTakenSeconds({startedAt: start}, completed), null);
});
