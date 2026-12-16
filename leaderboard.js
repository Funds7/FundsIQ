import { auth } from "./firebase.js";

import {
    onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js";

const API_BASE = "https://fundsiq-staging-api.onrender.com";

let allUsers = [];
let currentField = "totalScore";



// ========================================
// LOAD LEADERBOARD THROUGH SECURE API
// ========================================

async function loadLeaderboard() {
    try {
        const user = auth.currentUser;
        if (!user) return;

        const token = await user.getIdToken();
        const response = await fetch(
            API_BASE + "/api/leaderboard?field=" + encodeURIComponent(currentField),
            {
                method: "GET",
                headers: {
                    Authorization: "Bearer " + token
                }
            }
        );

        const data = await response.json().catch(() => ({}));

        if (!response.ok || data.success !== true) {
            const error = new Error(data.msg || "Unable to load leaderboard.");
            error.code = data.code || "http_" + response.status;
            throw error;
        }

        allUsers = Array.isArray(data.users)
            ? data.users.map(item => ({
                id: item.id,
                name: item.name || "Anonymous",
                [currentField]: Number(item.score || 0)
            }))
            : [];

        const currentUser = data.viewer || {
            id: user.uid,
            premium: data.premium === true
        };
        const isPremium = data.premium === true;

        if (allUsers.length === 0) {
            showEmptyLeaderboard();
            showPersonalRank(currentUser, isPremium);
            return;
        }

        showTopThree(currentUser);
        showLeaderboard(currentUser, isPremium);
        showPersonalRank(currentUser, isPremium);

    } catch (error) {
        console.error("Leaderboard error:", error);

        const list = document.getElementById("leaderboard-list");
        if (list) {
            const errorCode = error?.code || "unknown";
            list.innerHTML = `
                <div class="leader-empty">
                    Unable to load leaderboard.
                    <br>
                    Please try again.
                    <small style="display:block;margin-top:8px;opacity:.7">
                        Error: ${escapeHTML(errorCode)}
                    </small>
                </div>
            `;
        }
    }
}


// ========================================
// PREMIUM CHECK

// ========================================

function isPremiumUser(user) {

    if (!user) return false;

    return (
        user.premium === true ||
        user.premium === "true"
    );
}


// ========================================
// TOP THREE
// ========================================

function showTopThree(currentUser) {

    const first = allUsers[0];
    const second = allUsers[1];
    const third = allUsers[2];

    setPodium("first", first, currentUser);
    setPodium("second", second, currentUser);
    setPodium("third", third, currentUser);
}


function setPodium(position, user, currentUser) {

    const nameElement =
        document.getElementById(`${position}-name`);

    const scoreElement =
        document.getElementById(`${position}-score`);

    if (!nameElement || !scoreElement) return;


    if (!user) {

        nameElement.innerText = "—";
        scoreElement.innerText = "0 Points";

        return;
    }


    // Everyone can see the top-three names.
    // Only Premium users can see their points.
    nameElement.innerText = user.name || "Anonymous";

    scoreElement.innerText = isPremiumUser(currentUser)
        ? `${user[currentField] || 0} Points`
        : "Points hidden";

}


// ========================================
// PUBLIC RANKINGS
// ========================================

function showLeaderboard(currentUser, isPremium) {

    const list =
        document.getElementById("leaderboard-list");

    if (!list) return;

    list.innerHTML = "";


    if (isPremium) {

        // Premium users see all rankings after the podium.
        const visibleUsers = allUsers.slice(3);

        if (visibleUsers.length === 0) {
            list.innerHTML = `
                <div class="leader-empty">
                    No more rankings to display.
                </div>
            `;
            return;
        }

        visibleUsers.forEach(user => {
            const realRank = allUsers.findIndex(u => u.id === user.id) + 1;
            const card = document.createElement("div");
            card.className = "leader-card";
            card.innerHTML = `
                <div class="rank-number">${realRank}</div>
                <div class="leader-info">
                    <div class="leader-name">${escapeHTML(user.name || "Anonymous")}</div>
                    <div class="leader-score">${user[currentField] || 0} Points</div>
                </div>
            `;
            list.appendChild(card);
        });
        return;
    }

    // Free users only see the top-three podium.
    list.innerHTML = `
        <div class="premium-hint">
            <strong>Unlock the full leaderboard</strong>
            <span>
                See every student's ranking, points and your exact position
                with Premium.
            </span>
        </div>
    `;
}


// ========================================
// PERSONAL RANKING
// ========================================

function showPersonalRank(currentUser, isPremium) {

    const box =
        document.querySelector(".activate-box");

    if (!box) return;


    // Not logged in
    if (!currentUser) {

        box.innerHTML = `
            <div class="activate-content">

                <div class="activate-icon">
                    🔒
                </div>

                <div>
                    <h2>Premium Required</h2>

                    <p>
                        Sign in and purchase Premium
                        to access your ranking.
                    </p>
                </div>

            </div>
        `;

        return;
    }


    const index =
        allUsers.findIndex(
            u => u.id === currentUser.id
        );


    // ========================================
    // PREMIUM USER
    // ========================================

    if (isPremium && index !== -1) {

        box.classList.add("personal-ranking");

        box.innerHTML = `

            <div class="personal-header">

                <span class="personal-icon">
                    ✓
                </span>

                <div>

                    <h2>Your Ranking</h2>

                    <p>
                        Premium leaderboard access
                    </p>

                </div>

            </div>


            <div class="personal-rank">

                <span>
                    Rank
                </span>

                <strong>
                    ${index + 1}
                </strong>

            </div>


            <div class="personal-details">

                <strong>
                    ${escapeHTML(
                        currentUser.name || "Anonymous"
                    )}
                </strong>

                <span>
                    ${currentUser[currentField] || 0} Points
                </span>

            </div>

        `;

        return;
    }


    // ========================================
    // FREE USER
    // ========================================

    box.classList.remove("personal-ranking");

    box.innerHTML = `

        <div class="activate-content">

            <div class="activate-icon">
                🔒
            </div>

            <div>

                <h2>
                    Premium Required
                </h2>

                <p>
                    See every student's points, the full rankings
                    and your exact position with Premium.
                </p>

            </div>

        </div>


        <button
            class="premium-button"
            onclick="premiumUnlock()"
        >
            💎 Get Premium
        </button>

    `;
}


// ========================================
// COURSE SELECTOR
// ========================================

window.loadCourseLeaderboard =
function(course, button) {

    document
        .querySelectorAll(
            ".course-filter button"
        )
        .forEach(btn => {

            btn.classList.remove("active");

        });


    if (button) {

        button.classList.add("active");


        // Automatically shift the selected
        // course into the visible center.
        button.scrollIntoView({
            behavior: "smooth",
            block: "nearest",
            inline: "center"
        });
    }


    if (course === "overall") {

        currentField = "totalScore";

    } else {

        currentField = course + "Score";
    }


    loadLeaderboard();
};


// ========================================
// HTML ESCAPE
// ========================================

function escapeHTML(value) {

    return String(value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}


// ========================================
// EMPTY LEADERBOARD
// ========================================

function showEmptyLeaderboard() {

    const list =
        document.getElementById(
            "leaderboard-list"
        );

    if (list) {

        list.innerHTML = `
            <div class="leader-empty">
                No leaderboard results yet.
            </div>
        `;
    }
}


// ========================================
// START
// ========================================

window.addEventListener(
    "DOMContentLoaded",
    () => {

        onAuthStateChanged(
            auth,
            (user) => {

                const firstButton =
                    document.querySelector(
                        ".course-filter button"
                    );

                if (firstButton) {

                    firstButton.classList.add(
                        "active"
                    );
                }


                if (user) {

                    loadLeaderboard();

                }

            }
        );

    }
);
