import { renderNav, renderFooter } from "../nav.js";
import { createEl } from "../utils/dom.js";
import { bindPasswordToggle, initAccessibleForm } from "../utils/forms.js";

renderNav();
renderFooter();

const TOKEN_STORAGE_KEY = "trustaid_dev_token";
const TOPIC_LABELS = {
  general: "General",
  ngo_correction: "NGO Correction",
  bug_report: "Bug Report",
  data_source: "Data Source",
  partnership: "Partnership",
};
const STATUS_LABELS = {
  new: "New",
  in_review: "In Review",
  resolved: "Resolved",
};

// ─── DOM Refs ─────────────────────────────────────────────────────────────────
const authLoadingEl    = document.getElementById("auth-loading");
const authViewEl       = document.getElementById("auth-view");
const authHeadingEl    = document.getElementById("auth-heading");
const tabSignin        = document.getElementById("tab-signin");
const tabRegister      = document.getElementById("tab-register");
const panelSignin      = document.getElementById("panel-signin");
const panelRegister    = document.getElementById("panel-register");

const signinForm       = document.getElementById("signin-form");
const signinSubmit     = document.getElementById("signin-submit");
const signinStatus     = document.getElementById("signin-status");
const registerForm     = document.getElementById("register-form");
const registerSubmit   = document.getElementById("register-submit");
const registerStatus   = document.getElementById("register-status");
const otpForm          = document.getElementById("otp-form");
const otpLead          = document.getElementById("otp-lead");
const otpCodeInput     = document.getElementById("otp-code");
const otpSubmit        = document.getElementById("otp-submit");
const otpResendBtn     = document.getElementById("otp-resend-btn");
const otpBackBtn       = document.getElementById("otp-back-btn");
const otpStatus        = document.getElementById("otp-status");
const googleSigninBtn  = document.getElementById("google-signin-btn");
const googleSigninNote = document.getElementById("google-signin-note");
const googleStatus     = document.getElementById("google-status");

// Username Prompt Dialog (Google Sign-In)
const usernameDialog   = document.getElementById("username-dialog");
const usernameForm     = document.getElementById("username-form");
const usernameInput    = document.getElementById("username-input");
const usernameSaveBtn  = document.getElementById("username-save-btn");
const usernameSkipBtn  = document.getElementById("username-skip-btn");
const usernameStatus   = document.getElementById("username-status");

// Standard User Profile View
const profileView      = document.getElementById("profile-view");
const memberAvatarEl   = document.getElementById("member-avatar");
const memberNameEl     = document.getElementById("member-name");
const memberEmailEl    = document.getElementById("member-email");
const memberProvidersEl = document.getElementById("member-providers");
const memberJoinedEl   = document.getElementById("member-joined");
const memberLastLoginEl = document.getElementById("member-last-login");
const memberMsgsEl     = document.getElementById("member-messages-list");
const memberSignoutBtn = document.getElementById("member-signout-btn");

// Developer Dashboard View (manudeephegde8@gmail.com only)
const dashboardView    = document.getElementById("dashboard-view");
const userLabelEl      = document.getElementById("dev-user-label");
const rolePillEl       = document.getElementById("dev-role-pill");
const refreshBtn       = document.getElementById("refresh-btn");
const signoutBtn       = document.getElementById("signout-btn");

const kpiMsgNew        = document.getElementById("kpi-msg-new");
const kpiMsgSub        = document.getElementById("kpi-msg-sub");
const kpiNgoTotal      = document.getElementById("kpi-ngo-total");
const kpiNgoSub        = document.getElementById("kpi-ngo-sub");
const kpiDevUsers      = document.getElementById("kpi-dev-users");
const kpiUsersSub      = document.getElementById("kpi-users-sub");
const kpiMlState       = document.getElementById("kpi-ml-state");
const kpiQueueSub      = document.getElementById("kpi-queue-sub");

const filterWrap       = document.getElementById("status-filters");
const searchForm       = document.getElementById("inbox-search-form");
const searchInput      = document.getElementById("inbox-search-input");
const noticeEl         = document.getElementById("dashboard-notice");
const messagesList     = document.getElementById("messages-list");
const telemetryGrid    = document.getElementById("telemetry-grid");

let activeStatusFilter = "";
let activeQuery = "";

