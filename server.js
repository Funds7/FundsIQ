const express = require("express");
const cors = require("cors");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const fs = require("fs");
const admin = require("firebase-admin");

const app = express();


// ======================================================
// MIDDLEWARE
// ======================================================

app.use(cors());


// Paystack webhook MUST receive the raw body
// before express.json() processes requests.
app.use(
  "/api/payments/paystack/webhook",
  express.raw({
    type: "application/json"
  })
);

app.use(express.json());


// ======================================================
// FIREBASE ADMIN
// ======================================================

// Render staging can provide the service account as a secret environment
// variable. Production may continue using its existing mounted secret file.
const serviceAccountPath =
  process.env.FIREBASE_SERVICE_ACCOUNT_PATH ||
  "/etc/secrets/firebase-service-account.json";

let serviceAccount;

try {
  serviceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON
    ? JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON)
    : JSON.parse(fs.readFileSync(serviceAccountPath, "utf8"));
} catch (error) {
  console.error("Firebase service account is missing or invalid.");
  process.exit(1);
}

const expectedFirebaseProject =
  process.env.FIREBASE_PROJECT_ID || "";

if (
  expectedFirebaseProject &&
  serviceAccount.project_id !== expectedFirebaseProject
) {
  console.error(
    "Firebase project mismatch. Expected " +
    expectedFirebaseProject +
    " but received " +
    String(serviceAccount.project_id || "unknown")
  );
  process.exit(1);
}

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
  projectId: expectedFirebaseProject || serviceAccount.project_id
});

const db =
  admin.firestore();

const auth =
  admin.auth();


// ======================================================
// CONFIGURATION
// ======================================================

const SECRET =
  process.env.JWT_SECRET ||
  "development_secret";

const PAYSTACK_SECRET_KEY =
  process.env.PAYSTACK_SECRET_KEY;

const PREMIUM_PRICE_NAIRA =
  2000;

const PREMIUM_AMOUNT_KOBO =
  PREMIUM_PRICE_NAIRA * 100;

const MARKETER_COMMISSION_PERCENT =
  20;

const MARKETER_COMMISSION_NAIRA =
  Math.floor(
    PREMIUM_PRICE_NAIRA *
    MARKETER_COMMISSION_PERCENT /
    100
  );

const MINIMUM_WITHDRAWAL_NAIRA =
  2000;

const ADMIN_EMAILS = (process.env.ADMIN_EMAILS || "")
  .split(",")
  .map(email => email.trim().toLowerCase())
  .filter(Boolean);

const FRONTEND_URL =
  process.env.FRONTEND_URL ||
  "https://funds7.github.io/FundsIQ/";

const PUBLIC_API_URL =
  (process.env.PUBLIC_API_URL || process.env.RENDER_EXTERNAL_URL ||
    "https://fundsiq-api.onrender.com").replace(/\/$/, "");

const PAYSTACK_CALLBACK_URL =
  PUBLIC_API_URL + "/api/payments/paystack/callback";

const PAYSTACK_WEBHOOK_URL =
  PUBLIC_API_URL + "/api/payments/paystack/webhook";


// ======================================================
// TEMPORARY CBT DATA
// ======================================================

let users = [];

let questions = [
  {
    question: "What is 2 + 2?",
    options: [
      "1",
      "2",
      "3",
      "4"
    ],
    answer: 3
  },
  {
    question: "Capital of Nigeria?",
    options: [
      "Lagos",
      "Abuja",
      "Kano",
      "Ibadan"
    ],
    answer: 1
  }
];

let results = [];


// ======================================================
// HEALTH CHECK
// ======================================================

app.get(
  "/",
  (req, res) => {

    res.json({

      status:
        "online",

      service:
        "FundsIQ API",

      message:
        "FundsIQ backend is running",

      paystackConfigured:
        Boolean(
          PAYSTACK_SECRET_KEY
        ),

      webhook:
        PAYSTACK_WEBHOOK_URL,

      premiumPrice:
        PREMIUM_PRICE_NAIRA,

      marketerCommission:
        MARKETER_COMMISSION_NAIRA,

      commissionPercent:
        MARKETER_COMMISSION_PERCENT,

      minimumWithdrawal:
        MINIMUM_WITHDRAWAL_NAIRA

    });

  }
);


// ======================================================
// FIREBASE AUTH MIDDLEWARE
// ======================================================

async function verifyFirebaseToken(
  req,
  res,
  next
) {

  try {

    const authHeader =
      req.headers.authorization || "";

    if (
      !authHeader.startsWith(
        "Bearer "
      )
    ) {

      return res.status(401).json({
        msg:
          "Authorization token required"
      });

    }

    const idToken =
      authHeader.substring(7);

    const decodedToken =
      await auth.verifyIdToken(
        idToken
      );

    req.firebaseUser =
      decodedToken;

    next();

  } catch (error) {

    console.error(
      "Firebase authentication error:",
      error
    );

    return res.status(401).json({
      msg:
        "Invalid or expired authentication token"
    });

  }

}


 
// ======================================================
// SERVER-CONTROLLED COIN SPENDING
// ======================================================

const COIN_PURCHASES = {
  "GST CBT Practice": 10,
  "Exam Attempt": 10,
  "Quiz Attempt": 10,
  "Practice Attempt": 10,
  "Leaderboard Access": 50
};

app.post("/api/coins/spend", verifyFirebaseToken, async (req, res) => {
  const uid = req.firebaseUser.uid;
  const reason = String(req.body?.reason || "");
  const requestId = String(req.body?.requestId || "");

  if (!Object.prototype.hasOwnProperty.call(COIN_PURCHASES, reason)) {
    return res.status(400).json({ msg: "This coin purchase is not supported." });
  }
  if (!/^[a-f0-9-]{20,80}$/i.test(requestId)) {
    return res.status(400).json({ msg: "A valid request ID is required." });
  }

  const amount = COIN_PURCHASES[reason];
  const userRef = db.collection("users").doc(uid);
  const transactionRef = db.collection("coinTransactions").doc(uid + "_" + requestId);

  try {
    const result = await db.runTransaction(async transaction => {
      const [userSnap, previousSnap] = await Promise.all([
        transaction.get(userRef),
        transaction.get(transactionRef)
      ]);

      if (!userSnap.exists) return { status: "missing" };
      const userData = userSnap.data();

      if (previousSnap.exists) {
        const previous = previousSnap.data();
        if (previous.uid !== uid || previous.reason !== reason) return { status: "conflict" };
        return {
          status: "duplicate",
          premium: previous.premium === true,
          balance: Number(userData.coins || 0)
        };
      }

      if (userData.premium === true || userData.premium === "true") {
        transaction.create(transactionRef, {
          uid, type: "spend", reason, amount: 0, premium: true,
          createdAt: admin.firestore.FieldValue.serverTimestamp()
        });
        return { status: "premium", balance: Number(userData.coins || 0) };
      }

      const balance = Number(userData.coins ?? 0);
      if (!Number.isSafeInteger(balance) || balance < 0) return { status: "invalid_balance" };
      if (balance < amount) return { status: "insufficient", balance, required: amount };

      const newBalance = balance - amount;
      transaction.update(userRef, { coins: newBalance });
      transaction.create(transactionRef, {
        uid, type: "spend", reason, amount, premium: false,
        balanceAfter: newBalance,
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });
      return { status: "success", balance: newBalance };
    });

    if (result.status === "missing") return res.status(404).json({ msg: "Your FundsIQ profile could not be found." });
    if (result.status === "conflict") return res.status(409).json({ msg: "This request ID was already used for another action." });
    if (result.status === "invalid_balance") return res.status(409).json({ msg: "Your coin balance needs account support." });
    if (result.status === "insufficient") {
      return res.status(402).json({ msg: "You do not have enough coins.", balance: result.balance, required: result.required });
    }

    return res.json({
      success: true,
      premium: result.premium === true || result.status === "premium",
      balance: result.balance,
      duplicate: result.status === "duplicate"
    });
  } catch (error) {
    console.error("Coin spending error:", error);
    return res.status(500).json({ msg: "Unable to complete your coin payment." });
  }
});



// ======================================================
// SECURE FIREBASE ACCOUNT INITIALIZATION + SIGNUP REWARDS
// ======================================================

