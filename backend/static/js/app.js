/**
 * WonderLust Application Logic - Fully Corrected + Feature-Complete
 * Works with:
 * - Django session auth
 * - Trips / itinerary / expenses / chat
 * - Invite / share / export
 * - Map / recommendations / alerts
 * - Modal login / signup
 * - WebSocket real-time chat with HTTP fallback
 */

/* =========================================================
   1) Global State & User Setup
========================================================= */
const LS_CURRENT_USER_KEY = "wl_current_user";
const LS_CURRENT_TRIP_KEY = 'wonderlust_current_trip';
const LS_CURRENCY_KEY = 'wonderlust_currency';
const LS_MAP_STYLE_KEY = 'wonderlust_map_style';
const LS_ALERTS_KEY = 'wonderlust_alerts';
const API_BASE_URL = "/api";

function readJSON(key, fallback = null) {
    try {
        return JSON.parse(localStorage.getItem(key)) ?? fallback;
    } catch {
        return fallback;
    }
}

function writeJSON(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
}

let currentUser = readJSON(LS_CURRENT_USER_KEY, null);
window.currentUser = currentUser;

function setCurrentUser(user) {
    currentUser = user ? { ...user } : null;
    window.currentUser = currentUser;

    if (currentUser) {
        writeJSON(LS_CURRENT_USER_KEY, currentUser);
    } else {
        localStorage.removeItem(LS_CURRENT_USER_KEY);
        localStorage.removeItem("wonderlust_user");
    }
}
let messages = [];
let trips = [];
let currentTripId = asTripId(localStorage.getItem(LS_CURRENT_TRIP_KEY));
let itineraryItems = [];
let expenses = [];
let alerts = readJSON(LS_ALERTS_KEY, []);

let map = null;
let markers = [];
let currentCurrency = localStorage.getItem(LS_CURRENCY_KEY) || 'USD';
let currentMapStyle = localStorage.getItem(LS_MAP_STYLE_KEY) || 'standard';
let currentTileLayer = null;

let socket = null;
let chatFallbackTimer = null;
let chatMessageObserver = null;

/* =========================================================
   2) Small Helpers
========================================================= */
function asTripId(value) {
    const n = parseInt(value, 10);
    return Number.isFinite(n) ? n : null;
}

function getCookie(name) {
    if (!document.cookie) return null;
    const parts = document.cookie.split(';').map(c => c.trim());
    const found = parts.find(c => c.startsWith(name + '='));
    return found ? decodeURIComponent(found.split('=').slice(1).join('=')) : null;
}

function sessionFetch(url, options = {}) {
    const opts = { ...options, credentials: 'include' };
    const headers = { ...(opts.headers || {}) };
    const method = (opts.method || 'GET').toUpperCase();

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
        const csrf = getCookie('csrftoken');
        if (csrf && !headers['X-CSRFToken']) headers['X-CSRFToken'] = csrf;
    }

    if (opts.body && !(opts.body instanceof FormData) && !headers['Content-Type']) {
        headers['Content-Type'] = 'application/json';
    }

    opts.headers = headers;
    return fetch(url, opts);
}

async function safeJson(response) {
    try {
        const text = await response.text();
        if (!text) return {};
        return JSON.parse(text);
    } catch (err) {
        return { __text: 'Non-JSON response' };
    }
}

function escapeHtml(value) {
    if (value == null) return '';
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function formatDate(date) {
    if (!date) return '';
    try {
        return new Date(date).toLocaleDateString('en-US', {
            year: 'numeric',
            month: 'short',
            day: 'numeric'
        });
    } catch {
        return date;
    }
}

function formatTime(time) {
    if (!time) return '';
    if (typeof time === 'string' && time.includes(':')) {
        const parts = time.split(':');
        return `${parts[0]}:${parts[1]}`;
    }
    return time;
}

function daysBetween(dateA, dateB) {
    const a = new Date(dateA);
    const b = new Date(dateB);
    if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return null;
    const ms = 24 * 60 * 60 * 1000;
    return Math.floor((a.setHours(0, 0, 0, 0) - b.setHours(0, 0, 0, 0)) / ms);
}

function getCurrencySymbol() {
    const symbols = {
        USD: '$',
        EUR: '€',
        GBP: '£',
        INR: '₹',
        JPY: '¥',
        CAD: 'C$',
        AUD: 'A$'
    };
    return symbols[currentCurrency] || currentCurrency;
}

function getItemIcon(type) {
    const icons = {
        flight: 'fa-plane',
        hotel: 'fa-hotel',
        activity: 'fa-ticket-alt',
        restaurant: 'fa-utensils',
        food: 'fa-utensils',
        transport: 'fa-car',
        other: 'fa-map-marker-alt'
    };
    return `fas ${icons[type] || 'fa-map-marker-alt'}`;
}

function showToast(message, type = 'info') {
    let container = document.getElementById('toastContainer');
    if (!container) {
        container = document.createElement('div');
        container.id = 'toastContainer';
        document.body.appendChild(container);
    }

    const toast = document.createElement('div');
    toast.className = `toast ${type} show`;
    toast.style.cssText = `
        margin: 10px;
        padding: 12px 16px;
        color: white;
        border-radius: 8px;
        box-shadow: 0 8px 24px rgba(0,0,0,0.18);
        max-width: 360px;
        background: ${type === 'success' ? '#16a34a' : type === 'error' ? '#dc2626' : type === 'warning' ? '#d97706' : '#2563eb'};
    `;
    toast.innerHTML = `<i class="fas fa-info-circle" style="margin-right:8px;"></i>${escapeHtml(message)}`;
    container.appendChild(toast);

    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transition = 'opacity 0.4s ease';
        setTimeout(() => toast.remove(), 450);
    }, 3000);
}

