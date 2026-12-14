const {onRequest} = require("firebase-functions/v2/https");

const categoryHandlers =
  require("./src/features/categories/categoryHandlers");
const examHandlers = require("./src/features/exams/examHandlers");
const questionHandlers =
  require("./src/features/questions/questionHandlers");
const sessionHandlers =
  require("./src/features/sessions/sessionHandlers");
const candidateHandlers =
  require("./src/features/candidates/candidateHandlers");
const notificationHandlers =
  require("./src/features/notifications/notificationHandlers");

exports.health = onRequest((request, response) => {
  response.status(200).json({
    status: "OK",
    message: "Driving Theory Backend is running",
  });
});

exports.registerCandidate = candidateHandlers.registerCandidate;
exports.loginCandidate = candidateHandlers.loginCandidate;
exports.getCurrentCandidate = candidateHandlers.getCurrentCandidate;

exports.createCategory = categoryHandlers.createCategory;
exports.getCategories = categoryHandlers.getCategories;
exports.deleteCategory = categoryHandlers.deleteCategory;
exports.updateCategory = categoryHandlers.updateCategory;

exports.createExam = examHandlers.createExam;
exports.getExams = examHandlers.getExams;
exports.updateExam = examHandlers.updateExam;
exports.deleteExam = examHandlers.deleteExam;

exports.addQuestion = questionHandlers.addQuestion;
exports.getQuestions = questionHandlers.getQuestions;
exports.updateQuestion = questionHandlers.updateQuestion;
exports.deleteQuestion = questionHandlers.deleteQuestion;
exports.getQuestionsWithAnswers = questionHandlers.getQuestionsWithAnswers;

exports.startExam = sessionHandlers.startExam;
exports.submitAnswer = sessionHandlers.submitAnswer;
exports.finishExam = sessionHandlers.finishExam;
exports.leaveExam = sessionHandlers.leaveExam;
exports.getMyExamResult = sessionHandlers.getMyExamResult;
exports.getExamMonitoringSessions =
  sessionHandlers.getExamMonitoringSessions;
exports.getExamMonitoringSession =
  sessionHandlers.getExamMonitoringSession;
exports.getExaminerNotifications =
  notificationHandlers.getExaminerNotifications;
exports.markNotificationAsRead =
  notificationHandlers.markNotificationAsRead;
exports.getAllExaminerNotifications =
  notificationHandlers.getAllExaminerNotifications;
exports.autoFinishExpiredExams = sessionHandlers.autoFinishExpiredExams;
exports.getCandidateExams = sessionHandlers.getCandidateExams;
