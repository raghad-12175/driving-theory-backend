const { onSchedule } = require("firebase-functions/v2/scheduler"); //for submit the exam
const { onRequest } = require("firebase-functions/v2/https");

const { initializeApp } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");

// Connect Firebase Admin SDK
initializeApp();

// Connect to Firestore Database
const db = getFirestore();

// Test API
exports.health = onRequest((request, response) => {
    response.status(200).json({
        status: "OK",
        message: "Driving Theory Backend is running"
    });
});

// Create Category API
exports.createCategory = onRequest(async (request, response) => {

    // Only accept POST requests
    if (request.method !== "POST") {
        return response.status(405).json({
            success: false,
            message: "Method not allowed. Use POST."
        });
    }

    try {
        // Get data sent from the application
        const { name, imageUrl = "" } = request.body;

        // Validate category name
        if (!name || typeof name !== "string" || !name.trim()) {
            return response.status(400).json({
                success: false,
                message: "Category name is required."
            });
        }

        // Create a new category document
        const categoryRef = await db.collection("categories").add({
            name: name.trim(),
            imageUrl: imageUrl,
            createdAt: FieldValue.serverTimestamp()
        });

        // Return success response
        return response.status(201).json({
            success: true,
            message: "Category created successfully.",
            categoryId: categoryRef.id
        });

    } catch (error) {
        console.error("Create Category Error:", error);

        return response.status(500).json({
            success: false,
            message: "Something went wrong while creating the category."
        });
    }
});


exports.getCategories = onRequest(async (request, response) => {

    // Only accept GET requests
    if (request.method !== "GET") {
        return response.status(405).json({
            success: false,
            message: "Method not allowed. Use GET."
        });
    }

    try {
        // Get all categories from Firestore
        const snapshot = await db.collection("categories").get();

        // Convert documents into an array
        const categories = snapshot.docs.map((doc) => ({
            id: doc.id,
            ...doc.data()
        }));

        // Return categories
        return response.status(200).json({
            success: true,
            count: categories.length,
            categories: categories
        });

    } catch (error) {
        console.error("Get Categories Error:", error);

        return response.status(500).json({
            success: false,
            message: "Something went wrong while getting categories."
        });
    }
});

exports.deleteCategory = onRequest(async (request, response) => {

    // Only accept DELETE requests
    if (request.method !== "DELETE") {
        return response.status(405).json({
            success: false,
            message: "Method not allowed. Use DELETE."
        });
    }

    try {
        // Get category ID from query parameters
        const categoryId = request.query.categoryId;

        if (!categoryId) {
            return response.status(400).json({
                success: false,
                message: "Category ID is required."
            });
        }

        // Check if category exists
        const categoryRef = db.collection("categories").doc(categoryId);
        const categoryDoc = await categoryRef.get();

        if (!categoryDoc.exists) {
            return response.status(404).json({
                success: false,
                message: "Category not found."
            });
        }

        // Check if category has exams
        const examsSnapshot = await db.collection("exams")
            .where("categoryId", "==", categoryId)
            .limit(1)
            .get();

        if (!examsSnapshot.empty) {
            return response.status(400).json({
                success: false,
                message: "Cannot delete category because it has exams."
            });
        }

        // Delete category
        await categoryRef.delete();

        return response.status(200).json({
            success: true,
            message: "Category deleted successfully."
        });

    } catch (error) {
        console.error("Delete Category Error:", error);

        return response.status(500).json({
            success: false,
            message: "Something went wrong while deleting the category."
        });
    }
});