function copyToClipboard(text) {
    if (!text) return Promise.reject(new Error('Nothing to copy'));
    if (navigator.clipboard && navigator.clipboard.writeText) {
        return navigator.clipboard.writeText(text);
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    try {
        document.execCommand('copy');
        ta.remove();
        return Promise.resolve();
    } catch (err) {
        ta.remove();
        return Promise.reject(err);
    }
}

/* =========================================================
   3) Initialization
========================================================= */
document.addEventListener('DOMContentLoaded', () => {
    initTheme();
    setupEventListeners();
    setupNavigation();
    initCurrency();
    initMapStyle();
    initOtherCategoryHandling();
    initMap();

    if (currentUser) updateUIForLoggedInUser();

    checkLoginStatus();

    window.addEventListener('beforeunload', closeChatSocket);
    document.addEventListener('keydown', e => {
        if (e.key === 'Escape') closeAllModals();
    });
});

/* =========================================================
   4) Auth
========================================================= */

async function checkLoginStatus() {
    try {
        const res = await fetch("/api/whoami/", {
            credentials: "include"
        });

        const data = await res.json();

        if (data && data.authenticated) {
            setCurrentUser({
                username: data.username,
                email: data.email,
                id: data.id
            });


            updateUIForLoggedInUser();
            showMainContent();
            await initTrips();

        } else {
            setCurrentUser(null);
            updateUIForLoggedInUser();
            showLoginPage();
        }

    } catch (err) {
        console.error("Login check failed:", err);
    }
}

function updateUIForLoggedInUser() {
    const usernameEl = document.getElementById("username");
    const authSection = document.getElementById("auth-section");
    const authButtons = document.getElementById("authButtons");
    const userProfile = document.getElementById("userProfile");
    const userAvatar = document.getElementById("userAvatar");
    const userName = document.getElementById("userName");

    if (currentUser) {
        if (usernameEl) usernameEl.innerText = currentUser.username || "";
        if (userAvatar) userAvatar.textContent = (currentUser.username || "?").charAt(0).toUpperCase();
        if (userName) userName.textContent = currentUser.username || "";

        if (authButtons) authButtons.style.display = "none";
        if (userProfile) userProfile.style.display = "flex";

        if (authSection) {
            authSection.innerHTML = `
                <span>👤 ${escapeHtml(currentUser.username || "")}</span>
                <button type="button" onclick="logout()">Logout</button>
                <button type="button" onclick="openSignupModal()">Signup</button>
            `;
        }
    } else {
        if (usernameEl) usernameEl.innerText = "";
        if (userName) userName.textContent = "";
        if (userAvatar) userAvatar.textContent = "";

        if (authButtons) authButtons.style.display = "flex";
        if (userProfile) userProfile.style.display = "none";

        if (authSection) {
            authSection.innerHTML = `
                <button type="button" onclick="showLoginPage()">Login</button>
                <button type="button" onclick="openSignupModal()">Signup</button>
            `;
        }
    }
}
async function handleLogin(e) {
    e?.preventDefault();

    const usernameOrEmail = document.getElementById('login-email')?.value.trim() || '';
    const password = document.getElementById('login-password')?.value || '';

    if (!usernameOrEmail || !password) {
        showToast('Please enter both username/email and password', 'error');
        return;
    }

    try {
        const res = await sessionFetch(`${API_BASE_URL}/login/`, {
            method: 'POST',
            body: JSON.stringify({
                username: usernameOrEmail,
                password
            })
        });

        if (!res.ok) {
            const error = await safeJson(res);
            throw new Error(error.detail || error.error || error.__text || 'Invalid credentials');
        }

        const data = await res.json();

        setCurrentUser({
            id: data.id,
            username: data.username,
            email: data.email
        });

        updateUIForLoggedInUser();
        showMainContent();
        await initTrips();

        document.getElementById('login-email') && (document.getElementById('login-email').value = '');
        document.getElementById('login-password') && (document.getElementById('login-password').value = '');

        closeAllModals();
        showToast('Logged in successfully!', 'success');
    } catch (err) {
        showToast(err.message || 'Login failed', 'error');
    }
}

async function handleSignup(e) {
    e?.preventDefault();

    const email = document.getElementById('signup-email')?.value.trim() || '';
    const password = document.getElementById('signup-password')?.value || '';
    const usernameInput = document.getElementById('signup-username')?.value.trim() || '';
    const firstName = document.getElementById('signup-fname')?.value.trim() || '';
    const lastName = document.getElementById('signup-lname')?.value.trim() || '';

    const username = usernameInput || (email ? email.split('@')[0] : '');

    if (!email || !password) {
        showToast('Please enter email and password', 'error');
        return;
    }

    try {
        const res = await sessionFetch(`${API_BASE_URL}/register/`, {
            method: 'POST',
            body: JSON.stringify({
                username,
                email,
                password,
                first_name: firstName,
                last_name: lastName
            })
        });

        if (!res.ok) {
            const error = await safeJson(res);
            throw new Error(error.detail || error.error || error.__text || 'Signup failed');
        }

        const data = await res.json();

        setCurrentUser({
            username: data.user.username,
            email: data.user.email,
            id: data.user.id
        });

        updateUIForLoggedInUser();
        showMainContent();

        await initTrips();

        closeAllModals();
        showToast('Account created and logged in!', 'success');
    } catch (err) {
        showToast(err.message || 'Signup failed', 'error');
    }
}

function logout() {
    sessionFetch("/api/logout/", { method: "POST" })
        .finally(() => {
            localStorage.removeItem("wonderlust_user");
            localStorage.removeItem("wl_current_user");
            currentUser = null;
            window.currentUser = null;

            trips = [];
            itineraryItems = [];
            expenses = [];
            alerts = [];
            currentTripId = null;

            updateUIForLoggedInUser();
            showLoginPage();
        });
}
/* =========================================================
   5) Trips
========================================================= */
async function initTrips() {
    if (!currentUser) return;

    try {
        const res = await sessionFetch(`${API_BASE_URL}/trips/`);
        if (!res.ok) {
            if (res.status === 401 || res.status === 403) {
                setCurrentUser(null);
                updateUIForLoggedInUser();
                showLoginPage();
                showToast('Session expired. Please log in again.', 'error');
                return;
            }
            const error = await safeJson(res);
            throw new Error(error.detail || error.error || `Failed to load trips (${res.status})`);
        }

        const data = await res.json();
        trips = Array.isArray(data) ? data : (data.results || data.trips || []);

        if (trips.length > 0) {
            if (!currentTripId || !trips.some(t => String(t.id) === String(currentTripId))) {
                currentTripId = trips[0].id;
                localStorage.setItem(LS_CURRENT_TRIP_KEY, String(currentTripId));
            }
        } else {
            currentTripId = null;
            localStorage.removeItem(LS_CURRENT_TRIP_KEY);
        }

        updateTripsListUI();
        displayCurrentTrip();
        displayPastTrips();

        if (currentTripId) {
            await loadTripDetails();
        } else {
            closeChatSocket();
            displayItineraryItems();
            displayExpenses();
            displayAlerts();
            renderChat([]);
        }
    } catch (err) {
        showToast(err.message || 'Failed to load trips', 'error');
    }
}

async function loadTrips() {
    return initTrips();
}

function renderTrips(tripData) {
    trips = Array.isArray(tripData) ? tripData : [];
    updateTripsListUI();
    displayCurrentTrip();
    displayPastTrips();
}

function ensureTripsListContainer() {
    let list = document.getElementById('trips-list');
    if (list) return list;

    const section = document.getElementById('current-trips');
    if (!section) return null;

    const wrapper = document.createElement('div');
    wrapper.className = 'trip-form';
    wrapper.style.marginBottom = '20px';
    wrapper.innerHTML = `
        <h3>Your Trips</h3>
        <div id="trips-list"></div>
    `;

    section.insertAdjacentElement('afterbegin', wrapper);
    return document.getElementById('trips-list');
}

function updateTripsListUI() {
    const list = ensureTripsListContainer();
    if (!list) return;

    if (!trips.length) {
        list.innerHTML = `<p style="text-align:center;padding:16px;">No trips yet. Create your first trip!</p>`;
        return;
    }

    list.innerHTML = trips.map(trip => {
        const isCurrent = String(trip.id) === String(currentTripId);
        return `
            <div class="past-trip-card" style="border:${isCurrent ? '2px solid var(--primary)' : '1px solid var(--border)'};">
                <div style="display:flex;justify-content:space-between;gap:12px;align-items:center;">
                    <div>
                        <h3 style="margin-bottom:6px;">${escapeHtml(trip.name || 'Unnamed Trip')}</h3>
                        <p style="margin-bottom:6px;color:var(--text-secondary);">
                            <i class="fas fa-map-marker-alt"></i> ${escapeHtml(trip.destination || 'No destination')}
                        </p>
                        <p style="color:var(--text-secondary);">
                            <i class="fas fa-calendar"></i> ${formatDate(trip.start_date)} - ${formatDate(trip.end_date)}
                        </p>
                        ${trip.description ? `<p style="margin-top:8px;">${escapeHtml(trip.description)}</p>` : ''}
                    </div>
                    <div style="display:flex;flex-direction:column;gap:8px;min-width:120px;">
                        <button class="btn btn-primary" type="button" onclick="setCurrentTrip(${trip.id})">${isCurrent ? 'Selected' : 'Select'}</button>
                        <button class="btn btn-danger" type="button" onclick="deleteTrip(${trip.id})">
                            <i class="fas fa-trash"></i>
                        </button>
                    </div>
                </div>
            </div>
        `;
    }).join('');
}

async function setCurrentTrip(tripId) {
    const normalized = asTripId(tripId);
    const trip = trips.find(t => String(t.id) === String(normalized));
    if (!trip) {
        showToast('Trip not found', 'error');
        return;
    }

    currentTripId = normalized;
    localStorage.setItem(LS_CURRENT_TRIP_KEY, String(currentTripId));

    updateTripsListUI();
    displayCurrentTrip();
    await loadTripDetails();

    if (trip.latitude && trip.longitude) {
        centerMapOnTrip(trip);
    }

    showToast(`Switched to trip: ${trip.name}`, 'success');
}

function openTrip(tripId) {
    return setCurrentTrip(tripId);
}

async function createTrip(payload) {
    const res = await sessionFetch(`${API_BASE_URL}/trips/`, {
        method: 'POST',
        body: JSON.stringify(payload)
    });
    if (!res.ok) {
        const error = await safeJson(res);
        throw new Error(error.detail || error.error || error.__text || 'Failed to create trip');
    }
    return res.json();
}

async function handleCreateTrip(e) {
    e?.preventDefault();

    const name = document.getElementById('trip-name')?.value.trim() || '';
    const destination = document.getElementById('trip-destination')?.value.trim() || '';
    const startDate = document.getElementById('start-date')?.value || '';
    const endDate = document.getElementById('end-date')?.value || '';
    const description = document.getElementById('trip-description')?.value || '';

    if (!name || !destination || !startDate || !endDate) {
        showToast('Please fill in all required fields', 'error');
        return;
    }

    try {
        const newTrip = await createTrip({
            name,
            destination,
            start_date: startDate,
            end_date: endDate,
            description
        });

        trips.push(newTrip);
        currentTripId = newTrip.id;
        localStorage.setItem(LS_CURRENT_TRIP_KEY, String(currentTripId));

        document.getElementById('tripForm')?.reset();
        updateTripsListUI();
        displayCurrentTrip();
        await loadTripDetails();
        switchTab('current-trips');

        showToast('Trip created successfully!', 'success');
    } catch (err) {
        showToast(err.message || 'Failed to create trip', 'error');
    }
}

async function deleteTrip(tripId) {
    const normalized = asTripId(tripId);
    if (!normalized) return;

    if (!confirm('Are you sure you want to delete this trip?')) return;

    try {
        const res = await sessionFetch(`${API_BASE_URL}/trips/${normalized}/`, {
            method: 'DELETE'
        });

        if (!res.ok && res.status !== 204) {
            const error = await safeJson(res);
            throw new Error(error.detail || error.error || 'Failed to delete trip');
        }

        trips = trips.filter(t => String(t.id) !== String(normalized));

        if (String(currentTripId) === String(normalized)) {
            currentTripId = trips.length ? trips[0].id : null;
            if (currentTripId) localStorage.setItem(LS_CURRENT_TRIP_KEY, String(currentTripId));
            else localStorage.removeItem(LS_CURRENT_TRIP_KEY);
        }

        updateTripsListUI();
        displayCurrentTrip();

        if (currentTripId) {
            await loadTripDetails();
        } else {
            closeChatSocket();
            itineraryItems = [];
            expenses = [];
            alerts = [];
            displayItineraryItems();
            displayExpenses();
            displayAlerts();
            renderChat([]);
        }

        showToast('Trip deleted successfully', 'success');
    } catch (err) {
        showToast(err.message || 'Failed to delete trip', 'error');
    }
}

function getCurrentTrip() {
    return trips.find(t => String(t.id) === String(currentTripId)) || null;
}

function setTripActionButtonsEnabled(enabled) {
    [
        'addItemBtn',
        'shareTripBtn',
        'exportPdfBtn',
        'exportExcelBtn',
        'deleteTripBtn',
        'fetch-recommendations-btn',
        'add-expense-btn',
        'send-chat-btn'
    ].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.disabled = !enabled;
    });
}