app.post("/api/account/initialize", verifyFirebaseToken, async (req, res) => {
  const uid = req.firebaseUser.uid;
  const email = String(req.firebaseUser.email || "").trim().toLowerCase();
  const name = String(req.body?.name || "").trim().slice(0, 80);
  const referralCode = String(req.body?.referralCode || "").trim().toUpperCase().slice(0, 40);

  if (!email || !name) {
    return res.status(400).json({ msg: "A valid account name and email are required." });
  }

  try {
    let referrerRef = null;
    let validReferralCode = "";

    if (referralCode) {
      // Existing personal referral codes are stored on users/{uid}.
      const userCodeQuery = await db.collection("users")
        .where("referralCode", "==", referralCode)
        .limit(1)
        .get();

      if (!userCodeQuery.empty && userCodeQuery.docs[0].id !== uid) {
        referrerRef = userCodeQuery.docs[0].ref;
        validReferralCode = referralCode;
      } else {
        // Marketer referral codes are also registered in referralCodes/{code}.
        const marketerCodeSnap = await db.collection("referralCodes").doc(referralCode).get();
        const marketerUid = marketerCodeSnap.exists ? String(marketerCodeSnap.data().uid || "") : "";
        if (marketerUid && marketerUid !== uid) {
          const marketerUserRef = db.collection("users").doc(marketerUid);
          const marketerUserSnap = await marketerUserRef.get();
          if (marketerUserSnap.exists) {
            referrerRef = marketerUserRef;
            validReferralCode = referralCode;
          }
        }
      }
    }

    const userRef = db.collection("users").doc(uid);
    const welcomeTxnRef = db.collection("coinTransactions").doc(uid + "_welcome_bonus");
    const referralTxnRef = referrerRef
      ? db.collection("coinTransactions").doc(referrerRef.id + "_referral_" + uid)
      : null;
    const referralActivityRef = referrerRef
      ? referrerRef.collection("referrals").doc("signup_" + uid)
      : null;

    const result = await db.runTransaction(async transaction => {
      const [userSnap, welcomeSnap, referrerSnap, referralTxnSnap, activitySnap] = await Promise.all([
        transaction.get(userRef),
        transaction.get(welcomeTxnRef),
        referrerRef ? transaction.get(referrerRef) : Promise.resolve(null),
        referralTxnRef ? transaction.get(referralTxnRef) : Promise.resolve(null),
        referralActivityRef ? transaction.get(referralActivityRef) : Promise.resolve(null)
      ]);

      if (userSnap.exists) return { status: "already_initialized", coins: Number(userSnap.data().coins || 0) };
      if (welcomeSnap.exists) return { status: "reward_conflict" };

      transaction.create(userRef, {
        uid,
        name,
        email,
        coins: 20,
        role: "student",
        completedTests: 0,
        totalScore: 0,
        studyStreak: 0,
        totalReferrals: 0,
        referredBy: validReferralCode,
        totalEarnings: 0,
        commissionBalance: 0,
        premiumReferrals: 0,
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });

      transaction.create(welcomeTxnRef, {
        uid,
        type: "welcome_bonus",
        reason: "Account creation",
        amount: 20,
        balanceAfter: 20,
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });

      let referralAwarded = false;
      if (referrerRef && referrerSnap?.exists && !referralTxnSnap?.exists && !activitySnap?.exists) {
        const referrerData = referrerSnap.data();
        const currentCoins = Number(referrerData.coins ?? 0);
        const currentReferrals = Number(referrerData.totalReferrals ?? 0);

        if (Number.isSafeInteger(currentCoins) && currentCoins >= 0 &&
            Number.isSafeInteger(currentReferrals) && currentReferrals >= 0) {
          const nextBalance = currentCoins + 10;
          transaction.update(referrerRef, {
            coins: nextBalance,
            totalReferrals: currentReferrals + 1
          });
          transaction.create(referralTxnRef, {
            uid: referrerRef.id,
            referredUserId: uid,
            type: "referral_bonus",
            reason: "Successful referral signup",
            amount: 10,
            balanceAfter: nextBalance,
            createdAt: admin.firestore.FieldValue.serverTimestamp()
          });
          transaction.create(referralActivityRef, {
            friendName: name,
            value: "+10 🪙",
            type: "coin_referral",
            referredUserId: uid,
            referralCode: validReferralCode,
            timestamp: admin.firestore.FieldValue.serverTimestamp()
          });
          referralAwarded = true;
        }
      }

      return { status: "created", coins: 20, referralAwarded };
    });

    if (result.status === "reward_conflict") {
      return res.status(409).json({ msg: "Account reward record needs support. Please contact FundsIQ support." });
    }

    return res.status(result.status === "created" ? 201 : 200).json({
      success: true,
      ...result
    });
  } catch (error) {
    console.error("Account initialization error:", error);
    return res.status(500).json({ msg: "Unable to finish account setup. Please try again." });
  }
});


// ======================================================
// SECURE LEADERBOARD DATA
// ======================================================

const LEADERBOARD_SCORE_FIELDS = new Set([
  "totalScore",
  "gst101Score",
  "gst102Score",
  "gst103Score",
  "gst111Score",
  "gst112Score",
  "gst113Score",
  "gst114Score"
]);

app.get("/api/leaderboard", verifyFirebaseToken, async (req, res) => {
  const uid = req.firebaseUser.uid;
  const field = String(req.query.field || "totalScore");

  if (!LEADERBOARD_SCORE_FIELDS.has(field)) {
    return res.status(400).json({ msg: "Invalid leaderboard category." });
  }

  try {
    const viewerSnap = await db.collection("users").doc(uid).get();

    if (!viewerSnap.exists) {
      return res.status(404).json({ msg: "Your FundsIQ profile was not found." });
    }

    const viewerData = viewerSnap.data() || {};
    const isPremium =
      viewerData.premium === true ||
      viewerData.premium === "true";

    let rankingQuery = db.collection("users").orderBy(field, "desc");
    if (!isPremium) rankingQuery = rankingQuery.limit(3);

    const rankingSnap = await rankingQuery.get();
    const ranking = rankingSnap.docs.map(doc => {
      const data = doc.data() || {};
      const item = {
        id: doc.id,
        name: String(data.name || "Anonymous").slice(0, 80)
      };

      // Scores are returned only to Premium viewers.
      if (isPremium) {
        const score = Number(data[field] || 0);
        item.score = Number.isFinite(score) ? score : 0;
      }

      return item;
    });

    return res.json({
      success: true,
      premium: isPremium,
      viewer: {
        id: uid,
        name: String(viewerData.name || "Anonymous").slice(0, 80),
        premium: isPremium
      },
      users: ranking
    });
  } catch (error) {
    console.error("Leaderboard API error:", error);
    return res.status(500).json({ msg: "Unable to load leaderboard." });
  }
});


// ======================================================
// REGISTER
// ======================================================

app.post(
  "/api/auth/register",
  async (req, res) => {

    try {

      const {
        name,
        email,
        password
      } = req.body;

      if (
        !name ||
        !email ||
        !password
      ) {

        return res.status(400).json({
          msg:
            "Name, email and password are required"
        });

      }

      const existing =
        users.find(
          user =>
            user.email.toLowerCase() ===
            email.toLowerCase()
        );

      if (existing) {

        return res.status(400).json({
          msg:
            "User already exists"
        });

      }

      const hashed =
        await bcrypt.hash(
          password,
          10
        );

      const user = {

        id:
          Date.now().toString(),

        name,

        email:
          email.toLowerCase(),

        password:
          hashed

      };

      users.push(user);

      res.json({
        msg:
          "User registered successfully"
      });

    } catch (error) {

      console.error(
        "Registration error:",
        error
      );

      res.status(500).json({
        msg:
          "Registration failed"
      });

    }

  }
);


// ======================================================
// LOGIN
// ======================================================

