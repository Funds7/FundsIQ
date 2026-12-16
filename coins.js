import { auth, db } from "./firebase.js";
import { showModal } from "./modals.js";

import {
    onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js";

import {
    doc,
    getDoc,
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";


// ==========================================
// GET USER COINS
// ==========================================

async function getCoins() {

    const user = auth.currentUser;

    if (!user) return 0;

    try {

        const userRef = doc(db, "users", user.uid);
        const snap = await getDoc(userRef);

        if (!snap.exists()) return 0;

        const coins = Number(snap.data().coins ?? 0);

        return Number.isFinite(coins) ? coins : 0;

    } catch (error) {

        console.error("Get coins error:", error);

        return 0;
    }
}


// ==========================================
// CHECK PREMIUM STATUS
// ==========================================

async function isPremiumUser() {

    const user = auth.currentUser;

    if (!user) return false;

    try {

        const userRef = doc(db, "users", user.uid);
        const snap = await getDoc(userRef);

        if (!snap.exists()) return false;

        const userData = snap.data();

        return (
            userData.premium === true ||
            userData.premium === "true"
        );

    } catch (error) {

        console.error("Premium verification error:", error);

        return false;
    }
}


// ==========================================
// UPDATE COIN DISPLAY
// ==========================================

async function updateCoinDisplay() {

    const coin = document.getElementById("coinBalance");

    if (!coin) return;

    try {

        const balance = await getCoins();

        coin.innerText = balance;

    } catch (error) {

        console.error("Coin display error:", error);
    }
}


// ==========================================
// SPEND COINS
// ==========================================

async function spendCoins(amount, reason = "Purchase") {
    const user = auth.currentUser;
    if (!user) {
        await showModal({ type: "warning", title: "Login Required", message: "Please log in to use your coins." });
        return false;
    }

    amount = Number(amount);
    const allowed = {
        "GST CBT Practice": 10,
        "Exam Attempt": 10,
        "Quiz Attempt": 10,
        "Practice Attempt": 10,
        "Leaderboard Access": 50
    };
    if (!Object.prototype.hasOwnProperty.call(allowed, reason) || allowed[reason] !== amount) {
        await showModal({ type: "error", title: "Unsupported Coin Action", message: "This coin action is not available." });
        return false;
    }

    try {
        const token = await user.getIdToken();
        const response = await fetch("https://fundsiq-staging-api.onrender.com/api/coins/spend", {
            method: "POST",
            headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
            body: JSON.stringify({ reason, requestId: crypto.randomUUID() })
        });
        const data = await response.json();

        if (!response.ok) {
            if (response.status === 402) {
                await showModal({
                    type: "warning",
                    title: "You're Short on Coins",
                    message: "You need more coins to start this activity.",
                    details: `Required: ${data.required} coins\nYour balance: ${data.balance} coins`
                });
            } else {
                await showModal({
                    type: "error",
                    title: "Coin Payment Unavailable",
                    message: data.msg || "We couldn't complete this coin payment.",
                    details: "Please try again when your connection is stable."
                });
            }
            return false;
        }

        updateCoinDisplay().catch(error => console.error("Coin display refresh error:", error));
        return true;
    } catch (error) {
        console.error("Coin spending error:", error);
        await showModal({
            type: "error",
            title: "Connection Issue",
            message: "We couldn't confirm your coin payment.",
            details: "Please check your connection and try again."
        });
        return false;
    }
}


// ADD COINS
// ==========================================

async function rewardCoins() {
    await showModal({
        type: "info",
        title: "Rewards Are Being Protected",
        message: "Coin rewards are temporarily unavailable while reward activity is verified."
    });
    return false;
}


// CBT PRACTICE
// ==========================================

async function startPractice() {

    const paid = await spendCoins(10, "GST CBT Practice");

    if (paid) {

        window.location.href = "exam.html";
    }
}


// ==========================================
// LEADERBOARD UNLOCK
// ==========================================

async function unlockWithCoins() {

    const paid = await spendCoins(50, "Leaderboard Access");

    if (paid) {

        localStorage.setItem("leaderboardAccess", "true");

        await showModal({
            type: "success",
            title: "Leaderboard Activated!",
            message: "You have successfully unlocked leaderboard access."
        });

        location.reload();
    }
}


// ==========================================
// PREMIUM UNLOCK
// ==========================================

async function premiumUnlock() {

    const premium = await isPremiumUser();

    if (premium) {

        await showModal({
            type: "success",
            title: "Premium Active",
            message: "Your Premium account is already active."
        });

        return;
    }

    await showModal({
        type: "info",
        title: "Premium Leaderboard",
        message: "Premium leaderboard access is coming soon."
    });
}


// ==========================================
// LOGIN CHECK
// ==========================================

onAuthStateChanged(auth, (user) => {

    if (user) {

        updateCoinDisplay();
    }
});


// ==========================================
// GLOBAL EXPORTS
// ==========================================

window.getCoins = getCoins;

window.startPractice = startPractice;

window.rewardCoins = rewardCoins;

window.spendCoins = spendCoins;

window.updateCoinDisplay = updateCoinDisplay;