function displayCurrentTrip() {
    const titleEl = document.getElementById('trip-title');
    const durEl = document.getElementById('trip-duration');
    const trip = getCurrentTrip();

    if (trip) {
        if (titleEl) titleEl.textContent = trip.name || 'Current Trip';
        if (durEl) durEl.textContent = `${formatDate(trip.start_date)} - ${formatDate(trip.end_date)}`;
        setTripActionButtonsEnabled(true);
    } else {
        if (titleEl) titleEl.textContent = 'No Active Trip';
        if (durEl) durEl.textContent = 'Create a trip to get started';
        setTripActionButtonsEnabled(false);
    }
}

async function loadTripDetails() {
    if (!currentTripId) return;

    try {
        const itinRes = await sessionFetch(`${API_BASE_URL}/itinerary/?trip=${currentTripId}`);
        if (itinRes.ok) {
            const data = await itinRes.json();
            itineraryItems = Array.isArray(data) ? data : (data.results || []);
            displayItineraryItems();
        }

        const expRes = await sessionFetch(`${API_BASE_URL}/expenses/?trip=${currentTripId}`);
        if (expRes.ok) {
            const data = await expRes.json();
            expenses = Array.isArray(data) ? data : (data.results || []);
            displayExpenses();
        }

        const trip = getCurrentTrip();
        if (trip) centerMapOnTrip(trip);

        refreshAlerts(false);

        if (trip) {
            connectChat(currentTripId);
            fetchRecommendationsForTrip(currentTripId);
        } else {
            closeChatSocket();
        }
    } catch (err) {
        console.error('loadTripDetails error:', err);
    }
}

/* =========================================================
   6) Itinerary
========================================================= */
function displayItineraryItems() {
    const list = document.getElementById('itinerary-items');
    if (!list) return;

    if (!itineraryItems.length) {
        list.innerHTML = '<p style="text-align:center; padding:20px; color:var(--text-secondary);">No itinerary items yet. Create a trip and add your first item!</p>';
        return;
    }

    list.innerHTML = itineraryItems.map(item => `
        <div class="itinerary-item">
            <div class="item-icon"><i class="${getItemIcon(item.category)}"></i></div>
            <div class="item-details">
                <h4>${escapeHtml(item.title || '')}</h4>
                <p>${escapeHtml(item.description || '')}</p>
                <small><i class="fas fa-map-marker-alt"></i> ${escapeHtml(item.location || 'No location')}</small>
            </div>
            <div class="item-time">${formatDate(item.date)} ${formatTime(item.time)}</div>
            <div class="item-actions">
                <button class="delete-btn" type="button" onclick="deleteItineraryItem(${item.id})">
                    <i class="fas fa-trash"></i>
                </button>
            </div>
        </div>
    `).join('');
}

async function handleAddItem(e) {
    e?.preventDefault();

    if (!currentTripId) {
        showToast('Please select or create a trip first.', 'warning');
        return;
    }

    const payload = {
        trip: currentTripId,
        title: document.getElementById('item-title')?.value.trim() || '',
        category: document.getElementById('item-type')?.value || 'activity',
        date: document.getElementById('item-date')?.value || '',
        time: document.getElementById('item-time')?.value || null,
        location: document.getElementById('item-location')?.value || '',
        description: document.getElementById('item-description')?.value || '',
        cost: document.getElementById('item-cost')?.value || null
    };

    if (!payload.title || !payload.date) {
        showToast('Title and date are required', 'error');
        return;
    }

    try {
        const res = await sessionFetch(`${API_BASE_URL}/itinerary/`, {
            method: 'POST',
            body: JSON.stringify(payload)
        });

        if (!res.ok) {
            const error = await safeJson(res);
            throw new Error(error.detail || error.error || error.__text || 'Failed to add item');
        }

        const newItem = await res.json();
        itineraryItems.push(newItem);
        displayItineraryItems();
        refreshAlerts(false);

        document.getElementById('addItemModal')?.remove();
        showToast('Itinerary item added', 'success');
    } catch (err) {
        showToast(err.message || 'Failed to add item', 'error');
    }
}

async function deleteItineraryItem(itemId) {
    if (!confirm('Delete this item?')) return;

    try {
        const res = await sessionFetch(`${API_BASE_URL}/itinerary/${itemId}/`, {
            method: 'DELETE'
        });

        if (!res.ok && res.status !== 204) {
            const error = await safeJson(res);
            throw new Error(error.detail || error.error || 'Failed to delete item');
        }

        itineraryItems = itineraryItems.filter(i => i.id !== itemId);
        displayItineraryItems();
        refreshAlerts(false);
        showToast('Item deleted', 'success');
    } catch (err) {
        showToast(err.message || 'Failed to delete item', 'error');
    }
}

