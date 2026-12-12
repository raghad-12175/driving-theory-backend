# driving-theory-backend

## Source structure

The Firebase entry point is kept small in `functions/index.js`. Application
code is organized by feature:

- `functions/src/features/categories/` - category endpoints
- `functions/src/features/exams/` - exam management endpoints
- `functions/src/features/questions/` - question and answer-key endpoints
- `functions/src/features/sessions/` - exam sessions, answers, scoring, expiry
- `functions/src/features/candidates/` - candidate authentication
- `functions/src/config/` - shared Firebase initialization
- `functions/src/shared/` - shared reusable logic

## Candidate authentication

The `registerCandidate` endpoint creates an Authentication account and a
`candidates/{uid}` profile containing only `uid`, `name`, `email`, `createdAt`,
and `role`. Login uses Firebase Identity Toolkit and returns an ID token and
refresh token. Send the ID token as `Authorization: Bearer <ID_TOKEN>` to
`getCurrentCandidate`, `startExam`, `submitAnswer`, `finishExam`, `leaveExam`,
and `getMyExamResult`. These endpoints require a valid token whose UID has a
`candidates/{uid}` profile with `role: "candidate"`. Candidate identity always
comes from the verified token; no Examiner/Admin custom claims are used.

Set `FIREBASE_WEB_API_KEY` in the Functions environment to the Firebase Web API
key for the project. Do not commit a production key in source control. Local
emulator sign-in accepts a placeholder API key; the Firebase CLI exposes the
Auth emulator to Functions through `FIREBASE_AUTH_EMULATOR_HOST`.

## Candidate exam discovery and results

`GET /getExams` accepts an optional `categoryId` and optional `examDate` query
parameter. `examDate` must be a valid UTC calendar date in `YYYY-MM-DD` format
and filters `examDate` to that UTC day. Both filters can be combined:

```text
GET {{baseUrl}}/getExams?categoryId={{categoryId}}&examDate=2027-01-15
```

The existing response shape (`success`, `count`, and `exams`) is unchanged.
Date filtering is only for browsing. The project does not define whether an
exam may be started before or after its `examDate`, so `startExam` does not
infer a start-availability policy from that field.

After a session ends, retrieve its permitted result with
`GET /getMyExamResult?sessionId={{sessionId}}` and the Candidate Bearer header.
The response contains the session status, completion time, elapsed time, and
termination reason. `score` and `totalQuestions` are returned only when
`showFinalScore` was enabled at the terminal transition; otherwise both are
`null` and `scoreAvailable` is `false`. A Candidate may still retrieve these
non-score fields even though Firestore rules deny reads of a hidden-score
terminal session or attempt document.

## Bruno examples

For the isolated emulator setup below, use
`http://127.0.0.1:5101/demo-driving-theory-notifications/us-central1` as
`baseUrl`. Do not substitute a production URL when running these examples.
Set `token` from the login response and set `examId` from the existing exams
endpoint. `sessionId` comes from the start exam response.

Register candidate (`POST {{baseUrl}}/registerCandidate`):

```json
{
  "name": "Candidate Name",
  "email": "candidate@example.com",
  "password": "StrongPassword123"
}
```

Login candidate (`POST {{baseUrl}}/loginCandidate`):

```json
{
  "email": "candidate@example.com",
  "password": "StrongPassword123"
}
```

Save `idToken` as `token`. Get current candidate (`GET
{{baseUrl}}/getCurrentCandidate`), with header:

```text
Authorization: Bearer {{token}}
```

Start exam (`POST {{baseUrl}}/startExam`), with the same Authorization header:

```json
{"examId": "{{examId}}"}
```

Submit answer (`POST {{baseUrl}}/submitAnswer`), with the same Authorization
header:

```json
{"sessionId": "{{sessionId}}", "questionId": "{{questionId}}", "answer": true}
```

Finish exam (`POST {{baseUrl}}/finishExam`), with the same Authorization
header:

```json
{"sessionId": "{{sessionId}}"}
```

