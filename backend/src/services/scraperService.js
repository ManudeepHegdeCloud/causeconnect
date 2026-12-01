/**
 * scraperService.js — Polite, thorough HTML scraper for Indian NGO websites.
 *
 * Uses cheerio over Node fetch (no headless browser).
 * Preserves <footer>, <header>, and <nav> when scanning legal registrations,
 * contacts, founded year, and subpages (since most NGOs list 80G/12A/FCRA/Darpan
 * in the footer), while separately extracting clean narrative copy for profiles.
 */

const { load } = require("cheerio");
const { createLogger } = require("../utils/logger");
const env = require("../config/env");

const log = createLogger("scraper");

const { createPageFetcher, publicUrl, siteHost, fetchImageHead } = require("./publicWeb");

// Subpage path/label patterns we discover and surface in Full Profile
const SUBPAGE_DEFS = [
  { key: "about",        label: "About NGO",              patterns: ["/about", "/who-we-are", "/our-story", "/mission", "/vision", "/overview"] },
  { key: "programs",     label: "Programs & Initiatives", patterns: ["/program", "/project", "/work", "/what-we-do", "/initiative", "/cause"] },
  { key: "team",         label: "Leadership & Team",      patterns: ["/team", "/people", "/leadership", "/trustee", "/board", "/founder", "/staff", "/governance"] },
  { key: "transparency", label: "Reports & Financials",   patterns: ["/annual-report", "/report", "/financial", "/transparency", "/impact", "/audit", "/compliance", "/publication"] },
  { key: "donate",       label: "Donate",                 patterns: ["/donate", "/support-us", "/give", "/contribute", "/fundraise"] },
  { key: "volunteer",    label: "Volunteer",              patterns: ["/volunteer", "/get-involved", "/join-us", "/internship", "/career"] },
  { key: "contact",      label: "Contact",                patterns: ["/contact", "/reach-us", "/get-in-touch"] },
];