/* =========================================================
   7) Expenses
========================================================= */
function displayExpenses() {
    const list = document.getElementById('expense-list');
    const totalEl = document.getElementById('expense-total');
    if (!list || !totalEl) return;

    if (!expenses.length) {
        list.innerHTML = '<p style="text-align:center; padding:20px; color:var(--text-secondary);">No expenses added yet.</p>';
        totalEl.textContent = `Total: ${getCurrencySymbol()}0.00`;
        return;
    }

    let total = 0;
    list.innerHTML = expenses.map(exp => {
        const amount = parseFloat(exp.amount || 0) || 0;
        total += amount;
        return `
            <div class="expense-item">
                <div class="expense-details">
                    <h4>${escapeHtml(exp.title || '')}</h4>
                    <p>${formatDate(exp.date)} • ${escapeHtml(exp.category || 'other')}</p>
                    ${exp.notes ? `<small>${escapeHtml(exp.notes)}</small>` : ''}
                </div>
                <div class="expense-amount">${getCurrencySymbol()}${amount.toFixed(2)}</div>
            </div>
        `;
    }).join('');

    totalEl.textContent = `Total: ${getCurrencySymbol()}${total.toFixed(2)}`;
}

async function handleAddExpense(e) {
    e?.preventDefault();

    if (!currentTripId) {
        showToast('Please select or create a trip first.', 'warning');
        return;
    }

    const title = document.getElementById('expenseTitle')?.value.trim() || '';
    const amount = document.getElementById('expenseAmount')?.value || '';
    const category = document.getElementById('expenseCategory')?.value || 'other';
    const date = document.getElementById('expenseDate')?.value || '';
    const notes = document.getElementById('expenseNotes')?.value || '';

    if (!title || !amount || !date) {
        showToast('Title, amount and date are required', 'error');
        return;
    }

    try {
        const res = await sessionFetch(`${API_BASE_URL}/expenses/`, {
            method: 'POST',
            body: JSON.stringify({
                trip: currentTripId,
                title,
                amount: parseFloat(amount),
                category,
                date,
                notes
            })
        });

        if (!res.ok) {
            const error = await safeJson(res);
            throw new Error(error.detail || error.error || error.__text || 'Failed to add expense');
        }

        const expense = await res.json();
        expenses.push(expense);
        displayExpenses();
        refreshAlerts(false);

        document.getElementById('addExpenseModal')?.remove();
        showToast('Expense added successfully', 'success');
    } catch (err) {
        showToast(err.message || 'Failed to add expense', 'error');
    }
}

/* =========================================================
   8) Map / Location / Recommendations
========================================================= */
function initMap() {
    const mapContainer = document.getElementById('map');
    if (!mapContainer || typeof L === 'undefined') return;
    if (map) return;

    map = L.map('map').setView([20, 0], 2);
    changeMapStyle(currentMapStyle);
}

function clearMarkers() {
    if (!map) return;
    markers.forEach(m => {
        try { map.removeLayer(m); } catch { }
    });
    markers = [];
}

function addMarker(lat, lon, popupHtml) {
    if (!map) return null;
    try {
        const marker = L.marker([parseFloat(lat), parseFloat(lon)]);
        if (popupHtml) marker.bindPopup(popupHtml);
        marker.addTo(map);
        markers.push(marker);
        return marker;
    } catch {
        return null;
    }
}

function changeMapStyle(style) {
    currentMapStyle = style;
    localStorage.setItem(LS_MAP_STYLE_KEY, style);

    document.querySelectorAll('.map-style-btn').forEach(btn => {
        btn.classList.toggle('active', btn.getAttribute('data-style') === style);
    });

    if (!map) return;

    if (currentTileLayer) {
        try { map.removeLayer(currentTileLayer); } catch { }
    }

    let url = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
    let options = { maxZoom: 19, attribution: '© OpenStreetMap' };

    if (style === 'satellite') {
        url = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
        options = { maxZoom: 17, attribution: '© Esri' };
    } else if (style === 'dark') {
        url = 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png';
        options = { subdomains: 'abcd', maxZoom: 19, attribution: '© CARTO' };
    } else if (style === 'terrain') {
        url = 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png';
        options = { maxZoom: 17, attribution: '© OpenTopoMap' };
    }

    currentTileLayer = L.tileLayer(url, options).addTo(map);
}

function initMapStyle() {
    document.querySelectorAll('.map-style-btn').forEach(btn => {
        btn.classList.toggle('active', btn.getAttribute('data-style') === currentMapStyle);
    });
}

function centerMapOnTrip(trip) {
    if (!map || !trip) return;

    if (trip.latitude && trip.longitude) {
        map.setView([trip.latitude, trip.longitude], 12);
        return;
    }

    if (!trip.destination) return;

    fetch(`https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(trip.destination)}&limit=1`)
        .then(r => r.json())
        .then(data => {
            if (data && data.length > 0) {
                map.setView([data[0].lat, data[0].lon], 12);
            }
        })
        .catch(() => { });
}

function locateUser() {
    if (!navigator.geolocation) {
        showToast('Geolocation is not supported by your browser', 'error');
        return;
    }
    if (!map) {
        showToast('Map is not ready yet', 'warning');
        return;
    }

    const btn = document.getElementById('locate-me-btn');
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Locating...';
    }

    navigator.geolocation.getCurrentPosition(
        pos => {
            const lat = pos.coords.latitude;
            const lng = pos.coords.longitude;
            const marker = addMarker(lat, lng, '<b>Your Current Location</b>');
            if (marker) marker.openPopup();
            map.setView([lat, lng], 13);
            showToast('Location found!', 'success');
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = '<i class="fas fa-location-arrow"></i> Locate Me';
            }
        },
        () => {
            showToast('Unable to retrieve your location', 'error');
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = '<i class="fas fa-location-arrow"></i> Locate Me';
            }
        }
    );
}

function searchLocation() {
    if (!map) {
        showToast('Map is not ready yet', 'warning');
        return;
    }

    const input = document.getElementById('search-location');
    const searchText = input?.value.trim() || '';
    if (!searchText) {
        showToast('Please enter a location', 'warning');
        return;
    }

    const btn = document.getElementById('search-location-btn');
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Searching...';
    }

    fetch(`https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(searchText)}&limit=1`)
        .then(r => r.json())
        .then(data => {
            if (data && data.length > 0) {
                const lat = data[0].lat;
                const lon = data[0].lon;
                const marker = addMarker(lat, lon, `<b>${escapeHtml(data[0].display_name)}</b>`);
                if (marker) marker.openPopup();
                map.setView([lat, lon], 13);
                showToast('Location found!', 'success');
            } else {
                showToast('Location not found', 'warning');
            }
        })
        .catch(() => showToast('Search failed', 'error'))
        .finally(() => {
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = '<i class="fas fa-search"></i> Search';
            }
        });
}

async function fetchRecommendationsForTrip(tripId) {
    const normalized = asTripId(tripId);
    if (!normalized) {
        showToast("No active trip selected.", "warning");
        return;
    }

    // Give visual feedback that it's loading
    const btn = document.getElementById('fetch-recommendations-btn');
    const originalText = btn ? btn.innerHTML : '';
    if (btn) {
        btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Finding...';
        btn.disabled = true;
    }

    try {
        const res = await sessionFetch(`${API_BASE_URL}/trips/${normalized}/recommendations/`);

        if (!res.ok) {
            showToast("Failed to connect to the server.", "error");
            return;
        }

        const data = await res.json();

        // Catch backend errors sent via JSON
        if (data.error) {
            showToast(data.error, "error");
            return;
        }

        const places = data.places || [];

        if (places.length === 0) {
            showToast("No hotels found nearby.", "warning");
            return;
        }

        clearMarkers();
        const bounds = [];

        places.forEach(place => {
            if (place.lat && place.lon) {
                const marker = addMarker(
                    place.lat,
                    place.lon,
                    `<b>${escapeHtml(place.name || 'Hotel')}</b><br>${escapeHtml(place.address || '')}`
                );
                if (marker && marker.getLatLng) bounds.push(marker.getLatLng());
            }
        });

        if (bounds.length > 0 && map) {
            const group = L.featureGroup(markers);
            map.fitBounds(group.getBounds(), { padding: [50, 50] });
        }

        showToast(`Found ${places.length} hotels!`, "success");

    } catch (err) {
        console.error('fetchRecommendationsForTrip error:', err);
        showToast("Something went wrong while fetching hotels.", "error");
    } finally {
        // Reset the button back to normal
        if (btn) {
            btn.innerHTML = originalText;
            btn.disabled = false;
        }
    }
}

