const dns = require("node:dns");
const net = require("node:net");
const ipaddr = require("ipaddr.js");
const { Agent, fetch } = require("undici");

const BOT = "TrustAid-Bot";
const MAX_HTML = 2 * 1024 * 1024;
const MAX_ROBOTS = 512 * 1024;

function publicAddress(address) {
  const ip = ipaddr.parse(address);
  if (ip.range() !== "unicast") return false;
  if (ip.kind() === "ipv4") return !ip.match(ipaddr.parse("198.18.0.0"), 15);
  return ip.match(ipaddr.parse("2000::"), 3) && !ip.match(ipaddr.parse("2001::"), 23);
}

// Select an allowed address in the socket's lookup, so the connection uses
// the same DNS answer that was checked. TLS still uses the original hostname.
const dispatcher = new Agent({ connect: { lookup(host, options, callback) {
  dns.lookup(host, { all: true, family: options.family || 0 }, (error, records) => {
    if (error) return callback(error);
    const allowed = records.filter(r => publicAddress(r.address));
    if (!allowed.length) return callback(new Error("No public address"));
    if (options.all) return callback(null, allowed);
    callback(null, allowed[0].address, allowed[0].family);
  });
} } });

function publicUrl(input) {
  const url = new URL(input);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!["http:", "https:"].includes(url.protocol) || url.port || url.username || url.password ||
      (net.isIP(host) ? !publicAddress(host) : !host.includes(".") || /(?:^|\.)(?:localhost|local)\.?$/i.test(host))) {
    throw new Error("Expected a public HTTP(S) website");
  }
  url.hash = "";
  return url;
}

function robotsRules(body) {
  const groups = [];
  let group;
  let directives = false;
  for (const line of body.split(/\r?\n/)) {
    const match = line.split("#", 1)[0].trim().match(/^([\w-]+)\s*:\s*(.*)$/);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const value = match[2].trim();
    if (key === "user-agent") {
      if (!group || directives) {
        group = { agents: [], rules: [] };
        groups.push(group);
        directives = false;
      }
      group.agents.push(value.toLowerCase());
    } else if (group) {
      directives = true;
      if (["allow", "disallow"].includes(key) && value.startsWith("/")) {
        group.rules.push({ allow: key === "allow", pattern: value });
      }
    }
  }
  const specific = groups.filter(g => g.agents.includes(BOT.toLowerCase()));
  return (specific.length ? specific : groups.filter(g => g.agents.includes("*"))).flatMap(g => g.rules);
}

// Match robots wildcards without compiling site-provided regular expressions.
function matchesPath(pattern, path) {
  const exact = pattern.endsWith("$");
  const parts = (exact ? pattern.slice(0, -1) : pattern).split("*");
  const first = parts.shift();
  if (!path.startsWith(first)) return false;
  if (!parts.length) return !exact || path === first;
  let end = path.length;
  if (exact) {
    const last = parts.pop();
    if (!path.endsWith(last)) return false;
    end -= last.length;
  }
  let pos = first.length;
  for (const part of parts) {
    const next = path.indexOf(part, pos);
    if (next < 0) return false;
    pos = next + part.length;
  }
  return pos <= end;
}

function permitted(rules, url) {
  let winner;
  for (const rule of rules) {
    if (matchesPath(rule.pattern, url.pathname + url.search) &&
        (!winner || rule.pattern.length > winner.pattern.length ||
         (rule.pattern.length === winner.pattern.length && rule.allow))) winner = rule;
  }
  return !winner || winner.allow;
}

function siteHost(url) {
  return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
}

