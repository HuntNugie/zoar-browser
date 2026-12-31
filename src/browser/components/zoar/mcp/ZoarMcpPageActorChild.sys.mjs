/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Content-side JSWindowActor for Zoar MCP Research & Page Understanding (M6-02A).
 *
 * Security & privacy invariants:
 * - Strictly fixed, read-only queries (Read, Search, Links, Extract, Scroll, Wait).
 * - ZERO eval(), ZERO Function(), ZERO DOM mutations, ZERO form interaction,
 *   ZERO cookie/localStorage/sessionStorage access.
 * - Explicitly excludes all form controls (<input>, <textarea>, <select>,
 *   [contenteditable]) so passwords, credit cards, OTPs, CSRF tokens, and user
 *   inputs can NEVER be extracted.
 * - Explicitly skips invisible/hidden/aria-hidden elements to resist hidden
 *   prompt-injection payloads embedded in untrusted web pages.
 * - Strips control characters and Unicode bidi overrides; enforces strict
 *   output bounds suitable for AI context windows and 64 KiB IPC frames.
 */

const SKIP_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "TEMPLATE",
  "IFRAME",
  "OBJECT",
  "EMBED",
  "SVG",
  "CANVAS",
  "AUDIO",
  "VIDEO",
  "INPUT",
  "TEXTAREA",
  "SELECT",
  "OPTION",
  "BUTTON",
  "DIALOG",
]);

const SENSITIVE_ATTR_RE =
  /(?:password|passwd|pwd|secret|token|csrf|credit|card|cvv|cvc|ssn|social|pin|otp|auth|api[-_]?key|private)/i;

// eslint-disable-next-line no-control-regex
const CONTROL_AND_BIDI_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;

