/**
 * Post-interaction validation & password visibility helpers.
 * Mirrors CSS :user-invalid with ARIA aria-invalid / dynamic aria-describedby
 * so errors appear only after user interaction or submit.
 */

let announcerEl = null;

function getAnnouncer() {
  if (!announcerEl) {
    announcerEl = document.createElement("div");
    announcerEl.setAttribute("aria-live", "polite");
    announcerEl.className = "visually-hidden";
    document.body.append(announcerEl);
  }
  return announcerEl;
}

function linkError(el, shown) {
  const errorId = el.dataset.error;
  if (!errorId) return;
  const ids = (el.getAttribute("aria-describedby") || "")
    .split(/\s+/)
    .filter((id) => id && id !== errorId);
  if (shown) ids.push(errorId);
  if (ids.length) el.setAttribute("aria-describedby", ids.join(" "));
  else el.removeAttribute("aria-describedby");
}

export function initAccessibleForm(form) {
  if (!form) return;
  const supportsUserInvalid = CSS.supports("selector(:user-invalid)");
  const dirty = new WeakMap();
  const flagged = new WeakSet();
  const announced = new WeakSet();
  let timer;

  const updateFallbackClasses = (el, interacted) => {
    if (supportsUserInvalid) return;
    if (!interacted) {
      el.classList.remove("user-invalid-fallback", "user-valid-fallback");
      return;
    }
    const ok = el.validity.valid;
    el.classList.toggle("user-invalid-fallback", !ok);
    el.classList.toggle("user-valid-fallback", ok);
  };

  const announce = (el) => {
    const errEl = document.getElementById(el.dataset.error || "");
    if (!errEl) return;
    const labelText = el.labels?.[0]?.textContent?.replace("*", "").trim() || "";
    const msg = errEl.textContent.replace(/\s+/g, " ").trim();
    clearTimeout(timer);
    const live = getAnnouncer();
    live.textContent = "";
    timer = setTimeout(() => {
      live.textContent = labelText ? `${labelText}: ${msg}` : msg;
    }, 350);
  };

  const syncAria = (el, shouldAnnounce = false) => {
    if (!el?.matches?.("input, select, textarea")) return;
    const st = dirty.get(el);
    const invalid = supportsUserInvalid
      ? el.matches(":user-invalid")
      : Boolean(st?.hasBlurred && !el.validity.valid);

    updateFallbackClasses(el, Boolean(st?.hasBlurred));

    if (invalid) {
      if (shouldAnnounce && !announced.has(el)) {
        announce(el);
        announced.add(el);
      }
      el.setAttribute("aria-invalid", "true");
      linkError(el, true);
      flagged.add(el);
    } else if (flagged.has(el) || el.getAttribute("aria-invalid") !== "true") {
      el.setAttribute("aria-invalid", "false");
      linkError(el, false);
      flagged.delete(el);
      announced.delete(el);
    }
  };

  form.querySelectorAll("input, select, textarea").forEach((el) => {
    el.setAttribute("aria-invalid", "false");
  });

  form.addEventListener(
    "blur",
    (e) => {
      const el = e.target;
      if (!el?.matches?.("input, select, textarea")) return;
      const st = dirty.get(el) || { hasInteracted: false, hasBlurred: false };
      st.hasBlurred = true;
      dirty.set(el, st);
      if (st.hasInteracted || !supportsUserInvalid) syncAria(el, true);
    },
    true
  );

  form.addEventListener("input", (e) => {
    const el = e.target;
    if (!el?.matches?.("input, select, textarea")) return;
    const st = dirty.get(el) || { hasInteracted: false, hasBlurred: false };
    st.hasInteracted = true;
    dirty.set(el, st);
    if (el.getAttribute("aria-invalid") === "true" || st.hasBlurred) {
      syncAria(el, false);
    }
  });

  form.addEventListener(
    "invalid",
    (e) => {
      const el = e.target;
      const st = dirty.get(el) || { hasInteracted: true, hasBlurred: true };
      st.hasInteracted = true;
      st.hasBlurred = true;
      dirty.set(el, st);
      announced.add(el);
      syncAria(el, false);
    },
    true
  );

  form.addEventListener(
    "reset",
    () => {
      setTimeout(() => {
        [...form.elements].forEach((el) => {
          dirty.delete(el);
          flagged.delete(el);
          announced.delete(el);
          updateFallbackClasses(el, false);
          if (el.matches?.("input, select, textarea")) {
            el.setAttribute("aria-invalid", "false");
            linkError(el, false);
          }
        });
      });
    },
    true
  );
}

export function bindPasswordToggle(buttonEl, inputEl) {
  if (!buttonEl || !inputEl) return;
  buttonEl.addEventListener("click", () => {
    const showing = inputEl.type === "text";
    inputEl.type = showing ? "password" : "text";
    buttonEl.setAttribute("aria-pressed", String(!showing));
    buttonEl.textContent = showing ? "Show" : "Hide";
  });
}