app.post(
  "/api/auth/login",
  async (req, res) => {

    try {

      const {
        email,
        password
      } = req.body;

      if (
        !email ||
        !password
      ) {

        return res.status(400).json({
          msg:
            "Email and password are required"
        });

      }

      const user =
        users.find(
          user =>
            user.email.toLowerCase() ===
            email.toLowerCase()
        );

      if (!user) {

        return res.status(400).json({
          msg:
            "User not found"
        });

      }

      const match =
        await bcrypt.compare(
          password,
          user.password
        );

      if (!match) {

        return res.status(400).json({
          msg:
            "Wrong password"
        });

      }

      const token =
        jwt.sign(
          {
            id:
              user.id
          },
          SECRET,
          {
            expiresIn:
              "2h"
          }
        );

      res.json({

        token,

        user: {

          id:
            user.id,

          name:
            user.name,

          email:
            user.email

        }

      });

    } catch (error) {

      console.error(
        "Login error:",
        error
      );

      res.status(500).json({
        msg:
          "Login failed"
      });

    }

  }
);


// ======================================================
// USER ACTIVITY HEARTBEAT
// ======================================================

// Limit each account to one Firestore activity write every five minutes.
const activityHeartbeatCache = new Map();

app.post(
  "/api/activity/heartbeat",
  verifyFirebaseToken,
  async (req, res) => {
    try {
      const uid = req.firebaseUser.uid;
      if (ADMIN_EMAILS.includes(String(req.firebaseUser.email || "").toLowerCase())) {
        return res.json({ status: true, recorded: false });
      }

      const sessionId = String(req.body?.sessionId || "");
      if (!/^[a-f0-9-]{20,80}$/i.test(sessionId)) {
        return res.status(400).json({ msg: "A valid visit session is required." });
      }

      const userRef = db.collection("users").doc(uid);
      const userSnap = await userRef.get();
      if (!userSnap.exists) {
        return res.status(404).json({ msg: "User account not found." });
      }

      // One private session record per signed-in browser tab session.
      const sessionRef = db.collection("userSessions").doc(uid + "_" + sessionId);
      const sessionSnap = await sessionRef.get();
      const now = admin.firestore.FieldValue.serverTimestamp();

      if (!sessionSnap.exists) {
        await sessionRef.set({
          uid,
          sessionId,
          startedAt: now,
          lastSeenAt: now
        });
      } else {
        await sessionRef.set({ lastSeenAt: now }, { merge: true });
      }

      // Keep the existing five-minute throttle for the user's latest activity.
      const nowMs = Date.now();
      const lastWrite = activityHeartbeatCache.get(uid) || 0;
      if (nowMs - lastWrite < 5 * 60 * 1000) {
        return res.json({ status: true, recorded: true, newSession: !sessionSnap.exists });
      }

      await userRef.set({
        lastActiveAt: now
      }, { merge: true });

      activityHeartbeatCache.set(uid, nowMs);
      return res.json({ status: true, recorded: true, newSession: !sessionSnap.exists });
    } catch (error) {
      console.error("Activity heartbeat error:", error);
      return res.status(500).json({ msg: "Unable to record activity." });
    }
  }
);


// ======================================================
// PRIVATE ADMIN ANALYTICS
// ======================================================

app.get(
  "/api/admin/analytics",
  verifyFirebaseToken,
  async (req, res) => {
    try {
      const adminEmail = String(req.firebaseUser.email || "").toLowerCase();

      if (!ADMIN_EMAILS.includes(adminEmail)) {
        return res.status(403).json({
          msg: "You are not authorized to access FundsIQ admin analytics."
        });
      }

      const [usersSnapshot, commissionsSnapshot] = await Promise.all([
        db.collection("users").get(),
        db.collection("premiumCommissions").get()
      ]);

      const usersList = usersSnapshot.docs.map(doc => ({
        uid: doc.id,
        ...doc.data()
      }));

      const commissions = commissionsSnapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data()
      }));

      const now = new Date();
      const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const startOfWeek = new Date(startOfToday);
      startOfWeek.setDate(startOfWeek.getDate() - ((startOfWeek.getDay() + 6) % 7));
      const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

      const asDate = value => {
        if (!value) return null;
        if (typeof value.toDate === "function") return value.toDate();
        const parsed = new Date(value);
        return Number.isNaN(parsed.getTime()) ? null : parsed;
      };

      const registeredToday = usersList.filter(user => {
        const date = asDate(user.createdAt);
        return date && date >= startOfToday;
      }).length;

      const registeredThisWeek = usersList.filter(user => {
        const date = asDate(user.createdAt);
        return date && date >= startOfWeek;
      }).length;

      const registeredThisMonth = usersList.filter(user => {
        const date = asDate(user.createdAt);
        return date && date >= startOfMonth;
      }).length;

      // Activity tracking begins when the heartbeat endpoint is deployed.
      const activeSince24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
      const activeSince7d = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      const activeSince30d = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      const activeUsers24h = usersList.filter(user => {
        const date = asDate(user.lastActiveAt);
        return date && date >= activeSince24h;
      }).length;
      const activeUsers7d = usersList.filter(user => {
        const date = asDate(user.lastActiveAt);
        return date && date >= activeSince7d;
      }).length;
      const activeUsers30d = usersList.filter(user => {
        const date = asDate(user.lastActiveAt);
        return date && date >= activeSince30d;
      }).length;

      const referralOwners = new Map();
      usersList.forEach(user => {
        if (user.referralCode) {
          referralOwners.set(String(user.referralCode).toUpperCase(), user);
        }
      });

      const referralBreakdown = {
        organic: 0,
        personalReferrals: 0,
        marketerReferrals: 0,
        otherReferred: 0
      };

      usersList.forEach(user => {
        const code = String(user.referredBy || "").toUpperCase();
        if (!code) {
          referralBreakdown.organic++;
          return;
        }

        const owner = referralOwners.get(code);
        if (owner && (owner.isMarketer === true || owner.role === "marketer")) {
          referralBreakdown.marketerReferrals++;
        } else if (owner) {
          referralBreakdown.personalReferrals++;
        } else {
          referralBreakdown.otherReferred++;
        }
      });

      const marketerProfiles = usersList.filter(user => user.isMarketer === true || user.role === "marketer");
      const marketerStats = marketerProfiles.map(marketer => {
        const code = String(marketer.referralCode || "").toUpperCase();
        const referredUsers = code
          ? usersList.filter(user => String(user.referredBy || "").toUpperCase() === code)
          : [];
        const marketerPurchases = commissions.filter(item =>
          item.marketerUid === marketer.uid &&
          item.transactionReference &&
          item.currency === "NGN"
        );
        const commissionEarned = marketerPurchases.reduce(
          (sum, item) => sum + Number(item.commissionAmount || 0),
          0
        );
        const premiumCustomers = new Set(marketerPurchases.map(item => item.customerUid).filter(Boolean));
        return {
          name: marketer.name || "FundsIQ marketer",
          email: marketer.email || "",
          referralCode: marketer.referralCode || "",
          totalReferrals: referredUsers.length,
          premiumSales: marketerPurchases.length,
          uniquePremiumCustomers: premiumCustomers.size,
          conversionRate: referredUsers.length
            ? Math.round((premiumCustomers.size / referredUsers.length) * 1000) / 10
            : 0,
          commissionEarned,
          status: marketer.isMarketer === true ? "Active" : "Inactive"
        };
      }).sort((a, b) =>
        b.premiumSales - a.premiumSales ||
        b.totalReferrals - a.totalReferrals
      );

      const marketerOverview = {
        total: marketerStats.length,
        active: marketerStats.filter(item => item.totalReferrals > 0).length,
        totalReferrals: marketerStats.reduce((sum, item) => sum + item.totalReferrals, 0),
        premiumSales: marketerStats.reduce((sum, item) => sum + item.premiumSales, 0),
        commissionEarned: marketerStats.reduce((sum, item) => sum + item.commissionEarned, 0),
        topPerformer: marketerStats.length && (marketerStats[0].totalReferrals > 0 || marketerStats[0].premiumSales > 0)
          ? {
              name: marketerStats[0].name,
              registrations: marketerStats[0].totalReferrals,
              premiumSales: marketerStats[0].premiumSales
            }
          : null
      };

      const successfulPurchases = commissions.filter(item =>
        item.transactionReference && item.currency === "NGN"
      );

      const purchaserUids = new Set(
        successfulPurchases.map(item => item.customerUid).filter(Boolean)
      );

      const premiumActiveUsers = usersList.filter(user => user.premium === true);
      const revenueNaira = successfulPurchases.reduce(
        (total, item) => total + Number(item.premiumAmount || 0),
        0
      );

      const recentPurchases = successfulPurchases
        .sort((a, b) => {
          const aDate = asDate(a.createdAt);
          const bDate = asDate(b.createdAt);
          return (bDate ? bDate.getTime() : 0) - (aDate ? aDate.getTime() : 0);
        })
        .slice(0, 25)
        .map(item => {
          const customer = usersList.find(user => user.uid === item.customerUid);
          const date = asDate(item.createdAt);
          return {
            customerName: customer ? (customer.name || "FundsIQ user") : "FundsIQ user",
            customerEmail: customer ? (customer.email || "") : "",
            amount: Number(item.premiumAmount || 0),
            currency: item.currency || "NGN",
            reference: item.transactionReference || item.id,
            date: date ? date.toISOString() : null,
            referralCode: item.referralCode || null,
            marketerUid: item.marketerUid || null
          };
        });

      const registrationsByDay = [];
      for (let offset = 29; offset >= 0; offset--) {
        const day = new Date(startOfToday);
        day.setDate(day.getDate() - offset);
        const nextDay = new Date(day);
        nextDay.setDate(nextDay.getDate() + 1);
        const count = usersList.filter(user => {
          const date = asDate(user.createdAt);
          return date && date >= day && date < nextDay;
        }).length;
        registrationsByDay.push({
          date: day.toISOString().slice(0, 10),
          registrations: count
        });
      }

      const sessionsSnapshot = await db.collection("userSessions").get();
      const sessions = sessionsSnapshot.docs.map(doc => doc.data());
      const sessionsByUser = new Map();
      sessions.forEach(session => {
        if (!session.uid) return;
        sessionsByUser.set(session.uid, (sessionsByUser.get(session.uid) || 0) + 1);
      });
      const returningUsers = usersList
        .filter(user => (sessionsByUser.get(user.uid) || 0) >= 2)
        .map(user => ({
          name: user.name || user.displayName || "FundsIQ user",
          email: user.email || "",
          visits: sessionsByUser.get(user.uid) || 0,
          firstVisit: (() => {
            const dates = sessions.filter(item => item.uid === user.uid)
              .map(item => asDate(item.startedAt)).filter(Boolean).sort((a, b) => a - b);
            return dates.length ? dates[0].toISOString() : null;
          })(),
          lastVisit: (() => {
            const dates = sessions.filter(item => item.uid === user.uid)
              .map(item => asDate(item.lastSeenAt)).filter(Boolean).sort((a, b) => b - a);
            return dates.length ? dates[0].toISOString() : null;
          })()
        }))
        .sort((a, b) => b.visits - a.visits);

      const usersWithSessions = usersList.filter(user => sessionsByUser.has(user.uid)).length;
      const newTrackedUsers = Math.max(0, usersWithSessions - returningUsers.length);

      const cbtParticipantsTracked = usersList.filter(
        user => Number(user.completedTests || 0) > 0
      ).length;

      return res.json({
        generatedAt: now.toISOString(),
        registrations: {
          total: usersList.length,
          today: registeredToday,
          thisWeek: registeredThisWeek,
          thisMonth: registeredThisMonth,
          byDay: registrationsByDay
        },
        premium: {
          activeAccounts: premiumActiveUsers.length,
          uniquePurchasersRecorded: purchaserUids.size,
          successfulPurchasesRecorded: successfulPurchases.length,
          revenueNaira,
          recentPurchases
        },
        referrals: referralBreakdown,
        marketers: {
          ...marketerOverview,
          list: marketerStats
        },
        cbt: {
          participantsTracked: cbtParticipantsTracked,
          attemptsTracked: usersList.reduce(
            (total, user) => total + Number(user.completedTests || 0),
            0
          ),
          note: "CBT figures reflect completedTests values currently stored on user profiles."
        },
        activity: {
          available: true,
          active24h: activeUsers24h,
          active7d: activeUsers7d,
          active30d: activeUsers30d,
          trackedUsers: usersWithSessions,
          newTrackedUsers,
          returningUsersCount: returningUsers.length,
          returningUsers,
          totalTrackedVisits: sessions.length,
          note: "Visits are separate signed-in browser-tab sessions recorded from this tracking release. Earlier visits are not available."
        }
      });
    } catch (error) {
      console.error("Admin analytics error:", error);
      return res.status(500).json({
        msg: "Unable to load admin analytics."
      });
    }
  }
);