initAccessibleForm(signinForm);
initAccessibleForm(registerForm);
initAccessibleForm(otpForm);
initAccessibleForm(usernameForm);
bindPasswordToggle(document.getElementById("signin-pw-toggle"), document.getElementById("signin-password"));
bindPasswordToggle(document.getElementById("reg-pw-toggle"), document.getElementById("reg-password"));

// ─── Token & Fetch Helpers ────────────────────────────────────────────────────
function getToken() {
  try { return localStorage.getItem(TOKEN_STORAGE_KEY) || ""; } catch { return ""; }
}

function setToken(token) {
  try {
    if (token) localStorage.setItem(TOKEN_STORAGE_KEY, token);
    else localStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch { /* ignore storage errors */ }
}

async function apiFetch(url, options = {}) {
  const token = getToken();
  const headers = {
    ...(options.body ? { "Content-Type": "application/json" } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(options.headers || {}),
  };
  const res = await fetch(url, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && token) {
    setToken("");
    showAuthView("signin", "Session expired. Please sign in again.");
  }
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function showBanner(el, text, isError = false) {
  if (!text) {
    el.hidden = true;
    return;
  }
  el.textContent = text;
  el.className = `alert-banner ${isError ? "is-error" : "is-success"}`;
  el.hidden = false;
}

function formatDate(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
}

function initialsFrom(name, email) {
  const parts = String(name || email || "U").trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return String(parts[0] || "U").slice(0, 2).toUpperCase();
}

// ─── View Switching ───────────────────────────────────────────────────────────
function switchAuthTab(mode) {
  const isRegister = mode === "register";
  tabSignin.setAttribute("aria-selected", String(!isRegister));
  tabRegister.setAttribute("aria-selected", String(isRegister));
  panelSignin.hidden = isRegister;
  panelRegister.hidden = !isRegister;
  authHeadingEl.textContent = isRegister ? "Create CauseConnect Account" : "Sign in to CauseConnect";
  showBanner(signinStatus, "");
  showBanner(registerStatus, "");
}

function showAuthView(mode = "signin", notice = "") {
  authLoadingEl.hidden = true;
  dashboardView.hidden = true;
  profileView.hidden = true;
  authViewEl.hidden = false;
  document.title = "Sign In — CauseConnect";
  switchAuthTab(mode);
  if (notice) showBanner(signinStatus, notice, true);
}

tabSignin.addEventListener("click", () => switchAuthTab("signin"));
tabRegister.addEventListener("click", () => switchAuthTab("register"));

function getSafeNextUrl() {
  const next = new URLSearchParams(location.search).get("next") || "";
  if (next.startsWith("/") && !next.startsWith("//")) return next;
  return "";
}

function promptUsernameIfNeeded(user) {
  if (!user?.needsUsername || !usernameDialog) return Promise.resolve();
  return new Promise((resolve) => {
    showBanner(usernameStatus, "");
    usernameInput.value = user.name || "";
    let settled = false;
    const onSubmit = async (e) => {
      e.preventDefault();
      showBanner(usernameStatus, "");
      if (!usernameForm.reportValidity()) {
        usernameForm.querySelector(":invalid")?.focus();
        return;
      }
      await submitName(usernameInput.value.trim());
    };

    const onSkip = async () => {
      const fallback = (usernameInput.value || user.name || user.email?.split("@")[0] || "Member").trim();
      await submitName(fallback.length >= 2 ? fallback : "Member");
    };

    const onCancel = (e) => {
      e.preventDefault();
      onSkip();
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      usernameForm.removeEventListener("submit", onSubmit);
      usernameSkipBtn.removeEventListener("click", onSkip);
      usernameDialog.removeEventListener("cancel", onCancel);
      if (usernameDialog.open) usernameDialog.close();
      resolve();
    };

    const submitName = async (chosenName) => {
      usernameSaveBtn.disabled = true;
      usernameSkipBtn.disabled = true;
      try {
        await apiFetch("/api/admin/auth/profile", {
          method: "PATCH",
          body: JSON.stringify({ name: chosenName }),
        });
        finish();
      } catch (err) {
        showBanner(usernameStatus, `❌ ${err.message}`, true);
      } finally {
        usernameSaveBtn.disabled = false;
        usernameSkipBtn.disabled = false;
      }
    };

    usernameForm.addEventListener("submit", onSubmit);
    usernameSkipBtn.addEventListener("click", onSkip);
    usernameDialog.addEventListener("cancel", onCancel);

    if (typeof usernameDialog.showModal === "function") {
      usernameDialog.showModal();
      usernameInput.focus();
      usernameInput.select();
    } else {
      finish();
    }
  });
}

async function finishAuth(token, user = null) {
  setToken(token);
  if (user?.needsUsername) {
    await promptUsernameIfNeeded(user);
  }
  const nextUrl = getSafeNextUrl();
  if (nextUrl) {
    location.replace(nextUrl);
    return;
  }
  await loadAccount();
}

// ─── Auth Forms ───────────────────────────────────────────────────────────────
signinForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  showBanner(signinStatus, "");
  if (!signinForm.reportValidity()) {
    signinForm.querySelector(":invalid")?.focus();
    return;
  }

  signinSubmit.disabled = true;
  signinSubmit.textContent = "Signing in...";
  try {
    const data = await fetch("/api/admin/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: signinForm.elements.email.value.trim(),
        password: signinForm.elements.password.value,
      }),
    }).then(async (r) => {
      const json = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(json.error || "Sign in failed.");
      return json;
    });

    signinForm.reset();
    await finishAuth(data.token);
  } catch (err) {
    showBanner(signinStatus, `❌ ${err.message}`, true);
  } finally {
    signinSubmit.disabled = false;
    signinSubmit.textContent = "Sign in";
  }
});