exports.createExam = onRequest(async (request, response) => {

    // Only accept POST requests
    if (request.method !== "POST") {
        return response.status(405).json({
            success: false,
            message: "Method not allowed. Use POST."
        });
    }

    try {
        // Get exam data from request body
        const {
            title,
            categoryId,
            examDate,
            durationMinutes,
            showFinalScore
        } = request.body;

        // Validate title
        if (!title || typeof title !== "string" || !title.trim()) {
            return response.status(400).json({
                success: false,
                message: "Exam title is required."
            });
        }

        // Validate category ID
        if (!categoryId || typeof categoryId !== "string") {
            return response.status(400).json({
                success: false,
                message: "Category ID is required."
            });
        }

        // Check if category exists
        const categoryDoc = await db
            .collection("categories")
            .doc(categoryId)
            .get();

        if (!categoryDoc.exists) {
            return response.status(404).json({
                success: false,
                message: "Category not found."
            });
        }

        // Validate exam date
        if (!examDate || isNaN(Date.parse(examDate))) {
            return response.status(400).json({
                success: false,
                message: "Valid exam date is required."
            });
        }

        // Validate duration
        if (
            !Number.isInteger(durationMinutes) ||
            durationMinutes <= 0
        ) {
            return response.status(400).json({
                success: false,
                message: "Duration must be a positive integer."
            });
        }

        // Validate score visibility
        if (typeof showFinalScore !== "boolean") {
            return response.status(400).json({
                success: false,
                message: "showFinalScore must be true or false."
            });
        }

        // Create exam document
        const examRef = await db.collection("exams").add({
            title: title.trim(),
            categoryId: categoryId,
            examDate: new Date(examDate),
            durationMinutes: durationMinutes,
            showFinalScore: showFinalScore,
            createdAt: FieldValue.serverTimestamp()
        });

        // Return success response
        return response.status(201).json({
            success: true,
            message: "Exam created successfully.",
            examId: examRef.id
        });

    } catch (error) {
        console.error("Create Exam Error:", error);

        return response.status(500).json({
            success: false,
            message: "Something went wrong while creating the exam."
        });
    }
});

exports.getExams = onRequest(async (request, response) => {

    if (request.method !== "GET") {
        return response.status(405).json({
            success: false,
            message: "Method not allowed. Use GET."
        });
    }

    try {
        const categoryId = request.query.categoryId;

        let query = db.collection("exams");

        // Filter exams by category if categoryId is provided
        if (categoryId) {
            query = query.where("categoryId", "==", categoryId);
        }

        const snapshot = await query.get();

        const exams = snapshot.docs.map((doc) => ({
            id: doc.id,
            ...doc.data()
        }));

        return response.status(200).json({
            success: true,
            count: exams.length,
            exams: exams
        });

    } catch (error) {
        console.error("Get Exams Error:", error);

        return response.status(500).json({
            success: false,
            message: "Something went wrong while getting exams."
        });
    }
});

exports.updateExam = onRequest(async (request, response) => {

    if (request.method !== "PATCH") {
        return response.status(405).json({
            success: false,
            message: "Method not allowed. Use PATCH."
        });
    }

    try {
        const { examId, title, examDate, durationMinutes, showFinalScore } =
            request.body;

        if (!examId) {
            return response.status(400).json({
                success: false,
                message: "Exam ID is required."
            });
        }

        const examRef = db.collection("exams").doc(examId);
        const examDoc = await examRef.get();

        if (!examDoc.exists) {
            return response.status(404).json({
                success: false,
                message: "Exam not found."
            });
        }

        const updates = {};

        if (title !== undefined) {
            if (typeof title !== "string" || !title.trim()) {
                return response.status(400).json({
                    success: false,
                    message: "Invalid exam title."
                });
            }
            updates.title = title.trim();
        }

        if (examDate !== undefined) {
            if (isNaN(Date.parse(examDate))) {
                return response.status(400).json({
                    success: false,
                    message: "Invalid exam date."
                });
            }
            updates.examDate = new Date(examDate);
        }

        if (durationMinutes !== undefined) {
            if (!Number.isInteger(durationMinutes) || durationMinutes <= 0) {
                return response.status(400).json({
                    success: false,
                    message: "Invalid duration."
                });
            }
            updates.durationMinutes = durationMinutes;
        }

        if (showFinalScore !== undefined) {
            if (typeof showFinalScore !== "boolean") {
                return response.status(400).json({
                    success: false,
                    message: "showFinalScore must be true or false."
                });
            }
            updates.showFinalScore = showFinalScore;
        }

        if (Object.keys(updates).length === 0) {
            return response.status(400).json({
                success: false,
                message: "No valid fields provided for update."
            });
        }

        await examRef.update(updates);

        return response.status(200).json({
            success: true,
            message: "Exam updated successfully."
        });

    } catch (error) {
        console.error("Update Exam Error:", error);

        return response.status(500).json({
            success: false,
            message: "Something went wrong while updating the exam."
        });
    }
});