/* =========================================================
   9) Chat (Real-time WebSocket + HTTP fallback)
========================================================= */
function closeChatSocket() {
    if (chatFallbackTimer) {
        clearInterval(chatFallbackTimer);
        chatFallbackTimer = null;
    }

    if (socket) {
        try {
            socket.onopen = null;
            socket.onmessage = null;
            socket.onclose = null;
            socket.onerror = null;
            socket.close();
        } catch { }
    }

    socket = null;
}

function loadChatHistory() {
    return pollChat();
}

function startChatFallbackPoll() {
    if (chatFallbackTimer || !currentTripId) return;
    chatFallbackTimer = setInterval(() => {
        pollChat();
    }, 5000);
}

function stopChatFallbackPoll() {
    if (chatFallbackTimer) {
        clearInterval(chatFallbackTimer);
        chatFallbackTimer = null;
    }
}

function appendChatMessage(msg) {
    const container = document.getElementById('chat-container');
    if (!container) return;

    if (container.querySelector('p') && container.children.length === 1) {
        container.innerHTML = '';
    }

    const senderName = escapeHtml(msg.sender_name || msg.sender?.username || 'Unknown');
    const text = escapeHtml(msg.message || msg.text || '');
    const time = msg.created_at ? formatDate(msg.created_at) + ' ' + formatTime(new Date(msg.created_at).toTimeString()) : '';

    const isMine = String(msg.sender_id) === String(currentUser?.id);

    const row = document.createElement('div');
    row.style.cssText = 'margin-bottom:10px;padding:10px 12px;border-radius:10px;background:var(--bg-primary);border:1px solid var(--border);';
    row.innerHTML = `
        <div style="display:flex;justify-content:space-between;gap:10px;align-items:center;">
            <strong>${senderName}</strong>
            <small style="color:var(--text-secondary);">${escapeHtml(time)}</small>
        </div>
        <div style="margin-top:6px;">${text}</div>
        ${isMine ? `
            <div style="display:flex;gap:8px;margin-top:10px;">
                <button type="button" class="btn btn-outline" onclick="editMessage(${msg.id})">Edit</button>
                <button type="button" class="btn btn-danger" onclick="deleteMessage(${msg.id})">Delete</button>
            </div>
        ` : ""}
    `;
    container.appendChild(row);
    container.scrollTop = container.scrollHeight;
}

function renderChat(messages) {
    const container = document.getElementById('chat-container');
    if (!container) return;

    if (!messages || !messages.length) {
        container.innerHTML = '<p style="text-align:center; color:var(--text-secondary); margin-top:130px;">No messages yet. Say hello!</p>';
        return;
    }

    container.innerHTML = '';

    messages.forEach(msg => {
        const senderName = msg.sender_name || msg.sender?.username || "User";
        const text = typeof msg.message === "string"
            ? msg.message
            : JSON.stringify(msg.message);
        console.log(msg.id);

        const isMine = String(msg.sender_id) === String(currentUser?.id);

        const div = document.createElement("div");
        div.style.cssText = "margin-bottom:10px;padding:10px 12px;border-radius:10px;background:var(--bg-primary);border:1px solid var(--border);";

        div.innerHTML = `
            <div style="display:flex;justify-content:space-between;gap:10px;align-items:center;">
                <strong>${escapeHtml(senderName)}</strong>
                <small style="color:var(--text-secondary);">${msg.created_at ? new Date(msg.created_at).toLocaleString() : ""}</small>
            </div>
            <div style="margin-top:6px;">${escapeHtml(text)}</div>
            ${isMine ? `
                <div style="display:flex;gap:8px;margin-top:10px;">
                    <button type="button" class="btn btn-outline" onclick="editMessage(${msg.id})">Edit</button>
                    <button type="button" class="btn btn-danger" onclick="deleteMessage(${msg.id})">Delete</button>
                </div>
            ` : ""}
        `;

        container.appendChild(div);
    });
}



async function pollChat() {
    if (!currentTripId) return;

    try {
        const res = await sessionFetch(`${API_BASE_URL}/chat/?trip=${currentTripId}`);
        if (!res.ok) return;

        const data = await res.json();

        // ✅ STORE GLOBALLY
        messages = Array.isArray(data) ? data : (data.results || []);

        renderChat(messages);

        // 🔥 DEBUG (VERY IMPORTANT)
        console.log("MESSAGES:", messages);

    } catch (err) {
        console.debug("pollChat error:", err);
    }
}
function deleteMessage(messageId) {
    sessionFetch(`/api/chat/${messageId}/delete_message/`, {
        method: "DELETE"
    }).then(() => {
        pollChat(); // ✅ FIXED
    });
}

function editMessage(messageId, newText) {
    if (!newText) return;

    sessionFetch(`/api/chat/${messageId}/edit_message/`, {
        method: "PATCH",
        body: JSON.stringify({ message: newText })
    }).then(() => {
        pollChat(); // ✅ FIXED
    });
}

async function clearChat() {
    if (!currentTripId) return;
    if (!confirm("Clear all chat messages for this trip?")) return;

    try {
        const res = await sessionFetch(`${API_BASE_URL}/chat/clear/`, {
            method: "POST",
            body: JSON.stringify({ trip: currentTripId })
        });

        if (!res.ok) {
            const err = await safeJson(res);
            throw new Error(err.detail || err.error || "Clear chat failed");
        }

        await pollChat();
        showToast("Chat cleared", "success");
    } catch (err) {
        showToast(err.message || "Failed to clear chat", "error");
    }
}

// ✅ FIX 1: WebSocket NOT CLOSED BEFORE NEW CONNECTION
function connectChat(tripId) {
    if (!tripId) return;

    // ✅ FIX: close old socket
    closeChatSocket();

    const protocol = window.location.protocol === "https:" ? "wss" : "ws";
    const wsUrl = `${protocol}://${window.location.host}/ws/chat/${tripId}/`;

    socket = new WebSocket(wsUrl);

    socket.onopen = () => {
        console.log("WebSocket connected");
        pollChat(); // fallback load
    };

    socket.onmessage = (event) => {
        try {
            const data = JSON.parse(event.data);

            if (!data) return;

            if (data.type === "typing") return;

            // ✅ FIX 3: WebSocket DUPLICATE MESSAGES
            if (data.type === "chat_message") {
                appendChatMessage(data);
            }

        } catch (err) {
            console.warn("WS error:", err);
        }
    };

    socket.onclose = () => {
        console.log("WebSocket closed");
        startChatFallbackPoll();
    };

    socket.onerror = () => {
        console.log("WebSocket error");
        startChatFallbackPoll();
    }
}

// ✅ FIX 2: SEND MESSAGE FAILS IF WS NOT READY
function sendMessage() {
    const input = document.getElementById('chat-input');
    if (!input) return;

    const text = input.value.trim();
    if (!text) return;

    // ✅ If WS works
    if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({
            type: "message",
            message: text
        }));
    } else {
        // ✅ FALLBACK REST (CRITICAL FIX)
        sessionFetch(`${API_BASE_URL}/chat/`, {
            method: "POST",
            body: JSON.stringify({
                trip: currentTripId,
                message: text
            })
        }).then(() => pollChat());
    }

    input.value = '';
}

async function inviteUser() {
    if (!currentTripId) {
        showToast('Select a trip first', 'warning');
        return;
    }

    const email = prompt('Enter user email:');
    if (!email) return;

    try {
        const res = await sessionFetch(`${API_BASE_URL}/trips/${currentTripId}/invite/`, {
            method: 'POST',
            body: JSON.stringify({ email })
        });

        if (!res.ok) {
            const err = await safeJson(res);
            throw new Error(err.detail || err.error || err.__text || 'Failed to invite user');
        }

        showToast('User invited successfully', 'success');

        await initTrips();
    } catch (err) {
        showToast(err.message || 'Failed to invite user', 'error');
    }
}

