#!/usr/bin/env node

const {initializeApp} = require("firebase-admin/app");
const {getAuth} = require("firebase-admin/auth");
const {FieldValue, getFirestore} = require("firebase-admin/firestore");

/** Run the local trusted role provisioning operation. */
async function main() {
  const [action, uid, role] = process.argv.slice(2);
  const validSet = action === "set" &&
    ["examiner", "admin"].includes(role);
  const validRevoke = action === "revoke" && role === undefined;
  if ((!validSet && !validRevoke) || !uid) {
    throw new Error(
        "Usage: node scripts/manage-role.js set <uid> examiner|admin\n" +
        "   or: node scripts/manage-role.js revoke <uid>",
    );
  }

  const projectId = process.env.GCLOUD_PROJECT ||
    process.env.FIREBASE_PROJECT_ID;
  if (!projectId) {
    throw new Error("Set GCLOUD_PROJECT or FIREBASE_PROJECT_ID explicitly.");
  }
  initializeApp({projectId});
  const auth = getAuth();
  const db = getFirestore();

  const user = await auth.getUser(uid);
  const currentClaims = user.customClaims || {};
  const currentRole = currentClaims.role;
  const newRole = validRevoke ? "candidate" : role;
  if (validRevoke && currentRole !== "examiner") {
    throw new Error(`User ${uid} does not currently have the examiner role.`);
  }

  const customClaims = {...currentClaims};
  if (validRevoke) {
    delete customClaims.role;
  } else {
    customClaims.role = newRole;
  }
  const profileRef = db.collection("candidates").doc(uid);
  const profile = {
    uid,
    name: user.displayName || "",
    email: user.email || "",
    role: newRole,
  };
  const existingProfile = await profileRef.get();
  if (!existingProfile.exists) {
    profile.createdAt = FieldValue.serverTimestamp();
  }
  await profileRef.set(profile, {merge: true});
  await auth.setCustomUserClaims(uid, customClaims);

  console.log(`Updated ${uid}: role is now ${newRole}.`);
  console.log("The user must sign in again or refresh their ID token.");
}

main().catch((error) => {
  console.error(`Role update failed: ${error.message}`);
  process.exitCode = 1;
});
