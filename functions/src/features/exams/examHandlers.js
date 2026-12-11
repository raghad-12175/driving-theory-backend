const {onRequest} = require("firebase-functions/v2/https");
const {auth, db, FieldValue} = require("../../config/firebase");
const {withRoles} = require("../../shared/auth");
const {getAssignableExaminer} =
  require("../../shared/examinerAssignment");

const createExam = onRequest(withRoles(["examiner", "admin"],
    async (request, response) => {
      if (request.method !== "POST") {
        return response.status(405).json({
          success: false,
          message: "Method not allowed. Use POST.",
        });
      }

      try {
        const {
          title,
          categoryId,
          examDate,
          durationMinutes,
          showFinalScore,
          examinerId,
        } = request.body || {};

        if (!title || typeof title !== "string" || !title.trim()) {
          return response.status(400).json({
            success: false,
            message: "Exam title is required.",
          });
        }

        if (!categoryId || typeof categoryId !== "string") {
          return response.status(400).json({
            success: false,
            message: "Category ID is required.",
          });
        }

        const categoryDoc = await db.collection("categories")
            .doc(categoryId)
            .get();

        if (!categoryDoc.exists) {
          return response.status(404).json({
            success: false,
            message: "Category not found.",
          });
        }

        if (!examDate || isNaN(Date.parse(examDate))) {
          return response.status(400).json({
            success: false,
            message: "Valid exam date is required.",
          });
        }

        if (!Number.isInteger(durationMinutes) || durationMinutes <= 0) {
          return response.status(400).json({
            success: false,
            message: "Duration must be a positive integer.",
          });
        }

        if (typeof showFinalScore !== "boolean") {
          return response.status(400).json({
            success: false,
            message: "showFinalScore must be true or false.",
          });
        }

        if (typeof examinerId !== "string" || !examinerId.trim()) {
          return response.status(400).json({
            success: false,
            message: "Examiner ID is required.",
          });
        }
        await getAssignableExaminer(examinerId, auth);

        const examRef = await db.collection("exams").add({
          title: title.trim(),
          categoryId: categoryId,
          examDate: new Date(examDate),
          durationMinutes: durationMinutes,
          showFinalScore: showFinalScore,
          examinerId: examinerId.trim(),
          createdAt: FieldValue.serverTimestamp(),
        });

        return response.status(201).json({
          success: true,
          message: "Exam created successfully.",
          examId: examRef.id,
        });
      } catch (error) {
        if (error.status) {
          return response.status(error.status).json({
            success: false,
            message: error.message,
          });
        }
        console.error("Create Exam Error:", error);
        return response.status(500).json({
          success: false,
          message: "Something went wrong while creating the exam.",
        });
      }
    },
));

const getExams = onRequest(async (request, response) => {
  if (request.method !== "GET") {
    return response.status(405).json({
      success: false,
      message: "Method not allowed. Use GET.",
    });
  }

  try {
    const categoryId = request.query.categoryId;
    let query = db.collection("exams");

    if (categoryId) {
      query = query.where("categoryId", "==", categoryId);
    }

    const snapshot = await query.get();
    const exams = snapshot.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
    }));

    return response.status(200).json({
      success: true,
      count: exams.length,
      exams: exams,
    });
  } catch (error) {
    console.error("Get Exams Error:", error);
    return response.status(500).json({
      success: false,
      message: "Something went wrong while getting exams.",
    });
  }
});

const updateExam = onRequest(withRoles(["examiner", "admin"],
    async (request, response) => {
      if (request.method !== "PATCH") {
        return response.status(405).json({
          success: false,
          message: "Method not allowed. Use PATCH.",
        });
      }

      try {
        const {examId, title, examDate, durationMinutes, showFinalScore,
          examinerId} = request.body || {};

        if (!examId) {
          return response.status(400).json({
            success: false,
            message: "Exam ID is required.",
          });
        }

        const examRef = db.collection("exams").doc(examId);
        const examDoc = await examRef.get();

        if (!examDoc.exists) {
          return response.status(404).json({
            success: false,
            message: "Exam not found.",
          });
        }

        const updates = {};

        if (title !== undefined) {
          if (typeof title !== "string" || !title.trim()) {
            return response.status(400).json({
              success: false,
              message: "Invalid exam title.",
            });
          }
          updates.title = title.trim();
        }

        if (examDate !== undefined) {
          if (isNaN(Date.parse(examDate))) {
            return response.status(400).json({
              success: false,
              message: "Invalid exam date.",
            });
          }
          updates.examDate = new Date(examDate);
        }

        if (durationMinutes !== undefined) {
          if (!Number.isInteger(durationMinutes) || durationMinutes <= 0) {
            return response.status(400).json({
              success: false,
              message: "Invalid duration.",
            });
          }
          updates.durationMinutes = durationMinutes;
        }

        if (showFinalScore !== undefined) {
          if (typeof showFinalScore !== "boolean") {
            return response.status(400).json({
              success: false,
              message: "showFinalScore must be true or false.",
            });
          }
          updates.showFinalScore = showFinalScore;
        }

        if (examinerId !== undefined) {
          await getAssignableExaminer(examinerId, auth);
          updates.examinerId = examinerId.trim();
        }

        if (Object.keys(updates).length === 0) {
          return response.status(400).json({
            success: false,
            message: "No valid fields provided for update.",
          });
        }

        await examRef.update(updates);

        return response.status(200).json({
          success: true,
          message: "Exam updated successfully.",
        });
      } catch (error) {
        if (error.status) {
          return response.status(error.status).json({
            success: false,
            message: error.message,
          });
        }
        console.error("Update Exam Error:", error);
        return response.status(500).json({
          success: false,
          message: "Something went wrong while updating the exam.",
        });
      }
    },
));

const deleteExam = onRequest(async (request, response) => {
  if (request.method !== "DELETE") {
    return response.status(405).json({
      success: false,
      message: "Method not allowed. Use DELETE.",
    });
  }

  try {
    const {examId} = request.query;

    if (!examId) {
      return response.status(400).json({
        success: false,
        message: "Exam ID is required.",
      });
    }

    const examRef = db.collection("exams").doc(examId);
    const examDoc = await examRef.get();

    if (!examDoc.exists) {
      return response.status(404).json({
        success: false,
        message: "Exam not found.",
      });
    }

    const sessions = await db.collection("examSessions")
        .where("examId", "==", examId)
        .limit(1)
        .get();

    const attempts = await db.collection("examAttempts")
        .where("examId", "==", examId)
        .limit(1)
        .get();

    if (!sessions.empty || !attempts.empty) {
      return response.status(400).json({
        success: false,
        message: "Cannot delete an exam that candidates have started.",
      });
    }

    await db.recursiveDelete(examRef);

    return response.status(200).json({
      success: true,
      message: "Exam deleted successfully.",
    });
  } catch (error) {
    console.error("Delete Exam Error:", error);
    return response.status(500).json({
      success: false,
      message: "Something went wrong while deleting the exam.",
    });
  }
});

module.exports = {createExam, getExams, updateExam, deleteExam};