// ======================================================
// PREMIUM STATUS
// ======================================================

app.get(
  "/api/premium/status",
  verifyFirebaseToken,
  async (req, res) => {

    try {

      const uid =
        req.firebaseUser.uid;

      const userRef =
        db
          .collection("users")
          .doc(uid);

      const userSnap =
        await userRef.get();

      if (!userSnap.exists) {

        return res.status(404).json({
          msg:
            "User account not found"
        });

      }

      const userData =
        userSnap.data();

      res.json({

        premium:
          userData.premium === true || userData.premium === "true"

      });

    } catch (error) {

      console.error(
        "Premium status error:",
        error
      );

      res.status(500).json({
        msg:
          "Unable to check Premium status"
      });

    }

  }
);


// ======================================================
// INITIALIZE PREMIUM PAYMENT
// ======================================================

app.post(
  "/api/payments/premium/initialize",
  verifyFirebaseToken,
  async (req, res) => {

    try {

      if (!PAYSTACK_SECRET_KEY) {

        console.error(
          "PAYSTACK_SECRET_KEY is missing"
        );

        return res.status(500).json({
          msg:
            "Paystack is not configured"
        });

      }

      const uid =
        req.firebaseUser.uid;

      const email =
        req.firebaseUser.email;

      if (!email) {

        return res.status(400).json({
          msg:
            "Firebase account email is required"
        });

      }

      const userRef =
        db
          .collection("users")
          .doc(uid);

      const userSnap =
        await userRef.get();

      if (!userSnap.exists) {

        return res.status(404).json({
          msg:
            "User account not found"
        });

      }

      const userData =
        userSnap.data();

      if (
        userData.premium === true || userData.premium === "true"
      ) {

        return res.status(400).json({
          msg:
            "User is already Premium"
        });

      }

      const reference =
        `FUNDSIQ-PREMIUM-${uid}-${Date.now()}`;

      console.log(
        "Initializing Paystack payment:",
        {
          uid,
          email,
          reference,
          amount:
            PREMIUM_AMOUNT_KOBO
        }
      );

      const response =
        await fetch(
          "https://api.paystack.co/transaction/initialize",
          {

            method:
              "POST",

            headers: {

              Authorization:
                `Bearer ${PAYSTACK_SECRET_KEY}`,

              "Content-Type":
                "application/json"

            },

            body:
              JSON.stringify({

                email,

                amount:
                  PREMIUM_AMOUNT_KOBO,

                currency:
                  "NGN",

                reference,

                callback_url:
                  PAYSTACK_CALLBACK_URL,

                metadata: {

                  product:
                    "FundsIQ Premium",

                  uid,

                  premiumPrice:
                    PREMIUM_PRICE_NAIRA

                }

              })

          }
        );

      const data =
        await response.json();

      console.log(
        "Paystack initialization response:",
        {
          ok:
            response.ok,

          status:
            data.status,

          message:
            data.message
        }
      );

      if (
        !response.ok ||
        !data.status ||
        !data.data
      ) {

        console.error(
          "Paystack initialization failed:",
          data
        );

        return res.status(500).json({
          msg:
            data.message ||
            "Unable to initialize Paystack payment"
        });

      }

      res.json({

        status:
          true,

        authorization_url:
          data.data.authorization_url,

        access_code:
          data.data.access_code,

        reference:
          data.data.reference

      });

    } catch (error) {

      console.error(
        "Premium payment initialization error:",
        error
      );

      res.status(500).json({
        msg:
          "Payment initialization failed"
      });

    }

  }
);


// ======================================================
// VERIFY PAYSTACK PAYMENT
// ======================================================