/* =========================================================
   10) Alerts
========================================================= */
function buildAlerts() {
    const list = [];
    const trip = getCurrentTrip();
    if (!trip) {
        return [{ type: 'info', message: 'Create or select a trip to see alerts.' }];
    }

    const today = new Date();
    const start = new Date(trip.start_date);
    const end = new Date(trip.end_date);

    const untilStart = daysBetween(start, today);
    const untilEnd = daysBetween(end, today);

    if (untilStart !== null && untilStart >= 0 && untilStart <= 7) {
        list.push({
            type: 'warning',
            message: `${trip.name} starts in ${untilStart} day(s).`
        });
    }

    if (untilEnd !== null && untilEnd < 0) {
        list.push({
            type: 'success',
            message: `${trip.name} has already ended.`
        });
    }

    const totalExpenses = expenses.reduce((sum, e) => sum + (parseFloat(e.amount || 0) || 0), 0);
    const budget = parseFloat(trip.budget || 0) || 0;

    if (budget > 0 && totalExpenses > budget) {
        list.push({
            type: 'danger',
            message: `Budget exceeded by ${getCurrencySymbol()}${(totalExpenses - budget).toFixed(2)}.`
        });
    }

    const upcoming = itineraryItems.filter(item => {
        if (!item.date) return false;
        const diff = daysBetween(new Date(item.date), today);
        return diff !== null && diff >= 0 && diff <= 2;
    });

    if (upcoming.length) {
        list.push({
            type: 'info',
            message: `You have ${upcoming.length} itinerary item(s) coming up soon.`
        });
    }

    if (!list.length) {
        list.push({
            type: 'success',
            message: 'No alerts right now. Your trip looks good.'
        });
    }

    return list;
}

function displayAlerts() {
    const container = document.getElementById('alerts-container');
    if (!container) return;

    if (!alerts.length) {
        container.innerHTML = '<p style="text-align:center; padding:20px; color:var(--text-secondary);">No alerts at this time.</p>';
        return;
    }

    container.innerHTML = alerts.map(item => `
        <div class="alert-item alert-${escapeHtml(item.type || 'info')}">
            <div>
                <strong>${escapeHtml((item.type || 'info').toUpperCase())}</strong>
                <div>${escapeHtml(item.message || '')}</div>
            </div>
        </div>
    `).join('');
}

function refreshAlerts(showToastMsg = true) {
    alerts = buildAlerts();
    writeJSON(LS_ALERTS_KEY, alerts);
    displayAlerts();
    if (showToastMsg) showToast('Alerts refreshed', 'success');
}

function clearAlerts() {
    alerts = [];
    localStorage.removeItem(LS_ALERTS_KEY);
    displayAlerts();
    showToast('Alerts cleared', 'info');
}

/* =========================================================
   11) Share / Export
========================================================= */
async function shareCurrentTrip() {
    if (!currentTripId) {
        showToast('Select a trip first', 'warning');
        return;
    }

    try {
        const res = await sessionFetch(`${API_BASE_URL}/trips/${currentTripId}/share/`, {
            method: 'POST',
            body: JSON.stringify({})
        });

        if (!res.ok) {
            const err = await safeJson(res);
            throw new Error(err.detail || err.error || err.__text || 'Failed to create share link');
        }

        const data = await res.json();
        const url = data.share_url || '';

        const shareInput = document.getElementById('share-link');
        if (shareInput) shareInput.value = url;

        await copyToClipboard(url);
        showToast('Share link copied to clipboard', 'success');
    } catch (err) {
        showToast(err.message || 'Failed to share trip', 'error');
    }
}

async function downloadBlob(url, filename) {
    const res = await sessionFetch(url, { method: 'GET' });
    if (!res.ok) throw new Error('Download failed');
    const blob = await res.blob();
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(blobUrl);
}

async function downloadTripPDF(tripId) {
    const normalized = asTripId(tripId);
    if (!normalized) {
        showToast('Select a trip first', 'warning');
        return;
    }
    try {
        await downloadBlob(`${API_BASE_URL}/trips/${normalized}/export_pdf/`, `trip_${normalized}.pdf`);
        showToast('PDF downloaded', 'success');
    } catch (err) {
        showToast(err.message || 'PDF export failed', 'error');
    }
}

async function downloadTripExcel(tripId) {
    const normalized = asTripId(tripId);
    if (!normalized) {
        showToast('Select a trip first', 'warning');
        return;
    }
    try {
        await downloadBlob(`${API_BASE_URL}/trips/${normalized}/export_excel/`, `trip_${normalized}.xlsx`);
        showToast('Excel downloaded', 'success');
    } catch (err) {
        showToast(err.message || 'Excel export failed', 'error');
    }
}

function exportCombinedPdf() {
    const trip = getCurrentTrip();
    if (!trip) {
        showToast('Select a trip first', 'warning');
        return;
    }

    const jsPDFCtor = window.jspdf?.jsPDF;
    if (!jsPDFCtor) {
        showToast('PDF library not loaded', 'error');
        return;
    }

    const doc = new jsPDFCtor({ orientation: 'p', unit: 'mm', format: 'a4' });
    const margin = 14;
    let y = 16;

    doc.setFontSize(18);
    doc.text(`Trip Report: ${trip.name}`, margin, y);
    y += 8;

    doc.setFontSize(11);
    doc.text(`Destination: ${trip.destination || '-'}`, margin, y);
    y += 6;
    doc.text(`Dates: ${formatDate(trip.start_date)} - ${formatDate(trip.end_date)}`, margin, y);
    y += 6;
    doc.text(`Budget: ${trip.budget ? `${getCurrencySymbol()}${trip.budget}` : 'N/A'}`, margin, y);
    y += 10;

    const itineraryRows = itineraryItems.map(item => [
        formatDate(item.date),
        formatTime(item.time),
        item.title || '',
        item.location || '',
        item.category || ''
    ]);

    if (doc.autoTable) {
        doc.autoTable({
            startY: y,
            head: [['Date', 'Time', 'Title', 'Location', 'Category']],
            body: itineraryRows.length ? itineraryRows : [['-', '-', 'No itinerary items', '-', '-']],
            styles: { fontSize: 9 }
        });

        const afterItinerary = doc.lastAutoTable?.finalY || y + 10;
        const expenseRows = expenses.map(exp => [
            formatDate(exp.date),
            exp.title || '',
            exp.category || '',
            `${getCurrencySymbol()}${parseFloat(exp.amount || 0).toFixed(2)}`
        ]);

        doc.autoTable({
            startY: afterItinerary + 10,
            head: [['Date', 'Title', 'Category', 'Amount']],
            body: expenseRows.length ? expenseRows : [['-', 'No expenses', '-', '-']],
            styles: { fontSize: 9 }
        });
    } else {
        doc.text('Itinerary:', margin, y);
        y += 6;
        itineraryRows.forEach(r => {
            doc.text(r.join(' | '), margin, y);
            y += 6;
            if (y > 280) { doc.addPage(); y = 16; }
        });

        y += 4;
        doc.text('Expenses:', margin, y);
        y += 6;
        expenses.forEach(exp => {
            doc.text(
                `${formatDate(exp.date)} | ${exp.title} | ${exp.category} | ${getCurrencySymbol()}${parseFloat(exp.amount || 0).toFixed(2)}`,
                margin,
                y
            );
            y += 6;
            if (y > 280) { doc.addPage(); y = 16; }
        });
    }

    doc.save(`trip_${trip.id}_full_report.pdf`);
    showToast('Combined PDF downloaded', 'success');
}

/* =========================================================
   12) Modal UI
========================================================= */
function closeAllModals() {
    document.querySelectorAll('.modal').forEach(modal => {
        modal.style.display = 'none';
        modal.setAttribute('aria-hidden', 'true');
    });
}

function openSignupModal() {
    closeAllModals();
    const modal = document.getElementById('signupModal');
    if (modal) {
        modal.style.display = 'flex';
        modal.setAttribute('aria-hidden', 'false');
    }
}

