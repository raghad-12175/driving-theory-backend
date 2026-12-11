const {onRequest} = require("firebase-functions/v2/https");
const {db, FieldValue} = require("../../config/firebase");
const {withExaminer} = require("../../shared/auth");

/**
 * Return one Examiner's private notification collection.
 * @param {string} examinerId Examiner Firebase UID.
 * @return {FirebaseFirestore.CollectionReference} Notifications collection.
 */
function notificationsCollection(examinerId) {
  return db.collection("examinerNotifications").doc(examinerId)
      .collection("notifications");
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

const getExaminerNotifications = onRequest(withExaminer(
    async (request, response) => {
      if (request.method !== "GET") {
        return response.status(405).json({
          success: false,
          message: "Method not allowed. Use GET.",
        });
      }
      const examinerId = request.auth.role === "admin" &&
        typeof request.query.examinerId === "string" ?
        request.query.examinerId : request.auth.uid;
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
        let query = notificationsCollection(examinerId);
        if (readFilter !== undefined) {
          query = query.where("isRead", "==", readFilter === "true");
        }
        query = query.orderBy("createdAt", "desc").limit(pageSize);
        if (request.query.cursor) {
          const cursor = await notificationsCollection(examinerId)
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
        console.error("Get Examiner Notifications Error:", error);
        return response.status(500).json({
          success: false,
          message: "Unable to retrieve notifications.",
        });
      }
    },
));

const markNotificationAsRead = onRequest(withExaminer(
    async (request, response) => {
      if (request.method !== "PATCH") {
        return response.status(405).json({
          success: false,
          message: "Method not allowed. Use PATCH.",
        });
      }
      const {notificationId} = request.body || {};
      if (typeof notificationId !== "string" || !notificationId.trim()) {
        return response.status(400).json({
          success: false,
          message: "Notification ID is required.",
        });
      }
      const notificationRef = notificationsCollection(request.auth.uid)
          .doc(notificationId);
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
    },
));

module.exports = {getExaminerNotifications, markNotificationAsRead};