async function verifyPremiumPayment(
  reference
) {

  if (!PAYSTACK_SECRET_KEY) {

    throw new Error(
      "Paystack secret key is not configured"
    );

  }

  if (!reference) {

    throw new Error(
      "Transaction reference is missing"
    );

  }

  const response =
    await fetch(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
      {

        method:
          "GET",

        headers: {

          Authorization:
            `Bearer ${PAYSTACK_SECRET_KEY}`

        }

      }
    );

  const data =
    await response.json();

  if (
    !response.ok ||
    !data.status ||
    !data.data
  ) {

    throw new Error(
      data.message ||
      "Paystack verification failed"
    );

  }

  return data.data;

}


// ======================================================
// COMPLETE PREMIUM PURCHASE
// + MARKETER COMMISSION
// ======================================================

async function completePremiumPurchase(
  transaction
) {

  if (!transaction) {

    throw new Error(
      "Transaction data missing"
    );

  }

  console.log(
    "Starting Premium fulfillment:",
    transaction.reference
  );


  if (
    transaction.status !==
    "success"
  ) {

    throw new Error(
      `Payment was not successful. Status: ${transaction.status}`
    );

  }


  if (
    Number(transaction.amount) !==
    PREMIUM_AMOUNT_KOBO
  ) {

    throw new Error(
      `Incorrect payment amount: ${transaction.amount}`
    );

  }


  if (
    transaction.currency !==
    "NGN"
  ) {

    throw new Error(
      `Incorrect payment currency: ${transaction.currency}`
    );

  }


  let metadata =
    transaction.metadata;

  if (
    typeof metadata ===
    "string"
  ) {

    try {

      metadata =
        JSON.parse(metadata);

    } catch (error) {

      throw new Error(
        "Invalid payment metadata"
      );

    }

  }


  if (
    !metadata ||
    !metadata.uid
  ) {

    throw new Error(
      "Payment user information missing"
    );

  }


  if (
    metadata.product !==
    "FundsIQ Premium"
  ) {

    throw new Error(
      `Invalid payment product: ${metadata.product}`
    );

  }


  const uid =
    metadata.uid;

  const reference =
    transaction.reference;

  if (!reference) {

    throw new Error(
      "Payment reference missing"
    );

  }


  const userRef =
    db
      .collection("users")
      .doc(uid);

  const commissionRef =
    db
      .collection("premiumCommissions")
      .doc(reference);


  const customerSnap =
    await userRef.get();

  if (!customerSnap.exists) {

    throw new Error(
      `FundsIQ user not found: ${uid}`
    );

  }

  const customerData =
    customerSnap.data();

  const referredBy =
    customerData.referredBy || "";


  let marketerRef =
    null;

  if (referredBy) {

    const marketerQuery =
      await db
        .collection("users")
        .where(
          "referralCode",
          "==",
          referredBy
        )
        .limit(1)
        .get();

    if (
      !marketerQuery.empty
    ) {

      marketerRef =
        marketerQuery
          .docs[0]
          .ref;

    }

  }


  let alreadyProcessed =
    false;

  await db.runTransaction(
    async firestoreTransaction => {

      const commissionSnap =
        await firestoreTransaction.get(
          commissionRef
        );

      const userSnap =
        await firestoreTransaction.get(
          userRef
        );

      let marketerSnap =
        null;

      if (marketerRef) {

        marketerSnap =
          await firestoreTransaction.get(
            marketerRef
          );

      }


      if (!userSnap.exists) {

        throw new Error(
          `FundsIQ user not found: ${uid}`
        );

      }


      if (
        commissionSnap.exists
      ) {

        alreadyProcessed =
          true;

        return;

      }


      firestoreTransaction.update(
        userRef,
        {

          premium:
            true,

          premiumActivatedAt:
            admin.firestore
              .FieldValue
              .serverTimestamp(),

          premiumPaymentReference:
            reference,

          premiumPaymentAmount:
            Number(transaction.amount),

          premiumPaymentCurrency:
            transaction.currency

        }
      );


      if (
        marketerRef &&
        marketerSnap &&
        marketerSnap.exists
      ) {

        const marketerData =
          marketerSnap.data();

        const currentBalance =
          Number(
            marketerData.marketerBalance ||
            0
          );

        const currentEarnings =
          Number(
            marketerData.totalEarnings ||
            0
          );

        const currentPremiumReferrals =
          Number(
            marketerData.premiumReferrals ||
            0
          );

        firestoreTransaction.update(
          marketerRef,
          {

            marketerBalance:
              currentBalance +
              MARKETER_COMMISSION_NAIRA,

            totalEarnings:
              currentEarnings +
              MARKETER_COMMISSION_NAIRA,

            premiumReferrals:
              currentPremiumReferrals +
              1,

            lastCommissionAt:
              admin.firestore
                .FieldValue
                .serverTimestamp()

          }
        );

      }


      firestoreTransaction.set(
        commissionRef,
        {

          transactionReference:
            reference,

          customerUid:
            uid,

          marketerUid:
            marketerRef &&
            marketerSnap &&
            marketerSnap.exists
              ? marketerRef.id
              : null,

          referralCode:
            referredBy || null,

          premiumAmount:
            PREMIUM_PRICE_NAIRA,

          commissionPercent:
            MARKETER_COMMISSION_PERCENT,

          commissionAmount:
            marketerRef &&
            marketerSnap &&
            marketerSnap.exists
              ? MARKETER_COMMISSION_NAIRA
              : 0,

          currency:
            "NGN",

          status:
            marketerRef &&
            marketerSnap &&
            marketerSnap.exists
              ? "credited"
              : "no_referrer",

          createdAt:
            admin.firestore
              .FieldValue
              .serverTimestamp()

        }
      );

    }
  );


  if (alreadyProcessed) {

    return {

      uid,

      reference,

      commission:
        0,

      alreadyProcessed:
        true

    };

  }


  const commission =
    marketerRef
      ? MARKETER_COMMISSION_NAIRA
      : 0;


  console.log(
    "PREMIUM PURCHASE COMPLETED:",
    {

      uid,

      reference,

      premiumAmount:
        PREMIUM_PRICE_NAIRA,

      marketerCommission:
        commission,

      marketerUid:
        marketerRef
          ? marketerRef.id
          : null

    }
  );


  return {

    uid,

    reference,

    commission,

    alreadyProcessed:
      false

  };

}


// ======================================================
// PAYSTACK CALLBACK
// ======================================================

app.get(
  "/api/payments/paystack/callback",
  async (req, res) => {

    const reference =
      req.query.reference;

    console.log(
      "PAYSTACK CALLBACK RECEIVED:",
      reference
    );

    try {

      if (!reference) {

        return res.redirect(
          `${FRONTEND_URL}?payment=failed`
        );

      }

      const transaction =
        await verifyPremiumPayment(
          reference
        );

      await completePremiumPurchase(
        transaction
      );

      return res.redirect(
        `${FRONTEND_URL}?payment=success`
      );

    } catch (error) {

      console.error(
        "PAYSTACK CALLBACK ERROR:",
        error
      );

      return res.redirect(
        `${FRONTEND_URL}?payment=failed`
      );

    }

  }
);


// ======================================================
// PAYSTACK WEBHOOK
// ======================================================