function createPageFetcher(request = fetch) {
  const rulesByOrigin = new Map();
  async function download(input, timeout, robots, withinSite) {
    const signal = AbortSignal.timeout(timeout);
    let url = publicUrl(input);
    for (let hop = 0; hop <= 5; hop++) {
      if (withinSite && siteHost(url) !== siteHost(withinSite)) throw new Error("Off-site redirect");
      if (!robots) {
        if (!rulesByOrigin.has(url.origin)) {
          rulesByOrigin.set(url.origin, download(url.origin + "/robots.txt", timeout, true).then(r => {
            if (r.ok) return robotsRules(r.html);
            if ([404, 410].includes(r.status)) return [];
            throw Object.assign(new Error("Robots policy unavailable"), { status: r.status });
          }));
        }
        if (!permitted(await rulesByOrigin.get(url.origin), url)) {
          throw Object.assign(new Error("Disallowed by robots.txt"), { status: 403 });
        }
      }
      const res = await request(url.href, { dispatcher, signal, redirect: "manual", headers: {
        "User-Agent": BOT + "/1.0", Accept: robots ? "text/plain,*/*;q=0.1" : "text/html,application/xhtml+xml",
      } });
      try {
        if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.has("location")) {
          url = publicUrl(new URL(res.headers.get("location"), url));
          continue;
        }
        const result = { ok: false, status: res.status, html: "", finalUrl: url.href };
        if (!res.ok) return result;
        if (!robots && !/^(?:text\/html|application\/xhtml\+xml)(?:\s*;|$)/i.test(res.headers.get("content-type") || "")) {
          return { ...result, error: "Expected HTML" };
        }
        const limit = robots ? MAX_ROBOTS : MAX_HTML;
        let bytes = 0;
        const chunks = [];
        for await (const chunk of res.body || []) {
          bytes += chunk.length;
          if (bytes > limit) throw new Error("Response exceeds crawl size limit");
          chunks.push(chunk);
        }
        return { ...result, ok: true, html: Buffer.concat(chunks).toString("utf8") };
      } finally {
        if (res.body && !res.body.locked) await res.body.cancel().catch(() => {});
      }
    }
    throw new Error("Too many redirects");
  }
  return async (url, timeout, withinSite) => {
    try { return await download(url, timeout, false, withinSite); }
    catch (err) { return { ok: false, status: err.status || 0, finalUrl: url, html: "", error: err.message }; }
  };
}

/**
 * Fetch up to `maxBytes` of an external image over SSRF-safe public lookup.
 * Uses HTTP Range so large banners can be inspected by header bytes without downloading megabytes.
 */
async function fetchImageHead(input, timeout = 2200, maxBytes = 65536) {
  try {
    const signal = AbortSignal.timeout(timeout);
    let url = publicUrl(input);
    for (let hop = 0; hop <= 4; hop++) {
      const res = await fetch(url.href, {
        dispatcher,
        signal,
        redirect: "manual",
        headers: {
          "User-Agent": BOT + "/1.0",
          Accept: "image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8",
          Range: `bytes=0-${maxBytes - 1}`,
        },
      });
      try {
        if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.has("location")) {
          url = publicUrl(new URL(res.headers.get("location"), url));
          continue;
        }
        if (!res.ok) return { ok: false, status: res.status, finalUrl: url.href, contentType: "", bytes: Buffer.alloc(0) };
        const contentType = String(res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
        if (!/^image\/(jpeg|jpg|png|webp|gif|avif)$/i.test(contentType)) {
          return { ok: false, status: res.status, finalUrl: url.href, contentType, bytes: Buffer.alloc(0) };
        }
        const chunks = [];
        let total = 0;
        for await (const chunk of res.body || []) {
          chunks.push(chunk);
          total += chunk.length;
          if (total >= maxBytes) break;
        }
        const raw = Buffer.concat(chunks).subarray(0, maxBytes);
        return { ok: true, status: res.status, finalUrl: url.href, contentType, bytes: raw };
      } finally {
        if (res.body && !res.body.locked) await res.body.cancel().catch(() => {});
      }
    }
    return { ok: false, status: 0, finalUrl: input, contentType: "", bytes: Buffer.alloc(0) };
  } catch {
    return { ok: false, status: 0, finalUrl: input, contentType: "", bytes: Buffer.alloc(0) };
  }
}

module.exports = { createPageFetcher, publicUrl, siteHost, fetchImageHead };

