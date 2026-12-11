const {auth} = require("../config/firebase");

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
 * Require the verified Firebase custom claim for an Examiner.
 * @param {Function} handler Authenticated examiner request handler.
 * @return {Function} Cloud Functions HTTP handler.
 */
function withExaminer(handler) {
  return withRoles(["examiner", "admin"], handler);
}

/**
 * Require one of the verified Firebase custom claim roles.
 * @param {Array<string>} roles Allowed role names.
 * @param {Function} handler Authenticated request handler.
 * @return {Function} Cloud Functions HTTP handler.
 */
function withRoles(roles, handler) {
  return withAuth(async (request, response) => {
    if (!roles.includes(request.auth.role)) {
      return response.status(403).json({
        success: false,
        message: "You are not authorized to access this resource.",
      });
    }
    return handler(request, response);
  });
}

/**
 * Require an Admin custom claim.
 * @param {Function} handler Authenticated admin request handler.
 * @return {Function} Cloud Functions HTTP handler.
 */
function withAdmin(handler) {
  return withRoles(["admin"], handler);
}

module.exports = {withAuth, withExaminer, withAdmin, withRoles};