// Expanded Indian NGO legal/tax registration patterns
const REG_PATTERNS = {
  has80G:    /\b(?:sec(?:tion)?\s*)?80\s*[\-\/]?\s*g\b/i,
  has12A:    /\b(?:sec(?:tion)?\s*)?12\s*[\-\/]?\s*a[ab]?\b/i,
  hasFcra:   /\bFCRA\b/i,
  hasCsr1:   /\bCSR[\s\-]?1\b/i,
  hasDarpan: /\b(?:ngo[\s-]?darpan|darpan[\s-]?id|niti\s+aayog)\b/i,
  hasEntityReg: /\b(?:section[\s\-]*8\s*company|indian\s+trust\s+act|public\s+charitable\s+trust|societies\s+registration\s+act|registered\s+(?:trust|society|ngo|non[\s-]?profit)|guidestar|credibility\s+alliance)\b/i,
  darpanId:  /(?:darpan[\s\-:]*(?:id|no|reg(?:istration)?)?[\s:#]*([A-Z]{2}\/\d{4}\/\d{5,8}))/i,
  regNumber: /\b(?:reg(?:istration|d\.?)[\s\.]*(?:no\.?|number|#)|(?:trust|society)\s+reg(?:istration)?[\s\.]*(?:no\.?|number|#)?|(?:CIN|URN)[\s\.:#]+)[:\-\s]*((?=(?:[A-Z\-\/]*\d){3})[A-Z0-9][A-Z0-9\-\/]{3,24})\b/i,
};

const SOCIAL_PATTERNS = [
  { name: "facebook",  re: /facebook\.com\/(?!sharer|share\.php)[a-zA-Z0-9._%+\-/]+/i },
  { name: "instagram", re: /instagram\.com\/[a-zA-Z0-9._%+\-]+/i },
  { name: "twitter",   re: /(?:twitter|x)\.com\/(?!intent|share)[a-zA-Z0-9_]+/i },
  { name: "linkedin",  re: /linkedin\.com\/(?:company|in|school)\/[a-zA-Z0-9\-]+/i },
  { name: "youtube",   re: /youtube\.com\/(?:channel|c|user|@)[a-zA-Z0-9\-_]+/i },
];

// ─── Helpers ───────────────────────────────────────────────────────────────────

function safeUrl(base, target) {
  if (!target || typeof target !== "string") return null;
  const trimmed = target.trim();
  if (!trimmed || trimmed.startsWith("#") || /^(?:javascript|data|mailto|tel):/i.test(trimmed)) {
    return null;
  }
  try {
    const resolved = new URL(trimmed, base);
    return publicUrl(resolved).href;
  } catch {
    return null;
  }
}

/**
 * Full page text INCLUDING footer/header/nav so legal IDs (80G, 12A, FCRA, Darpan),
 * contacts, and copyright/established years aren't lost.
 */
function extractFullText($) {
  const $clone = load($.html());
  $clone("script, style, noscript, svg, template, iframe").remove();
  $clone("br,p,div,li,section,h1,h2,h3,h4,footer,address,span,a").append(" ");
  return $clone("body").text().replace(/\s+/g, " ").trim();
}

/**
 * Clean prose narrative text WITHOUT nav/footer chrome (for readable excerpts).
 */
function extractNarrativeText($) {
  const $clone = load($.html());
  $clone("script, style, noscript, svg, template, iframe, nav, header, footer, aside, [aria-hidden='true']").remove();
  $clone("br,p,div,li,section,h1,h2,h3,h4,footer,address,span,a").append(" ");
  return $clone("body").text().replace(/\s+/g, " ").trim();
}

function extractParagraphExcerpt($, maxChars = 1100) {
  const chunks = [];
  const seen = new Set();
  $("main p, article p, section p, p").each((_, el) => {
    if (chunks.join(" ").length >= maxChars) return false;
    if ($(el).closest("nav, header, footer").length) return;
    const txt = $(el).text().replace(/\s+/g, " ").trim();
    if (txt.length < 45) return;
    if (/cookie|privacy policy|all rights reserved|subscribe/i.test(txt)) return;
    if (!seen.has(txt)) {
      seen.add(txt);
      chunks.push(txt);
    }
  });
  return chunks.join(" ").slice(0, maxChars).trim();
}

function extractMission($) {
  let found = "";
  $("h1, h2, h3, h4").each((_, el) => {
    if (found) return false;
    const heading = $(el).text().replace(/\s+/g, " ").trim();
    if (!/\b(mission|vision|who we are|about us|our purpose|objective)\b/i.test(heading)) return;
    const nextP = $(el).nextAll("p").first().text().replace(/\s+/g, " ").trim()
      || $(el).parent().find("p").first().text().replace(/\s+/g, " ").trim();
    if (nextP && nextP.length >= 40) {
      found = nextP.slice(0, 450);
    }
  });
  return found;
}

function extractImpactStats(text) {
  if (!text) return [];
  const matches = [];
  const seen = new Set();
  const re = /\b(\d[\d,]{1,8}\+?)\s+(children|students|women|girls|families|lives|people|beneficiaries|villages|schools|meals|trees|patients|shelters|youth|animals|dogs|communities|districts|centres|centers|volunteers)\b/gi;
  let m;
  while ((m = re.exec(text)) !== null && matches.length < 6) {
    const phrase = `${m[1]} ${m[2]}`;
    const key = phrase.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      matches.push(phrase);
    }
  }
  return matches;
}

function extractEmails(html, visibleText) {
  const found = [];
  const seen = new Set();
  const addEmail = (raw) => {
    const clean = String(raw || "").trim().toLowerCase();
    if (!clean || seen.has(clean)) return;
    if (/\.(png|jpg|jpeg|svg|webp|gif|css|js)$/i.test(clean)) return;
    if (/example\.com|wixpress|sentry\.io/i.test(clean)) return;
    seen.add(clean);
    found.push(clean);
  };

  for (const m of html.matchAll(/mailto:([a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,})/gi)) {
    addEmail(m[1]);
  }
  for (const m of visibleText.matchAll(/\b([a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,})\b/g)) {
    addEmail(m[1]);
  }
  return found;
}

function extractPhones(html, visibleText) {
  const found = [];
  const seen = new Set();
  const addPhone = (raw) => {
    const clean = String(raw || "").replace(/\s+/g, " ").trim();
    const digits = clean.replace(/\D/g, "");
    if (digits.length < 8 || digits.length > 13) return;
    if (seen.has(digits.slice(-10))) return;
    seen.add(digits.slice(-10));
    found.push(clean);
  };

  for (const m of html.matchAll(/href=["']tel:([^"']+)["']/gi)) {
    addPhone(m[1]);
  }
  for (const m of visibleText.matchAll(/(?:\+91[\s\-]?|0\d{2,4}[\s\-]?)[6-9]\d{4}[\s\-]?\d{5}|\+91[\s\-]?\d{2,4}[\s\-]?\d{6,8}/g)) {
    addPhone(m[0]);
  }
  return found.slice(0, 3);
}

function scanLinks($, base, links, result) {
  $("a[href]").each((_, el) => {
    const url = safeUrl(base, $(el).attr("href"));
    if (!url) return;
    const { hostname, pathname } = new URL(url);
    const text = $(el).text().replace(/\s+/g, " ").trim().toLowerCase();
    const domain = hostname.replace(/^www\./, "").toLowerCase();
    if (["facebook.com","instagram.com","twitter.com","x.com","linkedin.com","youtube.com"].includes(domain) &&
        SOCIAL_PATTERNS.some(({ re }) => re.test(domain + pathname)) &&
        !result.socialLinks.includes(url) && result.socialLinks.length < 5) result.socialLinks.push(url);
    if (siteHost(base) !== siteHost(url) || url === base) return;
    const isPdf = /\.pdf$/i.test(pathname);
    const description = (pathname + " " + text).toLowerCase();
    if (/annual[\s_-]*reports?|audited[\s_-]*(?:accounts|statements)|financial[\s_-]*(?:statements|reports)|balance[\s_-]*sheet/.test(description)) {
      if (!result.annualReportUrl || (isPdf && !/\.pdf(?:[?#]|$)/i.test(result.annualReportUrl))) result.annualReportUrl = url;
    }
    if (/financial|audited|balance[\s_-]*sheet/.test(description)) result.hasFinancialPage = true;
    if (isPdf) return;
    for (const def of SUBPAGE_DEFS) {
      if (!links[def.key] && def.patterns.some(p => pathname.toLowerCase().includes(p) ||
          text.includes(p.slice(1).replace(/-/g, " ")))) {
        links[def.key] = { key: def.key, label: def.label, url };
      }
    }
  });
}

function collectRegistrations(text, url, result) {
  for (const [key, re] of Object.entries(REG_PATTERNS)) {
    if (result.registrations[key]) continue;
    const match = text.match(re);
    if (!match) continue;
    const before = text.slice(Math.max(0, match.index - 50), match.index);
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 40);
    if (/\b(?:no|not|without|pending|applied for)\s+(?:(?:yet|registered|under|an?|valid|approved|for)\s+)*$/i.test(before) ||
        /^\s*(?:registration\s+)?(?:is\s+)?(?:pending|expired|cancelled|revoked|not approved)\b/i.test(after)) continue;
    result.registrations[key] = match[1] && ["darpanId", "regNumber"].includes(key) ? match[1] : true;
    result.registrationSources[key] = url;
  }
}

const SKIP_IMG_URL_RE =
  /(?:favicon|apple-touch|sharelink|sprite|spacer|pixel|blank\.|placeholder|loading|spinner|captcha|qrcode|qr-code|razorpay|paytm|gpay|upi|whatsapp|facebook|instagram|twitter|youtube|linkedin|sdg\d+|avatar|badge|emoji|gravatar|w\.org\/images)/i;
const LOGO_HINT_RE = /\b(?:logo|logotype|brand|monogram|emblem|icon|crest|seal)\b/i;
const HERO_HINT_RE = /\b(?:hero|banner|slider|carousel|swiper|cover|masthead|featured|intro|campaign|students|children|school|community|campus|program|relief|rescue|education|health|women|about)\b/i;

function parseImageDimensions(buf) {
  if (!buf || buf.length < 10) return null;
  // PNG
  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  // GIF
  if (buf.subarray(0, 6).toString("ascii").startsWith("GIF8")) {
    return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  }
  // WebP
  if (buf.length >= 30 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") {
    const chunk = buf.subarray(12, 16).toString("ascii");
    if (chunk === "VP8 ") return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    if (chunk === "VP8L") {
      const bits = buf.readUInt32LE(21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
    if (chunk === "VP8X") return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
  }
  // JPEG
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 8 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      while (i < buf.length && buf[i] === 0xff) i++;
      if (i >= buf.length) break;
      const marker = buf[i++];
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (i + 1 >= buf.length) break;
      const len = buf.readUInt16BE(i);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) && i + 6 < buf.length) {
        return { height: buf.readUInt16BE(i + 3), width: buf.readUInt16BE(i + 5) };
      }
      if (len < 2) break;
      i += len;
    }
  }
  return null;
}

function bestFromSrcset(srcset) {
  if (!srcset || typeof srcset !== "string") return "";
  let bestUrl = "";
  let bestWeight = -1;
  for (const part of srcset.split(",")) {
    const pieces = part.trim().split(/\s+/);
    const url = pieces[0];
    if (!url || url.startsWith("data:")) continue;
    const desc = pieces[1] || "";
    const wMatch = desc.match(/^(\d+)w$/i) || desc.match(/^([\d.]+)x$/i);
    const weight = wMatch ? Number(wMatch[1]) * (desc.endsWith("x") ? 500 : 1) : 100;
    if (weight > bestWeight) {
      bestWeight = weight;
      bestUrl = url;
    }
  }
  return bestUrl;
}

function collectImageCandidates($, pageUrl, pageKind = "home", ngoName = "") {
  const candidates = new Map();
  const ngoTokens = String(ngoName || "").toLowerCase().split(/\s+/).filter((t) => t.length >= 4);

  const register = (rawUrl, meta = {}) => {
    if (!rawUrl || typeof rawUrl !== "string") return;
    const cleaned = rawUrl.trim();
    if (!cleaned || cleaned.startsWith("data:") || /\.(?:ico|svg)(?:[?#]|$)/i.test(cleaned)) return;
    const abs = safeUrl(pageUrl, cleaned);
    if (!abs || SKIP_IMG_URL_RE.test(abs)) return;

    let score = Number(meta.baseScore || 20);
    const haystack = `${abs} ${meta.alt || ""} ${meta.className || ""} ${meta.parentClass || ""}`.toLowerCase();

    if (HERO_HINT_RE.test(haystack)) score += 22;
    if (ngoTokens.some((t) => haystack.includes(t))) score += 10;
    if (meta.inNavOrFooter) score -= 24;
    if (LOGO_HINT_RE.test(haystack)) score -= 30;
    if (/\.(?:jpe?g|webp|avif)(?:[?#]|$)/i.test(abs)) score += 6;
    if (pageKind !== "home") score += 4;

    const wHint = Number(meta.width || 0);
    const hHint = Number(meta.height || 0);
    const urlDim = abs.match(/[-_](\d{3,4})x(\d{3,4})(?:\.|[?#]|$)/);
    const estW = wHint || (urlDim ? Number(urlDim[1]) : 0);
    const estH = hHint || (urlDim ? Number(urlDim[2]) : 0);

    if (estW > 0 && estH > 0) {
      if (estW < 180 || estH < 100) score -= 40;
      else {
        const ratio = estW / estH;
        if (estW >= 500 && ratio >= 1.2 && ratio <= 3.3) score += 20;
        else if (estW >= 350) score += 10;
      }
    }

    const prev = candidates.get(abs);
    if (!prev || score > prev.domScore) {
      candidates.set(abs, { url: abs, domScore: score, kind: meta.kind || "img" });
    }
  };

  // 1. OpenGraph / Twitter meta images
  [
    ['meta[property="og:image:secure_url"]', "content", 52],
    ['meta[property="og:image"]', "content", 50],
    ['meta[name="twitter:image:src"]', "content", 46],
    ['meta[name="twitter:image"]', "content", 46],
    ['link[rel="image_src"]', "href", 40],
  ].forEach(([sel, attr, baseScore]) => {
    $(sel).each((_, el) => register($(el).attr(attr), { baseScore, kind: "meta" }));
  });

  // 2. JSON-LD structured schema images
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const raw = $(el).html();
      if (!raw) return;
      const nodes = Array.isArray(JSON.parse(raw)) ? JSON.parse(raw) : [JSON.parse(raw)];
      for (const n of nodes) {
        if (!n || typeof n !== "object") continue;
        const imgField = n.image || n.primaryImageOfPage?.url;
        const u = typeof imgField === "string" ? imgField : (Array.isArray(imgField) ? imgField[0] : imgField?.url);
        if (typeof u === "string") register(u, { baseScore: 44, kind: "jsonld" });
      }
    } catch {
      // ignore invalid JSON-LD
    }
  });

  // 3. Inline hero / banner / content images (handles lazy-loading attributes)
  $("img").each((_, el) => {
    const $el = $(el);
    const parentCls = $el.parents().slice(0, 4).map((__, p) => `${$(p).attr("class") || ""} ${$(p).attr("id") || ""}`).get().join(" ");
    const inNavOrFooter = $el.closest("nav, footer, .site-header, .navbar").length > 0;
    const raw =
      bestFromSrcset($el.attr("data-srcset") || $el.attr("srcset")) ||
      $el.attr("data-lazy-src") ||
      $el.attr("data-src") ||
      $el.attr("data-original") ||
      $el.attr("data-orig-file") ||
      $el.attr("src") ||
      "";
    register(raw, {
      baseScore: inNavOrFooter ? 12 : 34,
      alt: $el.attr("alt") || "",
      className: $el.attr("class") || "",
      parentClass: parentCls,
      width: $el.attr("width"),
      height: $el.attr("height"),
      inNavOrFooter,
      kind: "img",
    });
  });

  // 4. Inline CSS hero/banner background-image URLs
  $('[style*="background-image"]').each((_, el) => {
    const $el = $(el);
    const style = $el.attr("style") || "";
    const m = style.match(/background-image\s*:\s*url\((['"]?)([^'")]+)\1\)/i);
    if (!m) return;
    register(m[2], {
      baseScore: 36,
      className: $el.attr("class") || "",
      inNavOrFooter: $el.closest("nav, footer").length > 0,
      kind: "bg",
    });
  });

  return [...candidates.values()].sort((a, b) => b.domScore - a.domScore);
}

async function selectBestScrapedImage(candidates, timeoutMs = 2200) {
  const top = candidates.slice(0, 5);
  if (!top.length) return "";

  const probed = await Promise.all(
    top.map(async (c) => {
      const probe = await fetchImageHead(c.url, timeoutMs, 65536);
      if (!probe.ok) return null;
      const dims = parseImageDimensions(probe.bytes);
      let finalScore = c.domScore;

      if (dims && dims.width > 0 && dims.height > 0) {
        if (dims.width < 220 || dims.height < 110) return null;
        const ratio = dims.width / dims.height;
        const areaBonus = Math.min(28, Math.max(0, Math.log2((dims.width * dims.height) / 40000) * 7));
        const aspectBonus = ratio >= 1.2 && ratio <= 3.3 ? 18 : (ratio >= 0.85 ? 6 : -10);
        finalScore += areaBonus + aspectBonus;
      } else if (probe.contentType !== "image/avif" && probe.bytes.length < 4096) {
        return null;
      }

      return { url: probe.finalUrl || c.url, finalScore, dims };
    })
  );

  const winners = probed.filter(Boolean).sort((a, b) => b.finalScore - a.finalScore);
  return winners[0]?.url || "";
}

/**
 * Scrape an NGO website and return structured verification + profile signals.
 * @param {{ websiteUrl: string, ngoName: string }} params
 * @returns {Promise<object>} scraped signal object
 */
async function scrapeNgoWebsite({ websiteUrl, ngoName = "" }, fetchPage = createPageFetcher()) {
  const timeout = env.scrapeTimeoutMs || 7000;
  const result = {
    scrapeStatus: "failed",
    scrapeHttpStatus: null,
    scrapeError: "",
    isHttps: false,
    ogImage: "",
    siteTitle: "",
    metaDescription: "",
    missionStatement: "",
    aboutExcerpt: "",
    impactStats: [],
    leadershipNotes: "",
    foundedYear: null,
    registrations: {
      has80G: false, has12A: false, hasFcra: false,
      hasCsr1: false, hasDarpan: false, hasEntityReg: false,
      darpanId: "", regNumber: "",
    },
    hasAnnualReport: false,
    hasTeamPage: false,
    hasFinancialPage: false,
    donateUrl: "",
    volunteerUrl: "",
    annualReportUrl: "",
    teamUrl: "",
    contactEmail: "",
    phoneNumbers: [],
    contactAddress: "",
    socialLinks: [],
    discoveredPages: [],
    registrationSources: {},
    programNames: [],
    rawText: "",
    subpagesText: {},
  };

  // Validate URL
  let baseUrl;
  try {
    baseUrl = publicUrl(websiteUrl).href;
  } catch {
    result.scrapeError = "Invalid URL";
    return result;
  }



  // ── 1. Fetch homepage ──────────────────────────────────────────────────────
  log.info(`Scraping ${new URL(baseUrl).hostname}`);
  const home = await fetchPage(baseUrl, timeout);
  result.scrapeHttpStatus = home.status;

  if (!home.ok) {
    result.scrapeStatus = (home.status === 403 || home.status === 429) ? "blocked" : "failed";
    result.scrapeError = home.error || `HTTP ${home.status}`;
    return result;
  }

  result.isHttps = (home.finalUrl || baseUrl).startsWith("https://");
  const $home = load(home.html);

  // Meta title, description & resolved absolute og:image
  result.siteTitle = (
    $home('meta[property="og:site_name"]').attr("content") ||
    $home("title").first().text() ||
    ""
  ).replace(/\s+/g, " ").trim().slice(0, 140);

  result.metaDescription = (
    $home('meta[property="og:description"]').attr("content") ||
    $home('meta[name="description"]').attr("content") ||
    ""
  ).replace(/\s+/g, " ").trim().slice(0, 450);

  const candidateImages = collectImageCandidates($home, home.finalUrl, "home", ngoName);

  // Footer & full homepage text BEFORE anything else
  const homeFullText = extractFullText($home);
  const footerText = $home("footer").text().replace(/\s+/g, " ").trim();

  // Founded year — check footer + homepage full text
  function recordFoundedYear(text) {
    if (result.foundedYear) return;
    const match = text.match(/\b(?:founded|since|established|est\.?|inception)\s+(?:in\s+)?(\d{4})\b/i);
    const year = Number(match?.[1]);
    if (year >= 1800 && year <= new Date().getFullYear()) result.foundedYear = year;
  }
  recordFoundedYear(homeFullText);

  // Emails & phones from homepage
  const emails = extractEmails(home.html, homeFullText);
  if (emails.length) result.contactEmail = emails[0];
  result.phoneNumbers = extractPhones(home.html, homeFullText);

  // Address from <address> tag
  const addressEl = $home("address").first().text().replace(/\s+/g, " ").trim();
  if (addressEl && addressEl.length >= 12) {
    result.contactAddress = addressEl.slice(0, 260);
  }

  const subpageMap = {};
  scanLinks($home, home.finalUrl, subpageMap, result);
  collectRegistrations(homeFullText, home.finalUrl, result);

  const fetchTargets = [];
  const seenUrls = new Set([home.finalUrl]);
  for (const key of ["programs", "transparency", "about", "team", "contact", "volunteer", "donate"]) {
    const url = subpageMap[key]?.url;
    if (url && !seenUrls.has(url)) {
      seenUrls.add(url);
      fetchTargets.push([key, url]);
      if (fetchTargets.length === 3) break;
    }
  }

  const subResults = await Promise.all(
    fetchTargets.map(async ([key, url]) => [key, await fetchPage(url, Math.min(timeout, 4000), home.finalUrl)])
  );

  const subFullTexts = [];
  let missionFromAbout = "";
  let excerptFromAbout = "";

  for (const [key, r] of subResults) {
    if (!r.ok) continue;
    const $sub = load(r.html);
    if (["about", "programs"].includes(key)) {
      for (const cand of collectImageCandidates($sub, r.finalUrl, key, ngoName)) {
        if (!candidateImages.some((c) => c.url === cand.url)) candidateImages.push(cand);
      }
    }
    const fullSub = extractFullText($sub);
    scanLinks($sub, r.finalUrl, subpageMap, result);
    recordFoundedYear(fullSub);
    collectRegistrations(fullSub, r.finalUrl, result);
    if (key === "programs") {
      $sub("main h2, main h3, article h2, article h3, section h2, section h3").each((_, el) => {
        const name = $sub(el).text().replace(/\s+/g, " ").trim();
        if (name.length >= 5 && name.length <= 100 && !/^(?:our |all )?(?:programs?|programmes?|projects?|initiatives?|what we do|our work)$/i.test(name)
            && !result.programNames.includes(name) && result.programNames.length < 4) result.programNames.push(name);
      });
    }
    const narrSub = extractNarrativeText($sub);
    subFullTexts.push(fullSub.slice(0, 2200));
    result.subpagesText[key] = narrSub.slice(0, 2000);

    if (key === "about" || key === "programs") {
      if (!missionFromAbout) missionFromAbout = extractMission($sub);
      if (!excerptFromAbout) excerptFromAbout = extractParagraphExcerpt($sub, 1000);
    }

    if (key === "team" && !result.leadershipNotes) {
      result.leadershipNotes = (extractParagraphExcerpt($sub, 500) || narrSub.slice(0, 450)).trim();
    }

    if (!result.contactEmail) {
      const subEmails = extractEmails(r.html, fullSub);
      if (subEmails.length) result.contactEmail = subEmails[0];
    }

    if (!result.phoneNumbers.length) {
      result.phoneNumbers = extractPhones(r.html, fullSub);
    }

    if (!result.contactAddress && key === "contact") {
      const addr = $sub("address").first().text().replace(/\s+/g, " ").trim();
      if (addr && addr.length >= 12) result.contactAddress = addr.slice(0, 260);
    }
  }

  // Narrative & mission fallbacks from homepage
  result.missionStatement = missionFromAbout || extractMission($home) || result.metaDescription;
  result.aboutExcerpt = excerptFromAbout || extractParagraphExcerpt($home, 1000) || extractNarrativeText($home).slice(0, 700);

  // ── 4. Registration, stats & full AI context ───────────────────────────────
  // Combine FULL text (including footers!) across homepage + subpages so 80G/12A/FCRA/Darpan match
  const allFullText = [homeFullText, ...subFullTexts].join(" ");
  const narrative = [extractNarrativeText($home), ...Object.values(result.subpagesText)].filter(Boolean);
  const excerptSize = Math.floor(4400 / Math.max(1, narrative.length));

  result.donateUrl = subpageMap.donate?.url || "";
  result.volunteerUrl = subpageMap.volunteer?.url || "";
  result.teamUrl = subpageMap.team?.url || "";
  result.hasTeamPage = Boolean(result.teamUrl);
  result.hasAnnualReport = Boolean(result.annualReportUrl);
  result.discoveredPages = Object.values(subpageMap);
  if (result.annualReportUrl && !result.discoveredPages.some(p => p.url === result.annualReportUrl)) {
    result.discoveredPages.push({ key: "report", label: "Annual report or accounts", url: result.annualReportUrl });
  }

  result.impactStats = extractImpactStats(allFullText);

  // Provide clean prose + footer legal strip to AI
  result.rawText = [
    ...narrative.map(text => text.slice(0, excerptSize)),
    footerText.slice(0, 750),
  ].join("\n");
  candidateImages.sort((a, b) => b.domScore - a.domScore);
  result.ogImage = await selectBestScrapedImage(candidateImages, Math.min(timeout, 2500));
  result.scrapeStatus = "success";

  log.info(
    `Scraped ${new URL(baseUrl).hostname} — img:${Boolean(result.ogImage)} 80G:${result.registrations.has80G} 12A:${result.registrations.has12A} FCRA:${result.registrations.hasFcra} Darpan:${result.registrations.hasDarpan} donate:${Boolean(result.donateUrl)}`
  );
  return result;
}

module.exports = { scrapeNgoWebsite, parseImageDimensions, collectImageCandidates, selectBestScrapedImage };