exports.deleteExam = onRequest(async (request, response) => {
    if (request.method !== "DELETE") {
        return response.status(405).json({
            success: false,
            message: "Method not allowed. Use DELETE."
        });
    }

    try {
        const { examId } = request.query;

        if (!examId) {
            return response.status(400).json({
                success: false,
                message: "Exam ID is required."
            });
        }

        const examRef = db.collection("exams").doc(examId);
        const examDoc = await examRef.get();

        if (!examDoc.exists) {
            return response.status(404).json({
                success: false,
                message: "Exam not found."
            });
        }

        // Check if any candidate has started this exam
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
                message: "Cannot delete an exam that candidates have started."
            });
        }

        // Delete the exam and all its subcollections
        await db.recursiveDelete(examRef);

        return response.status(200).json({
            success: true,
            message: "Exam deleted successfully."
        });

    } catch (error) {
        console.error("Delete Exam Error:", error);

        return response.status(500).json({
            success: false,
            message: "Something went wrong while deleting the exam."
        });
    }
});


exports.addQuestion = onRequest(async (request, response) => {
    if (request.method !== "POST") {
        return response.status(405).json({
            success: false,
            message: "Method not allowed. Use POST."
        });
    }

    try {
        const { examId, questionText, correctAnswer, order } = request.body;

        if (!examId || !questionText || typeof questionText !== "string") {
            return response.status(400).json({
                success: false,
                message: "Exam ID and question text are required."
            });
        }

        if (typeof correctAnswer !== "boolean") {
            return response.status(400).json({
                success: false,
                message: "Correct answer must be true or false."
            });
        }

        if (!Number.isInteger(order) || order < 1) {
            return response.status(400).json({
                success: false,
                message: "Order must be a positive integer."
            });
        }

        const examRef = db.collection("exams").doc(examId);
        const examDoc = await examRef.get();

        if (!examDoc.exists) {
            return response.status(404).json({
                success: false,
                message: "Exam not found."
            });
        }

        const questionRef = examRef.collection("questions").doc();

        await db.runTransaction(async (transaction) => {
            transaction.set(questionRef, {
                questionText: questionText.trim(),
                order: order,
                createdAt: FieldValue.serverTimestamp()
            });

            transaction.set(
                examRef.collection("answerKeys").doc(questionRef.id),
                {
                    correctAnswer: correctAnswer
                }
            );
        });

        return response.status(201).json({
            success: true,
            message: "Question added successfully.",
            questionId: questionRef.id
        });

    } catch (error) {
        console.error("Add Question Error:", error);

        return response.status(500).json({
            success: false,
            message: "Something went wrong while adding the question."
        });
    }
});


