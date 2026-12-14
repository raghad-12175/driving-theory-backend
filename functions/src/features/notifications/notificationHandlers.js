const {onRequest} = require("firebase-functions/v2/https");
const {db, FieldValue} = require("../../config/firebase");

/**
 * Return one exam's notification collection.
 * @param {string} examId Exam document ID.
 * @return {FirebaseFirestore.CollectionReference} Notifications collection.
 */
function notificationsCollection(examId) {
  return db.collection("examNotifications").doc(examId)
      .collection("notifications");
}

/**
 * Validate a Firestore document ID supplied by an HTTP client.
 * @param {*} value Client-supplied ID.
 * @return {boolean} Whether the ID is valid.
 */
function isDocumentId(value) {
  return typeof value === "string" &&
    value.trim() === value &&
    value.length > 0 &&
    value.length <= 128 &&
    !value.includes("/");
}

/**
 * Convert Firestore values to the HTTP response shape.
 * @param {FirebaseFirestore.QueryDocumentSnapshot} doc Notification document.
 * @return {Object} JSON-safe notification.
 */
function serializeNotification(doc) {
  const data = doc.data();
  return {
    ...data,
    notificationId: doc.id,
    createdAt: data.createdAt && data.createdAt.toDate().toISOString(),
    readAt: data.readAt && data.readAt.toDate().toISOString(),
  };
}

const getExaminerNotifications = onRequest(async (request, response) => {
  if (request.method !== "GET") {
    return response.status(405).json({
      success: false,
      message: "Method not allowed. Use GET.",
    });
  }
  const examId = request.query.examId;
  if (!isDocumentId(examId)) {
    return response.status(400).json({
      success: false,
      message: "Exam ID is required.",
    });
  }
  const readFilter = request.query.isRead;
  if (readFilter !== undefined &&
      readFilter !== "true" && readFilter !== "false") {
    return response.status(400).json({
      success: false,
      message: "isRead must be true or false.",
    });
  }

  const pageSize = Math.min(100, Math.max(1,
      Number.parseInt(request.query.pageSize, 10) || 50));
  try {
    let query = notificationsCollection(examId);
    if (readFilter !== undefined) {
      query = query.where("isRead", "==", readFilter === "true");
    }
    query = query.orderBy("createdAt", "desc").limit(pageSize);
    if (request.query.cursor) {
      if (!isDocumentId(request.query.cursor)) {
        return response.status(400).json({
          success: false,
          message: "Invalid pagination cursor.",
        });
      }
      const cursor = await notificationsCollection(examId)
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
    return response.status(200).json({
      success: true,
      notifications: snapshot.docs.map(serializeNotification),
      nextCursor: snapshot.size === pageSize ?
        snapshot.docs[snapshot.docs.length - 1].id : null,
    });
  } catch (error) {
    console.error("Get Exam Notifications Error:", error);
    return response.status(500).json({
      success: false,
      message: "Unable to retrieve notifications.",
    });
  }
});

const markNotificationAsRead = onRequest(async (request, response) => {
  if (request.method !== "PATCH") {
    return response.status(405).json({
      success: false,
      message: "Method not allowed. Use PATCH.",
    });
  }
  const {examId, notificationId} = request.body || {};
  if (!isDocumentId(examId)) {
    return response.status(400).json({
      success: false,
      message: "Exam ID is required.",
    });
  }
  if (!isDocumentId(notificationId)) {
    return response.status(400).json({
      success: false,
      message: "Notification ID is required.",
    });
  }

  const notificationRef = notificationsCollection(examId).doc(notificationId);
  try {
    const result = await db.runTransaction(async (transaction) => {
      const notification = await transaction.get(notificationRef);
      if (!notification.exists) return false;
      if (!notification.data().isRead) {
        transaction.update(notificationRef, {
          isRead: true,
          readAt: FieldValue.serverTimestamp(),
        });
      }
      return true;
    });
    if (!result) {
      return response.status(404).json({
        success: false,
        message: "Notification not found.",
      });
    }
    return response.status(200).json({
      success: true,
      notificationId,
      isRead: true,
    });
  } catch (error) {
    console.error("Mark Notification Read Error:", error);
    return response.status(500).json({
      success: false,
      message: "Unable to update notification.",
    });
  }
});
const getAllExaminerNotifications = onRequest(async (request, response) => {
  if (request.method !== "GET") {
    return response.status(405).json({
      success: false,
      message: "Method not allowed. Use GET.",
    });
  }
  const readFilter = request.query.isRead;
  if (readFilter !== undefined &&
      readFilter !== "true" && readFilter !== "false") {
    return response.status(400).json({
      success: false,
      message: "isRead must be true or false.",
    });
  }
  const limit = Math.min(100, Math.max(1,
      Number.parseInt(request.query.limit, 10) || 50));

  try {
    const examsSnap = await db.collection("exams").get();
    const perExam = await Promise.all(examsSnap.docs.map(async (exam) => {
      let query = notificationsCollection(exam.id);
      if (readFilter !== undefined) {
        query = query.where("isRead", "==", readFilter === "true");
      }
      const snap = await query.orderBy("createdAt", "desc")
          .limit(limit).get();
      return snap.docs.map((doc) => ({
        ...serializeNotification(doc),
        examTitle: exam.data().title,
          examId: exam.id,
      }));
    }));

    const notifications = perExam.flat()
        .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))
        .slice(0, limit);

    return response.status(200).json({
      success: true,
      count: notifications.length,
      notifications,
    });
  } catch (error) {
    console.error("Get All Notifications Error:", error);
    return response.status(500).json({
      success: false,
      message: "Unable to retrieve notifications.",
    });
  }
});
module.exports = {getExaminerNotifications, markNotificationAsRead,getAllExaminerNotifications};
