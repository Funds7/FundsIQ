import { auth } from "./firebase.js";
import { showModal } from "./modals.js";
import {
    createUserWithEmailAndPassword,
    onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js";

const API_URL = "https://fundsiq-api.onrender.com";
const PENDING_KEY = "fundsiq_pending_account_setup";

document.addEventListener("DOMContentLoaded", () => {
    const params = new URLSearchParams(window.location.search);
    const referralInput = document.getElementById("referralCode");
    const referralCode = params.get("ref");
    if (referralCode && referralInput) referralInput.value = referralCode.trim().toUpperCase();
});

const signupBtn = document.getElementById("signupBtn");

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
        throw new Error(data.msg || "Account setup could not be completed. Please retry.");
    }
    localStorage.removeItem(PENDING_KEY);
    return data;
}

async function finishPendingSetup() {
    const user = auth.currentUser;
    const raw = localStorage.getItem(PENDING_KEY);
    if (!user || !raw) throw new Error("No saved account setup is available on this device.");
    let details;
    try {
        details = JSON.parse(raw);
    } catch {
        throw new Error("Saved setup details are damaged. Please contact FundsIQ support.");
    }
    return initializeAccount(user, details);
}

if (signupBtn) {
    onAuthStateChanged(auth, user => {
        const pending = user && localStorage.getItem(PENDING_KEY);
        if (pending) {
            signupBtn.textContent = "Retry Account Setup";
            signupBtn.disabled = false;
        }
    });

    signupBtn.addEventListener("click", async () => {
        const nameInput = document.getElementById("name");
        const emailInput = document.getElementById("email");
        const passwordInput = document.getElementById("password");
        const referralInput = document.getElementById("referralCode");

        signupBtn.disabled = true;
        const existingUser = auth.currentUser;
        const savedPending = existingUser && localStorage.getItem(PENDING_KEY);

        try {
            let user;
            let details;

            if (savedPending) {
                details = JSON.parse(savedPending);
                signupBtn.textContent = "Finishing Account Setup...";
                user = existingUser;
            } else {
                const name = nameInput.value.trim();
                const email = emailInput.value.trim().toLowerCase();
                const password = passwordInput.value;
                const referralCode = referralInput.value.trim().toUpperCase();

                if (!name || !email || !password) {
                    await showModal({ type: "warning", title: "Missing Information", message: "Please fill in all required fields." });
                    return;
                }
                if (password.length < 6) {
                    await showModal({ type: "warning", title: "Password Too Short", message: "Your password must be at least 6 characters." });
                    return;
                }

                signupBtn.textContent = "Creating Account...";
                const credential = await createUserWithEmailAndPassword(auth, email, password);
                user = credential.user;
                details = { name, referralCode };
                // Keep only non-secret setup data so a failed API call can be safely retried.
                localStorage.setItem(PENDING_KEY, JSON.stringify(details));
            }

            const data = await initializeAccount(user, details);
            await showModal({
                type: "success",
                title: "Account Created!",
                message: "Welcome to FundsIQ! Your account is ready.",
                details: data.referralAwarded
                    ? "You received 20 welcome coins 🪙\nYour referrer also received 10 coins."
                    : "Your welcome coins have been added to your account.",
                buttonText: "Continue"
            });
            window.location.href = "index.html";
        } catch (error) {
            console.error("Signup/setup error:", error);
            let message = error.message || "Something went wrong. Please try again.";
            if (error.code === "auth/email-already-in-use") message = "An account already exists with this email address. Please log in.";
            else if (error.code === "auth/weak-password") message = "Please use a password with at least 6 characters.";
            else if (error.code === "auth/invalid-email") message = "Please enter a valid email address.";
            else if (auth.currentUser && localStorage.getItem(PENDING_KEY)) {
                message += "\n\nYour account sign-in is still active on this device. Return to this page and tap Retry Account Setup when your connection is stable.";
            }
            await showModal({ type: "error", title: "Account Setup Needs Another Try", message });
        } finally {
            signupBtn.disabled = false;
            signupBtn.textContent = localStorage.getItem(PENDING_KEY) && auth.currentUser
                ? "Retry Account Setup"
                : "Create Account";
        }
    });
}