exports.getQuestions = onRequest(async (request, response) => {
    if (request.method !== "GET") {
        return response.status(405).json({
            success: false,
            message: "Method not allowed. Use GET."
        });
    }

    try {
        const { examId } = request.query;

        if (!examId) {
            return response.status(400).json({
                success: false,
                message: "Exam ID is required."
            });
        }

        const examRef = db.collection("exams").doc(examId);
        const examDoc = await examRef.get();

        if (!examDoc.exists) {
            return response.status(404).json({
                success: false,
                message: "Exam not found."
            });
        }

        const snapshot = await examRef
            .collection("questions")
            .orderBy("order")
            .get();

        const questions = snapshot.docs.map((doc) => ({
            id: doc.id,
            questionText: doc.data().questionText,
            order: doc.data().order
        }));

        return response.status(200).json({
            success: true,
            count: questions.length,
            questions: questions
        });

    } catch (error) {
        console.error("Get Questions Error:", error);

        return response.status(500).json({
            success: false,
            message: "Something went wrong while getting questions."
        });
    }
});

exports.deleteQuestion = onRequest(async (request, response) => {
    if (request.method !== "DELETE") {
        return response.status(405).json({
            success: false,
            message: "Method not allowed. Use DELETE."
        });
    }

    try {
        const { examId, questionId } = request.query;

        if (!examId || !questionId) {
            return response.status(400).json({
                success: false,
                message: "Exam ID and Question ID are required."
            });
        }

        const examRef = db.collection("exams").doc(examId);
        const examDoc = await examRef.get();

        if (!examDoc.exists) {
            return response.status(404).json({
                success: false,
                message: "Exam not found."
            });
        }

        const questionRef = examRef.collection("questions").doc(questionId);
        const questionDoc = await questionRef.get();

        if (!questionDoc.exists) {
            return response.status(404).json({
                success: false,
                message: "Question not found."
            });
        }

        await db.runTransaction(async (transaction) => {
            transaction.delete(questionRef);
            transaction.delete(
                examRef.collection("answerKeys").doc(questionId)
            );
        });

        return response.status(200).json({
            success: true,
            message: "Question deleted successfully."
        });

    } catch (error) {
        console.error("Delete Question Error:", error);

        return response.status(500).json({
            success: false,
            message: "Something went wrong while deleting the question."
        });
    }
});

exports.startExam = onRequest(async (request, response) => {
    if (request.method !== "POST") {
        return response.status(405).json({
            success: false,
            message: "Method not allowed. Use POST."
        });
    }

    try {
        const { examId, candidateId } = request.body;

        if (!examId || !candidateId) {
            return response.status(400).json({
                success: false,
                message: "Exam ID and Candidate ID are required."
            });
        }

        const examRef = db.collection("exams").doc(examId);
        const candidateRef = db.collection("candidates").doc(candidateId);

        const [examDoc, candidateDoc] = await Promise.all([
            examRef.get(),
            candidateRef.get()
        ]);

        if (!examDoc.exists) {
            return response.status(404).json({
                success: false,
                message: "Exam not found."
            });
        }

        if (!candidateDoc.exists) {
            return response.status(404).json({
                success: false,
                message: "Candidate not found."
            });
        }

        const attemptRef = db.collection("examAttempts")
            .doc(`${examId}_${candidateId}`);

        const sessionRef = db.collection("examSessions").doc();

        const result = await db.runTransaction(async (transaction) => {
            const attemptDoc = await transaction.get(attemptRef);

            if (attemptDoc.exists) {
                return {
                    error: "You have already attempted this exam."
                };
            }

            const sessionsQuery = db.collection("examSessions")
                .where("examId", "==", examId)
                .where("status", "==", "active");

            const sessionsSnapshot = await transaction.get(sessionsQuery);

            if (sessionsSnapshot.size >= 2) {
                return {
                    error: "Exam is full. Maximum 2 candidates allowed."
                };
            }

            const durationMinutes = examDoc.data().durationMinutes;
            const startedAt = new Date();
            const deadline = new Date(
                startedAt.getTime() + durationMinutes * 60 * 1000
            );

            transaction.create(attemptRef, {
                examId,
                candidateId,
                startedAt: FieldValue.serverTimestamp(),
                status: "inProgress"
            });

            transaction.create(sessionRef, {
                examId,
                candidateId,
                status: "active",
                currentQuestion: 1,
                startedAt: FieldValue.serverTimestamp(),
                deadline: deadline
            });

            return {
                sessionId: sessionRef.id,
                deadline: deadline.toISOString()
            };
        });

        if (result.error) {
            return response.status(400).json({
                success: false,
                message: result.error
            });
        }

        return response.status(201).json({
            success: true,
            message: "Exam started successfully.",
            sessionId: result.sessionId,
            deadline: result.deadline
        });

    } catch (error) {
        console.error("Start Exam Error:", error);

        return response.status(500).json({
            success: false,
            message: "Something went wrong while starting the exam."
        });
    }
});

