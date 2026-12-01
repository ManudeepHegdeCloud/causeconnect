/**
 * dom.js — Safe DOM creation & URL sanitization helpers (XSS-safe).
 * Uses textContent instead of HTML string interpolation for untrusted scraped data.
 */

export function safeHttpUrl(raw) {
  if (!raw || typeof raw !== "string") return "";
  try {
    const parsed = new URL(raw.trim(), window.location.origin);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : "";
  } catch {
    return "";
  }
}

export function createEl(tag, className = "", text = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null && text !== "") node.textContent = String(text);
  return node;
}

export function createExternalLink(href, className, label, title = "") {
  const safeHref = safeHttpUrl(href);
  if (!safeHref) return null;
  const a = document.createElement("a");
  a.className = className;
  a.href = safeHref;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.textContent = label;
  if (title) a.setAttribute("aria-label", title);
  return a;
}

export const SOCIAL_ICONS = {
  facebook:  { icon: "f",  label: "Facebook",  color: "#1877f2" },
  instagram: { icon: "ig", label: "Instagram", color: "#e1306c" },
  twitter:   { icon: "tw", label: "Twitter / X", color: "#1da1f2" },
  linkedin:  { icon: "in", label: "LinkedIn",  color: "#0a66c2" },
  youtube:   { icon: "▶",  label: "YouTube",   color: "#ff0000" },
};

export function detectSocialPlatform(url) {
  const d = String(url || "").toLowerCase();
  if (d.includes("facebook")) return SOCIAL_ICONS.facebook;
  if (d.includes("instagram")) return SOCIAL_ICONS.instagram;
  if (d.includes("twitter") || d.includes("x.com")) return SOCIAL_ICONS.twitter;
  if (d.includes("linkedin")) return SOCIAL_ICONS.linkedin;
  if (d.includes("youtube")) return SOCIAL_ICONS.youtube;
  return { icon: "↗", label: "Social profile", color: "var(--muted)" };
}
