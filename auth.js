import { auth } from "./firebase.js";
import { showModal } from "./modals.js";

import {
    createUserWithEmailAndPassword
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js";

const API_URL = "https://fundsiq-api.onrender.com";
const PENDING_SETUP_KEY = "fundsiq_pending_account_setup";

document.addEventListener("DOMContentLoaded", () => {
    const params = new URLSearchParams(window.location.search);
    const referralInput = document.getElementById("referralCode");
    const referralCode = params.get("ref");

    if (referralCode && referralInput && !referralInput.value) {
        referralInput.value = referralCode.trim().toUpperCase();
    }
});

async function initializeAccount(user, details) {
    const token = await user.getIdToken(true);
    const response = await fetch(`${API_URL}/api/account/initialize`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${token}`
        },
        body: JSON.stringify(details)
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.success) {
        throw new Error(data.msg || "Your account exists, but setup is not complete. Please retry.");
    }
    return data;
}

const signupBtn = document.getElementById("signupBtn");

if (signupBtn) {
    signupBtn.addEventListener("click", async () => {
        const nameInput = document.getElementById("name");
        const emailInput = document.getElementById("email");
        const referralInput = document.getElementById("referralCode");

        const name = nameInput.value.trim();
        const email = emailInput.value.trim().toLowerCase();
        const password = document.getElementById("password").value;
        const referralCode = referralInput.value.trim().toUpperCase();

        // If Firebase account creation succeeded previously, retry profile setup
        // with the saved details instead of attempting to create the account again.
        let pending = null;
        try {
            pending = JSON.parse(localStorage.getItem(PENDING_SETUP_KEY) || "null");
        } catch {
            localStorage.removeItem(PENDING_SETUP_KEY);
        }

        const existingUser = auth.currentUser;
        if (!existingUser && (!name || !email || !password)) {
            await showModal({
                type: "warning",
                title: "Missing Information",
                message: "Please fill in all required fields."
            });
            return;
        }

        if (!existingUser && password.length < 6) {
            await showModal({
                type: "warning",
                title: "Password Too Short",
                message: "Your password must be at least 6 characters."
            });
            return;
        }

        signupBtn.disabled = true;
        signupBtn.textContent = existingUser ? "Finishing Setup..." : "Creating Account...";

        try {
            let user = existingUser;
            let setupDetails;

            if (user) {
                if (!pending || pending.email !== (user.email || "").toLowerCase()) {
                    throw new Error("This account is signed in, but its signup details are unavailable. Please contact FundsIQ support so the account can be checked safely.");
                }
                setupDetails = { name: pending.name, referralCode: pending.referralCode || "" };
            } else {
                setupDetails = { name, referralCode };
                localStorage.setItem(PENDING_SETUP_KEY, JSON.stringify({
                    email, name, referralCode
                }));

                const credential = await createUserWithEmailAndPassword(auth, email, password);
                user = credential.user;
            }

            const data = await initializeAccount(user, setupDetails);
            localStorage.removeItem(PENDING_SETUP_KEY);

            const isNew = data.status === "created";
            await showModal({
                type: "success",
                title: isNew ? "Account Created!" : "Account Ready",
                message: "Welcome to FundsIQ! Your account is ready.",
                details: isNew
                    ? (data.referralAwarded
                        ? "You received 20 welcome coins 🪙\nYour referrer also received 10 coins."
                        : "You received 20 welcome coins 🪙")
                    : "Your existing FundsIQ profile was found. No new welcome coins were added.",
                buttonText: "Continue"
            });

            window.location.href = "index.html";
        } catch (error) {
            console.error("Signup/setup error:", error);

            let title = "Signup Failed";
            let message = error.message || "Something went wrong. Please try again.";

            if (error.code === "auth/email-already-in-use") {
                // This was not a successful account creation in this attempt.
                localStorage.removeItem(PENDING_SETUP_KEY);
                title = "Email Already Registered";
                message = "An account already exists with this email address. Please log in.";
            } else if (error.code === "auth/weak-password") {
                localStorage.removeItem(PENDING_SETUP_KEY);
                title = "Weak Password";
                message = "Please use a password with at least 6 characters.";
            } else if (error.code === "auth/invalid-email") {
                localStorage.removeItem(PENDING_SETUP_KEY);
                title = "Invalid Email";
                message = "Please enter a valid email address.";
            } else if (auth.currentUser && localStorage.getItem(PENDING_SETUP_KEY)) {
                title = "Account Created — Setup Needs a Retry";
                message = "Your sign-in account was created, but the FundsIQ profile could not be finished. Your details are saved on this device. Tap Create Account again to safely retry setup; do not register a second time.";
            }

            await showModal({
                type: "error",
                title,
                message,
                buttonText: "Try Again"
            });
        } finally {
            signupBtn.disabled = false;
            signupBtn.textContent = "Create Account";
        }
    });
}