let pendingOtpEmail = "";

registerForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  showBanner(registerStatus, "");
  if (!registerForm.reportValidity()) {
    registerForm.querySelector(":invalid")?.focus();
    return;
  }

  const submittedEmail = registerForm.elements.email.value.trim().toLowerCase();
  registerSubmit.disabled = true;
  registerSubmit.textContent = "Sending code...";
  try {
    const data = await fetch("/api/admin/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: registerForm.elements.name.value.trim(),
        email: submittedEmail,
        password: registerForm.elements.password.value,
      }),
    }).then(async (r) => {
      const json = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(json.error || "Registration failed.");
      return json;
    });

    if (data.otpRequired) {
      pendingOtpEmail = data.email || submittedEmail;
      registerForm.hidden = true;
      otpForm.hidden = false;
      otpLead.textContent = `Enter the 6-digit verification code sent to ${pendingOtpEmail}.`;
      showBanner(otpStatus, data.message || "Verification code sent.", false);
      otpCodeInput.value = "";
      otpCodeInput.focus();
      return;
    }

    registerForm.reset();
    await finishAuth(data.token);
  } catch (err) {
    showBanner(registerStatus, `❌ ${err.message}`, true);
  } finally {
    registerSubmit.disabled = false;
    registerSubmit.textContent = "Create account";
  }
});

otpForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  showBanner(otpStatus, "");
  if (!otpForm.reportValidity()) {
    otpForm.querySelector(":invalid")?.focus();
    return;
  }

  otpSubmit.disabled = true;
  otpSubmit.textContent = "Verifying...";
  try {
    const res = await fetch("/api/admin/auth/verify-otp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: pendingOtpEmail,
        otp: otpCodeInput.value.trim(),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Verification failed.");

    registerForm.reset();
    otpForm.reset();
    otpForm.hidden = true;
    registerForm.hidden = false;
    pendingOtpEmail = "";
    await finishAuth(data.token);
  } catch (err) {
    showBanner(otpStatus, `❌ ${err.message}`, true);
  } finally {
    otpSubmit.disabled = false;
    otpSubmit.textContent = "Verify & Create Account";
  }
});

otpResendBtn.addEventListener("click", async () => {
  if (!pendingOtpEmail) return;
  showBanner(otpStatus, "");
  otpResendBtn.disabled = true;
  otpResendBtn.textContent = "Sending...";
  try {
    const res = await fetch("/api/admin/auth/resend-otp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: pendingOtpEmail }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Could not resend code.");
    showBanner(otpStatus, data.message || "New code sent.", false);
  } catch (err) {
    showBanner(otpStatus, `❌ ${err.message}`, true);
  } finally {
    otpResendBtn.disabled = false;
    otpResendBtn.textContent = "Resend code";
  }
});

otpBackBtn.addEventListener("click", () => {
  otpForm.hidden = true;
  registerForm.hidden = false;
  showBanner(otpStatus, "");
  showBanner(registerStatus, "");
  registerForm.elements.email.focus();
});

// ─── Google Sign-In ───────────────────────────────────────────────────────────
let googleInitialized = false;