app.post(
  "/api/payments/paystack/webhook",
  async (req, res) => {

    try {

      const signature =
        req.headers[
          "x-paystack-signature"
        ];

      if (!signature) {

        return res.sendStatus(401);

      }

      if (!PAYSTACK_SECRET_KEY) {

        return res.sendStatus(500);

      }


      const rawBody =
        Buffer.isBuffer(req.body)
          ? req.body
          : Buffer.from(
              JSON.stringify(req.body)
            );


      const hash =
        crypto
          .createHmac(
            "sha512",
            PAYSTACK_SECRET_KEY
          )
          .update(rawBody)
          .digest("hex");


      const expectedSignature = Buffer.from(hash, "hex");
      const receivedSignature = Buffer.from(String(signature), "hex");

      if (
        receivedSignature.length !== expectedSignature.length ||
        !crypto.timingSafeEqual(expectedSignature, receivedSignature)
      ) {

        return res.sendStatus(401);

      }


      let event;

      try {

        event =
          JSON.parse(
            rawBody.toString(
              "utf8"
            )
          );

      } catch (error) {

        return res.sendStatus(400);

      }


      console.log(
        "PAYSTACK WEBHOOK:",
        event.event
      );


      if (
        event.event ===
        "charge.success"
      ) {

        const transaction =
          event.data;

        if (!transaction) {
          return res.sendStatus(400);
        }


        let metadata =
          transaction.metadata;

        if (
          typeof metadata ===
          "string"
        ) {

          try {

            metadata =
              JSON.parse(metadata);

          } catch (error) {

            return res.sendStatus(400);

          }

        }


        if (
          !metadata ||
          metadata.product !==
          "FundsIQ Premium"
        ) {

          return res.sendStatus(200);

        }


        transaction.metadata =
          metadata;


        try {

          await completePremiumPurchase(
            transaction
          );

          console.log(
            "Premium webhook completed:",
            transaction.reference
          );

        } catch (error) {

          console.error(
            "Premium webhook fulfillment error:",
            error
          );

          // Non-2xx response allows Paystack to retry fulfillment.
          return res.sendStatus(500);

        }

        return res.sendStatus(200);

      }


      if (
        event.event ===
        "transfer.success"
      ) {

        await handleTransferWebhook(
          event.data,
          "Successful"
        );

        return res.sendStatus(200);

      }


      if (
        event.event ===
        "transfer.failed"
      ) {

        await handleTransferWebhook(
          event.data,
          "Failed"
        );

        return res.sendStatus(200);

      }


      if (
        event.event ===
        "transfer.reversed"
      ) {

        await handleTransferWebhook(
          event.data,
          "Reversed"
        );

        return res.sendStatus(200);

      }

      // Acknowledge valid event types that FundsIQ does not process.
      return res.sendStatus(200);

    } catch (error) {

      console.error(
        "PAYSTACK WEBHOOK ERROR:",
        error
      );

      if (!res.headersSent) {

        res.sendStatus(500);

      }

    }

  }
);


// ======================================================
// PAYSTACK GENERIC REQUEST
// ======================================================

async function paystackRequest(
  endpoint,
  options = {}
) {

  if (!PAYSTACK_SECRET_KEY) {

    throw new Error(
      "Paystack secret key is not configured"
    );

  }


  const response =
    await fetch(
      `https://api.paystack.co${endpoint}`,
      {

        method:
          options.method ||
          "GET",

        headers: {

          Authorization:
            `Bearer ${PAYSTACK_SECRET_KEY}`,

          "Content-Type":
            "application/json"

        },

        body:
          options.body
            ? JSON.stringify(
                options.body
              )
            : undefined

      }
    );


  const data =
    await response.json();


  if (
    !response.ok ||
    !data.status
  ) {

    throw new Error(
      data.message ||
      "Paystack request failed"
    );

  }


  return data;

}


// ======================================================
// GET NIGERIAN BANKS
// ======================================================

app.get(
  "/api/withdrawal/banks",
  verifyFirebaseToken,
  async (req, res) => {

    try {

      const data =
        await paystackRequest(
          "/bank?currency=NGN"
        );


      const banks =
        (data.data || [])
          .filter(
            bank =>
              bank.active !== false &&
              bank.is_deleted !== true
          )
          .map(
            bank => ({

              name:
                bank.name,

              code:
                bank.code

            })
          );


      return res.json({

        status:
          true,

        banks

      });

    } catch (error) {

      console.error(
        "Get banks error:",
        error
      );

      return res.status(500).json({

        status:
          false,

        msg:
          "Unable to load Nigerian banks."

      });

    }

  }
);


// ======================================================
// VERIFY BANK ACCOUNT
// ======================================================

app.post(
  "/api/withdrawal/verify-account",
  verifyFirebaseToken,
  async (req, res) => {

    try {

      const {
        accountNumber,
        bankCode
      } = req.body;


      const cleanAccountNumber =
        String(
          accountNumber || ""
        ).trim();


      const cleanBankCode =
        String(
          bankCode || ""
        ).trim();


      if (
        !/^\d{10}$/.test(
          cleanAccountNumber
        )
      ) {

        return res.status(400).json({

          status:
            false,

          msg:
            "Enter a valid 10-digit account number."

        });

      }


      if (!cleanBankCode) {

        return res.status(400).json({

          status:
            false,

          msg:
            "Please select a bank."

        });

      }


      const data =
        await paystackRequest(

          `/bank/resolve?account_number=${encodeURIComponent(
            cleanAccountNumber
          )}&bank_code=${encodeURIComponent(
            cleanBankCode
          )}`

        );


      if (
        !data.data ||
        !data.data.account_name
      ) {

        return res.status(400).json({

          status:
            false,

          msg:
            "Bank account could not be verified."

        });

      }


      return res.json({

        status:
          true,

        accountNumber:
          data.data.account_number,

        accountName:
          data.data.account_name,

        bankId:
          data.data.bank_id || null

      });

    } catch (error) {

      console.error(
        "Bank verification error:",
        error
      );

      return res.status(400).json({

        status:
          false,

        msg:
          error.message ||
          "Unable to verify bank account."

      });

    }

  }
);


// ======================================================
// MARKETER WITHDRAWAL
// ======================================================

