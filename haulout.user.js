// ==UserScript==
// @name         HaulOut
// @namespace    dev.haulout
// @version      1.2.3
// @description  Haul out the open ChatGPT / Claude / Gemini / Grok / SuperGrok conversation as Markdown or JSON.
// @author       Catalyst Forge LLC
// @license      MIT
// @homepageURL  https://haulout.dev
// @supportURL   https://github.com/Catalyst-Forge-LLC/haulout/issues
// @downloadURL  https://haulout.dev/haulout.user.js
// @updateURL    https://haulout.dev/haulout.user.js
// @match        https://chatgpt.com/*
// @match        https://chat.openai.com/*
// @match        https://claude.ai/*
// @match        https://gemini.google.com/*
// @match        https://grok.com/*
// @match        https://*.grok.com/*
// @match        https://x.com/*
// @match        https://*.x.com/*
// @match        https://twitter.com/*
// @match        https://*.twitter.com/*
// @run-at       document-idle
// @grant        GM_info
// @inject-into  content
// @noframes
// ==/UserScript==

/* global GM_info */
(function () {
  "use strict";

  const BTN_ID = "haulout-fab";
  let busy = false;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function hostMatches(host, domain) {
    return host === domain || host.endsWith("." + domain);
  }

  function isGrokOnX(host, path, search) {
    if (!hostMatches(host, "x.com") && !hostMatches(host, "twitter.com")) return false;
    if (/^\/i\/grok(\/|$)/i.test(path || "")) return true;
    const hay = String(path || "") + String(search || "");
    return /(?:\?|&)conversation=/.test(hay) && /grok/i.test(hay);
  }

  function currentPlatform() {
    const host = location.hostname.replace(/^www\./, "").toLowerCase();
    const path = location.pathname || "";
    if (hostMatches(host, "chatgpt.com") || hostMatches(host, "chat.openai.com")) return "chatgpt";
    if (hostMatches(host, "claude.ai")) return "claude";
    if (hostMatches(host, "gemini.google.com")) return "gemini";
    if (hostMatches(host, "grok.com")) return "grok";
    if (isGrokOnX(host, path, location.search)) return "grok-x";
    return null;
  }

  function shouldShow() {
    return !!currentPlatform();
  }

  function ensureButton() {
    const want = shouldShow();
    let hostEl = document.getElementById(BTN_ID);
    if (!want) {
      if (hostEl) hostEl.remove();
      return;
    }
    if (hostEl) {
      syncBadgeToggle();
      return;
    }

    hostEl = document.createElement("div");
    hostEl.id = BTN_ID;
    hostEl.style.cssText = [
      "position:fixed",
      "z-index:2147483646",
      "right:16px",
      "bottom:88px",
      "font:12px/1.2 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif"
    ].join(";");

    const shadow = hostEl.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <style>
        :host { all: initial; }
        .wrap { display: flex; flex-direction: column; align-items: flex-end; gap: 6px; }
        button {
          cursor: pointer;
          border: 0;
          border-radius: 999px;
          padding: 10px 14px;
          font: 600 13px/1 -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif;
          background: #111;
          color: #fafafa;
          box-shadow: 0 8px 24px rgba(0,0,0,.35);
          border: 1px solid #3f3f46;
        }
        button:hover { background: #1c1c1f; }
        button[disabled] { opacity: .55; cursor: wait; }
        .hint { color: #a1a1aa; font-size: 11px; padding-right: 4px; }
        button.mini { padding: 6px 10px; font: 500 11px/1 -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif; background: #18181b; color: #a1a1aa; box-shadow: none; }
        button.mini[aria-pressed="true"] { color: #fafafa; }
      </style>
      <div class="wrap">
        <button type="button" id="go" title="Haul out this conversation (Alt+Shift+E)">Haul out</button>
        <button type="button" id="ts" class="mini" aria-pressed="true" title="Show or hide the message timestamps HaulOut adds to the page">Timestamps: on</button>
        <div class="hint">Alt+Shift+E</div>
      </div>
    `;
    const go = shadow.getElementById("go");
    go.addEventListener("click", () => startExport(go));
    shadow.getElementById("ts").addEventListener("click", () => setBadgesEnabled(!badgesEnabled()));
    document.documentElement.appendChild(hostEl);
    syncBadgeToggle();
  }

  async function startExport(btn) {
    if (busy) return;
    if (!currentPlatform()) {
      alert("Open a conversation first.");
      return;
    }
    busy = true;
    if (btn) btn.disabled = true;
    try {
      await haulOut();
    } finally {
      busy = false;
      if (btn) btn.disabled = false;
    }
  }

  function hookSpa() {
    const wrap = (name) => {
      const orig = history[name];
      if (typeof orig !== "function") return;
      history[name] = function () {
        const ret = orig.apply(this, arguments);
        const refresh = () => { ensureButton(); scheduleBadgeTick(); };
        queueMicrotask(refresh);
        setTimeout(refresh, 400);
        return ret;
      };
    };
    wrap("pushState");
    wrap("replaceState");
    window.addEventListener("popstate", () => { ensureButton(); scheduleBadgeTick(); });
    // Backstop: a userscript sandbox may not see the page's own pushState calls.
    setInterval(() => { ensureButton(); scheduleBadgeTick(); }, 2000);
  }

  document.addEventListener("keydown", (e) => {
    if (e.altKey && e.shiftKey && (e.key === "E" || e.key === "e") && !e.repeat) {
      e.preventDefault();
      const fab = document.getElementById(BTN_ID);
      const btn = fab && fab.shadowRoot && fab.shadowRoot.getElementById("go");
      startExport(btn);
    }
  }, true);

  /* ------------------------------------------------------------------ */
  /* Timestamp badges                                                    */
  /* ------------------------------------------------------------------ */
  // Small clocks beside each message, taken from the same conversation API data
  // the export reads. Display only: never written into an export, never invented
  // (no Date.now()), and nothing is shown for a message the API has not returned
  // yet (for example one still streaming). Each badge is a sibling placed AFTER
  // its message node, so the export scrapers never read it; htmlToMarkdown also
  // strips .haulout-ts-badge as a second guard.
  // Selector notes: "verified" = the export scrapers already use it in this file.
  // "UNVERIFIED" = taken from community reports, needs a live signed-in check.
  const BADGE_CLASS = "haulout-ts-badge";
  const BADGE_PREF_KEY = "haulout:badges";
  const BADGE_MAX_RETRIES = 2;
  const TS = {
    key: "",
    turns: null,
    byId: Object.create(null),
    fetching: false,
    lastFetch: 0,
    retries: 0,
    seq: 0,
    sawStreaming: false
  };
  let badgePrefMem = null;
  let badgeObserver = null;
  let badgeRaf = 0;
  let badgeTimer = 0;
  let geminiTokens = null;

  function curPath() {
    return location.pathname || "";
  }

  function queryFirst(selectors) {
    for (const sel of selectors) {
      let found = [];
      try { found = [...document.querySelectorAll(sel)]; } catch (_) {}
      if (found.length) return found;
    }
    return [];
  }

  function outermost(els) {
    return els.filter((el) => !els.some((o) => o !== el && o.contains(el)));
  }

  // Ordered fallbacks per platform. collect() returns { nodes, tail }.
  // Nodes carry el, id (matched against API ids) and role. When tail is true
  // there are no ids in the DOM, so the loaded nodes are aligned to the END of
  // the API list and only accepted when every role lines up.
  const BADGE_ADAPTERS = {
    chatgpt: {
      streaming: ['[data-testid="stop-button"]', 'button[aria-label*="Stop" i]'], // UNVERIFIED
      collect() {
        // Live ChatGPT (2026-12) puts the API message id on data-chatgpt-search-message-ids.
        // data-message-id / data-message-author-role are the older shape. Hidden transcript
        // copies (inert, data-open=false) repeat those ids and must not get a badge.
        const els = outermost([...document.querySelectorAll(
          "[data-chatgpt-search-message-ids], [data-chatgpt-selection-message-id], [data-message-author-role], [data-message-id], section[data-turn-id]"
        )].filter((el) => !isHiddenTranscript(el) && !isNavRegion(el)));
        const nodes = [];
        const seen = new Set();
        els.forEach((el) => {
          const id = chatgptDomId(el);
          if (!id || seen.has(id)) return;
          seen.add(id);
          nodes.push({ el, id, role: chatgptDomRole(el) });
        });
        return { nodes, tail: false };
      }
    },
    claude: {
      streaming: ['[data-is-streaming="true"]'], // verified attribute (domClaude); value true UNVERIFIED
      collect() {
        // user-message and data-is-streaming verified (domClaude). No message uuid is known
        // to exist in the DOM, so data-message-id is tried and is UNVERIFIED. Matching is tail-aligned.
        const users = queryFirst(['[data-testid="user-message"]', "div.font-user-message", "div.\\!font-user-message"]);
        const asst = queryFirst(["div[data-is-streaming]", ".font-claude-response"]);
        const nodes = [
          ...users.map((el) => ({ el, role: "user" })),
          ...asst.map((el) => ({ el, role: "assistant" }))
        ].sort((a, b) => docOrder(a.el, b.el));
        nodes.forEach((n) => { n.id = n.el.getAttribute("data-message-id") || null; });
        return { nodes, tail: true };
      }
    },
    grok: {
      streaming: ['button[aria-label*="Stop" i]'], // UNVERIFIED
      collect() {
        // id="response-<responseId>" is UNVERIFIED (community reports); it equals the API responseId.
        const withIds = outermost(queryFirst(['[id^="response-"]']));
        if (withIds.length) {
          return {
            nodes: withIds.map((el) => ({
              el,
              id: el.id.replace(/^response-/, ""),
              role: el.querySelector('[data-testid="user-message"]') ? "user"
                : el.querySelector('[data-testid="assistant-message"]') ? "assistant" : null
            })),
            tail: false
          };
        }
        // Fallback with no ids: data-testid bubbles (UNVERIFIED) or .message-bubble (verified, domGrok), tail-aligned.
        const bubbles = queryFirst(['[data-testid="user-message"], [data-testid="assistant-message"]', ".message-bubble"]);
        return {
          nodes: bubbles.map((el) => {
            const tid = el.getAttribute("data-testid");
            const wrap = el.closest("[class*='items-end'], [class*='items-start']") || el.parentElement;
            const cls = (wrap && wrap.className || "") + " " + (el.className || "");
            const role = tid === "user-message" ? "user" : tid === "assistant-message" ? "assistant"
              : (/items-end/.test(cls) ? "user" : "assistant");
            return { el, id: null, role };
          }),
          tail: true
        };
      }
    },
    gemini: {
      // One clock per prompt and reply pair, shown under the prompt only.
      pair: true,
      streaming: ['button[aria-label*="Stop" i]'], // UNVERIFIED
      turnFilter: (t) => t.role === "user",
      collect() {
        // user-query verified (domGemini). No ids known in the DOM, so tail-aligned.
        const els = queryFirst(["user-query"]);
        return { nodes: els.map((el) => ({ el, id: null, role: "user" })), tail: true };
      }
    }
  };

  function badgesEnabled() {
    if (badgePrefMem !== null) return badgePrefMem;
    try { return localStorage.getItem(BADGE_PREF_KEY) !== "0"; } catch (_) { return true; }
  }

  function setBadgesEnabled(on) {
    badgePrefMem = !!on;
    try { localStorage.setItem(BADGE_PREF_KEY, on ? "1" : "0"); } catch (_) {}
    syncBadgeToggle();
    if (on) {
      startBadgeLayer();
      scheduleBadgeTick();
    } else {
      stopBadgeLayer();
    }
  }

  function syncBadgeToggle() {
    const fab = document.getElementById(BTN_ID);
    const btn = fab && fab.shadowRoot && fab.shadowRoot.getElementById("ts");
    if (!btn) return;
    const on = badgesEnabled();
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.textContent = on ? "Timestamps: on" : "Timestamps: off";
    btn.hidden = !BADGE_ADAPTERS[currentPlatform()];
  }

  function conversationIdFor(p) {
    const path = curPath();
    if (p === "chatgpt") return (path.match(/\/c\/([a-zA-Z0-9-]+)/) || [])[1] || null;
    if (p === "claude") return (path.match(/\/chat\/([0-9a-f-]{36})/i) || [])[1] || null;
    if (p === "grok") return (path.match(/\/c\/([^/?#]+)/) || [])[1] || null;
    if (p === "gemini") {
      return (path.match(/\/(?:app|chat)\/([a-zA-Z0-9_-]+)/) || path.match(/\/gem\/[^/]+\/([a-zA-Z0-9_-]+)/) || [])[1] || null;
    }
    return null;
  }

  function removeBadges() {
    document.querySelectorAll("." + BADGE_CLASS).forEach((n) => n.remove());
  }

  // New conversation (or toggled back on): drop ids, ordered turns and badges,
  // and make any fetch still in flight for the old one ignore its result.
  function resetBadgeState(key) {
    TS.seq++;
    TS.key = key;
    TS.turns = null;
    TS.byId = Object.create(null);
    TS.fetching = false;
    TS.lastFetch = 0;
    TS.retries = 0;
    TS.sawStreaming = false;
    removeBadges();
  }

  function isStreaming(ad) {
    return ad.streaming.some((sel) => {
      try { return !!document.querySelector(sel); } catch (_) { return false; }
    });
  }

  async function requestTimestamps(platform) {
    if (TS.fetching) return;
    const seq = TS.seq;
    TS.fetching = true;
    TS.lastFetch = Date.now();
    try {
      const convo = await fetchViaApi(platform);
      if (seq !== TS.seq) return;
      const turns = ((convo && convo.turns) || []).map((t) => {
        const ms = t.timestamp ? Date.parse(t.timestamp) : NaN;
        return { id: t.id || null, role: t.role, ms: Number.isFinite(ms) ? ms : null };
      });
      const byId = Object.create(null);
      turns.forEach((t) => { if (t.id && t.ms) byId[t.id] = t.ms; });
      TS.turns = turns;
      TS.byId = byId;
    } catch (err) {
      if (seq === TS.seq) {
        if (TS.turns === null) TS.turns = [];
        console.debug("[HaulOut] timestamp fetch failed:", err);
      }
    } finally {
      if (seq === TS.seq) {
        TS.fetching = false;
        scheduleBadgeTick();
      }
    }
  }

  function matchBadges(ad, collected) {
    const nodes = collected.nodes;
    const out = new Array(nodes.length).fill(null);
    nodes.forEach((n, i) => {
      if (n.id && TS.byId[n.id]) out[i] = TS.byId[n.id];
    });
    if (collected.tail && nodes.length) {
      const turns = (TS.turns || []).filter(ad.turnFilter || (() => true));
      if (nodes.length <= turns.length) {
        const off = turns.length - nodes.length;
        const rolesAlign = nodes.every((n, i) => !n.role || !turns[off + i].role || n.role === turns[off + i].role);
        if (rolesAlign) {
          nodes.forEach((n, i) => {
            if (out[i] == null && turns[off + i].ms) out[i] = turns[off + i].ms;
          });
        }
      }
    }
    return out;
  }

  function formatBadgeTime(ms) {
    const d = new Date(ms);
    const opts = { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" };
    if (d.getFullYear() !== new Date().getFullYear()) opts.year = "numeric";
    return d.toLocaleString(undefined, opts);
  }

  function renderBadge(node, ms, ad) {
    const el = node.el;
    if (!el.parentNode) return;
    const next = el.nextElementSibling;
    let badge = next && next.classList && next.classList.contains(BADGE_CLASS) ? next : null;
    if (!badge) {
      badge = document.createElement("div");
      badge.className = BADGE_CLASS;
      badge.setAttribute("contenteditable", "false");
      badge.style.cssText = [
        "display:block",
        "font:11px/1.4 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif",
        "color:#888",
        "opacity:.75",
        "margin:2px 0 6px",
        "user-select:none",
        "-webkit-user-select:none",
        "cursor:default",
        "text-align:" + (node.role === "user" ? "right" : "left")
      ].join(";");
      el.insertAdjacentElement("afterend", badge);
    }
    if (badge.getAttribute("data-haulout-ms") !== String(ms)) {
      const d = new Date(ms);
      badge.setAttribute("data-haulout-ms", String(ms));
      badge.textContent = formatBadgeTime(ms);
      badge.title = d.toLocaleString(undefined, { dateStyle: "full", timeStyle: "medium" }) +
        (ad.pair ? " (prompt and reply share this time)" : "");
    }
  }

  function badgeTick() {
    badgeRaf = 0;
    try {
      if (!badgesEnabled()) return;
      const platform = currentPlatform();
      const ad = platform && BADGE_ADAPTERS[platform];
      if (!ad) {
        if (TS.key) { resetBadgeState(""); }
        return;
      }
      const id = conversationIdFor(platform);
      const key = id ? platform + ":" + id : "";
      if (key !== TS.key) resetBadgeState(key);
      if (!key) return;

      const streaming = isStreaming(ad);
      if (streaming) TS.sawStreaming = true;
      else if (TS.sawStreaming) { TS.sawStreaming = false; TS.retries = 0; }

      if (TS.turns === null) {
        requestTimestamps(platform);
        return;
      }
      const collected = ad.collect();
      const matched = matchBadges(ad, collected);
      let missing = 0;
      collected.nodes.forEach((n, i) => {
        if (matched[i]) renderBadge(n, matched[i], ad);
        else missing++;
      });
      // Messages the API had not returned yet (just sent, or finished streaming):
      // ask again, a couple of times, once the reply has stopped streaming.
      if (missing && !streaming && !TS.fetching && TS.retries < BADGE_MAX_RETRIES) {
        const wait = 4000 - (Date.now() - TS.lastFetch);
        if (wait > 0) {
          scheduleBadgeTick(wait);
        } else {
          TS.retries++;
          requestTimestamps(platform);
        }
      }
    } catch (err) {
      console.debug("[HaulOut] badge pass failed:", err);
    }
  }

  function scheduleBadgeTick(delay) {
    if (!badgesEnabled()) return;
    if (delay > 0) {
      clearTimeout(badgeTimer);
      badgeTimer = setTimeout(() => scheduleBadgeTick(0), delay);
      return;
    }
    if (badgeRaf) return;
    badgeRaf = requestAnimationFrame(badgeTick);
  }

  function isOwnMutation(r) {
    if (r.target && r.target.nodeType === 1 && r.target.classList.contains(BADGE_CLASS)) return true;
    const nodes = [...r.addedNodes, ...r.removedNodes];
    return nodes.length > 0 && nodes.every((n) =>
      n.nodeType === 1 && (n.classList.contains(BADGE_CLASS) || n.id === BTN_ID || n.id === "haulout-ui"));
  }

  function startBadgeLayer() {
    if (badgeObserver || !badgesEnabled() || !document.documentElement) return;
    badgeObserver = new MutationObserver((records) => {
      if (records.every(isOwnMutation)) return;
      scheduleBadgeTick();
    });
    badgeObserver.observe(document.documentElement, { childList: true, subtree: true });
  }

  function stopBadgeLayer() {
    if (badgeObserver) { badgeObserver.disconnect(); badgeObserver = null; }
    if (badgeRaf) { cancelAnimationFrame(badgeRaf); badgeRaf = 0; }
    clearTimeout(badgeTimer);
    resetBadgeState("");
  }
  try {
    console.info("[HaulOut] " + ((typeof GM_info !== "undefined" && GM_info.script && GM_info.script.version) || "1.2.3") + " on " + location.host + location.pathname);
  } catch (_) {}

  const boot = () => {
    ensureButton();
    startBadgeLayer();
    scheduleBadgeTick();
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
  hookSpa();

async function haulOut() {
  const VERSION = "1.2.3";
  const exportedAt = new Date().toISOString();

  const href = location.href;
  const platform = currentPlatform();

  if (!platform) {
    alert("Open a conversation on ChatGPT, Claude, Gemini, grok.com, or x.com/i/grok first.");
    return;
  }

  const ui = makeUI();
  ui.status("Preparing export…");

  try {
    const format = await ui.chooseFormat();
    if (!format) { ui.remove(); return; }

    ui.status("Scrolling the thread so lazy-loaded turns appear…");
    const scrollMeta = await hydrateByScrolling();

    ui.status("Trying the site’s conversation API…");
    let convo = null;
    let source = "dom";
    try {
      convo = await fetchViaApi(platform);
      if (convo && convo.turns && convo.turns.length) source = "api";
    } catch (err) {
      console.warn("[HaulOut] API path failed:", err);
    }

    if (!convo || !convo.turns || !convo.turns.length) {
      ui.status("API unavailable — reading the rendered thread…");
      convo = extractViaDom(platform);
      source = "dom";
    }

    if (!convo || !convo.turns || !convo.turns.length) {
      throw new Error("No messages found. Scroll the conversation into view and try again. Selectors may have changed.");
    }

    convo.exporter = "haulout";
    convo.exporterVersion = VERSION;
    convo.exportedAt = exportedAt;
    convo.platform = platform;
    convo.source = source;
    convo.url = href;
    convo.scroll = scrollMeta;
    if (!convo.title) convo.title = guessTitle(platform);

    const stamp = exportedAt.replace(/[:.]/g, "-");
    const slug = slugify(convo.title || platform).slice(0, 60) || "conversation";
    const base = `haulout-${stamp.slice(0, 10)}-${platform}-${slug}`;

    if (format === "json") {
      download(`${base}.json`, JSON.stringify(convo, null, 2), "application/json");
    } else {
      download(`${base}.md`, toMarkdown(convo), "text/markdown;charset=utf-8");
    }

    ui.done(`${convo.turns.length} turns · ${source.toUpperCase()} · ${format.toUpperCase()}`);
  } catch (err) {
    console.error(err);
    ui.fail(err && err.message ? err.message : String(err));
  }
}

  /* ------------------------------------------------------------------ */
  /* UI                                                                  */
  /* ------------------------------------------------------------------ */
  function makeUI() {
    const existing = document.getElementById("haulout-ui");
    if (existing) existing.remove();
    const box = document.createElement("div");
    box.id = "haulout-ui";
    box.setAttribute("style", [
      "position:fixed", "z-index:2147483647", "top:16px", "right:16px",
      "width:320px", "font:13px/1.4 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif",
      "background:#111", "color:#f4f4f5", "border:1px solid #3f3f46",
      "border-radius:12px", "padding:14px 14px 12px", "box-shadow:0 12px 40px rgba(0,0,0,.45)"
    ].join(";"));
    box.innerHTML = `
      <div style="font-weight:650;margin-bottom:6px">Haul out</div>
      <div id="haulout-status" style="color:#a1a1aa;margin-bottom:10px">…</div>
      <div id="haulout-actions" style="display:flex;gap:8px;flex-wrap:wrap"></div>
    `;
    document.documentElement.appendChild(box);
    const statusEl = box.querySelector("#haulout-status");
    const actions = box.querySelector("#haulout-actions");
    return {
      status(t) { statusEl.textContent = t; },
      chooseFormat() {
        return new Promise((resolve) => {
          statusEl.textContent = "Haul out this conversation as:";
          actions.innerHTML = "";
          [["md", "Markdown"], ["json", "JSON"], [null, "Cancel"]].forEach(([val, label]) => {
            const b = document.createElement("button");
            b.textContent = label;
            b.setAttribute("style",
              "cursor:pointer;border:0;border-radius:8px;padding:7px 10px;font:inherit;font-weight:600;" +
              (val ? "background:#fafafa;color:#111" : "background:#27272a;color:#e4e4e7"));
            b.onclick = () => { actions.innerHTML = ""; resolve(val); };
            actions.appendChild(b);
          });
        });
      },
      done(t) {
        statusEl.textContent = "Saved · " + t;
        setTimeout(() => box.remove(), 3500);
      },
      fail(t) {
        statusEl.textContent = "Failed · " + t;
        actions.innerHTML = "";
        const b = document.createElement("button");
        b.textContent = "Dismiss";
        b.setAttribute("style", "cursor:pointer;border:0;border-radius:8px;padding:7px 10px;font:inherit;background:#27272a;color:#e4e4e7");
        b.onclick = () => box.remove();
        actions.appendChild(b);
      },
      remove() { box.remove(); }
    };
  }

  /* ------------------------------------------------------------------ */
  /* Scroll hydrator                                                     */
  /* ------------------------------------------------------------------ */
  function isNavRegion(el) {
    if (!el || !el.closest) return false;
    return !!el.closest("nav, aside, [role='navigation'], [role='listbox']");
  }

  function isHiddenTranscript(el) {
    if (!el || !el.closest) return false;
    if (el.closest("[inert], [data-open='false']")) return true;
    let n = el;
    while (n && n !== document.body) {
      if (n.style && n.style.display === "none") return true;
      n = n.parentElement;
    }
    return false;
  }

  function chatgptDomId(el) {
    const raw = el.getAttribute("data-chatgpt-search-message-ids")
      || el.getAttribute("data-chatgpt-selection-message-id")
      || el.getAttribute("data-accepted-prompt-id")
      || el.getAttribute("data-message-id")
      || el.getAttribute("data-turn-id");
    if (!raw) return null;
    const id = String(raw).trim().split(/\s+/)[0];
    return id || null;
  }

  function chatgptDomRole(el) {
    const marked = el.querySelector("[data-conversation-role]");
    const fromMark = normalizeRole(marked && marked.getAttribute("data-conversation-role"));
    if (fromMark) return fromMark;
    const legacy = normalizeRole(el.getAttribute("data-message-author-role") || el.getAttribute("data-turn"));
    if (legacy) return legacy;
    if (el.hasAttribute("data-chatgpt-assistant-response") || el.querySelector("[data-chatgpt-assistant-response]")) return "assistant";
    if (el.hasAttribute("data-user-message-bubble") || el.querySelector("[data-user-message-bubble]")) return "user";
    return null;
  }

  function canScroll(n) {
    if (!n || n.nodeType !== 1) return false;
    const s = getComputedStyle(n);
    const oy = s.overflowY;
    if (oy !== "auto" && oy !== "scroll" && oy !== "overlay") return false;
    return n.scrollHeight > n.clientHeight + 40;
  }

  function scrollParentOf(el) {
    let n = el;
    while (n && n !== document.documentElement) {
      if (!isNavRegion(n) && canScroll(n)) return n;
      n = n.parentElement;
    }
    return null;
  }

  function releaseNavFocus() {
    const el = document.activeElement;
    if (!el || el === document.body || el === document.documentElement) return;
    if (!isNavRegion(el)) return;
    try { el.blur(); } catch (_) {}
  }

  function threadAnchors() {
    const sel = {
      chatgpt: "[data-turn-transcript], [data-chatgpt-search-message-ids], [data-message-author-role]",
      claude: "[data-testid='user-message'], .font-claude-response",
      gemini: "user-query, model-response",
      grok: ".message-bubble, [class*='message-bubble']",
      "grok-x": "main article"
    }[currentPlatform()];
    if (!sel) return [];
    try {
      return [...document.querySelectorAll(sel)].filter((el) => !isNavRegion(el) && !isHiddenTranscript(el));
    } catch (_) {
      return [];
    }
  }

  function findScrollRoot() {
    const anchors = threadAnchors();
    if (anchors.length) return scrollParentOf(anchors[0]);
    const hinted = document.querySelector(".thread-scroll-container, #thread, [data-testid='conversation-panel'], #last-reply-container");
    if (hinted && !isNavRegion(hinted)) {
      if (canScroll(hinted)) return hinted;
      const parent = scrollParentOf(hinted);
      if (parent) return parent;
    }
    const focused = document.activeElement;
    const nodes = [];
    document.querySelectorAll("div,main,section").forEach((n) => {
      if (isNavRegion(n) || !canScroll(n)) return;
      if (focused && isNavRegion(focused) && n.contains(focused)) return;
      nodes.push(n);
    });
    nodes.sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight));
    return nodes[0] || null;
  }

  async function hydrateByScrolling() {
    releaseNavFocus();
    const root = findScrollRoot();
    if (!root) return { container: "none", startHeight: 0, endHeight: 0, steps: 0 };
    const startH = root.scrollHeight;
    const orig = root.scrollTop;

    // Pull older turns by sitting at the top (virtualized lists load on scroll).
    let topStable = 0;
    let lastTopH = -1;
    for (let i = 0; i < 50 && topStable < 3; i++) {
      root.scrollTop = 0;
      if (root === document.scrollingElement || root === document.documentElement) window.scrollTo(0, 0);
      await sleep(220);
      const h = root.scrollHeight;
      if (h === lastTopH && root.scrollTop <= 2) topStable++;
      else topStable = 0;
      lastTopH = h;
    }

    // Walk down so every viewport-bound turn is realized.
    let downStable = 0;
    let lastH = root.scrollHeight;
    let steps = 0;
    while (steps < 180 && downStable < 4) {
      const step = Math.max(Math.floor(root.clientHeight * 0.65), 360);
      root.scrollTop = Math.min(root.scrollTop + step, root.scrollHeight);
      if (root === document.scrollingElement || root === document.documentElement) {
        window.scrollBy(0, step);
      }
      await sleep(260);
      const h = root.scrollHeight;
      const atBottom = root.scrollTop + root.clientHeight >= h - 8;
      if (h === lastH && atBottom) downStable++;
      else downStable = 0;
      lastH = h;
      steps++;
    }

    // Leave the view near the bottom (where people usually are).
    root.scrollTop = orig;
    return {
      container: describe(root),
      startHeight: startH,
      endHeight: root.scrollHeight,
      steps
    };
  }

  function describe(el) {
    if (!el || !el.tagName) return "document";
    return el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") +
      (el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".") : "");
  }

  /* ------------------------------------------------------------------ */
  /* API extractors                                                      */
  /* ------------------------------------------------------------------ */
  async function fetchViaApi(p) {
    if (p === "chatgpt") return fetchChatGPT();
    if (p === "claude") return fetchClaude();
    if (p === "grok") return fetchGrok();
    if (p === "gemini") return fetchGemini();
    return null;
  }

  async function jget(url, headers) {
    const res = await fetch(url, { credentials: "include", headers: headers || { Accept: "application/json" } });
    if (!res.ok) throw new Error(res.status + " " + url);
    return res.json();
  }

  async function jpost(url, body, headers) {
    const res = await fetch(url, {
      method: "POST",
      credentials: "include",
      headers: Object.assign({ Accept: "application/json", "Content-Type": "application/json" }, headers || {}),
      body: JSON.stringify(body)
    });
    if (!res.ok) throw new Error(res.status + " " + url);
    return res.json();
  }

  async function fetchChatGPT() {
    const id = (curPath().match(/\/c\/([a-zA-Z0-9-]+)/) || [])[1];
    if (!id) return null;
    const session = await jget("/api/auth/session");
    const token = session && session.accessToken;
    if (!token) throw new Error("ChatGPT session token missing");
    const data = await jget("/backend-api/conversation/" + id, {
      Accept: "application/json",
      Authorization: "Bearer " + token
    });
    const mapping = data.mapping || {};
    const turns = [];
    const seen = new Set();
    let node = data.current_node;
    const chain = [];
    while (node && mapping[node] && !seen.has(node)) {
      seen.add(node);
      chain.push(mapping[node]);
      node = mapping[node].parent;
    }
    chain.reverse();
    chain.forEach((n) => {
      const m = n.message;
      if (!m) return;
      const role = m.author && m.author.role;
      if (role !== "user" && role !== "assistant") return;
      const text = chatgptContent(m);
      if (!text) return;
      turns.push({
        id: m.id,
        role,
        speaker: role === "user" ? "You" : "ChatGPT",
        timestamp: isoFromUnix(m.create_time),
        model: m.metadata && (m.metadata.model_slug || m.metadata.default_model_slug),
        text
      });
    });
    const project = guessChatGPTProject();
    return {
      conversationId: data.conversation_id || id,
      title: data.title || guessTitle("chatgpt"),
      project,
      model: data.default_model_slug,
      createdAt: isoFromUnix(data.create_time),
      updatedAt: isoFromUnix(data.update_time),
      turns
    };
  }

  function chatgptContent(m) {
    const c = m.content;
    if (!c) return "";
    if (typeof c === "string") return c.trim();
    const parts = [];
    const add = (x) => { if (x && String(x).trim()) parts.push(String(x).trim()); };
    if (Array.isArray(c.parts)) {
      c.parts.forEach((p) => {
        if (typeof p === "string") add(p);
        else if (p && typeof p.text === "string") add(p.text);
        else if (p && p.content_type === "audio_transcription" && p.text) add(p.text);
      });
    } else if (typeof c.text === "string") add(c.text);
    return parts.join("\n\n").trim();
  }

  function guessChatGPTProject() {
    const m = curPath().match(/\/g\/g-p-([a-zA-Z0-9]+)(?:-([^/]+))?/);
    if (m) return decodeURIComponent((m[2] || m[1]).replace(/-/g, " "));
    const crumb = document.querySelector("nav [data-project-name], a[href*='/g/']");
    if (crumb && crumb.textContent) return cleanText(crumb.textContent);
    return null;
  }

  async function fetchClaude() {
    const id = (curPath().match(/\/chat\/([0-9a-f-]{36})/i) || [])[1];
    if (!id) return null;
    const orgs = await jget("/api/organizations");
    const cookieOrg = (document.cookie.match(/lastActiveOrg=([^;]+)/) || [])[1];
    const list = Array.isArray(orgs) ? orgs : [];
    const ordered = list.slice().sort((a, b) => (a.uuid === cookieOrg ? -1 : b.uuid === cookieOrg ? 1 : 0));
    let data = null;
    let orgUuid = null;
    for (const org of ordered) {
      try {
        data = await jget(
          "/api/organizations/" + org.uuid + "/chat_conversations/" + id +
          "?tree=True&rendering_mode=messages&render_all_tools=true"
        );
        orgUuid = org.uuid;
        break;
      } catch (_) { /* try next org */ }
    }
    if (!data) throw new Error("Claude conversation API failed");
    const raw = claudeActiveBranch(data);
    const turns = raw.map((m) => {
      const role = normalizeRole(m.sender || m.role || (m.author && m.author.role));
      const text = claudeText(m);
      return {
        id: m.uuid || m.id,
        role,
        speaker: role === "user" ? "You" : "Claude",
        timestamp: m.created_at || m.createdAt || null,
        text
      };
    }).filter((t) => t.text);
    const project = data.project && (data.project.name || data.project.uuid) ||
      guessClaudeProject();
    return {
      conversationId: data.uuid || id,
      title: data.name || data.title || guessTitle("claude"),
      project,
      model: data.model,
      organizationId: orgUuid,
      createdAt: data.created_at || data.createdAt || null,
      updatedAt: data.updated_at || data.updatedAt || null,
      turns
    };
  }

  // Claude returns every branch (edits, retries) in chat_messages. Follow the one
  // on screen: current_leaf_message_uuid, then parent_message_uuid up to the root.
  function claudeActiveBranch(data) {
    const all = data.chat_messages || data.messages || [];
    const leaf = data.current_leaf_message_uuid;
    if (!leaf || !Array.isArray(all) || !all.length) return all;
    if (!all.some((m) => m.parent_message_uuid)) return all;
    const byUuid = new Map(all.map((m) => [m.uuid || m.id, m]));
    const chain = [];
    const seen = new Set();
    let cur = byUuid.get(leaf);
    while (cur && !seen.has(cur.uuid || cur.id)) {
      seen.add(cur.uuid || cur.id);
      chain.push(cur);
      cur = byUuid.get(cur.parent_message_uuid);
    }
    return chain.length ? chain.reverse() : all;
  }
  function claudeText(m) {
    if (typeof m.text === "string" && m.text.trim()) return m.text.trim();
    const parts = [];
    const content = m.content || m.contents || [];
    const walk = (node) => {
      if (!node) return;
      if (typeof node === "string") { parts.push(node); return; }
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (typeof node.text === "string") parts.push(node.text);
      if (node.type === "tool_use" && node.name) parts.push("[Tool: " + node.name + "]");
      if (node.type === "artifact" && node.title) parts.push("[Artifact: " + node.title + "]");
      if (Array.isArray(node.content)) node.content.forEach(walk);
    };
    walk(content);
    if (Array.isArray(m.attachments)) {
      m.attachments.forEach((a) => {
        if (a.extracted_content) parts.push(a.extracted_content);
        else if (a.file_name || a.filename) parts.push("[Attachment: " + (a.file_name || a.filename) + "]");
      });
    }
    return parts.join("\n\n").trim();
  }

  function guessClaudeProject() {
    const m = curPath().match(/\/project\/([0-9a-f-]+)/i);
    const label = document.querySelector("a[href*='/project/']");
    if (label && label.textContent) return cleanText(label.textContent);
    return m ? m[1] : null;
  }

  async function fetchGrok() {
    const id = (curPath().match(/\/c\/([^/?#]+)/) || curPath().match(/conversation=([^&]+)/) || [])[1];
    if (!id) return null;
    const enc = encodeURIComponent(id);
    let detail = null;
    try { detail = await jget("/rest/app-chat/conversations_v2/" + enc); } catch (_) {}
    const convo = (detail && (detail.conversation || detail)) || {};
    let nodes = [];
    try {
      const nodePayload = await jget("/rest/app-chat/conversations/" + enc + "/response-node");
      nodes = nodePayload.responseNodes || nodePayload.nodes || nodePayload || [];
    } catch (_) {}
    const ids = (Array.isArray(nodes) ? nodes : [])
      .map((n) => n.responseId || n.id || n)
      .filter((x) => typeof x === "string");
    let loaded = [];
    if (ids.length) {
      try {
        const body = await jpost("/rest/app-chat/conversations/" + enc + "/load-responses", { responseIds: ids });
        loaded = body.responses || body.items || body || [];
      } catch (_) {}
    }
    if (!Array.isArray(loaded) || !loaded.length) {
      try {
        const body = await jpost("/rest/app-chat/conversations/" + enc + "/load-responses", {});
        loaded = body.responses || body.items || [];
      } catch (_) {}
    }
    const records = Array.isArray(loaded) ? loaded : [];
    const turns = [];
    records.forEach((r) => {
      const role = normalizeRole(r.sender || r.role || r.author);
      const text = (typeof r.message === "string" ? r.message : r.text || r.content || "").trim();
      if (!role || !text) return;
      turns.push({
        id: r.responseId || r.id,
        role,
        speaker: role === "user" ? "You" : "Grok",
        timestamp: isoFromUnix(r.createTime || r.createdAt || r.created_at),
        text
      });
    });
    return {
      conversationId: convo.conversationId || convo.id || id,
      title: convo.title || guessTitle("grok"),
      project: convo.canvasId || convo.projectId || null,
      model: convo.modelName || convo.model || null,
      createdAt: isoFromUnix(convo.createTime || convo.createdAt),
      turns
    };
  }

  // Gemini: same-origin batchexecute RPC "hNvQHb" (read chat). The response layout
  // is reverse-engineered by third parties and UNVERIFIED against a live session
  // by HaulOut (see docs/COMPATIBILITY.md): payload[0] = turns, payload[1] = cursor
  // for older turns; per turn t[0] = [convId, responseId], t[2][0][0] = prompt text,
  // t[3][0][0][1][0] = reply text, t[4] = [epochSeconds, nanos]. Gemini keeps one
  // clock per prompt and reply pair, so both turns of a pair carry the same time.
  // If the layout does not parse, this returns null and the export reads the page.
  async function fetchGemini() {
    const cid = geminiConversationKey();
    if (!cid) return null;
    let tokens = await geminiGetTokens(false);
    let rows = await geminiReadChat(cid, tokens);
    if (!rows.length) {
      tokens = await geminiGetTokens(true);
      rows = await geminiReadChat(cid, tokens);
    }
    const seen = new Set();
    const pairs = [];
    rows.forEach((t, i) => {
      const rid = t && t[0] && t[0][1];
      if (typeof rid !== "string" || seen.has(rid)) return;
      seen.add(rid);
      pairs.push({
        rid,
        i,
        prompt: geminiString(t[2] && t[2][0] && t[2][0][0]),
        reply: geminiString(t[3] && t[3][0] && t[3][0][0] && t[3][0][0][1] && t[3][0][0][1][0]),
        ms: geminiMs(t[4])
      });
    });
    // Oldest first by the RPC's own clock. Without clocks, assume pages arrive newest first.
    pairs.sort((a, b) => ((a.ms || 0) - (b.ms || 0)) || (b.i - a.i));
    const turns = [];
    pairs.forEach((p) => {
      const iso = p.ms ? new Date(p.ms).toISOString() : null;
      if (p.prompt) turns.push({ id: p.rid + ":user", role: "user", speaker: "You", timestamp: iso, text: p.prompt });
      if (p.reply) turns.push({ id: p.rid, role: "assistant", speaker: "Gemini", timestamp: iso, text: p.reply });
    });
    if (!turns.some((t) => t.role === "assistant")) return null;
    const clocks = pairs.map((p) => p.ms).filter(Boolean);
    return {
      conversationId: cid.replace(/^c_/, ""),
      title: guessTitle("gemini"),
      project: null,
      createdAt: clocks.length ? new Date(Math.min(...clocks)).toISOString() : null,
      updatedAt: clocks.length ? new Date(Math.max(...clocks)).toISOString() : null,
      turns
    };
  }

  function geminiConversationKey() {
    const id = conversationIdFor("gemini");
    if (!id) return null;
    return id.startsWith("c_") ? id : "c_" + id;
  }

  function geminiPrefix() {
    return (curPath().match(/^\/u\/\d+/) || [""])[0];
  }

  function geminiString(v) {
    return typeof v === "string" ? v.trim() : "";
  }

  function geminiMs(v) {
    if (Array.isArray(v) && typeof v[0] === "number" && v[0] > 1e9) {
      return v[0] * 1000 + Math.floor((Number(v[1]) || 0) / 1e6);
    }
    if (typeof v === "number" && v > 1e9) return v * 1000;
    return null;
  }

  // Page tokens the app itself sends with every batchexecute call.
  async function geminiGetTokens(force) {
    if (geminiTokens && !force && Date.now() - geminiTokens.time < 10 * 60 * 1000) return geminiTokens;
    const res = await fetch(location.origin + geminiPrefix() + "/app", { credentials: "include" });
    if (!res.ok) throw new Error(res.status + " /app");
    const html = await res.text();
    const pick = (name) => {
      const raw = (html.match(new RegExp('"' + name + '":"([^"]+)"')) || [])[1] || "";
      try { return JSON.parse('"' + raw + '"'); } catch (_) { return raw; }
    };
    const token = pick("SNlM0e");
    if (!token) throw new Error("Gemini page token not found");
    geminiTokens = { token, bl: pick("cfb2h"), sid: pick("FdrFJe"), time: Date.now() };
    return geminiTokens;
  }

  async function geminiReadChat(cid, tokens) {
    const rows = [];
    const seenCursors = new Set();
    let cursor = null;
    for (let page = 0; page < 60; page++) {
      const payload = [cid, 50, cursor, 1, [1], [4], null, 1];
      const params = new URLSearchParams({
        rpcids: "hNvQHb",
        "source-path": curPath(),
        hl: document.documentElement.lang || "en",
        _reqid: String(100000 + Math.floor(Math.random() * 900000)),
        rt: "c"
      });
      if (tokens.bl) params.set("bl", tokens.bl);
      if (tokens.sid) params.set("f.sid", tokens.sid);
      const body = new URLSearchParams({
        "f.req": JSON.stringify([[["hNvQHb", JSON.stringify(payload), null, "generic"]]]),
        at: tokens.token
      });
      const res = await fetch(location.origin + geminiPrefix() + "/_/BardChatUi/data/batchexecute?" + params.toString(), {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
        body: body.toString()
      });
      if (!res.ok) throw new Error(res.status + " batchexecute");
      const data = parseBatchExecute(await res.text(), "hNvQHb");
      const turns = data && Array.isArray(data[0]) ? data[0] : [];
      if (!turns.length) break;
      rows.push(...turns);
      const next = typeof data[1] === "string" && data[1] ? data[1] : null;
      if (!next || seenCursors.has(next)) break;
      seenCursors.add(next);
      cursor = next;
    }
    return rows;
  }

  // Strip Google's )]}' prefix, then read length-prefixed lines until the
  // wrb.fr frame for this RPC; its third field is itself JSON text.
  function parseBatchExecute(text, rpcId) {
    const cleaned = String(text || "").replace(/^\)\]\}'\s*/, "");
    for (const line of cleaned.split("\n")) {
      const s = line.trim();
      if (!s.startsWith("[")) continue;
      let parsed;
      try { parsed = JSON.parse(s); } catch (_) { continue; }
      const raw = findRpcPayload(parsed, rpcId);
      if (raw) {
        try { return JSON.parse(raw); } catch (_) { /* try the next line */ }
      }
    }
    return null;
  }

  function findRpcPayload(v, rpcId) {
    if (!Array.isArray(v)) return null;
    if (v[0] === "wrb.fr" && v[1] === rpcId && typeof v[2] === "string") return v[2];
    for (const c of v) {
      const m = findRpcPayload(c, rpcId);
      if (m) return m;
    }
    return null;
  }
  /* ------------------------------------------------------------------ */
  /* DOM extractors                                                      */
  /* ------------------------------------------------------------------ */
  function extractViaDom(p) {
    const extractors = {
      chatgpt: domChatGPT,
      claude: domClaude,
      gemini: domGemini,
      grok: domGrok,
      "grok-x": domGrokX
    };
    return extractors[p]();
  }

  function turn(role, speaker, el, extra) {
    const text = htmlToMarkdown(el).trim();
    if (!text) return null;
    return Object.assign({
      role,
      speaker,
      timestamp: nearestTime(el),
      text
    }, extra || {});
  }

  function domChatGPT() {
    const nodes = [...document.querySelectorAll("[data-message-author-role], section[data-turn]")];
    const turns = [];
    nodes.forEach((el) => {
      const role = normalizeRole(el.getAttribute("data-message-author-role") || el.getAttribute("data-turn"));
      if (!role) return;
      const content = el.querySelector(".markdown, .whitespace-pre-wrap") || el;
      const t = turn(role, role === "user" ? "You" : "ChatGPT", content);
      if (t) turns.push(t);
    });
    return {
      conversationId: (curPath().match(/\/c\/([a-zA-Z0-9-]+)/) || [])[1] || null,
      title: guessTitle("chatgpt"),
      project: guessChatGPTProject(),
      turns
    };
  }

  function domClaude() {
    const user = [...document.querySelectorAll('[data-testid="user-message"], div.font-user-message, div.\\!font-user-message')];
    const asst = [...document.querySelectorAll(".font-claude-response, [data-is-streaming]")];
    const all = [...new Set([...user, ...asst])].sort(docOrder);
    const turns = [];
    all.forEach((el) => {
      const isUser = el.matches('[data-testid="user-message"], div.font-user-message, div.\\!font-user-message') ||
        (el.className && String(el.className).includes("font-user-message"));
      const t = turn(isUser ? "user" : "assistant", isUser ? "You" : "Claude", el);
      if (t) turns.push(t);
    });
    return {
      conversationId: (curPath().match(/\/chat\/([0-9a-f-]+)/i) || [])[1] || null,
      title: guessTitle("claude"),
      project: guessClaudeProject(),
      turns
    };
  }

  function domGemini() {
    const raw = [...document.querySelectorAll("user-query, user-query-content, model-response, message-content")];
    const nodes = raw.filter((el) => !raw.some((other) => other !== el && other.contains(el)));
    const turns = [];
    nodes.forEach((el) => {
      const tag = el.tagName.toLowerCase();
      const isUser = tag === "user-query" || tag === "user-query-content";
      const content = isUser
        ? (el.querySelector(".query-text, .query-content, user-query-content") || el)
        : (el.querySelector("message-content, .markdown, .model-response-text") || el);
      const t = turn(isUser ? "user" : "assistant", isUser ? "You" : "Gemini", content);
      if (t) {
        t.text = cleanGeminiText(t.text);
        if (t.text) turns.push(t);
      }
    });
    return {
      conversationId: (curPath().match(/\/app\/([a-zA-Z0-9_-]+)/) || [])[1] || null,
      title: guessTitle("gemini"),
      project: null,
      turns: dedupeAdjacentTurns(turns)
    };
  }

  function cleanGeminiText(text) {
    let t = String(text || "").replace(/^\s*(#{1,6}\s*)?(You said|Has dicho|Tú has dicho|Gemini said)\s*/gim, "");
    t = t.replace(/\n{3,}/g, "\n\n").trim();
    const blocks = t.split(/\n\n+/);
    const kept = [];
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i].trim();
      if (!block) continue;
      const stem = block.replace(/^#{1,6}\s*/, "").replace(/[.…]+$/u, "").replace(/\s+/g, " ").trim();
      const later = blocks.slice(i + 1).join("\n\n").replace(/\s+/g, " ");
      if (stem.length >= 12 && later.includes(stem)) continue;
      kept.push(block);
    }
    return kept.join("\n\n").trim();
  }

  function dedupeAdjacentTurns(turns) {
    const out = [];
    for (const t of turns) {
      const key = String(t.text || "").replace(/\s+/g, " ").trim();
      const prev = out[out.length - 1];
      if (prev && prev.role === t.role) {
        const prevKey = String(prev.text || "").replace(/\s+/g, " ").trim();
        if (prevKey === key) continue;
        if (key.startsWith(prevKey) && key.length > prevKey.length) {
          out[out.length - 1] = t;
          continue;
        }
        if (prevKey.startsWith(key) && prevKey.length > key.length) continue;
      }
      out.push(t);
    }
    return out;
  }

  function domGrok() {
    const bubbles = [...document.querySelectorAll(".message-bubble, [class*='message-bubble']")];
    const turns = [];
    bubbles.forEach((el) => {
      const wrap = el.closest("[class*='items-end'], [class*='items-start']") || el.parentElement;
      const cls = (wrap && wrap.className || "") + " " + (el.className || "");
      const isUser = /items-end/.test(cls);
      const t = turn(isUser ? "user" : "assistant", isUser ? "You" : "Grok", el);
      if (t) turns.push(t);
    });
    return {
      conversationId: (curPath().match(/\/c\/([^/?#]+)/) || [])[1] || null,
      title: guessTitle("grok"),
      project: null,
      turns
    };
  }

  function domGrokX() {
    const main = document.querySelector("main") || document.body;
    let bubbles = [...main.querySelectorAll('div[class*="r-imh66m"]')];
    if (!bubbles.length) {
      bubbles = [...main.querySelectorAll("div[data-testid], article, [class*='message']")]
        .filter((el) => cleanText(el.textContent).length > 1 && el.children.length < 20);
    }
    const turns = [];
    const seen = new Set();
    bubbles.forEach((el) => {
      const key = cleanText(el.textContent).slice(0, 80);
      if (seen.has(key)) return;
      seen.add(key);
      const cls = String(el.className || "");
      const isUser = cls.includes("r-1kt6imw") || /items-end/.test(cls);
      const t = turn(isUser ? "user" : "assistant", isUser ? "You" : "Grok", el);
      if (t && t.text.length > 0) turns.push(t);
    });
    return {
      conversationId: (location.search.match(/conversation=([^&]+)/) || [])[1] || null,
      title: guessTitle("grok-x"),
      project: null,
      turns
    };
  }

  /* ------------------------------------------------------------------ */
  /* HTML → Markdown                                                     */
  /* ------------------------------------------------------------------ */
  function htmlToMarkdown(root) {
    const clone = root.cloneNode(true);
    clone.querySelectorAll("script,style,button,svg,nav,input,textarea,[aria-hidden='true'],.haulout-ts-badge").forEach((n) => n.remove());
    const walk = (node) => {
      if (node.nodeType === 3) return node.nodeValue.replace(/\s+/g, " ");
      if (node.nodeType !== 1) return "";
      const tag = node.tagName.toLowerCase();
      const inner = [...node.childNodes].map(walk).join("");
      if (/^h[1-6]$/.test(tag)) {
        const n = Number(tag[1]);
        return "\n\n" + "#".repeat(n) + " " + inner.trim() + "\n\n";
      }
      if (tag === "pre") {
        const code = node.querySelector("code");
        const lang = ((code && code.className) || "").match(/language-([\w+-]+)/);
        const body = (code || node).textContent.replace(/\n$/, "");
        return "\n\n```" + (lang ? lang[1] : "") + "\n" + body + "\n```\n\n";
      }
      if (tag === "code" && node.parentElement && node.parentElement.tagName.toLowerCase() !== "pre") {
        return "`" + node.textContent + "`";
      }
      if (tag === "strong" || tag === "b") return "**" + inner.trim() + "**";
      if (tag === "em" || tag === "i") return "*" + inner.trim() + "*";
      if (tag === "a") {
        const hrefAttr = node.getAttribute("href");
        return hrefAttr ? "[" + inner.trim() + "](" + hrefAttr + ")" : inner;
      }
      if (tag === "img") {
        const src = node.getAttribute("src") || node.getAttribute("data-src") || "";
        const alt = node.getAttribute("alt") || "image";
        return src ? "![" + alt + "](" + src + ")" : "";
      }
      if (tag === "li") {
        const parent = node.parentElement && node.parentElement.tagName.toLowerCase();
        const bullet = parent === "ol" ? "1. " : "- ";
        return bullet + inner.trim() + "\n";
      }
      if (tag === "ul" || tag === "ol") return "\n" + inner + "\n";
      if (tag === "br") return "\n";
      if (tag === "blockquote") return "\n> " + inner.trim().replace(/\n/g, "\n> ") + "\n";
      if (tag === "p" || tag === "div" || tag === "section") return inner.trim() ? "\n\n" + inner.trim() + "\n\n" : "";
      if (tag === "table") return "\n\n" + tableToMd(node) + "\n\n";
      return inner;
    };
    return walk(clone).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  function tableToMd(table) {
    const rows = [...table.querySelectorAll("tr")].map((tr) =>
      [...tr.children].map((td) => cleanText(td.textContent).replace(/\\/g, "\\\\").replace(/\|/g, "\\|"))
    );
    if (!rows.length) return "";
    const head = rows[0];
    const sep = head.map(() => "---");
    const rest = rows.slice(1);
    return [head, sep, ...rest].map((r) => "| " + r.join(" | ") + " |").join("\n");
  }

  /* ------------------------------------------------------------------ */
  /* Markdown / helpers                                                  */
  /* ------------------------------------------------------------------ */
  function toMarkdown(convo) {
    const lines = [];
    lines.push("---");
    lines.push("exported_at: " + convo.exportedAt);
    lines.push("platform: " + convo.platform);
    lines.push("source: " + convo.source);
    lines.push("url: " + convo.url);
    if (convo.title) lines.push("title: " + yamlSafe(convo.title));
    if (convo.project) lines.push("project: " + yamlSafe(convo.project));
    if (convo.conversationId) lines.push("conversation_id: " + convo.conversationId);
    if (convo.model) lines.push("model: " + convo.model);
    if (convo.createdAt) lines.push("created_at: " + convo.createdAt);
    if (convo.updatedAt) lines.push("updated_at: " + convo.updatedAt);
    lines.push("turns: " + convo.turns.length);
    lines.push("exporter: " + convo.exporter + " " + convo.exporterVersion);
    lines.push("---");
    lines.push("");
    lines.push("# " + (convo.title || "Conversation"));
    lines.push("");
    lines.push("- **Platform:** " + labelFor(convo.platform));
    if (convo.project) lines.push("- **Project:** " + convo.project);
    lines.push("- **URL:** " + convo.url);
    if (convo.createdAt) lines.push("- **Created:** " + convo.createdAt);
    if (convo.updatedAt) lines.push("- **Updated:** " + convo.updatedAt);
    lines.push("- **Exported:** " + convo.exportedAt);
    lines.push("- **Turns:** " + convo.turns.length);
    lines.push("- **Source:** " + convo.source + (convo.source === "api" ? " (conversation API)" : " (rendered turns after scroll)"));
    lines.push("");
    convo.turns.forEach((t, i) => {
      lines.push("---");
      lines.push("");
      const when = t.timestamp ? " — " + t.timestamp : "";
      lines.push("### " + (t.speaker || t.role) + " · turn " + (i + 1) + when);
      lines.push("");
      lines.push(t.text);
      lines.push("");
    });
    return lines.join("\n");
  }

  function labelFor(p) {
    return ({
      chatgpt: "ChatGPT",
      claude: "Claude",
      gemini: "Gemini",
      grok: "Grok",
      "grok-x": "Grok on X"
    })[p] || p;
  }

  function guessTitle(p) {
    const raw = (document.title || "")
      .replace(/\s*[|–—-]\s*(ChatGPT|Claude|Gemini|Grok|X|Twitter).*$/i, "")
      .replace(/\s+on X\s*$/i, "")
      .trim();
    if (raw && raw.length > 1 && !/^(ChatGPT|Claude|Gemini|Grok|X)$/i.test(raw)) return raw;
    const heading = document.querySelector("h1, [data-testid='conversation-title']");
    if (heading && cleanText(heading.textContent)) return cleanText(heading.textContent);
    return p + " conversation";
  }

  function nearestTime(el) {
    const t = el.querySelector && el.querySelector("time");
    if (t && (t.dateTime || t.getAttribute("datetime"))) return t.dateTime || t.getAttribute("datetime");
    if (t && t.textContent) return cleanText(t.textContent);
    return null;
  }

  function normalizeRole(r) {
    const s = String(r || "").toLowerCase();
    if (s === "user" || s === "human" || s === "you") return "user";
    if (s === "assistant" || s === "bot" || s === "model" || s === "grok" || s === "claude" || s === "gemini" || s === "chatgpt") return "assistant";
    return null;
  }

  function isoFromUnix(v) {
    if (v == null || v === "") return null;
    if (typeof v === "string" && /T/.test(v)) return v;
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return null;
    const ms = n < 1e12 ? n * 1000 : n;
    return new Date(ms).toISOString();
  }

  function cleanText(s) {
    return String(s || "").replace(/\s+/g, " ").trim();
  }

  function slugify(s) {
    return String(s || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  }

  function yamlSafe(s) {
    const raw = String(s);
    if (!/[:#"\\\n]/.test(raw) && raw === raw.trim()) return raw;
    return '"' + raw.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n") + '"';
  }

  function docOrder(a, b) {
    const pos = a.compareDocumentPosition(b);
    if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
    if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
    return 0;
  }

  function download(name, text, type) {
    const blob = new Blob([text], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

})();