function cleanText(raw, maxLen = 4000) {
  if (typeof raw !== "string") {
    return "";
  }
  const s = raw
    .replace(CONTROL_AND_BIDI_RE, " ")
    .replace(/[ \t\r]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (s.length <= maxLen) {
    return s;
  }
  return s.slice(0, maxLen).trim();
}

function cleanInlineText(raw, maxLen = 300) {
  if (typeof raw !== "string") {
    return "";
  }
  const s = raw
    .replace(CONTROL_AND_BIDI_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (s.length <= maxLen) {
    return s;
  }
  return s.slice(0, maxLen).trim();
}

function isSensitiveOrHiddenElement(el, win) {
  if (!el || el.nodeType !== 1) {
    return true;
  }
  const tag = (el.tagName || "").toUpperCase();
  if (SKIP_TAGS.has(tag)) {
    return true;
  }
  if (
    el.hidden ||
    el.getAttribute("aria-hidden") === "true" ||
    el.hasAttribute("contenteditable")
  ) {
    return true;
  }
  // Never leak values or text inside elements tagged as password/sensitive containers.
  const autocomplete = el.getAttribute("autocomplete") || "";
  if (
    autocomplete &&
    /(?:current-password|new-password|one-time-code|cc-)/i.test(autocomplete)
  ) {
    return true;
  }
  const dataSensitive =
    el.getAttribute("data-sensitive") || el.getAttribute("data-secret") || "";
  if (dataSensitive === "true" || dataSensitive === "1") {
    return true;
  }

  try {
    const style = win.getComputedStyle(el);
    if (!style) {
      return false;
    }
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.visibility === "collapse" ||
      Number.parseFloat(style.opacity) === 0
    ) {
      return true;
    }
    const fontSize = Number.parseFloat(style.fontSize);
    if (Number.isFinite(fontSize) && fontSize <= 0.5) {
      return true;
    }
    // Classic sr-only / off-screen prompt-injection hiding detection:
    if (
      (style.overflow === "hidden" || style.overflow === "clip") &&
      (Number.parseFloat(style.width) <= 1 || Number.parseFloat(style.height) <= 1)
    ) {
      return true;
    }
  } catch {
    // Ignore computed style failure on detached elements.
  }
  return false;
}

function isFormSensitiveContainer(el) {
  if (!el || el.nodeType !== 1) {
    return false;
  }
  const tag = (el.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if (tag === "LABEL") {
    const forId = el.getAttribute("for") || "";
    const cls = el.getAttribute("class") || "";
    if (SENSITIVE_ATTR_RE.test(forId) || SENSITIVE_ATTR_RE.test(cls)) {
      return false; // Label text itself is harmless; input value is skipped by SKIP_TAGS.
    }
  }
  return false;
}

const BLOCK_TAGS = new Set([
  "P",
  "DIV",
  "SECTION",
  "ARTICLE",
  "MAIN",
  "HEADER",
  "FOOTER",
  "ASIDE",
  "NAV",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "LI",
  "TR",
  "BLOCKQUOTE",
  "PRE",
  "BR",
  "HR",
  "DT",
  "DD",
  "FIGCAPTION",
]);

function collectVisibleText(doc, win, maxChars) {
  const root =
    doc.querySelector("main, article, [role='main']") || doc.body || doc.documentElement;
  if (!root) {
    return { text: "", truncated: false };
  }

  const chunks = [];
  let totalLen = 0;
  let truncated = false;
  const hardBudget = Math.min(24_000, Math.max(200, maxChars || 12_000));

  const walk = (node, depth) => {
    if (truncated || depth > 48 || !node) {
      return;
    }
    if (node.nodeType === 3) {
      const piece = cleanInlineText(node.nodeValue || "", 2000);
      if (!piece) {
        return;
      }
      const remaining = hardBudget - totalLen;
      if (remaining <= 0) {
        truncated = true;
        return;
      }
      if (piece.length > remaining) {
        chunks.push(piece.slice(0, remaining));
        totalLen += remaining;
        truncated = true;
        return;
      }
      chunks.push(piece);
      totalLen += piece.length;
      return;
    }

    if (node.nodeType !== 1) {
      return;
    }
    if (isSensitiveOrHiddenElement(node, win) || isFormSensitiveContainer(node)) {
      return;
    }

    const tag = (node.tagName || "").toUpperCase();
    const isBlock = BLOCK_TAGS.has(tag);
    if (isBlock && chunks.length > 0 && chunks[chunks.length - 1] !== "\n") {
      chunks.push("\n");
      totalLen += 1;
    }

    for (let child = node.firstChild; child && !truncated; child = child.nextSibling) {
      walk(child, depth + 1);
    }

    if (isBlock && chunks.length > 0 && chunks[chunks.length - 1] !== "\n") {
      chunks.push("\n");
      totalLen += 1;
    }
  };

  walk(root, 0);

  // If main/article had very little content, fall back to full document.body.
  if (root !== doc.body && doc.body && totalLen < 80) {
    chunks.length = 0;
    totalLen = 0;
    truncated = false;
    walk(doc.body, 0);
  }

  const joined = chunks
    .join(" ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (joined.length > hardBudget) {
    return { text: joined.slice(0, hardBudget).trim(), truncated: true };
  }
  return { text: joined, truncated };
}

function collectHeadings(doc, win, maxItems = 30) {
  const out = [];
  const nodes = doc.querySelectorAll("h1, h2, h3, h4, h5, h6");
  for (const el of nodes) {
    if (out.length >= maxItems) {
      break;
    }
    if (isSensitiveOrHiddenElement(el, win)) {
      continue;
    }
    const text = cleanInlineText(el.textContent || "", 200);
    if (!text) {
      continue;
    }
    const level = Number.parseInt(el.tagName.slice(1), 10) || 1;
    out.push({ level, text });
  }
  return out;
}

function sanitizeHttpHref(rawHref, baseHref) {
  if (typeof rawHref !== "string" || !rawHref.trim()) {
    return null;
  }
  let parsed;
  try {
    parsed = new URL(rawHref.trim(), baseHref);
  } catch {
    return null;
  }
  const proto = parsed.protocol.toLowerCase();
  if (proto !== "http:" && proto !== "https:") {
    return null;
  }
  // Never expose embedded credentials or hash fragments.
  parsed.username = "";
  parsed.password = "";
  parsed.hash = "";
  const urlStr = parsed.href;
  if (urlStr.length > 1024) {
    return null;
  }
  return {
    url: urlStr,
    origin: parsed.origin,
  };
}

function handleRead(doc, win, data) {
  const maxChars = Math.min(24_000, Math.max(200, Number(data?.maxChars) || 12_000));
  const includeHeadings = data?.includeHeadings !== false;
  const { text, truncated } = collectVisibleText(doc, win, maxChars);
  const headings = includeHeadings ? collectHeadings(doc, win, 25) : undefined;
  const language = cleanInlineText(
    doc.documentElement?.getAttribute("lang") || doc.characterSet || "",
    24
  );
  const excerpt = cleanInlineText(text, 280);
  return {
    title: cleanInlineText(doc.title || "", 200),
    language: language || "unknown",
    excerpt,
    text,
    truncated,
    charCount: text.length,
    ...(includeHeadings ? { headings } : {}),
  };
}

function handleSearch(doc, win, data) {
  const rawQuery = cleanInlineText(data?.query || "", 200);
  if (!rawQuery) {
    return { matches: [], totalMatches: 0, truncated: false };
  }
  const caseSensitive = data?.caseSensitive === true;
  const maxMatches = Math.min(25, Math.max(1, Number(data?.maxMatches) || 10));
  const { text } = collectVisibleText(doc, win, 24_000);

  const haystack = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? rawQuery : rawQuery.toLowerCase();
  const matches = [];
  let totalMatches = 0;
  let pos = 0;

  while (pos < haystack.length) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) {
      break;
    }
    totalMatches += 1;
    if (matches.length < maxMatches) {
      const start = Math.max(0, idx - 90);
      const end = Math.min(text.length, idx + needle.length + 110);
      const snippet = cleanInlineText(text.slice(start, end), 240);
      matches.push({
        index: idx,
        snippet,
      });
    }
    pos = idx + Math.max(1, needle.length);
    if (totalMatches >= 500) {
      break;
    }
  }

  return {
    matches,
    totalMatches,
    truncated: totalMatches > matches.length,
  };
}