function openAddItemModal() {
    const existing = document.getElementById('addItemModal');
    if (existing) existing.remove();

    const html = `
        <div class="modal" id="addItemModal" aria-hidden="false">
            <div class="modal-content">
                <div class="modal-header">
                    <h3>Add Itinerary Item</h3>
                    <button class="close-modal" type="button" aria-label="Close">&times;</button>
                </div>
                <form id="addItemForm">
                    <div class="form-group">
                        <label for="item-title">Title *</label>
                        <input type="text" id="item-title" class="form-control" required>
                    </div>
                    <div class="form-group">
                        <label for="item-type">Category *</label>
                        <select id="item-type" class="form-control" required>
                            <option value="activity">Activity</option>
                            <option value="flight">Flight</option>
                            <option value="hotel">Hotel</option>
                            <option value="restaurant">Restaurant</option>
                            <option value="transport">Transport</option>
                            <option value="other">Other</option>
                        </select>
                    </div>
                    <div class="form-row">
                        <div class="form-group">
                            <label for="item-date">Date *</label>
                            <input type="date" id="item-date" class="form-control" required>
                        </div>
                        <div class="form-group">
                            <label for="item-time">Time</label>
                            <input type="time" id="item-time" class="form-control">
                        </div>
                    </div>
                    <div class="form-group">
                        <label for="item-location">Location</label>
                        <input type="text" id="item-location" class="form-control">
                    </div>
                    <div class="form-group">
                        <label for="item-description">Description</label>
                        <textarea id="item-description" class="form-control" rows="3"></textarea>
                    </div>
                    <button type="submit" class="btn btn-primary">Add Item</button>
                </form>
            </div>
        </div>
    `;
    document.body.insertAdjacentHTML('beforeend', html);
    const modal = document.getElementById('addItemModal');
    if (modal) modal.style.display = 'flex';

    const today = new Date().toISOString().split('T')[0];
    const dateInput = document.getElementById('item-date');
    if (dateInput) dateInput.value = today;

    document.getElementById('addItemForm')?.addEventListener('submit', handleAddItem);
    modal?.addEventListener('click', e => {
        if (e.target === modal) modal.remove();
    });
    modal?.querySelector('.close-modal')?.addEventListener('click', () => modal.remove());
}

function openAddExpenseModal() {
    const existing = document.getElementById('addExpenseModal');
    if (existing) existing.remove();

    const html = `
        <div class="modal" id="addExpenseModal" aria-hidden="false">
            <div class="modal-content">
                <div class="modal-header">
                    <h3>Add Expense</h3>
                    <button class="close-modal" type="button" aria-label="Close">&times;</button>
                </div>
                <form id="addExpenseForm">
                    <div class="form-group">
                        <label for="expenseTitle">Title *</label>
                        <input type="text" id="expenseTitle" class="form-control" required>
                    </div>
                    <div class="form-group">
                        <label for="expenseAmount">Amount (${getCurrencySymbol()}) *</label>
                        <input type="number" id="expenseAmount" class="form-control" step="0.01" required>
                    </div>
                    <div class="form-group">
                        <label for="expenseCategory">Category *</label>
                        <select id="expenseCategory" class="form-control" required>
                            <option value="accommodation">Accommodation</option>
                            <option value="transportation">Transportation</option>
                            <option value="food">Food</option>
                            <option value="activities">Activities</option>
                            <option value="shopping">Shopping</option>
                            <option value="other">Other</option>
                        </select>
                    </div>
                    <div class="form-group">
                        <label for="expenseDate">Date *</label>
                        <input type="date" id="expenseDate" class="form-control" required>
                    </div>
                    <div class="form-group">
                        <label for="expenseNotes">Notes</label>
                        <textarea id="expenseNotes" class="form-control" rows="3"></textarea>
                    </div>
                    <button type="submit" class="btn btn-primary">Add Expense</button>
                </form>
            </div>
        </div>
    `;
    document.body.insertAdjacentHTML('beforeend', html);
    const modal = document.getElementById('addExpenseModal');
    if (modal) modal.style.display = 'flex';

    const today = new Date().toISOString().split('T')[0];
    const dateInput = document.getElementById('expenseDate');
    if (dateInput) dateInput.value = today;

    document.getElementById('addExpenseForm')?.addEventListener('submit', handleAddExpense);
    modal?.addEventListener('click', e => {
        if (e.target === modal) modal.remove();
    });
    modal?.querySelector('.close-modal')?.addEventListener('click', () => modal.remove());
}

/* =========================================================
   13) Past Trips
========================================================= */
function displayPastTrips() {
    const list = document.getElementById('past-trips-list');
    if (!list) return;

    const past = trips.filter(t => {
        const end = new Date(t.end_date);
        return !Number.isNaN(end.getTime()) && end < new Date();
    });

    if (!past.length) {
        list.innerHTML = '<p style="text-align:center; padding:20px; color:var(--text-secondary);">No past trips yet.</p>';
        return;
    }

    list.innerHTML = past.map(t => `
        <div class="past-trip-card">
            <h3>${escapeHtml(t.name || 'Unnamed Trip')}</h3>
            <p>${escapeHtml(t.destination || 'No destination')} • ${formatDate(t.start_date)} - ${formatDate(t.end_date)}</p>
        </div>
    `).join('');
}

/* =========================================================
   14) Theme / Currency / Dropdowns
========================================================= */
function initTheme() {
    const saved = localStorage.getItem('wonderlust_theme') || 'light';
    const body = document.body;
    const icon = document.getElementById('themeIcon');

    body.classList.toggle('dark-mode', saved === 'dark');

    if (icon) {
        icon.classList.toggle('fa-sun', saved === 'dark');
        icon.classList.toggle('fa-moon', saved !== 'dark');
    }
}

function toggleTheme() {
    const body = document.body;
    const icon = document.getElementById('themeIcon');
    const isDark = !body.classList.contains('dark-mode');

    body.classList.toggle('dark-mode', isDark);
    localStorage.setItem('wonderlust_theme', isDark ? 'dark' : 'light');

    if (icon) {
        icon.classList.toggle('fa-sun', isDark);
        icon.classList.toggle('fa-moon', !isDark);
    }
}

function initCurrency() {
    const sel = document.getElementById('currency-select');
    if (!sel) return;

    const supported = ['USD', 'EUR', 'GBP', 'JPY', 'CAD', 'AUD', 'INR'];
    if (supported.includes(currentCurrency)) {
        sel.value = currentCurrency;
        document.getElementById('custom-currency-input')?.style.setProperty('display', 'none');
    } else {
        sel.value = 'other';
        document.getElementById('custom-currency-input')?.style.setProperty('display', 'block');
        const custom = document.getElementById('custom-currency');
        if (custom) custom.value = currentCurrency;
    }
}

function handleCurrencyChange() {
    const sel = document.getElementById('currency-select');
    if (!sel) return;

    if (sel.value === 'other') {
        document.getElementById('custom-currency-input')?.style.setProperty('display', 'block');
        return;
    }

    currentCurrency = sel.value;
    localStorage.setItem(LS_CURRENCY_KEY, currentCurrency);
    document.getElementById('custom-currency-input')?.style.setProperty('display', 'none');
    displayExpenses();
}

function handleCustomCurrency() {
    const custom = document.getElementById('custom-currency');
    const val = custom?.value.trim().toUpperCase() || '';
    if (!val) return;
    currentCurrency = val;
    localStorage.setItem(LS_CURRENCY_KEY, currentCurrency);
    displayExpenses();
}

function initOtherCategoryHandling() {
    // Kept for compatibility; no extra UI required right now.
}

function setupDropdowns() {
    document.querySelectorAll('.dropdown-toggle').forEach(toggle => {
        toggle.addEventListener('click', e => {
            e.preventDefault();
            e.stopPropagation();
            const menu = toggle.nextElementSibling;
            if (menu && menu.classList.contains('dropdown-menu')) {
                menu.classList.toggle('show');
            }
        });
    });

    window.addEventListener('click', () => {
        document.querySelectorAll('.dropdown-menu').forEach(menu => menu.classList.remove('show'));
    });
}

/* =========================================================
   15) Navigation
========================================================= */
function navigateToSection(id) {
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function switchTab(tabId) {
    document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));

    const activeContent = document.getElementById(tabId);
    if (activeContent) activeContent.classList.add('active');

    const activeTab = document.querySelector(`.tab[data-tab="${tabId}"]`);
    if (activeTab) activeTab.classList.add('active');

    if (tabId === 'map-view' && map) {
        setTimeout(() => map.invalidateSize(), 120);
    }
}

function showMainContent() {
    closeAllModals();
    const loginPage = document.getElementById('loginPage');
    const mainContent = document.getElementById('main-content');
    if (loginPage) loginPage.style.display = 'none';
    if (mainContent) mainContent.style.display = 'block';
}