app.post(
  "/api/withdrawal/request",
  verifyFirebaseToken,
  async (req, res) => {

    const uid =
      req.firebaseUser.uid;

    let withdrawalRef =
      null;

    let withdrawalAmount =
      0;

    let transferAttempted =
      false;

    let transferReference =
      null;

    try {

      const {
        accountNumber,
        bankCode,
        bankName
      } = req.body;


      const cleanAccountNumber =
        String(
          accountNumber || ""
        ).trim();


      const cleanBankCode =
        String(
          bankCode || ""
        ).trim();


      const cleanBankName =
        String(
          bankName || ""
        ).trim();


      if (
        !/^\d{10}$/.test(
          cleanAccountNumber
        )
      ) {

        return res.status(400).json({

          status:
            false,

          msg:
            "Invalid 10-digit account number."

        });

      }


      if (!cleanBankCode) {

        return res.status(400).json({

          status:
            false,

          msg:
            "Bank selection is required."

        });

      }


      if (!cleanBankName) {

        return res.status(400).json({

          status:
            false,

          msg:
            "Bank name is required."

        });

      }


      // ==================================================
      // VERIFY ACCOUNT AGAIN ON SERVER
      // ==================================================

      const verification =
        await paystackRequest(

          `/bank/resolve?account_number=${encodeURIComponent(
            cleanAccountNumber
          )}&bank_code=${encodeURIComponent(
            cleanBankCode
          )}`

        );


      if (
        !verification.data ||
        !verification.data.account_name
      ) {

        return res.status(400).json({

          status:
            false,

          msg:
            "Bank account could not be verified."

        });

      }


      const verifiedAccountName =
        verification.data.account_name;


      const userRef =
        db
          .collection("users")
          .doc(uid);


      // ==================================================
      // CREATE UNIQUE TRANSFER REFERENCE FIRST
      // ==================================================

      transferReference =
        `FUNDSIQ-WD-${uid}-${Date.now()}`;


      // ==================================================
      // RESERVE BALANCE
      // ==================================================

      await db.runTransaction(
        async transaction => {

          const userSnap =
            await transaction.get(
              userRef
            );


          if (!userSnap.exists) {

            throw new Error(
              "User account not found."
            );

          }


          const userData =
            userSnap.data();


          const balance =
            Number(
              userData.marketerBalance ||
              0
            );


          if (
            balance <
            MINIMUM_WITHDRAWAL_NAIRA
          ) {

            throw new Error(
              `Minimum withdrawal is ₦${MINIMUM_WITHDRAWAL_NAIRA.toLocaleString()}`
            );

          }


          if (
            userData.withdrawalStatus ===
            "Initiating" ||
            userData.withdrawalStatus ===
            "Processing"
          ) {

            throw new Error(
              "You already have a withdrawal being processed."
            );

          }


          withdrawalAmount =
            balance;


          withdrawalRef =
            db
              .collection("users")
              .doc(uid)
              .collection("withdrawals")
              .doc();


          transaction.set(
            withdrawalRef,
            {

              amount:
                withdrawalAmount,

              bankName:
                cleanBankName,

              bankCode:
                cleanBankCode,

              accountNumber:
                cleanAccountNumber,

              accountName:
                verifiedAccountName,

              status:
                "Initiating",

              requestedAt:
                admin.firestore
                  .FieldValue
                  .serverTimestamp(),

              paystackReference:
                transferReference,

              paystackTransferCode:
                null,

              paystackRecipientCode:
                null,

              paystackTransferId:
                null,

              uid

            }
          );


          transaction.update(
            userRef,
            {

              marketerBalance:
                0,

              pendingWithdrawal:
                withdrawalAmount,

              withdrawalStatus:
                "Initiating",

              bankName:
                cleanBankName,

              bankCode:
                cleanBankCode,

              accountNumber:
                cleanAccountNumber,

              accountName:
                verifiedAccountName,

              lastWithdrawal:
                admin.firestore
                  .FieldValue
                  .serverTimestamp(),

              lastWithdrawalReference:
                transferReference

            }
          );

        }
      );


      // ==================================================
      // CREATE PAYSTACK RECIPIENT
      // ==================================================

      let recipientResponse;

      try {

        recipientResponse =
          await paystackRequest(
            "/transferrecipient",
            {

              method:
                "POST",

              body: {

                type:
                  "nuban",

                name:
                  verifiedAccountName,

                account_number:
                  cleanAccountNumber,

                bank_code:
                  cleanBankCode,

                currency:
                  "NGN"

              }

            }
          );

      } catch (recipientError) {

        // Recipient creation happened BEFORE the
        // transfer itself. No transfer was attempted.
        // It is therefore safe to restore the balance.

        await restoreFailedWithdrawal(
          uid,
          withdrawalRef,
          withdrawalAmount,
          recipientError.message ||
          "Unable to create Paystack recipient."
        );

        return res.status(400).json({

          status:
            false,

          msg:
            recipientError.message ||
            "Unable to create withdrawal recipient."

        });

      }


      const recipientCode =
        recipientResponse.data &&
        recipientResponse.data.recipient_code;


      if (!recipientCode) {

        await restoreFailedWithdrawal(
          uid,
          withdrawalRef,
          withdrawalAmount,
          "Paystack did not return a recipient code."
        );

        return res.status(400).json({

          status:
            false,

          msg:
            "Paystack did not return a recipient code."

        });

      }


      // ==================================================
      // SAVE RECIPIENT BEFORE TRANSFER
      // ==================================================

      await withdrawalRef.update({

        paystackRecipientCode:
          recipientCode,

        updatedAt:
          admin.firestore
            .FieldValue
            .serverTimestamp()

      });


      // ==================================================
      // IMPORTANT:
      // FROM THIS POINT, DO NOT AUTOMATICALLY RESTORE
      // THE BALANCE IF THE REQUEST FAILS.
      //
      // Paystack may have accepted the transfer even if
      // our server did not receive the response.
      // ==================================================

      transferAttempted =
        true;


      const transferResponse =
        await paystackRequest(
          "/transfer",
          {

            method:
              "POST",

            body: {

              source:
                "balance",

              amount:
                withdrawalAmount * 100,

              recipient:
                recipientCode,

              reference:
                transferReference,

              reason:
                "FundsIQ Marketer Withdrawal",

              currency:
                "NGN"

            }

          }
        );


      const transfer =
        transferResponse.data;


      // ==================================================
      // SAVE PAYSTACK TRANSFER INFORMATION
      // ==================================================

      await db.runTransaction(
        async transaction => {

          const withdrawalSnap =
            await transaction.get(
              withdrawalRef
            );

          const userSnap =
            await transaction.get(
              userRef
            );


          if (
            !withdrawalSnap.exists ||
            !userSnap.exists
          ) {

            throw new Error(
              "Withdrawal record could not be updated."
            );

          }


          const isSuccessful =
            transfer.status ===
            "success";


          transaction.update(
            withdrawalRef,
            {

              status:
                isSuccessful
                  ? "Successful"
                  : "Processing",

              paystackReference:
                transferReference,

              paystackTransferCode:
                transfer.transfer_code ||
                null,

              paystackRecipientCode:
                recipientCode,

              paystackTransferId:
                transfer.id ||
                null,

              paystackStatus:
                transfer.status ||
                null,

              updatedAt:
                admin.firestore
                  .FieldValue
                  .serverTimestamp()

            }
          );


          transaction.update(
            userRef,
            {

              withdrawalStatus:
                isSuccessful
                  ? "Successful"
                  : "Processing",

              pendingWithdrawal:
                isSuccessful
                  ? 0
                  : withdrawalAmount

            }
          );

        }
      );


      console.log(
        "FUNDSIQ WITHDRAWAL CREATED:",
        {

          uid,

          amount:
            withdrawalAmount,

          reference:
            transferReference,

          status:
            transfer.status

        }
      );


      return res.json({

        status:
          true,

        message:
          transfer.status ===
          "success"
            ? "Withdrawal sent successfully."
            : "Withdrawal is being processed.",

        amount:
          withdrawalAmount,

        reference:
          transferReference,

        transferStatus:
          transfer.status,

        accountName:
          verifiedAccountName

      });

    } catch (error) {

      console.error(
        "FUNDSIQ WITHDRAWAL ERROR:",
        error
      );


      // ==================================================
      // CRITICAL SAFETY RULE
      //
      // If the transfer endpoint has been attempted,
      // NEVER automatically restore the money here.
      //
      // Paystack may have accepted the transfer even if
      // our HTTP request failed or timed out.
      // ==================================================

      if (
        withdrawalRef &&
        withdrawalAmount > 0 &&
        !transferAttempted
      ) {

        try {

          await restoreFailedWithdrawal(
            uid,
            withdrawalRef,
            withdrawalAmount,
            error.message ||
            "Withdrawal failed before transfer."
          );

        } catch (restoreError) {

          console.error(
            "Withdrawal balance restoration error:",
            restoreError
          );

        }

      }


      if (
        transferAttempted &&
        withdrawalRef &&
        transferReference
      ) {

        try {

          await withdrawalRef.update({

            status:
              "Processing",

            paystackReference:
              transferReference,

            reconciliationRequired:
              true,

            lastError:
              error.message ||
              "Transfer response could not be confirmed.",

            updatedAt:
              admin.firestore
                .FieldValue
                .serverTimestamp()

          });

        } catch (updateError) {

          console.error(
            "Unable to mark withdrawal for reconciliation:",
            updateError
          );

        }

        return res.status(202).json({

          status:
            true,

          pending:
            true,

          message:
            "Your withdrawal request was submitted and is being verified with Paystack.",

          amount:
            withdrawalAmount,

          reference:
            transferReference

        });

      }


      return res.status(400).json({

        status:
          false,

        msg:
          error.message ||
          "Withdrawal could not be processed."

      });

    }

  }
);


// ======================================================
// RESTORE FAILED WITHDRAWAL
// ======================================================

async function restoreFailedWithdrawal(
  uid,
  withdrawalRef,
  amount,
  reason
) {

  const userRef =
    db
      .collection("users")
      .doc(uid);


  await db.runTransaction(
    async transaction => {

      const userSnap =
        await transaction.get(
          userRef
        );

      const withdrawalSnap =
        await transaction.get(
          withdrawalRef
        );


      if (
        !userSnap.exists ||
        !withdrawalSnap.exists
      ) {

        return;

      }


      const withdrawalData =
        withdrawalSnap.data();


      if (
        withdrawalData.status !==
        "Initiating"
      ) {

        return;

      }


      const userData =
        userSnap.data();


      const currentBalance =
        Number(
          userData.marketerBalance ||
          0
        );


      transaction.update(
        userRef,
        {

          marketerBalance:
            currentBalance +
            amount,

          pendingWithdrawal:
            0,

          withdrawalStatus:
            "Failed"

        }
      );


      transaction.update(
        withdrawalRef,
        {

          status:
            "Failed",

          failureReason:
            reason,

          updatedAt:
            admin.firestore
              .FieldValue
              .serverTimestamp()

        }
      );

    }
  );

}


// ======================================================
// HANDLE TRANSFER WEBHOOK
// ======================================================