Leave exam (`POST {{baseUrl}}/leaveExam`), with the same candidate
Authorization header:

```json
{"sessionId": "{{sessionId}}"}
```

On success, the endpoint returns HTTP 200 with status `abandoned` and
termination reason `candidate_left`. The stored score is always zero; the
response includes `score: 0` only when `showFinalScore` is enabled and otherwise
returns `score: null`. It requires a valid Firebase ID token and derives the
candidate UID from that token. Expected errors include 400 for
a missing session ID, 401 for a missing or invalid token, 403 for another
candidate's session, 404 for an unknown session, and 409 if the session is no
longer active, its deadline has passed, or its attempt record is missing or
inconsistent. A repeated leave request returns 409 and does not alter the
existing terminal state.

Retrieve a completed or terminated Candidate result (`GET
{{baseUrl}}/getMyExamResult?sessionId={{sessionId}}`), with the same
Authorization header. The request accepts only the session ID; Candidate
ownership is derived from the token. When the score is visible, the response
includes:

```json
{
  "success": true,
  "result": {
    "sessionId": "<session ID>",
    "examId": "<exam ID>",
    "status": "completed",
    "scoreAvailable": true,
    "score": 8,
    "totalQuestions": 10,
    "timeTakenSeconds": 900,
    "completedAt": "<ISO timestamp>",
    "terminationReason": null
  }
}
```

When the score is hidden, the same response returns `scoreAvailable: false`,
`score: null`, and `totalQuestions: null`. An unknown session returns 404, a
session owned by another Candidate returns 403, and an active session returns
409.

Session transitions are `active` to `completed` when finished normally,
`active` to `expired` through the existing deadline handler, or `active` to
`abandoned` through this explicit endpoint. Abandonment updates the session and
attempt atomically with score zero and `terminationReason: "candidate_left"`.
The monitoring detail response includes the terminal status, score,
termination reason, and timestamp. Closing the browser or losing connectivity
does not abandon an exam; inactivity-based abandonment is not implemented.

## Emulator flow

From the project root, start the isolated test emulators with
`firebase emulators:start --config firebase.test.json --only
auth,firestore,functions,pubsub --project demo-driving-theory-notifications`.
This uses Functions port 5101, Firestore 8181, Authentication 9199, and Pub/Sub
8085. Use the
`baseUrl` above and register/login through the Functions endpoints. The
Functions emulator routes Admin Auth operations to the Auth emulator. Use a
local `.env` file or your shell environment for `FIREBASE_WEB_API_KEY`;
`demo-key` is sufficient for emulator requests.

## Public Examiner App endpoints

The Examiner App has no registration, login, Firebase account, or Bearer-token
requirement. These management and monitoring routes are publicly accessible:

- `POST /createCategory`, `DELETE /deleteCategory?categoryId=...`
- `POST /createExam`, `GET /getExams`, `PATCH /updateExam`,
  `DELETE /deleteExam?examId=...`
- `POST /addQuestion`, `GET /getQuestions?examId=...`,
  `DELETE /deleteQuestion?examId=...&questionId=...`
- `GET /getExamMonitoringSessions?examId=...&pageSize=50&cursor=...`
- `GET /getExamMonitoringSession?sessionId=...`
- `GET /getExaminerNotifications?examId=...&pageSize=50&isRead=false`
- `PATCH /markNotificationAsRead`

For example, create or update an exam with no `Authorization` header:

```http
POST {{baseUrl}}/createExam
Content-Type: application/json
```

```json
{
  "title": "Mock Exam",
  "categoryId": "{{categoryId}}",
  "examDate": "2027-01-15T10:00:00.000Z",
  "durationMinutes": 30,
  "showFinalScore": true
}
```

`PATCH /updateExam` uses `{"examId":"{{examId}}","title":"Updated Exam"}`.
Examiner IDs and role claims are not required or used. Notifications are
grouped by exam, at
`examNotifications/{examId}/notifications/{notificationId}`, with deterministic
IDs `{sessionId}_exam_completed`, `{sessionId}_exam_expired`, and
`{sessionId}_exam_abandoned`. They are created atomically with the terminal
session/attempt transition.
Legacy `examinerId` fields are omitted from exam API responses and removed
when the exam is next updated; no bulk data migration is performed.