function handleLinks(doc, win, data) {
  const limit = Math.min(50, Math.max(1, Number(data?.limit) || 30));
  const sameOriginOnly = data?.sameOriginOnly === true;
  const filter = cleanInlineText(data?.filter || "", 120).toLowerCase();
  const baseHref = doc.location?.href || "";
  const pageOrigin = doc.location?.origin || "";

  const seen = new Set();
  const links = [];
  let total = 0;

  for (const a of doc.querySelectorAll("a[href]")) {
    if (isSensitiveOrHiddenElement(a, win)) {
      continue;
    }
    const safe = sanitizeHttpHref(a.getAttribute("href"), baseHref);
    if (!safe) {
      continue;
    }
    const isExternal = Boolean(pageOrigin && safe.origin !== pageOrigin);
    if (sameOriginOnly && isExternal) {
      continue;
    }
    const text = cleanInlineText(
      a.textContent || a.getAttribute("aria-label") || a.getAttribute("title") || "",
      140
    );
    if (filter) {
      if (
        !text.toLowerCase().includes(filter) &&
        !safe.url.toLowerCase().includes(filter)
      ) {
        continue;
      }
    }
    if (seen.has(safe.url)) {
      continue;
    }
    seen.add(safe.url);
    total += 1;
    if (links.length < limit) {
      links.push({
        text: text || safe.origin,
        url: safe.url,
        origin: safe.origin,
        isExternal,
      });
    }
  }

  return {
    links,
    total,
    truncated: total > links.length,
  };
}

function readMetaContent(doc, selectors) {
  for (const sel of selectors) {
    const el = doc.querySelector(sel);
    if (el) {
      const val = cleanInlineText(
        el.getAttribute("content") || el.getAttribute("href") || "",
        300
      );
      if (val) {
        return val;
      }
    }
  }
  return null;
}

