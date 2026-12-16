import { auth } from "./firebase.js";
import { showModal } from "./modals.js";

import {
    createUserWithEmailAndPassword
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js";

const API_URL = "https://fundsiq-api.onrender.com";

document.addEventListener("DOMContentLoaded", () => {
    const params = new URLSearchParams(window.location.search);
    const referralInput = document.getElementById("referralCode");
    const referralCode = params.get("ref");

    if (referralCode && referralInput) {
        referralInput.value = referralCode.trim().toUpperCase();
    }
});

const signupBtn = document.getElementById("signupBtn");

if (signupBtn) {
    signupBtn.addEventListener("click", async () => {
        const name = document.getElementById("name").value.trim();
        const email = document.getElementById("email").value.trim().toLowerCase();
        const password = document.getElementById("password").value;
        const referralCode = document.getElementById("referralCode").value.trim().toUpperCase();

        if (!name || !email || !password) {
            await showModal({
                type: "warning",
                title: "Missing Information",
                message: "Please fill in all required fields."
            });
            return;
        }

        if (password.length < 6) {
            await showModal({
                type: "warning",
                title: "Password Too Short",
                message: "Your password must be at least 6 characters."
            });
            return;
        }

        signupBtn.disabled = true;
        signupBtn.textContent = "Creating Account...";

        try {
            const credential = await createUserWithEmailAndPassword(auth, email, password);
            const user = credential.user;
            const token = await user.getIdToken(true);

            const response = await fetch(`${API_URL}/api/account/initialize`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${token}`
                },
                body: JSON.stringify({ name, referralCode })
            });

            const data = await response.json();

            if (!response.ok || !data.success) {
                throw new Error(data.msg || "Your account was created, but setup could not be completed. Please contact support before trying to sign up again.");
            }

            await showModal({
                type: "success",
                title: "Account Created!",
                message: "Welcome to FundsIQ! Your account is ready.",
                details: data.referralAwarded
                    ? "You received 20 welcome coins 🪙\nYour referrer also received 10 coins."
                    : "You received 20 welcome coins 🪙",
                buttonText: "Continue"
            });

            window.location.href = "index.html";
        } catch (error) {
            console.error("Signup error:", error);

            let title = "Signup Failed";
            let message = error.message || "Something went wrong. Please try again.";

            if (error.code === "auth/email-already-in-use") {
                title = "Email Already Registered";
                message = "An account already exists with this email address.";
            } else if (error.code === "auth/weak-password") {
                title = "Weak Password";
                message = "Please use a password with at least 6 characters.";
            } else if (error.code === "auth/invalid-email") {
                title = "Invalid Email";
                message = "Please enter a valid email address.";
            }

            await showModal({ type: "error", title, message });
        } finally {
            signupBtn.disabled = false;
            signupBtn.textContent = "Create Account";
        }
    });
}