async function handleGoogleCredential(response) {
  showBanner(googleStatus, "");
  if (!response?.credential) {
    showBanner(googleStatus, "❌ Google sign-in did not return a credential.", true);
    return;
  }
  try {
    const res = await fetch("/api/admin/auth/google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: response.credential }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Google sign-in failed.");
    await finishAuth(data.token, data.user);
  } catch (err) {
    showBanner(googleStatus, `❌ ${err.message}`, true);
  }
}

function loadGoogleGsiScript() {
  if (window.google?.accounts?.id) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const existing = document.querySelector('script[src="https://accounts.google.com/gsi/client"]');
    if (existing) {
      existing.addEventListener("load", resolve, { once: true });
      existing.addEventListener("error", () => reject(new Error("Failed to load Google Sign-In.")), { once: true });
      return;
    }
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.defer = true;
    script.onload = resolve;
    script.onerror = () => reject(new Error("Failed to load Google Sign-In."));
    document.head.appendChild(script);
  });
}

async function initGoogleSignIn() {
  if (googleInitialized || !googleSigninBtn) return;
  try {
    const statusRes = await fetch("/api/admin/status");
    const status = await statusRes.json().catch(() => ({}));
    const clientId = String(status?.googleClientId || "").trim();
    if (!clientId) {
      googleSigninNote.textContent = "Google Sign-In is ready — add GOOGLE_CLIENT_ID in .env to display the Google button.";
      googleSigninNote.hidden = false;
      return;
    }

    await loadGoogleGsiScript();
    window.google.accounts.id.initialize({
      client_id: clientId,
      callback: handleGoogleCredential,
    });
    googleSigninBtn.innerHTML = "";
    window.google.accounts.id.renderButton(googleSigninBtn, {
      theme: "outline",
      size: "large",
      shape: "pill",
      text: "continue_with",
      width: 300,
    });
    googleSigninNote.hidden = true;
    googleInitialized = true;
  } catch (err) {
    googleSigninNote.textContent = err.message || "Google Sign-In unavailable.";
    googleSigninNote.hidden = false;
  }
}

function handleSignout() {
  setToken("");
  renderNav();
  renderFooter();
  showAuthView("signin", "");
}

signoutBtn.addEventListener("click", handleSignout);
memberSignoutBtn.addEventListener("click", handleSignout);

// ─── Render Standard Member Profile View ──────────────────────────────────────
function renderMemberProfile(user, myMessages) {
  authLoadingEl.hidden = true;
  authViewEl.hidden = true;
  dashboardView.hidden = true;
  profileView.hidden = false;
  document.title = `${user.name || "Your Profile"} — CauseConnect`;

  memberAvatarEl.textContent = initialsFrom(user.name, user.email);
  memberNameEl.textContent = user.name || "CauseConnect Member";
  memberEmailEl.textContent = user.email || "";
  if (memberProvidersEl) {
    const labels = (user.authProviders || ["password"]).map((p) => (p === "google" ? "Google" : "Email"));
    memberProvidersEl.textContent = [...new Set(labels)].join(" · ");
  }
  memberJoinedEl.textContent = formatDate(user.createdAt);
  memberLastLoginEl.textContent = formatDate(user.lastLoginAt);

  memberMsgsEl.innerHTML = "";
  if (!myMessages.length) {
    memberMsgsEl.appendChild(
      createEl("p", "muted", "You have not submitted any contact inquiries with this email yet.")
    );
    return;
  }

  myMessages.forEach((msg) => {
    const card = createEl("article", "msg-card");
    const head = createEl("div", "msg-head");

    const meta = createEl("div", "msg-meta");
    meta.appendChild(createEl("span", "", formatDate(msg.createdAt)));
    if (msg.ngoName) meta.appendChild(createEl("span", "", `· NGO: ${msg.ngoName}`));
    head.appendChild(meta);

    const badges = createEl("div", "msg-badges");
    badges.appendChild(createEl("span", "msg-topic-pill", TOPIC_LABELS[msg.topic] || msg.topic || "General"));
    badges.appendChild(createEl("span", `msg-status-pill status-${msg.status || "new"}`, STATUS_LABELS[msg.status] || msg.status));
    head.appendChild(badges);

    card.appendChild(head);
    card.appendChild(createEl("p", "msg-body", msg.message || ""));
    memberMsgsEl.appendChild(card);
  });
}