function handleExtract(doc, win, data) {
  const mode = typeof data?.mode === "string" ? data.mode : "all";
  const maxItems = Math.min(30, Math.max(1, Number(data?.maxItems) || 15));
  const want = section => mode === "all" || mode === section;
  let truncated = false;

  const meta = want("meta")
    ? {
        description: readMetaContent(doc, [
          'meta[name="description"]',
          'meta[property="og:description"]',
        ]),
        canonicalUrl: readMetaContent(doc, ['link[rel="canonical"]']),
        author: readMetaContent(doc, [
          'meta[name="author"]',
          'meta[property="article:author"]',
        ]),
        publishedAt: readMetaContent(doc, [
          'meta[property="article:published_time"]',
          'meta[name="pubdate"]',
          'meta[name="date"]',
        ]),
        ogTitle: readMetaContent(doc, ['meta[property="og:title"]']),
      }
    : null;

  const headings = want("headings") ? collectHeadings(doc, win, maxItems) : [];

  const tables = [];
  if (want("tables")) {
    const tableEls = doc.querySelectorAll("table");
    for (const tbl of tableEls) {
      if (tables.length >= Math.min(5, maxItems)) {
        truncated = true;
        break;
      }
      if (isSensitiveOrHiddenElement(tbl, win)) {
        continue;
      }
      const headers = [];
      for (const th of tbl.querySelectorAll("thead th, tr:first-child th")) {
        if (headers.length >= 10) {
          break;
        }
        headers.push(cleanInlineText(th.textContent || "", 80));
      }
      const rows = [];
      const rowEls = tbl.querySelectorAll("tbody tr, tr");
      for (const tr of rowEls) {
        if (rows.length >= Math.min(15, maxItems)) {
          truncated = true;
          break;
        }
        const cells = [...tr.querySelectorAll("td")];
        if (!cells.length) {
          continue;
        }
        rows.push(
          cells
            .slice(0, 10)
            .map(td => cleanInlineText(td.textContent || "", 120))
        );
      }
      if (headers.length || rows.length) {
        const caption = cleanInlineText(
          tbl.querySelector("caption")?.textContent || "",
          120
        );
        tables.push({
          ...(caption ? { caption } : {}),
          headers,
          rows,
        });
      }
    }
  }

  const lists = [];
  if (want("lists")) {
    const listEls = doc.querySelectorAll("main ul, main ol, article ul, article ol, ul, ol");
    const visited = new Set();
    for (const listEl of listEls) {
      if (lists.length >= Math.min(6, maxItems)) {
        truncated = true;
        break;
      }
      if (visited.has(listEl) || isSensitiveOrHiddenElement(listEl, win)) {
        continue;
      }
      visited.add(listEl);
      const items = [];
      for (const li of listEl.children) {
        if (li.tagName !== "LI" || isSensitiveOrHiddenElement(li, win)) {
          continue;
        }
        if (items.length >= Math.min(12, maxItems)) {
          truncated = true;
          break;
        }
        const txt = cleanInlineText(li.textContent || "", 180);
        if (txt) {
          items.push(txt);
        }
      }
      if (items.length >= 2) {
        lists.push({
          ordered: listEl.tagName === "OL",
          items,
        });
      }
    }
  }

  const jsonLd = [];
  if (want("jsonld")) {
    const scripts = doc.querySelectorAll('script[type="application/ld+json"]');
    for (const sc of scripts) {
      if (jsonLd.length >= Math.min(4, maxItems)) {
        truncated = true;
        break;
      }
      const raw = (sc.textContent || "").trim();
      if (!raw || raw.length > 4096) {
        continue;
      }
      try {
        const parsed = JSON.parse(raw);
        const type =
          typeof parsed?.["@type"] === "string"
            ? cleanInlineText(parsed["@type"], 64)
            : Array.isArray(parsed?.["@type"])
              ? cleanInlineText(String(parsed["@type"][0] || ""), 64)
              : "Thing";
        const name = cleanInlineText(
          String(parsed?.headline || parsed?.name || parsed?.title || ""),
          180
        );
        const description = cleanInlineText(
          String(parsed?.description || ""),
          280
        );
        jsonLd.push({
          type,
          ...(name ? { name } : {}),
          ...(description ? { description } : {}),
        });
      } catch {
        // Ignore invalid JSON-LD blocks.
      }
    }
  }

  return {
    title: cleanInlineText(doc.title || "", 200),
    meta,
    headings,
    tables,
    lists,
    jsonLd,
    truncated,
  };
}

function handleScroll(doc, win, data) {
  const direction = typeof data?.direction === "string" ? data.direction : "down";
  const amountPx = Math.min(4000, Math.max(50, Number(data?.amountPx) || 600));
  const docEl = doc.documentElement;
  const body = doc.body;

  const viewportWidth = Math.max(0, Math.round(win.innerWidth || 0));
  const viewportHeight = Math.max(0, Math.round(win.innerHeight || 0));
  const scrollHeight = Math.max(
    docEl?.scrollHeight || 0,
    body?.scrollHeight || 0,
    viewportHeight
  );
  const scrollWidth = Math.max(
    docEl?.scrollWidth || 0,
    body?.scrollWidth || 0,
    viewportWidth
  );
  const maxScrollY = Math.max(0, Math.round(scrollHeight - viewportHeight));
  const maxScrollX = Math.max(0, Math.round(scrollWidth - viewportWidth));

  let targetY = win.scrollY || 0;
  if (direction === "top") {
    targetY = 0;
  } else if (direction === "bottom") {
    targetY = maxScrollY;
  } else if (direction === "up") {
    targetY = Math.max(0, targetY - amountPx);
  } else {
    targetY = Math.min(maxScrollY, targetY + amountPx);
  }

  win.scrollTo({ left: win.scrollX || 0, top: targetY, behavior: "instant" });

  const actualX = Math.max(0, Math.round(win.scrollX || 0));
  const actualY = Math.max(0, Math.round(win.scrollY || 0));
  return {
    scrollX: actualX,
    scrollY: actualY,
    maxScrollX,
    maxScrollY,
    viewportWidth,
    viewportHeight,
    atTop: actualY <= 2,
    atBottom: actualY >= maxScrollY - 2,
  };
}