async function handleTransferWebhook(
  transfer,
  finalStatus
) {

  if (!transfer) {

    console.warn(
      "Transfer webhook contains no data."
    );

    return;

  }


  const reference =
    transfer.reference;


  if (!reference) {

    console.warn(
      "Transfer webhook has no reference."
    );

    return;

  }


  console.log(
    "Processing transfer webhook:",
    {
      reference,
      finalStatus
    }
  );


  const withdrawalQuery =
    await db
      .collectionGroup("withdrawals")
      .where(
        "paystackReference",
        "==",
        reference
      )
      .limit(1)
      .get();


  if (
    withdrawalQuery.empty
  ) {

    console.warn(
      "No FundsIQ withdrawal found for transfer:",
      reference
    );

    return;

  }


  const withdrawalDoc =
    withdrawalQuery.docs[0];

  const withdrawalRef =
    withdrawalDoc.ref;

  const withdrawalData =
    withdrawalDoc.data();


  const uid =
    withdrawalData.uid;


  if (!uid) {

    console.warn(
      "Withdrawal has no UID:",
      reference
    );

    return;

  }


  const userRef =
    db
      .collection("users")
      .doc(uid);


  await db.runTransaction(
    async transaction => {

      const freshWithdrawalSnap =
        await transaction.get(
          withdrawalRef
        );

      const userSnap =
        await transaction.get(
          userRef
        );


      if (
        !freshWithdrawalSnap.exists ||
        !userSnap.exists
      ) {

        return;

      }


      const freshWithdrawal =
        freshWithdrawalSnap.data();


      // ==================================================
      // SUCCESS
      // ==================================================

      if (
        finalStatus ===
        "Successful"
      ) {

        // Prevent duplicate success processing.
        if (
          freshWithdrawal.status ===
          "Successful"
        ) {

          return;

        }


        transaction.update(
          withdrawalRef,
          {

            status:
              "Successful",

            paystackStatus:
              transfer.status ||
              "success",

            reconciliationRequired:
              false,

            updatedAt:
              admin.firestore
                .FieldValue
                .serverTimestamp()

          }
        );


        transaction.update(
          userRef,
          {

            pendingWithdrawal:
              0,

            withdrawalStatus:
              "Successful",

            lastWithdrawalCompletedAt:
              admin.firestore
                .FieldValue
                .serverTimestamp()

          }
        );


        return;

      }


      // ==================================================
      // FAILED OR REVERSED
      // ==================================================

      if (
        finalStatus ===
        "Failed" ||
        finalStatus ===
        "Reversed"
      ) {

        // Prevent crediting the balance twice.
        if (
          freshWithdrawal.status ===
          "Failed" ||
          freshWithdrawal.status ===
          "Reversed"
        ) {

          return;

        }


        const userData =
          userSnap.data();


        const currentBalance =
          Number(
            userData.marketerBalance ||
            0
          );


        const withdrawalAmount =
          Number(
            freshWithdrawal.amount ||
            0
          );


        transaction.update(
          userRef,
          {

            marketerBalance:
              currentBalance +
              withdrawalAmount,

            pendingWithdrawal:
              0,

            withdrawalStatus:
              finalStatus,

            lastWithdrawalCompletedAt:
              admin.firestore
                .FieldValue
                .serverTimestamp()

          }
        );


        transaction.update(
          withdrawalRef,
          {

            status:
              finalStatus,

            paystackStatus:
              transfer.status ||
              finalStatus.toLowerCase(),

            reconciliationRequired:
              false,

            failureReason:
              transfer.reason ||
              null,

            updatedAt:
              admin.firestore
                .FieldValue
                .serverTimestamp()

          }
        );

      }

    }
  );


  console.log(
    "Transfer webhook processed:",
    {
      reference,
      status:
        finalStatus
    }
  );

}


// ======================================================
// VERIFY / RECONCILE PAYSTACK TRANSFER
// ======================================================

app.get(
  "/api/withdrawal/verify/:reference",
  verifyFirebaseToken,
  async (req, res) => {

    try {

      const uid =
        req.firebaseUser.uid;

      const reference =
        String(
          req.params.reference ||
          ""
        ).trim();


      if (!reference) {

        return res.status(400).json({

          status:
            false,

          msg:
            "Transfer reference is required."

        });

      }


      // ==================================================
      // FIND THIS USER'S WITHDRAWAL
      // ==================================================

      const withdrawalQuery =
        await db
          .collection("users")
          .doc(uid)
          .collection("withdrawals")
          .where(
            "paystackReference",
            "==",
            reference
          )
          .limit(1)
          .get();


      if (
        withdrawalQuery.empty
      ) {

        return res.status(404).json({

          status:
            false,

          msg:
            "Withdrawal record not found."

        });

      }


      const withdrawalDoc =
        withdrawalQuery.docs[0];

      const withdrawalRef =
        withdrawalDoc.ref;

      const withdrawalData =
        withdrawalDoc.data();


      const data =
        await paystackRequest(

          `/transfer/verify/${encodeURIComponent(
            reference
          )}`

        );


      const transfer =
        data.data;


      if (!transfer) {

        return res.status(400).json({

          status:
            false,

          msg:
            "Paystack returned no transfer information."

        });

      }


      // ==================================================
      // PAYSTACK SUCCESS
      // ==================================================

      if (
        transfer.status ===
        "success"
      ) {

        await handleTransferWebhook(
          transfer,
          "Successful"
        );

      }


      // ==================================================
      // PAYSTACK FAILED
      // ==================================================

      if (
        transfer.status ===
        "failed"
      ) {

        await handleTransferWebhook(
          transfer,
          "Failed"
        );

      }


      // ==================================================
      // PAYSTACK REVERSED
      // ==================================================

      if (
        transfer.status ===
        "reversed"
      ) {

        await handleTransferWebhook(
          transfer,
          "Reversed"
        );

      }


      return res.json({

        status:
          true,

        reference:
          transfer.reference,

        transferStatus:
          transfer.status,

        amount:
          transfer.amount,

        currency:
          transfer.currency,

        recipient:
          transfer.recipient ||
          null,

        withdrawalStatus:
          transfer.status ===
          "success"
            ? "Successful"
            : transfer.status ===
              "failed"
              ? "Failed"
              : transfer.status ===
                "reversed"
                ? "Reversed"
                : "Processing"

      });

    } catch (error) {

      console.error(
        "Transfer verification error:",
        error
      );

      return res.status(400).json({

        status:
          false,

        msg:
          error.message ||
          "Unable to verify transfer."

      });

    }

  }
);


// ======================================================
// GET QUESTIONS
// ======================================================

app.get(
  "/api/exam/questions",
  (req, res) => {

    res.json(
      questions
    );

  }
);


// ======================================================
// SUBMIT EXAM
// ======================================================

app.post(
  "/api/exam/submit",
  (req, res) => {

    try {

      const {
        userId,
        answers
      } = req.body;


      if (
        !userId ||
        !answers
      ) {

        return res.status(400).json({

          msg:
            "User ID and answers are required"

        });

      }


      let score = 0;


      questions.forEach(
        (question, index) => {

          if (
            answers[index] ===
            question.answer
          ) {

            score++;

          }

        }
      );


      const result = {

        userId,

        score,

        total:
          questions.length,

        date:
          new Date()

      };


      results.push(
        result
      );


      res.json({

        score,

        total:
          questions.length

      });

    } catch (error) {

      console.error(
        "Exam submission error:",
        error
      );

      res.status(500).json({

        msg:
          "Exam submission failed"

      });

    }

  }
);


// ======================================================
// GET RESULTS
// ======================================================

app.get(
  "/api/results",
  (req, res) => {

    res.json(
      results
    );

  }
);


// ======================================================
// SERVER START
// ======================================================

const PORT =
  process.env.PORT ||
  5000;

app.listen(
  PORT,
  () => {

    console.log(
      `FundsIQ API running on port ${PORT}`
    );

    console.log(
      "Paystack webhook:",
      PAYSTACK_WEBHOOK_URL
    );

    console.log(
      "Paystack configured:",
      Boolean(
        PAYSTACK_SECRET_KEY
      )
    );

    console.log(
      "Premium price:",
      `₦${PREMIUM_PRICE_NAIRA}`
    );

    console.log(
      "Marketer commission:",
      `₦${MARKETER_COMMISSION_NAIRA}`
    );

    console.log(
      "Commission rate:",
      `${MARKETER_COMMISSION_PERCENT}%`
    );

    console.log(
      "Minimum withdrawal:",
      `₦${MINIMUM_WITHDRAWAL_NAIRA}`
    );

  }
);
