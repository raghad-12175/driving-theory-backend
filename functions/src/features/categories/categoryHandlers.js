const {onRequest} = require("firebase-functions/v2/https");
const {db, FieldValue} = require("../../config/firebase");

const createCategory = onRequest(async (request, response) => {
  if (request.method !== "POST") {
    return response.status(405).json({
      success: false,
      message: "Method not allowed. Use POST.",
    });
  }

  try {
    const {name, imageUrl = ""} = request.body;

    if (!name || typeof name !== "string" || !name.trim()) {
      return response.status(400).json({
        success: false,
        message: "Category name is required.",
      });
    }

    const categoryRef = await db.collection("categories").add({
      name: name.trim(),
      imageUrl: imageUrl,
      createdAt: FieldValue.serverTimestamp(),
    });

    return response.status(201).json({
      success: true,
      message: "Category created successfully.",
      categoryId: categoryRef.id,
    });
  } catch (error) {
    console.error("Create Category Error:", error);
    return response.status(500).json({
      success: false,
      message: "Something went wrong while creating the category.",
    });
  }
});

const getCategories = onRequest(async (request, response) => {
  if (request.method !== "GET") {
    return response.status(405).json({
      success: false,
      message: "Method not allowed. Use GET.",
    });
  }

  try {
    const snapshot = await db.collection("categories").get();
    const categories = snapshot.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
    }));

    return response.status(200).json({
      success: true,
      count: categories.length,
      categories: categories,
    });
  } catch (error) {
    console.error("Get Categories Error:", error);
    return response.status(500).json({
      success: false,
      message: "Something went wrong while getting categories.",
    });
  }
});

const deleteCategory = onRequest(async (request, response) => {
  if (request.method !== "DELETE") {
    return response.status(405).json({
      success: false,
      message: "Method not allowed. Use DELETE.",
    });
  }

  try {
    const categoryId = request.query.categoryId;

    if (!categoryId) {
      return response.status(400).json({
        success: false,
        message: "Category ID is required.",
      });
    }

    const categoryRef = db.collection("categories").doc(categoryId);
    const categoryDoc = await categoryRef.get();

    if (!categoryDoc.exists) {
      return response.status(404).json({
        success: false,
        message: "Category not found.",
      });
    }

    const examsSnapshot = await db.collection("exams")
        .where("categoryId", "==", categoryId)
        .limit(1)
        .get();

    if (!examsSnapshot.empty) {
      return response.status(400).json({
        success: false,
        message: "Cannot delete category because it has exams.",
      });
    }

    await categoryRef.delete();

    return response.status(200).json({
      success: true,
      message: "Category deleted successfully.",
    });
  } catch (error) {
    console.error("Delete Category Error:", error);
    return response.status(500).json({
      success: false,
      message: "Something went wrong while deleting the category.",
    });
  }
});
const updateCategory = onRequest(async (request, response) => {
  if (request.method !== "PUT") {
    return response.status(405).json({
      success: false,
      message: "Method not allowed. Use PUT.",
    });
  }

  try {
    const categoryId = request.query.categoryId;
    const {name, imageUrl} = request.body;

    if (!categoryId || typeof name !== "string" || !name.trim()) {
      return response.status(400).json({
        success: false,
        message: "Category ID and name are required.",
      });
    }

    const categoryRef = db.collection("categories").doc(categoryId);

    if (!(await categoryRef.get()).exists) {
      return response.status(404).json({
        success: false,
        message: "Category not found.",
      });
    }

    const changes = {name: name.trim()};
    if (typeof imageUrl === "string") changes.imageUrl = imageUrl;
    await categoryRef.update(changes);

    return response.status(200).json({
      success: true,
      message: "Category updated successfully.",
    });
  } catch (error) {
    console.error("Update Category Error:", error);
    return response.status(500).json({
      success: false,
      message: "Something went wrong while updating the category.",
    });
  }
});

module.exports = {createCategory, getCategories, deleteCategory, updateCategory};