// ─── Render Developer Dashboard (Owner Only) ──────────────────────────────────
function renderMessages(messages) {
  messagesList.innerHTML = "";
  if (!messages.length) {
    const empty = createEl("div", "card muted", "No contact messages match the current filter.");
    messagesList.appendChild(empty);
    return;
  }

  messages.forEach((msg) => {
    const card = createEl("article", "msg-card");
    const head = createEl("div", "msg-head");

    const info = createEl("div");
    info.appendChild(createEl("h3", "msg-sender", msg.name || "Unknown sender"));
    const meta = createEl("div", "msg-meta");
    const mail = document.createElement("a");
    mail.href = `mailto:${msg.email || ""}`;
    mail.textContent = msg.email || "";
    meta.appendChild(mail);
    if (msg.ngoName) meta.appendChild(createEl("span", "", `· NGO: ${msg.ngoName}`));
    if (msg.createdAt) meta.appendChild(createEl("span", "", `· ${formatDate(msg.createdAt)}`));
    info.appendChild(meta);
    head.appendChild(info);

    const badges = createEl("div", "msg-badges");
    badges.appendChild(createEl("span", "msg-topic-pill", TOPIC_LABELS[msg.topic] || msg.topic || "General"));
    badges.appendChild(createEl("span", `msg-status-pill status-${msg.status || "new"}`, STATUS_LABELS[msg.status] || msg.status));
    head.appendChild(badges);
    card.appendChild(head);

    card.appendChild(createEl("p", "msg-body", msg.message || ""));

    if (msg.reviewedBy) {
      const when = msg.reviewedAt ? ` on ${formatDate(msg.reviewedAt)}` : "";
      card.appendChild(createEl("p", "muted", `Last updated by ${msg.reviewedBy}${when}`));
    }

    const triage = createEl("div", "msg-triage-row");

    const statusWrap = createEl("div", "msg-triage-field");
    const statusLabel = createEl("label", "", "Status");
    const selectId = `status-${msg._id}`;
    statusLabel.htmlFor = selectId;
    const select = document.createElement("select");
    select.id = selectId;
    for (const [val, label] of Object.entries(STATUS_LABELS)) {
      const opt = document.createElement("option");
      opt.value = val;
      opt.textContent = label;
      if ((msg.status || "new") === val) opt.selected = true;
      select.appendChild(opt);
    }
    statusWrap.append(statusLabel, select);
    triage.appendChild(statusWrap);

    const notesWrap = createEl("div", "msg-triage-field");
    const notesLabel = createEl("label", "", "Developer notes");
    const notesId = `notes-${msg._id}`;
    notesLabel.htmlFor = notesId;
    const notesEl = document.createElement("textarea");
    notesEl.id = notesId;
    notesEl.rows = 1;
    notesEl.placeholder = "Add internal review notes...";
    notesEl.value = msg.devNotes || "";
    notesWrap.append(notesLabel, notesEl);
    triage.appendChild(notesWrap);

    const btns = createEl("div", "msg-triage-btns");
    const saveBtn = createEl("button", "btn btn-primary", "Save");
    saveBtn.type = "button";
    saveBtn.addEventListener("click", async () => {
      saveBtn.disabled = true;
      saveBtn.textContent = "Saving...";
      try {
        await apiFetch(`/api/admin/messages/${encodeURIComponent(msg._id)}`, {
          method: "PATCH",
          body: JSON.stringify({ status: select.value, devNotes: notesEl.value }),
        });
        showBanner(noticeEl, `✓ Updated message from ${msg.name}.`, false);
        await loadMessagesOnly();
      } catch (err) {
        showBanner(noticeEl, `❌ ${err.message}`, true);
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = "Save";
      }
    });

    const delBtn = createEl("button", "btn btn-ghost", "Delete");
    delBtn.type = "button";
    delBtn.addEventListener("click", async () => {
      delBtn.disabled = true;
      try {
        await apiFetch(`/api/admin/messages/${encodeURIComponent(msg._id)}`, { method: "DELETE" });
        showBanner(noticeEl, `Deleted message from ${msg.name}.`, false);
        await loadDashboard();
      } catch (err) {
        showBanner(noticeEl, `❌ ${err.message}`, true);
        delBtn.disabled = false;
      }
    });

    btns.append(saveBtn, delBtn);
    triage.appendChild(btns);
    card.appendChild(triage);
    messagesList.appendChild(card);
  });
}