exports.submitAnswer = onRequest(async (request, response) => {
    if (request.method !== "POST") {
        return response.status(405).json({
            success: false,
            message: "Method not allowed. Use POST."
        });
    }

    try {
        const { sessionId, questionId, answer } = request.body;

        if (!sessionId || !questionId || typeof answer !== "boolean") {
            return response.status(400).json({
                success: false,
                message: "Session ID, Question ID and a true/false answer are required."
            });
        }

        const sessionRef = db.collection("examSessions").doc(sessionId);
        const sessionDoc = await sessionRef.get();

        if (!sessionDoc.exists) {
            return response.status(404).json({
                success: false,
                message: "Exam session not found."
            });
        }

        const session = sessionDoc.data();

        if (session.status !== "active") {
            return response.status(400).json({
                success: false,
                message: "This exam session is not active."
            });
        }

        const deadline = session.deadline.toDate();

        if (new Date() >= deadline) {
            return response.status(400).json({
                success: false,
                message: "Exam time has expired."
            });
        }

        const questionRef = db.collection("exams")
            .doc(session.examId)
            .collection("questions")
            .doc(questionId);

        const questionDoc = await questionRef.get();

        if (!questionDoc.exists) {
            return response.status(404).json({
                success: false,
                message: "Question not found in this exam."
            });
        }

        const answerRef = sessionRef
            .collection("answers")
            .doc(questionId);

        await answerRef.set({
            questionId,
            answer,
            answeredAt: FieldValue.serverTimestamp()
        });

        return response.status(200).json({
            success: true,
            message: "Answer submitted successfully."
        });

    } catch (error) {
        console.error("Submit Answer Error:", error);

        return response.status(500).json({
            success: false,
            message: "Something went wrong while submitting the answer."
        });
    }
});


exports.finishExam = onRequest(async (request, response) => {
    if (request.method !== "POST") {
        return response.status(405).json({
            success: false,
            message: "Method not allowed. Use POST."
        });
    }

    try {
        const { sessionId } = request.body;

        if (!sessionId) {
            return response.status(400).json({
                success: false,
                message: "Session ID is required."
            });
        }

        const sessionRef = db.collection("examSessions").doc(sessionId);
        const sessionDoc = await sessionRef.get();

        if (!sessionDoc.exists) {
            return response.status(404).json({
                success: false,
                message: "Exam session not found."
            });
        }

        const session = sessionDoc.data();

        if (session.status !== "active") {
            return response.status(400).json({
                success: false,
                message: "Exam session is not active."
            });
        }

        const examRef = db.collection("exams").doc(session.examId);

        const [answersSnapshot, questionsSnapshot, keysSnapshot] =
            await Promise.all([
                sessionRef.collection("answers").get(),
                examRef.collection("questions").get(),
                examRef.collection("answerKeys").get()
            ]);

        const answers = {};
        answersSnapshot.docs.forEach((doc) => {
            answers[doc.id] = doc.data().answer;
        });

        const answerKeys = {};
        keysSnapshot.docs.forEach((doc) => {
            answerKeys[doc.id] = doc.data().correctAnswer;
        });

        let score = 0;

        questionsSnapshot.docs.forEach((doc) => {
            const questionId = doc.id;

            if (
                Object.prototype.hasOwnProperty.call(answers, questionId) &&
                Object.prototype.hasOwnProperty.call(answerKeys, questionId) &&
                answers[questionId] === answerKeys[questionId]
            ) {
                score++;
            }
        });

        const totalQuestions = questionsSnapshot.size;
        const attemptRef = db.collection("examAttempts")
            .doc(`${session.examId}_${session.candidateId}`);

        await db.runTransaction(async (transaction) => {
            const currentSession = await transaction.get(sessionRef);

            if (!currentSession.exists ||
                currentSession.data().status !== "active") {
                throw new Error("Exam session is no longer active.");
            }

            transaction.update(sessionRef, {
                status: "completed",
                score,
                totalQuestions,
                finishedAt: FieldValue.serverTimestamp()
            });

            transaction.update(attemptRef, {
                status: "completed",
                score,
                totalQuestions,
                finishedAt: FieldValue.serverTimestamp()
            });
        });

        const examDoc = await examRef.get();
        const showFinalScore = examDoc.data().showFinalScore;

        return response.status(200).json({
            success: true,
            message: "Exam finished successfully.",
            score: showFinalScore ? score : null,
            totalQuestions: showFinalScore ? totalQuestions : null
        });

    } catch (error) {
        console.error("Finish Exam Error:", error);

        return response.status(500).json({
            success: false,
            message: "Something went wrong while finishing the exam."
        });
    }
});