function showLoginPage() {
    closeChatSocket();
    const loginPage = document.getElementById('loginPage');
    const mainContent = document.getElementById('main-content');
    if (mainContent) mainContent.style.display = 'none';
    if (loginPage) loginPage.style.display = 'block';
}

function setupNavigation() {
    document.querySelectorAll('.nav-link[data-section]').forEach(link => {
        link.addEventListener('click', e => {
            e.preventDefault();
            const section = link.getAttribute('data-section');
            document.querySelectorAll('.nav-link[data-section]').forEach(l => l.classList.remove('active'));
            link.classList.add('active');
            navigateToSection(section);

            if (currentUser && section === 'itinerary') {
                switchTab('current-trips');
            }
        });
    });
}

/* =========================================================
   16) Event Wiring
========================================================= */
function setupEventListeners() {
    document.getElementById('themeToggle')?.addEventListener('click', toggleTheme);
    document.getElementById('loginBtn')?.addEventListener('click', showLoginPage);
    document.getElementById('signupBtn')?.addEventListener('click', openSignupModal);
    document.getElementById('logoutBtn')?.addEventListener('click', logout);

    document.getElementById('loginForm')?.addEventListener('submit', handleLogin);
    document.getElementById('signupForm')?.addEventListener('submit', handleSignup);
    document.getElementById('tripForm')?.addEventListener('submit', handleCreateTrip);

    document.getElementById('createTripBtn')?.addEventListener('click', () => switchTab('create-trip'));
    document.getElementById('addItemBtn')?.addEventListener('click', () => currentTripId ? openAddItemModal() : showToast('Create a trip first', 'warning'));
    document.getElementById('add-expense-btn')?.addEventListener('click', () => currentTripId ? openAddExpenseModal() : showToast('Create a trip first', 'warning'));
    document.getElementById('deleteTripBtn')?.addEventListener('click', () => currentTripId ? deleteTrip(currentTripId) : showToast('Select a trip first', 'warning'));

    document.getElementById('shareTripBtn')?.addEventListener('click', shareCurrentTrip);
    document.getElementById('fetch-recommendations-btn')?.addEventListener('click', () => currentTripId ? fetchRecommendationsForTrip(currentTripId) : showToast('Select a trip first', 'warning'));

    document.getElementById('exportPdfBtn')?.addEventListener('click', () => downloadTripPDF(currentTripId));
    document.getElementById('exportExcelBtn')?.addEventListener('click', () => downloadTripExcel(currentTripId));

    document.getElementById('exportItineraryOnly')?.addEventListener('click', e => {
        e.preventDefault();
        downloadTripPDF(currentTripId);
    });

    document.getElementById('exportWithExpenses')?.addEventListener('click', e => {
        e.preventDefault();
        exportCombinedPdf();
    });

    document.getElementById('send-chat-btn')?.addEventListener('click', sendMessage);
    document.getElementById('clear-chat-btn')?.addEventListener('click', clearChat);
    document.getElementById('inviteUserBtn')?.addEventListener('click', inviteUser);

    document.getElementById('refreshAlertsBtn')?.addEventListener('click', () => refreshAlerts(true));
    document.getElementById('clearAlertsBtn')?.addEventListener('click', clearAlerts);

    document.getElementById('locate-me-btn')?.addEventListener('click', locateUser);
    document.getElementById('search-location-btn')?.addEventListener('click', searchLocation);
    document.getElementById('watchDemoBtn')?.addEventListener('click', () => navigateToSection('features'));
    document.getElementById('ctaSignupBtn')?.addEventListener('click', openSignupModal);
    document.getElementById('homeLink')?.addEventListener('click', e => {
        e.preventDefault();
        window.scrollTo({ top: 0, behavior: 'smooth' });
    });

    document.getElementById('goToSignup')?.addEventListener('click', e => {
        e.preventDefault();
        openSignupModal();
    });

    document.getElementById('switchToLogin')?.addEventListener('click', e => {
        e.preventDefault();
        closeAllModals();
        showLoginPage();
    });

    document.getElementById('loginPage')?.addEventListener('click', e => {
        if (e.target.classList.contains('login-page')) showLoginPage();
    });

    document.querySelectorAll('.tab').forEach(tab => {
        tab.addEventListener('click', () => switchTab(tab.dataset.tab));
    });

    document.querySelectorAll('.map-style-btn').forEach(btn => {
        btn.addEventListener('click', () => changeMapStyle(btn.dataset.style));
    });

    const chatInput = document.getElementById('chat-input');
    chatInput?.addEventListener('keypress', e => {
        if (e.key === 'Enter') {
            e.preventDefault();
            sendMessage();
        }
    });

    const searchInput = document.getElementById('search-location');
    searchInput?.addEventListener('keypress', e => {
        if (e.key === 'Enter') {
            e.preventDefault();
            searchLocation();
        }
    });

    document.addEventListener('click', e => {
        const signupModal = document.getElementById('signupModal');
        if (signupModal && e.target === signupModal) closeAllModals();

        const addItemModal = document.getElementById('addItemModal');
        if (addItemModal && e.target === addItemModal) addItemModal.remove();

        const addExpenseModal = document.getElementById('addExpenseModal');
        if (addExpenseModal && e.target === addExpenseModal) addExpenseModal.remove();
    });

    document.querySelector('.close-modal')?.addEventListener('click', closeAllModals);

    document.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
            const activeModal = document.querySelector('.modal[style*="display: flex"]');
            if (activeModal && activeModal.id === 'signupModal') return;
        }
    });

    window.addEventListener('click', e => {
        const signupModal = document.getElementById('signupModal');
        if (signupModal && e.target === signupModal) closeAllModals();

        document.querySelectorAll('.dropdown-menu.show').forEach(menu => {
            if (!menu.contains(e.target) && !e.target.classList.contains('dropdown-toggle')) {
                menu.classList.remove('show');
            }
        });
    });
}

/* =========================================================
   17) Misc / Compatibility Wrappers
========================================================= */
function addAlert(type, message) {
    alerts.push({ type, message });
    writeJSON(LS_ALERTS_KEY, alerts);
    displayAlerts();
}

function displayCollaborators() {
    // Removed from UI, kept as a harmless compatibility stub.
}

function openTripById(tripId) {
    return setCurrentTrip(tripId);
}

/* =========================================================
   18) Load / Render Helpers for External Use
========================================================= */
function loadChat() {
    return pollChat();
}

function tMessage(message) {
    appendChatMessage(message);
}

async function askAI() {
    const input = document.getElementById("ai-input");
    const message = input.value.trim();
    if (!message) return;

    const container = document.getElementById("ai-chat-container");

    // 👤 User message
    container.innerHTML += `
        <div class="ai-msg ai-user">${message}</div>
    `;

    input.value = "";

    // 🤖 Loading
    const loadingId = "loading-" + Date.now();
    container.innerHTML += `
        <div id="${loadingId}" class="ai-msg ai-bot">Typing...</div>
    `;

    container.scrollTop = container.scrollHeight;

    try {
        const res = await fetch("/api/ai-chat/", {
            method: "POST",
            credentials: "include",
            headers: {
                "Content-Type": "application/json",
                "X-CSRFToken": getCookie("csrftoken")
            },
            body: JSON.stringify({
                message: message,
                trip: currentTripId
            })
        });

        const data = await res.json();

        document.getElementById(loadingId).remove();

        function formatAIResponse(text) {
            return text
                .replace(/\*\*(.*?)\*\*/g, "<b>$1</b>")   // bold
                .replace(/\* (.*?)/g, "<li>$1</li>")      // bullets
                .replace(/\n\n/g, "<br><br>")
                .replace(/\n/g, "<br>")
                .replace(/(<li>.*<\/li>)/g, "<ul>$1</ul>");
        }

        // ✅ THIS WAS MISSING
        container.innerHTML += `
            <div class="ai-msg ai-bot">${formatAIResponse(data.reply)}</div>
        `;

    } catch (err) {
        document.getElementById(loadingId).innerText = "Error...";
    }

    container.scrollTop = container.scrollHeight;
}