const {auth, db} = require("../config/firebase");

/**
 * Verify a Firebase ID token and run a protected HTTP handler.
 * @param {Function} handler Authenticated request handler.
 * @return {Function} Cloud Functions HTTP handler.
 */
function withAuth(handler) {
  return async (request, response) => {
    const authorization = request.get("authorization") || "";
    const match = authorization.match(/^Bearer\s+(.+)$/i);

    if (!match) {
      return response.status(401).json({
        success: false,
        message: "A valid Bearer ID token is required.",
      });
    }

    try {
      request.auth = await auth.verifyIdToken(match[1]);
      request.idToken = match[1];
      return await handler(request, response);
    } catch (error) {
      if (error.code === "auth/id-token-expired" ||
          error.code === "auth/argument-error" ||
          error.code === "auth/invalid-id-token" ||
          error.code === "auth/invalid-argument") {
        return response.status(401).json({
          success: false,
          message: "The ID token is invalid or expired.",
        });
      }

      console.error("Authenticated request error:", error);
      return response.status(500).json({
        success: false,
        message: "Something went wrong while processing the request.",
      });
    }
  };
}

/**
 * Require a verified token backed by a Candidate profile.
 * @param {Function} handler Authenticated candidate request handler.
 * @return {Function} Cloud Functions HTTP handler.
 */
function withCandidate(handler) {
  return withAuth(async (request, response) => {
    const profile = await db.collection("candidates")
        .doc(request.auth.uid).get();
    if (!profile.exists) {
      return response.status(404).json({
        success: false,
        message: "Candidate profile not found.",
      });
    }
    if (profile.data().role !== "candidate") {
      return response.status(403).json({
        success: false,
        message: "This account is not authorized as a candidate.",
      });
    }

    request.candidate = profile.data();
    return await handler(request, response);
  });
}

module.exports = {
  withAuth,
  withCandidate,
};