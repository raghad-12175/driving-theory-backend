const {onRequest} = require("firebase-functions/v2/https");
const {auth, db, FieldValue} = require("../../config/firebase");
const {withAuth} = require("../../shared/auth");

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const registerCandidate = onRequest(async (request, response) => {
  if (request.method !== "POST") {
    return response.status(405).json({
      success: false,
      message: "Method not allowed. Use POST.",
    });
  }

  const {name, email, password} = request.body || {};
  if (typeof name !== "string" || !name.trim() || name.trim().length > 100 ||
      typeof email !== "string" || !emailPattern.test(email.trim()) ||
      typeof password !== "string" || password.length < 6) {
    return response.status(400).json({
      success: false,
      message: "A name (1-100 characters), valid email, and password " +
        "of at least 6 characters are required.",
    });
  }

  let user;
  try {
    user = await auth.createUser({
      displayName: name.trim(),
      email: email.trim().toLowerCase(),
      password,
    });
    const profile = {
      uid: user.uid,
      name: name.trim(),
      email: user.email,
      createdAt: FieldValue.serverTimestamp(),
      role: "candidate",
    };
    await db.collection("candidates").doc(user.uid).create(profile);

    return response.status(201).json({
      success: true,
      message: "Candidate registered successfully.",
      candidate: {uid: user.uid, name: profile.name, email: profile.email},
    });
  } catch (error) {
    if (user) {
      try {
        await auth.deleteUser(user.uid);
      } catch (cleanupError) {
        console.error("Candidate registration cleanup failed:", cleanupError);
      }
    }
    if (error.code === "auth/email-already-exists") {
      return response.status(409).json({
        success: false,
        message: "An account with this email already exists.",
      });
    }
    if (error.code === "auth/invalid-password" ||
        error.code === "auth/weak-password") {
      return response.status(400).json({
        success: false,
        message: "Password does not meet the minimum requirements.",
      });
    }
    console.error("Register Candidate Error:", error);
    return response.status(500).json({
      success: false,
      message: "Something went wrong while registering the candidate.",
    });
  }
});

const loginCandidate = onRequest(async (request, response) => {
  if (request.method !== "POST") {
    return response.status(405).json({
      success: false,
      message: "Method not allowed. Use POST.",
    });
  }
  const {email, password} = request.body || {};
  if (typeof email !== "string" || !emailPattern.test(email.trim()) ||
      typeof password !== "string" || !password) {
    return response.status(400).json({
      success: false,
      message: "A valid email and password are required.",
    });
  }

  const apiKey = process.env.FIREBASE_WEB_API_KEY;
  if (!apiKey) {
    console.error("FIREBASE_WEB_API_KEY is not configured.");
    return response.status(500).json({
      success: false,
      message: "Authentication is not configured.",
    });
  }

  const emulatorHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  const endpoint = emulatorHost ?
    `http://${emulatorHost}/identitytoolkit.googleapis.com/v1/` +
      "accounts:signInWithPassword" :
    "https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword";
  try {
    const signInUrl = `${endpoint}?key=${encodeURIComponent(apiKey)}`;
    const result = await fetch(signInUrl, {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({
        email: email.trim().toLowerCase(),
        password,
        returnSecureToken: true,
      }),
    });
    const data = await result.json();
    if (!result.ok) {
      const errorCode = data.error && data.error.message;
      if (["EMAIL_NOT_FOUND", "INVALID_PASSWORD", "INVALID_LOGIN_CREDENTIALS",
        "USER_DISABLED"].includes(errorCode)) {
        return response.status(401).json({
          success: false,
          message: "Invalid email or password.",
        });
      }
      console.error("Firebase sign-in failed:", errorCode || "unknown error");
      return response.status(500).json({
        success: false,
        message: "Unable to sign in right now.",
      });
    }
    return response.status(200).json({
      success: true,
      idToken: data.idToken,
      refreshToken: data.refreshToken,
      expiresIn: Number(data.expiresIn),
      expiresAt: new Date(Date.now() + Number(data.expiresIn) * 1000)
          .toISOString(),
    });
  } catch (error) {
    console.error("Login Candidate Error:", error);
    return response.status(500).json({
      success: false,
      message: "Unable to sign in right now.",
    });
  }
});

const getCurrentCandidate = onRequest(withAuth(async (request, response) => {
  if (request.method !== "GET") {
    return response.status(405).json({
      success: false,
      message: "Method not allowed. Use GET.",
    });
  }
  try {
    const profileRef = db.collection("candidates").doc(request.auth.uid);
    const profile = await profileRef.get();
    if (!profile.exists) {
      return response.status(404).json({
        success: false,
        message: "Candidate profile not found.",
      });
    }
    const {uid, name, email, role, createdAt} = profile.data();
    return response.status(200).json({
      success: true,
      candidate: {uid, name, email, role, createdAt},
    });
  } catch (error) {
    console.error("Get Current Candidate Error:", error);
    return response.status(500).json({
      success: false,
      message: "Something went wrong while getting the candidate profile.",
    });
  }
}));

module.exports = {registerCandidate, loginCandidate, getCurrentCandidate};