function renderTelemetry(system) {
  telemetryGrid.innerHTML = "";
  const chips = [
    `MongoDB: ${system.mongodb || "unknown"}`,
    `Python ML: ${system.pythonMl?.modelsLoaded ? "Ready (8001)" : "Unavailable"}`,
    `Scraped OK: ${system.enrichment?.scrapedSuccess ?? 0}`,
    `Scrape Failed: ${system.enrichment?.scrapedFailed ?? 0}`,
    `Avg Trust Score: ${system.enrichment?.avgTrustScore ?? "—"}/100`,
  ];
  const providers = system.enrichment?.scoringProviders || {};
  for (const [prov, count] of Object.entries(providers)) {
    chips.push(`${prov}: ${count}`);
  }
  chips.forEach((txt) => telemetryGrid.appendChild(createEl("span", "telemetry-chip", txt)));
}

async function loadMessagesOnly() {
  const qs = new URLSearchParams();
  if (activeStatusFilter) qs.set("status", activeStatusFilter);
  if (activeQuery) qs.set("q", activeQuery);
  const data = await apiFetch(`/api/admin/messages${qs.toString() ? `?${qs}` : ""}`);
  renderMessages(data.messages || []);
}

async function loadDashboard() {
  const data = await apiFetch("/api/admin/dashboard");
  authLoadingEl.hidden = true;
  authViewEl.hidden = true;
  profileView.hidden = true;
  dashboardView.hidden = false;
  document.title = "Developer Dashboard — CauseConnect";

  userLabelEl.textContent = `${data.user.name} (${data.user.email})`;
  rolePillEl.textContent = data.user.role || "admin";

  kpiMsgNew.textContent = String(data.messageStats?.new ?? 0);
  kpiMsgSub.textContent = `${data.messageStats?.in_review ?? 0} in review · ${data.messageStats?.total ?? 0} total`;

  const enr = data.system?.enrichment || {};
  kpiNgoTotal.textContent = String(enr.scrapedSuccess ?? 0);
  kpiNgoSub.textContent = `${enr.withHeroImage ?? 0} with photo · ${enr.avgTrustScore ?? "—"} avg score`;

  const memberCount = Number(data.system?.memberUsersCount ?? 0);
  const adminCount = Number(data.system?.adminCount ?? 0);
  kpiDevUsers.textContent = String(memberCount);
  kpiUsersSub.textContent = `${memberCount} ${memberCount === 1 ? "member" : "members"} · ${adminCount} admin`;

  const mlReady = Boolean(data.system?.pythonMl?.modelsLoaded);
  kpiMlState.textContent = mlReady ? "Ready" : "Offline";
  const q = data.system?.queue || {};
  kpiQueueSub.textContent = `${q.queued ?? 0} queued · ${q.activeWorkers ?? 0} active`;

  renderTelemetry(data.system || {});
  if (activeStatusFilter || activeQuery) {
    await loadMessagesOnly();
  } else {
    renderMessages(data.messages || []);
  }
}

async function loadAccount() {
  let me = await apiFetch("/api/admin/auth/me");
  if (me.user?.needsUsername) {
    await promptUsernameIfNeeded(me.user);
    me = await apiFetch("/api/admin/auth/me");
  }
  renderNav();
  renderFooter();
  if (me.user?.canAccessDevDashboard) {
    await loadDashboard();
  } else {
    renderMemberProfile(me.user, me.myMessages || []);
  }
}

filterWrap.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-status]");
  if (!btn) return;
  activeStatusFilter = btn.dataset.status || "";
  filterWrap.querySelectorAll("button").forEach((b) => {
    b.setAttribute("aria-pressed", String(b === btn));
  });
  loadMessagesOnly().catch((err) => showBanner(noticeEl, `❌ ${err.message}`, true));
});

searchForm.addEventListener("submit", (e) => {
  e.preventDefault();
  activeQuery = searchInput.value.trim();
  loadMessagesOnly().catch((err) => showBanner(noticeEl, `❌ ${err.message}`, true));
});

refreshBtn.addEventListener("click", () => {
  showBanner(noticeEl, "");
  loadDashboard().catch((err) => showBanner(noticeEl, `❌ ${err.message}`, true));
});

// Boot session check
(async () => {
  initGoogleSignIn();
  if (!getToken()) {
    showAuthView("signin", "");
    return;
  }
  try {
    await loadAccount();
  } catch {
    setToken("");
    showAuthView("signin", "");
  }
})();
