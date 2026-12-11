/**
 * Confirm the target UID belongs to a trusted Examiner or Admin account.
 * @param {string} examinerId Firebase Authentication UID.
 * @param {Object} authClient Firebase Admin Auth client.
 * @return {Promise<Object>} The validated Firebase user record.
 */
async function getAssignableExaminer(examinerId, authClient) {
  if (typeof examinerId !== "string" || !examinerId.trim()) {
    const error = new Error("Examiner ID is required.");
    error.status = 400;
    throw error;
  }

  let user;
  try {
    user = await authClient.getUser(examinerId);
  } catch (cause) {
    if (cause.code === "auth/user-not-found") {
      const error = new Error("Examiner account not found.");
      error.status = 404;
      throw error;
    }
    throw cause;
  }

  const role = user.customClaims && user.customClaims.role;
  if (role !== "examiner" && role !== "admin") {
    const error = new Error("Assigned user must have Examiner or Admin role.");
    error.status = 400;
    throw error;
  }
  return user;
}

module.exports = {getAssignableExaminer};
