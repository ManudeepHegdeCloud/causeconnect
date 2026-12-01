const TOKEN_STORAGE_KEY = "trustaid_dev_token";

const PUBLIC_PAGES = [
  { href: "/", label: "Home" },
  { href: "/pages/discover.html", label: "Discover NGOs" },
  { href: "/pages/about.html", label: "About" },
  { href: "/pages/contact.html", label: "Contact" },
  { href: "/pages/admin.html", label: "Account" },
];

const ADMIN_PAGES = [
  { href: "/", label: "Home" },
  { href: "/pages/discover.html", label: "Discover NGOs" },
  { href: "/pages/about.html", label: "About" },
  { href: "/pages/admin.html", label: "Dev Dashboard" },
];

function isAdminSession() {
  try {
    const token = localStorage.getItem(TOKEN_STORAGE_KEY);
    if (!token) return false;
    const part = token.split(".")[1];
    if (!part) return false;
    const base64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(atob(base64));
    if (!payload || typeof payload.exp !== "number" || payload.exp * 1000 <= Date.now()) {
      return false;
    }
    return payload.role === "admin";
  } catch {
    return false;
  }
}

function currentPath() {
  const path = window.location.pathname;
  if (path === "/" || path.endsWith("/index.html")) {
    return "/";
  }
  return path;
}

export function renderNav() {
  const header = document.querySelector("[data-header]");
  if (!header) {
    return;
  }

  const path = currentPath();
  const pages = isAdminSession() ? ADMIN_PAGES : PUBLIC_PAGES;
  header.innerHTML = `
    <a class="skip-link" href="#main">Skip to content</a>
    <div class="nav-inner">
      <a class="brand" href="/">
        <img src="/assets/logo.svg" alt="" width="36" height="36">
        CauseConnect
      </a>
      <button class="menu-toggle" type="button" aria-expanded="false" aria-controls="site-nav">Menu</button>
      <nav id="site-nav" class="nav-links" aria-label="Primary">
        ${pages.map((page) => {
          const current = page.href === path ? ' aria-current="page"' : "";
          return `<a href="${page.href}"${current}>${page.label}</a>`;
        }).join("")}
      </nav>
    </div>
  `;

  const toggle = header.querySelector(".menu-toggle");
  const nav = header.querySelector(".nav-links");
  toggle.addEventListener("click", () => {
    const open = nav.classList.toggle("is-open");
    toggle.setAttribute("aria-expanded", String(open));
  });
}

export function renderFooter() {
  const footer = document.querySelector("[data-footer]");
  if (!footer) {
    return;
  }
  const admin = isAdminSession();
  footer.innerHTML = `
    <div class="footer-inner">
      <div>
        <strong>CauseConnect</strong>
        <p class="disclaimer">
          CauseConnect helps people find nearby nonprofit organizations using public geographic data.
          A listing is not proof that an organization is legitimate, registered, or currently operating.
        </p>
      </div>
      <div style="display:flex;gap:14px;flex-wrap:wrap">
        <a href="/pages/about.html">How discovery works</a>
        ${admin ? "" : '<a href="/pages/contact.html">Contact</a>'}
        <a href="/pages/admin.html">${admin ? "Dev Dashboard" : "Account"}</a>
      </div>
    </div>
  `;
}