exports.autoFinishExpiredExams = onSchedule(
    "every 1 minutes",
    async () => {
        try {
            const now = new Date();

            const sessionsSnapshot = await db.collection("examSessions")
                .where("status", "==", "active")
                .get();

            for (const sessionDoc of sessionsSnapshot.docs) {
                const session = sessionDoc.data();

                if (!session.deadline || session.deadline.toDate() > now) {
                    continue;
                }

                const sessionRef = sessionDoc.ref;
                const examRef = db.collection("exams").doc(session.examId);

                const [answersSnapshot, questionsSnapshot, keysSnapshot] =
                    await Promise.all([
                        sessionRef.collection("answers").get(),
                        examRef.collection("questions").get(),
                        examRef.collection("answerKeys").get()
                    ]);

                const answers = {};
                answersSnapshot.docs.forEach((doc) => {
                    answers[doc.id] = doc.data().answer;
                });

                const answerKeys = {};
                keysSnapshot.docs.forEach((doc) => {
                    answerKeys[doc.id] = doc.data().correctAnswer;
                });

                let score = 0;

                questionsSnapshot.docs.forEach((doc) => {
                    const questionId = doc.id;

                    if (
                        Object.prototype.hasOwnProperty.call(answers, questionId) &&
                        Object.prototype.hasOwnProperty.call(answerKeys, questionId) &&
                        answers[questionId] === answerKeys[questionId]
                    ) {
                        score++;
                    }
                });

                const attemptRef = db.collection("examAttempts")
                    .doc(`${session.examId}_${session.candidateId}`);

                await db.runTransaction(async (transaction) => {
                    const currentSession = await transaction.get(sessionRef);

                    if (
                        !currentSession.exists ||
                        currentSession.data().status !== "active"
                    ) {
                        return;
                    }

                    transaction.update(sessionRef, {
                        status: "completed",
                        score: score,
                        totalQuestions: questionsSnapshot.size,
                        finishedAt: FieldValue.serverTimestamp(),
                        finishReason: "timeExpired"
                    });

                    transaction.update(attemptRef, {
                        status: "completed",
                        score: score,
                        totalQuestions: questionsSnapshot.size,
                        finishedAt: FieldValue.serverTimestamp(),
                        finishReason: "timeExpired"
                    });
                });

                console.log(`Session ${sessionDoc.id} auto-finished.`);
            }

        } catch (error) {
            console.error("Auto Finish Error:", error);
        }
    }
);