async function handleWait(doc, win, data) {
  const condition = typeof data?.condition === "string" ? data.condition : "load";
  const textTarget = cleanInlineText(data?.text || "", 200).toLowerCase();
  const timeoutMs = Math.min(15_000, Math.max(200, Number(data?.timeoutMs) || 5_000));
  const startedAt = Date.now();

  const matchesCondition = () => {
    if (condition === "load") {
      return doc.readyState === "complete";
    }
    if (condition === "text" && textTarget) {
      const { text } = collectVisibleText(doc, win, 24_000);
      return text.toLowerCase().includes(textTarget);
    }
    return false;
  };

  if (condition === "load" && matchesCondition()) {
    return {
      readyState: doc.readyState,
      matched: true,
      waitedMs: 0,
    };
  }
  if (condition === "text" && textTarget && matchesCondition()) {
    return {
      readyState: doc.readyState,
      matched: true,
      waitedMs: 0,
    };
  }

  if (condition === "idle") {
    // Wait for document ready + a short calm settle window with no DOM mutations.
    const settleMs = Math.min(timeoutMs, 600);
    return await new Promise(resolve => {
      let done = false;
      let idleTimer = null;
      let maxTimer = null;
      let observer = null;

      const finish = matched => {
        if (done) {
          return;
        }
        done = true;
        if (idleTimer) {
          win.clearTimeout(idleTimer);
        }
        if (maxTimer) {
          win.clearTimeout(maxTimer);
        }
        try {
          observer?.disconnect();
        } catch {
          // Ignore.
        }
        resolve({
          readyState: doc.readyState,
          matched,
          waitedMs: Math.max(0, Date.now() - startedAt),
        });
      };

      const bump = () => {
        if (idleTimer) {
          win.clearTimeout(idleTimer);
        }
        idleTimer = win.setTimeout(() => {
          if (doc.readyState === "complete") {
            finish(true);
          }
        }, settleMs);
      };

      try {
        observer = new win.MutationObserver(() => bump());
        if (doc.documentElement) {
          observer.observe(doc.documentElement, {
            childList: true,
            subtree: true,
            characterData: true,
          });
        }
      } catch {
        // Ignore if observer unavailable.
      }
      maxTimer = win.setTimeout(() => finish(doc.readyState === "complete"), timeoutMs);
      bump();
    });
  }

  return await new Promise(resolve => {
    let done = false;
    let pollTimer = null;
    let maxTimer = null;

    const finish = matched => {
      if (done) {
        return;
      }
      done = true;
      if (pollTimer) {
        win.clearInterval(pollTimer);
      }
      if (maxTimer) {
        win.clearTimeout(maxTimer);
      }
      try {
        win.removeEventListener("load", onLoad);
      } catch {
        // Ignore.
      }
      resolve({
        readyState: doc.readyState,
        matched,
        waitedMs: Math.max(0, Date.now() - startedAt),
      });
    };

    const check = () => {
      if (matchesCondition()) {
        finish(true);
      }
    };
    const onLoad = () => check();

    win.addEventListener("load", onLoad, { once: true });
    pollTimer = win.setInterval(check, 120);
    maxTimer = win.setTimeout(() => finish(matchesCondition()), timeoutMs);
    check();
  });
}

export class ZoarMcpPageActorChild extends JSWindowActorChild {
  async receiveMessage(message) {
    const doc = this.document;
    const win = this.contentWindow;
    if (!doc || !win) {
      return { ok: false, code: "TARGET_STALE", message: "Page document unavailable." };
    }

    // Defense-in-depth scheme check even though JSWindowActor matches http/https only.
    const proto = (doc.location?.protocol || "").toLowerCase();
    if (proto !== "http:" && proto !== "https:") {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: "Internal or non-web documents cannot be accessed by MCP tools.",
      };
    }

    switch (message.name) {
      case "ZoarMcpPage:Read":
        return { ok: true, data: handleRead(doc, win, message.data) };
      case "ZoarMcpPage:Search":
        return { ok: true, data: handleSearch(doc, win, message.data) };
      case "ZoarMcpPage:Links":
        return { ok: true, data: handleLinks(doc, win, message.data) };
      case "ZoarMcpPage:Extract":
        return { ok: true, data: handleExtract(doc, win, message.data) };
      case "ZoarMcpPage:Scroll":
        return { ok: true, data: handleScroll(doc, win, message.data) };
      case "ZoarMcpPage:Wait":
        return { ok: true, data: await handleWait(doc, win, message.data) };
      default:
        return {
          ok: false,
          code: "INVALID_INPUT",
          message: `Unsupported page query: ${message.name}`,
        };
    }
  }
}