Retrieve notifications without a token:

```http
GET {{baseUrl}}/getExaminerNotifications?examId={{examId}}&pageSize=50
```

The response contains `success`, `notifications`, and `nextCursor`. To mark a
notification read, use `PATCH /markNotificationAsRead` with
`Content-Type: application/json` and body:

```json
{"examId":"{{examId}}","notificationId":"{{notificationId}}"}
```

This returns `{"success":true,"notificationId":"...","isRead":true}`. Since
there is no Examiner identity, any caller who knows the exam and notification
IDs can read those notifications or mark them read. Scores and question counts
are omitted from notifications when `showFinalScore` is disabled.

Monitoring endpoints return active-session progress and candidate display
information; the session-detail endpoint also returns submitted answers, never
the answer key. These routes are public, so their response data is visible to
any caller. Do not put credentials, tokens, or other authentication secrets in
exam or session fields.

For live updates, the dashboard may use unauthenticated Firestore listeners on
active `examSessions` and on
`examNotifications/{examId}/notifications`. Firestore rules permit unauthenticated reads of active sessions and exam
notifications. Candidate-authenticated session reads remain owner-scoped;
hidden-score terminal results and answer keys are not publicly readable.
Direct writes remain denied. All exam management and notification read-status
writes go through the public HTTPS endpoints.

Exam sessions include `answeredCount`, `totalQuestions`, and `lastActivityAt`.
Answer writes update progress transactionally. Completion records
`completedAt`; automatic expiry sets status to `expired` and also records it.
Candidate completion keeps the existing `finishedAt` field and scoring
behavior. Progress changes appear in the active-session Firestore listener;
remaining seconds can be calculated locally from `deadline`.

## Exam duration tracking

`timeTakenSeconds` is an integer duration calculated by the backend from the
session's trusted `startedAt` and the terminal `completedAt` timestamp. It is
stored on both `examSessions` and the matching `examAttempts` document for
completed, expired, and abandoned sessions. The completion and abandonment
responses include it; Examiner monitoring session details include it as well.
All three notification types include it when the timestamps are valid.

Elapsed seconds are floored, never accepted from request bodies, and capped by
both the session deadline minus its start and the configured exam duration.
For auto-expiration, the cap prevents scheduler delay from inflating duration
beyond the allowed exam time. All values are written in the same transaction
as the terminal state change, so concurrent finish, leave, and expiry
operations cannot overwrite the winning duration. Invalid or missing
timestamps produce `null` instead of a fabricated value. Legacy terminal
sessions without duration remain readable and return `null` from Examiner
session detail; historical duration is not inferred. Flutter can display the
returned seconds as minutes and seconds without using a client timer as the
result source.

`submitAnswer` is enforced at Firestore's atomic commit time. `finishExam`
checks the deadline using server time inside an Admin SDK transaction, but the
SDK does not expose a rule-checkable commit timestamp. In the rare case that
transaction checks the time before the deadline but commits after it, it may
record the session as completed rather than expired.

The unread-filter endpoint query uses the composite
`isRead + createdAt descending` index in `firestore.indexes.json`. Run unit
checks with `npm test` from `functions/`. For isolated end-to-end checks, use
the demo-only `firebase.test.json` config and start the suite from the project
root:

```powershell
$env:XDG_CONFIG_HOME = Join-Path $env:TEMP 'codex-firebase-cli-config'
firebase emulators:start --config firebase.test.json `
  --only auth,firestore,functions,pubsub `
  --project demo-driving-theory-notifications
```

In another terminal run `npm run test:emulator` from `functions/`. It seeds
only the emulators, invokes the scheduled expiry handler directly for a
deterministic test, exercises the endpoints and Firestore REST Security Rules,
and attaches Firestore `onSnapshot` listeners for creation and read updates.
It does not contact production Firebase. Never use production credentials for
this local flow.

