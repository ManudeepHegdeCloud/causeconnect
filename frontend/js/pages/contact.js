import { renderNav, renderFooter } from "../nav.js";
import { createEl } from "../utils/dom.js";
import { initAccessibleForm } from "../utils/forms.js";

renderNav();
renderFooter();

const form = document.getElementById("contact-form");
const submitBtn = document.getElementById("contact-submit");
const statusEl = document.getElementById("contact-status");

initAccessibleForm(form);

function showStatus(text, isError = false) {
  statusEl.textContent = text;
  statusEl.className = `alert-banner ${isError ? "is-error" : "is-success"}`;
  statusEl.hidden = false;
}

// Hide the public contact form if signed in as the developer owner; prefill for ordinary members
(async () => {
  let token = "";
  try { token = localStorage.getItem("trustaid_dev_token") || ""; } catch { /* ignore */ }
  if (!token) return;
  try {
    const res = await fetch("/api/admin/auth/me", {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return;
    const { user } = await res.json();
    if (user?.canAccessDevDashboard) {
      const card = form.closest(".card");
      if (card) {
        card.innerHTML = "";
        card.appendChild(createEl("h2", "", "Signed in as Developer"));
        card.appendChild(
          createEl(
            "p",
            "muted",
            `You are currently signed in as ${user.email}. Review incoming contact submissions directly from the Dev Dashboard inbox.`
          )
        );
        const btn = createEl("a", "btn btn-primary", "Open Dev Dashboard Inbox");
        btn.href = "/pages/admin.html";
        btn.style.marginTop = "12px";
        card.appendChild(btn);
      }
      return;
    }
    if (user?.name && !form.elements.name.value) form.elements.name.value = user.name;
    if (user?.email && !form.elements.email.value) form.elements.email.value = user.email;
  } catch {
    // ignore transient auth check errors on public contact page
  }
})();

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  statusEl.hidden = true;

  if (!form.reportValidity()) {
    const firstInvalid = form.querySelector(":invalid");
    if (firstInvalid) firstInvalid.focus();
    return;
  }

  const payload = {
    name: form.elements.name.value.trim(),
    email: form.elements.email.value.trim(),
    topic: form.elements.topic.value,
    ngoName: form.elements.ngoName.value.trim(),
    message: form.elements.message.value.trim(),
  };

  submitBtn.disabled = true;
  submitBtn.textContent = "Sending...";

  try {
    const res = await fetch("/api/contact", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Failed to send message (${res.status})`);
    }
    form.reset();
    showStatus(`✓ Sent! Reference ID: ${data.id}. Sign in under Account anytime to track your inquiry status.`, false);
  } catch (err) {
    showStatus(`❌ ${err.message}`, true);
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = "Send message";
  }
});
