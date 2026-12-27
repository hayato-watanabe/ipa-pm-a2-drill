/* ==========================================================================
   PM 午前II（科目A-2）過去問対策ツール 2027 — Public Edition (GitHub Pages + Local)
   ========================================================================== */

(() => {
  "use strict";

  const STORAGE_KEYS = {
    PROGRESS: "pm_a2_public_progress_v1",
    AI: "pm_a2_public_ai_settings_v1",
    AI_EXPLAIN_CACHE: "pm_a2_public_ai_explanations_v1",
    THEME: "pm_a2_public_theme_v1",
  };

  const state = {
    dataset: null,
    questions: [],
    questionMap: new Map(),
    isLocalServer: false,
    serverConfig: {
      envKeys: { gemini: false, openai: false, anthropic: false, ollama: false },
      defaultModels: {
        gemini: "gemini-helium",
        openai: "gpt-6-luna",
        anthropic: "claude-sonnet-5-6",
        ollama: "gemma3",
      },
      ollamaBaseUrl: "http://localhost:11434/v1",
    },
    progress: loadProgress(),
    aiSettings: loadAiSettings(),
    aiExplainCache: loadAiExplainCache(),
    currentView: "dashboard",
    session: null,
    timerInterval: null,
    aiConversation: [],
    aiBusy: false,
    forceLightImage: false,
    showOriginalImage: false,
  };

  const CHOICES_ORDER = ["ア", "イ", "ウ", "エ"];
  const CHOICE_SHORTCUTS = { ア: "1 / A", イ: "2 / I", ウ: "3 / U", エ: "4 / E" };

  const MAX_AI_CHAT_MSGS_PER_Q = 20;

  function defaultProgress() {
    return { version: 1, records: {}, sessions: [], aiChats: {} };
  }

  function loadProgress() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.PROGRESS);
      if (!raw) return defaultProgress();
      const parsed = JSON.parse(raw);
      return {
        version: 1,
        records: parsed.records || {},
        sessions: parsed.sessions || [],
        aiChats: parsed.aiChats && typeof parsed.aiChats === "object" ? parsed.aiChats : {},
      };
    } catch {
      return defaultProgress();
    }
  }

  function saveProgress() {
    try {
      localStorage.setItem(STORAGE_KEYS.PROGRESS, JSON.stringify(state.progress));
    } catch (e) {
      if (state.progress.aiChats && Object.keys(state.progress.aiChats).length > 10) {
        const keys = Object.keys(state.progress.aiChats);
        for (const k of keys.slice(0, Math.ceil(keys.length / 4))) {
          delete state.progress.aiChats[k];
        }
        try {
          localStorage.setItem(STORAGE_KEYS.PROGRESS, JSON.stringify(state.progress));
          return;
        } catch {}
      }
      console.error("Failed to save progress:", e);
    }
  }

  function getAiChatHistory(qId) {
    const chats = state.progress.aiChats || {};
    const list = chats[qId];
    return Array.isArray(list) ? list.filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string") : [];
  }

  function saveAiChatHistory(qId, conv) {
    if (!qId) return;
    if (!state.progress.aiChats || typeof state.progress.aiChats !== "object") {
      state.progress.aiChats = {};
    }
    const clean = (conv || [])
      .filter((m) => m && (m.role === "user" || m.role === "assistant") && (m.content || "").trim())
      .slice(-MAX_AI_CHAT_MSGS_PER_Q)
      .map((m) => ({ role: m.role, content: m.content }));
    if (clean.length === 0) delete state.progress.aiChats[qId];
    else state.progress.aiChats[qId] = clean;
    saveProgress();
  }

  function buildSavedAiChatDetailsHtml(qId) {
    const hist = getAiChatHistory(qId);
    if (hist.length === 0) return "";
    const msgsHtml = hist
      .map((m) => {
        const bodyHtml = m.role === "user" ? escapeHtml(m.content) : renderAiMarkdownHtml(m.content);
        return `<div class="ai-msg ${m.role}"><div class="ai-msg-role">${m.role === "user" ? "あなた" : "AI講師"}</div><div class="ai-msg-content">${bodyHtml}</div></div>`;
      })
      .join("");
    return `
      <details class="saved-ai-chat-details">
        <summary>💬 保存済みのAI講師との質問履歴（${hist.length}件）</summary>
        <div class="saved-ai-chat-list">${msgsHtml}</div>
      </details>
    `;
  }

  const LEGACY_MODEL_MIGRATION = {
    "gemini-2.5-flash": "gemini-helium",
    "gpt-4o-mini": "gpt-6-luna",
    "claude-3-5-haiku-latest": "claude-sonnet-5-6",
  };

  function rawHasCustomAi(parsed) {
    return Boolean(
      parsed &&
      (parsed.provider !== "gemini" ||
        (parsed.model && parsed.model !== "gemini-helium" && parsed.model !== "gemini-2.5-flash") ||
        parsed.apiKey ||
        (parsed.baseUrl && parsed.baseUrl !== "http://localhost:11434/v1"))
    );
  }

  function normalizeAiSettings(parsed) {
    const base = {
      provider: "gemini",
      model: "gemini-helium",
      apiKey: "",
      baseUrl: "http://localhost:11434/v1",
      modelsByProvider: {},
      baseUrlsByProvider: {},
      apiKeysByProvider: {},
      updatedAt: 0,
    };
    if (!parsed || typeof parsed !== "object") return base;
    const p = parsed.provider || "gemini";
    let m = parsed.model || "";
    if (LEGACY_MODEL_MIGRATION[m]) m = LEGACY_MODEL_MIGRATION[m];

    const modelsMap = { ...(parsed.modelsByProvider || {}) };
    for (const k of Object.keys(modelsMap)) {
      if (LEGACY_MODEL_MIGRATION[modelsMap[k]]) modelsMap[k] = LEGACY_MODEL_MIGRATION[modelsMap[k]];
    }
    if (m && !modelsMap[p]) modelsMap[p] = m;

    const urlsMap = { ...(parsed.baseUrlsByProvider || {}) };
    if (parsed.baseUrl && !urlsMap[p]) urlsMap[p] = parsed.baseUrl;

    const keysMap = { ...(parsed.apiKeysByProvider || {}) };
    if (parsed.apiKey && !keysMap[p]) keysMap[p] = parsed.apiKey;

    return {
      provider: p,
      model: modelsMap[p] || m || "gemini-helium",
      apiKey: keysMap[p] ?? parsed.apiKey ?? "",
      baseUrl: urlsMap[p] || parsed.baseUrl || "http://localhost:11434/v1",
      modelsByProvider: modelsMap,
      baseUrlsByProvider: urlsMap,
      apiKeysByProvider: keysMap,
      updatedAt: Number(parsed.updatedAt) || (rawHasCustomAi(parsed) ? 1 : 0),
    };
  }

  function loadAiSettings() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.AI);
      if (raw) return normalizeAiSettings(JSON.parse(raw));
    } catch {}
    return normalizeAiSettings(null);
  }

  function saveAiSettings(syncServer = true) {
    try {
      localStorage.setItem(STORAGE_KEYS.AI, JSON.stringify(state.aiSettings));
    } catch {}
    if (syncServer && state.isLocalServer) {
      fetch("./api/ai-settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(state.aiSettings),
      }).catch(() => {});
    }
  }

  function loadAiExplainCache() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.AI_EXPLAIN_CACHE);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }

  function saveAiExplainCache() {
    try {
      localStorage.setItem(STORAGE_KEYS.AI_EXPLAIN_CACHE, JSON.stringify(state.aiExplainCache));
    } catch {}
  }

  function getRecord(qId) {
    if (!state.progress.records[qId]) {
      state.progress.records[qId] = {
        attempts: 0,
        correct: 0,
        wrong: 0,
        wrongStreak: 0,
        lastResult: null,
        lastChoice: null,
        wrongChoices: [],
        lastConfidence: "high",
        guessedCorrectCount: 0,
        reviewDue: false,
        bookmarked: false,
        memo: "",
        lastAnsweredAt: null,
        totalTimeSec: 0,
      };
    }
    return state.progress.records[qId];
  }

  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatTime(totalSec) {
    const s = Math.max(0, Math.ceil(totalSec));
    return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 2800);
  }

  function rankClass(rank) {
    return `tag-${(rank || "c").toLowerCase()}`;
  }

  const RANK_LABELS = {
    S: "本命・最優先",
    A: "高確率・重要",
    B: "標準・押さえ",
    C: "補足・単発",
  };

  function formatRankLabel(rank, withPrefix = true) {
    const r = rank || "C";
    const desc = RANK_LABELS[r] || "補足・単発";
    return withPrefix ? `2027予測${r}：${desc}` : `${r}：${desc}`;
  }

  function isWeakQuestion(q, threshold = 2, includeBookmarked = true, includeGuess = true) {
    const rec = state.progress.records[q.id];
    if (!rec) return false;
    if (rec.wrong >= threshold) return true;
    if (includeBookmarked && rec.bookmarked) return true;
    if (includeGuess && rec.guessedCorrectCount > 0 && rec.reviewDue) return true;
    return false;
  }

  function assetUrl(relPath) {
    return relPath.startsWith("./") || relPath.startsWith("/") ? relPath : `./${relPath}`;
  }

  function hasStructuredContent(q) {
    return Boolean(
      q &&
      q.stem &&
      Array.isArray(q.blocks) &&
      q.blocks.length > 0 &&
      q.choices &&
      q.choiceLayout &&
      q.choiceLayout !== "none"
    );
  }

  function sanitizeTableHtml(rawHtml, markChoiceRows = false) {
    if (!rawHtml) return "";
    const doc = new DOMParser().parseFromString(String(rawHtml), "text/html");
    const allowedTags = new Set(["TABLE", "THEAD", "TBODY", "TR", "TH", "TD", "BR"]);

    function cleanNode(node) {
      if (node.nodeType === Node.TEXT_NODE) return escapeHtml(node.nodeValue || "");
      if (node.nodeType !== Node.ELEMENT_NODE) return "";
      const tag = node.tagName.toUpperCase();
      const inner = Array.from(node.childNodes).map(cleanNode).join("");
      if (!allowedTags.has(tag)) return inner;
      if (tag === "BR") return "<br>";

      let attrs = "";
      if (tag === "TH" || tag === "TD") {
        for (const attr of ["rowspan", "colspan"]) {
          const val = node.getAttribute(attr);
          if (val && /^\d{1,2}$/.test(val.trim())) attrs += ` ${attr}="${val.trim()}"`;
        }
      } else if (tag === "TR" && markChoiceRows) {
        const firstCell = node.querySelector("td, th");
        const firstTxt = (firstCell?.textContent || "").trim();
        if (CHOICES_ORDER.includes(firstTxt)) attrs += ` data-choice-row="${firstTxt}"`;
      }
      const low = tag.toLowerCase();
      return `<${low}${attrs}>${inner}</${low}>`;
    }

    const tbl = doc.querySelector("table");
    return tbl ? cleanNode(tbl) : escapeHtml(rawHtml);
  }

  function htmlTableToMarkdown(rawHtml) {
    if (!rawHtml) return "";
    const doc = new DOMParser().parseFromString(String(rawHtml), "text/html");
    const trs = Array.from(doc.querySelectorAll("tr"));
    if (!trs.length) return "";
    const rows = trs
      .map((tr) =>
        Array.from(tr.querySelectorAll("th, td")).map((c) =>
          (c.textContent || "").replace(/\s+/g, " ").trim().replace(/\|/g, "｜")
        )
      )
      .filter((r) => r.length > 0);
    if (!rows.length) return "";
    const colCount = Math.max(...rows.map((r) => r.length));
    const padRow = (r) => {
      const copy = [...r];
      while (copy.length < colCount) copy.push("");
      return `| ${copy.join(" | ")} |`;
    };
    const out = [padRow(rows[0]), `| ${Array(colCount).fill("---").join(" | ")} |`];
    for (let i = 1; i < rows.length; i++) out.push(padRow(rows[i]));
    return out.join("\n");
  }

  function extractBraceArg(str, startIdx) {
    if (str[startIdx] !== "{") return null;
    let depth = 0;
    for (let i = startIdx; i < str.length; i++) {
      if (str[i] === "{" && str[i - 1] !== "\\") depth++;
      else if (str[i] === "}" && str[i - 1] !== "\\") {
        depth--;
        if (depth === 0) return { content: str.slice(startIdx + 1, i), nextIdx: i + 1 };
      }
    }
    return null;
  }

  function latexToHtml(tex) {
    const s = String(tex ?? "").trim();
    let out = "";
    let i = 0;
    while (i < s.length) {
      if (s.startsWith("\\frac", i)) {
        let p = i + 5;
        while (p < s.length && /\s/.test(s[p])) p++;
        const num = extractBraceArg(s, p);
        if (num) {
          p = num.nextIdx;
          while (p < s.length && /\s/.test(s[p])) p++;
          const den = extractBraceArg(s, p);
          if (den) {
            out += `<span class="math-frac"><span class="math-num">${latexToHtml(num.content)}</span><span class="math-den">${latexToHtml(den.content)}</span></span>`;
            i = den.nextIdx;
            continue;
          }
        }
      }
      const textCmd = s.slice(i).match(/^\\(text|mathrm|mathbf)\b/);
      if (textCmd) {
        let p = i + textCmd[0].length;
        while (p < s.length && /\s/.test(s[p])) p++;
        const arg = extractBraceArg(s, p);
        if (arg) {
          out += latexToHtml(arg.content);
          i = arg.nextIdx;
          continue;
        }
      }
      if (s.startsWith("\\bar", i)) {
        let p = i + 4;
        while (p < s.length && /\s/.test(s[p])) p++;
        const arg = extractBraceArg(s, p);
        if (arg) {
          out += `<span class="math-overbar">${latexToHtml(arg.content)}</span>`;
          i = arg.nextIdx;
          continue;
        }
      }
      if (s[i] === "^" || s[i] === "_") {
        const tag = s[i] === "^" ? "sup" : "sub";
        let p = i + 1;
        while (p < s.length && /\s/.test(s[p])) p++;
        const arg = extractBraceArg(s, p);
        if (arg) {
          out += `<${tag}>${latexToHtml(arg.content)}</${tag}>`;
          i = arg.nextIdx;
          continue;
        } else if (p < s.length) {
          out += `<${tag}>${escapeHtml(s[p])}</${tag}>`;
          i = p + 1;
          continue;
        }
      }
      const cmdMatch = s.slice(i).match(/^\\(times|div|le|leq|ge|geq|cdot|pm|quad|qquad|log)\b/);
      if (cmdMatch) {
        const symMap = {
          times: "×", div: "÷", le: "≦", leq: "≦", ge: "≧", geq: "≧",
          cdot: "・", pm: "±", quad: "&emsp;", qquad: "&emsp;&emsp;", log: "log",
        };
        out += symMap[cmdMatch[1]] || cmdMatch[1];
        i += cmdMatch[0].length;
        continue;
      }
      if (s[i] === "{" || s[i] === "}") { i++; continue; }
      out += escapeHtml(s[i]);
      i++;
    }
    return out;
  }

  function renderTextWithMath(text) {
    const raw = String(text ?? "");
    if (!raw) return "";
    const tokenRe = /(\$\$[\s\S]+?\$\$|\$[^$\n]+?\$|\\\([\s\S]+?\\\))/g;
    let last = 0;
    let html = "";
    let m;
    while ((m = tokenRe.exec(raw)) !== null) {
      if (m.index > last) html += escapeHtml(raw.slice(last, m.index)).replace(/\n/g, "<br>");
      const tok = m[0];
      if (tok.startsWith("$$")) html += `<div class="math-block"><span class="math-expr">${latexToHtml(tok.slice(2, -2))}</span></div>`;
      else if (tok.startsWith("\\(")) html += `<span class="math-expr">${latexToHtml(tok.slice(2, -2))}</span>`;
      else html += `<span class="math-expr">${latexToHtml(tok.slice(1, -1))}</span>`;
      last = tokenRe.lastIndex;
    }
    if (last < raw.length) html += escapeHtml(raw.slice(last)).replace(/\n/g, "<br>");
    return html;
  }

  function renderInlineMarkdownAndMath(text) {
    const raw = String(text ?? "");
    if (!raw) return "";
    const tokenRe = /(`[^`\n]+`|\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$[^$\n]+?\$)/g;
    let last = 0;
    let out = "";
    let m;

    function formatPlainSpan(seg) {
      let s = escapeHtml(seg);
      s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
      s = s.replace(/\*\*\*(.+?)\*\*\*/g, "<strong><em>$1</em></strong>");
      s = s.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
      s = s.replace(/__(.+?)__/g, "<strong>$1</strong>");
      s = s.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
      s = s.replace(/~~(.+?)~~/g, "<del>$1</del>");
      return s;
    }

    while ((m = tokenRe.exec(raw)) !== null) {
      if (m.index > last) out += formatPlainSpan(raw.slice(last, m.index));
      const tok = m[0];
      if (tok.startsWith("`")) out += `<code class="ai-inline-code">${escapeHtml(tok.slice(1, -1))}</code>`;
      else if (tok.startsWith("$$") || tok.startsWith("\\[")) out += `<span class="math-expr">${latexToHtml(tok.slice(2, -2))}</span>`;
      else if (tok.startsWith("\\(")) out += `<span class="math-expr">${latexToHtml(tok.slice(2, -2))}</span>`;
      else out += `<span class="math-expr">${latexToHtml(tok.slice(1, -1))}</span>`;
      last = tokenRe.lastIndex;
    }
    if (last < raw.length) out += formatPlainSpan(raw.slice(last));
    return out;
  }

  function renderAiMarkdownHtml(mdText) {
    const src = String(mdText ?? "").replace(/\r\n/g, "\n");
    if (!src.trim()) return "";
    const lines = src.split("\n");
    const blocks = [];
    let i = 0;

    function splitMdTableRow(line) {
      let s = line.trim();
      if (s.startsWith("|")) s = s.slice(1);
      if (s.endsWith("|")) s = s.slice(0, -1);
      return s.split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, "|").trim());
    }
    const isTableSep = (ln) => /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*(?::?-{2,}:?\s*)?\|?\s*$/.test(ln || "");

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();
      if (!trimmed) { i++; continue; }

      const fenceMatch = trimmed.match(/^```([a-zA-Z0-9_+-]*)\s*$/);
      if (fenceMatch) {
        const codeLines = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith("```")) { codeLines.push(lines[i]); i++; }
        if (i < lines.length) i++;
        blocks.push(`<pre class="ai-code-block"><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
        continue;
      }

      if (trimmed.startsWith("$$") || trimmed.startsWith("\\[")) {
        const closeTok = trimmed.startsWith("$$") ? "$$" : "\\]";
        if (trimmed.length > 4 && trimmed.endsWith(closeTok)) {
          blocks.push(`<div class="math-block"><span class="math-expr">${latexToHtml(trimmed.slice(2, -2))}</span></div>`);
          i++;
          continue;
        }
        const mathLines = [trimmed.slice(2)];
        i++;
        while (i < lines.length) {
          const cur = lines[i];
          const cIdx = cur.indexOf(closeTok);
          if (cIdx !== -1) { mathLines.push(cur.slice(0, cIdx)); i++; break; }
          mathLines.push(cur);
          i++;
        }
        blocks.push(`<div class="math-block"><span class="math-expr">${latexToHtml(mathLines.join(" "))}</span></div>`);
        continue;
      }

      const hMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
      if (hMatch) {
        const level = hMatch[1].length;
        const cls = level <= 3 ? "ai-md-h" : "ai-md-h5";
        const tag = level <= 3 ? "h4" : "h5";
        blocks.push(`<${tag} class="${cls}">${renderInlineMarkdownAndMath(hMatch[2].trim())}</${tag}>`);
        i++;
        continue;
      }

      if (/^(?:---+|___+|\*\*\*+)$/.test(trimmed)) {
        blocks.push('<hr class="ai-md-hr">');
        i++;
        continue;
      }

      if (trimmed.includes("|") && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        const headers = splitMdTableRow(lines[i]);
        const aligns = splitMdTableRow(lines[i + 1]).map((c) => {
          if (c.startsWith(":") && c.endsWith(":")) return ' style="text-align:center"';
          if (c.endsWith(":")) return ' style="text-align:right"';
          return "";
        });
        i += 2;
        const bodyRows = [];
        while (i < lines.length && lines[i].trim().includes("|") && lines[i].trim() !== "") {
          bodyRows.push(splitMdTableRow(lines[i]));
          i++;
        }
        const thead = `<thead><tr>${headers.map((h, ci) => `<th${aligns[ci] || ""}>${renderInlineMarkdownAndMath(h)}</th>`).join("")}</tr></thead>`;
        const tbody = bodyRows.length
          ? `<tbody>${bodyRows.map((r) => `<tr>${headers.map((_, ci) => `<td${aligns[ci] || ""}>${renderInlineMarkdownAndMath(r[ci] ?? "")}</td>`).join("")}</tr>`).join("")}</tbody>`
          : "";
        blocks.push(`<div class="q-table-wrap ai-md-table-wrap"><table>${thead}${tbody}</table></div>`);
        continue;
      }

      if (/^>\s?/.test(trimmed)) {
        const qLines = [];
        while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
          qLines.push(lines[i].trim().replace(/^>\s?/, ""));
          i++;
        }
        blocks.push(`<blockquote class="ai-md-quote">${qLines.map(renderInlineMarkdownAndMath).join("<br>")}</blockquote>`);
        continue;
      }

      const ulMatch = line.match(/^(\s*)(?:[-*+]|・)\s+(.+)$/);
      const olMatch = !ulMatch ? line.match(/^(\s*)(\d+)[.)．]\s+(.+)$/) : null;
      if (ulMatch || olMatch) {
        const listTag = ulMatch ? "ul" : "ol";
        const items = [];
        while (i < lines.length) {
          const cur = lines[i];
          const uM = cur.match(/^(\s*)(?:[-*+]|・)\s+(.+)$/);
          const oM = !uM ? cur.match(/^(\s*)(\d+)[.)．]\s+(.+)$/) : null;
          if ((listTag === "ul" && uM) || (listTag === "ol" && oM)) {
            const indent = (uM ? uM[1] : oM[1]).length;
            const body = uM ? uM[2] : oM[3];
            if (indent >= 2 && items.length > 0) items[items.length - 1].subs.push(renderInlineMarkdownAndMath(body));
            else items.push({ html: renderInlineMarkdownAndMath(body), subs: [] });
            i++;
          } else if (uM || oM) {
            break;
          } else if (/^\s{2,}\S/.test(cur) && items.length > 0) {
            items[items.length - 1].html += "<br>" + renderInlineMarkdownAndMath(cur.trim());
            i++;
          } else {
            break;
          }
        }
        const liHtml = items.map((it) => `<li>${it.html}${it.subs.length ? `<ul>${it.subs.map((s) => `<li>${s}</li>`).join("")}</ul>` : ""}</li>`).join("");
        blocks.push(`<${listTag} class="ai-md-list">${liHtml}</${listTag}>`);
        continue;
      }

      const pLines = [];
      while (i < lines.length) {
        const cur = lines[i];
        const t = cur.trim();
        if (
          !t || /^```/.test(t) || t.startsWith("$$") || t.startsWith("\\[") ||
          /^#{1,6}\s+/.test(t) || /^(?:---+|___+|\*\*\*+)$/.test(t) || /^>\s?/.test(t) ||
          /^\s*(?:[-*+]|・)\s+/.test(cur) || /^\s*\d+[.)．]\s+/.test(cur) ||
          (t.includes("|") && i + 1 < lines.length && isTableSep(lines[i + 1]))
        ) break;
        pLines.push(renderInlineMarkdownAndMath(t));
        i++;
      }
      if (pLines.length) blocks.push(`<p class="ai-md-p">${pLines.join("<br>")}</p>`);
      else i++;
    }
    return `<div class="ai-md-root">${blocks.join("")}</div>`;
  }

  function renderStemParagraphsHtml(text) {
    const lines = String(text ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
    if (!lines.length) return "";
    return `<div class="q-stem-block">${lines.map((ln) => `<p>${renderTextWithMath(ln)}</p>`).join("")}</div>`;
  }

  function buildStructuredBlocksHtml(q, interactiveChoiceTable = false) {
    const blocks = Array.isArray(q.blocks) && q.blocks.length
      ? q.blocks
      : [
          { type: "stem" },
          ...(q.figures || []).map((_, i) => ({ type: "figure", index: i })),
          ...(q.tables || []).map((_, i) => ({ type: "table", index: i })),
          { type: "choices" },
        ];
    const forceCls = state.forceLightImage ? " force-light" : "";
    const parts = [];
    for (const blk of blocks) {
      if (blk.type === "stem") {
        const segText = blk.text !== undefined ? blk.text : q.stem;
        if (segText) parts.push(renderStemParagraphsHtml(segText));
      } else if (blk.type === "figure") {
        const fig = (q.figures || [])[blk.index];
        if (fig && fig.path) {
          parts.push(`<figure class="q-figure-wrap${forceCls}"><img src="${escapeHtml(assetUrl(fig.path))}" alt="図${blk.index + 1}" loading="lazy" /></figure>`);
        }
      } else if (blk.type === "table") {
        const tbl = (q.tables || [])[blk.index];
        if (tbl && tbl.html) {
          parts.push(`<div class="q-table-wrap">${sanitizeTableHtml(tbl.html, false)}</div>`);
        }
      } else if (blk.type === "choices") {
        if (q.choiceLayout === "table" && q.choiceTableHtml) {
          parts.push(`<div class="q-table-wrap q-choice-table">${sanitizeTableHtml(q.choiceTableHtml, interactiveChoiceTable)}</div>`);
        }
      }
    }
    return parts.join("");
  }

  function buildReadOnlyQuestionHtml(q) {
    if (!hasStructuredContent(q)) {
      return `<div class="q-image-wrap${state.forceLightImage ? " force-light" : ""}"><img src="${escapeHtml(assetUrl(q.imagePath))}" alt="${escapeHtml(q.title)}" loading="lazy" /></div>`;
    }
    const forceCls = state.forceLightImage ? " force-light" : "";
    let choicesHtml = "";
    if (q.choiceLayout === "figure_grid" && q.choiceFigures) {
      choicesHtml =
        `<div class="preview-choices-list grid-2">` +
        CHOICES_ORDER.map((c) => {
          const fig = q.choiceFigures[c];
          const ansCls = c === q.answer ? " is-answer" : "";
          return `<div class="preview-choice-item${ansCls}" style="flex-direction:column;">
            <span class="preview-choice-key">${c}${c === q.answer ? "（正解）" : ""}</span>
            ${fig ? `<div class="choice-fig-box${forceCls}" style="width:100%;"><img src="${escapeHtml(assetUrl(fig.path))}" alt="選択肢${c}" loading="lazy" /></div>` : ""}
          </div>`;
        }).join("") +
        `</div>`;
    } else if (q.choiceLayout === "table_grid" && q.choiceTables) {
      choicesHtml =
        `<div class="preview-choices-list grid-2">` +
        CHOICES_ORDER.map((c) => {
          const ansCls = c === q.answer ? " is-answer" : "";
          return `<div class="preview-choice-item${ansCls}" style="flex-direction:column;">
            <span class="preview-choice-key">${c}${c === q.answer ? "（正解）" : ""}</span>
            <div class="choice-mini-table" style="width:100%;">${sanitizeTableHtml(q.choiceTables[c], false)}</div>
          </div>`;
        }).join("") +
        `</div>`;
    } else if (q.choiceLayout !== "table" && q.choices) {
      choicesHtml =
        `<div class="preview-choices-list">` +
        CHOICES_ORDER.map((c) => {
          const ansCls = c === q.answer ? " is-answer" : "";
          return `<div class="preview-choice-item${ansCls}">
            <span class="preview-choice-key">${c}</span>
            <div class="choice-content">${renderTextWithMath(q.choices[c] || "")}</div>
          </div>`;
        }).join("") +
        `</div>`;
    }

    return `
      <div class="q-structured-body" style="margin-bottom:10px;">
        ${buildStructuredBlocksHtml(q, false)}
        ${choicesHtml}
      </div>
      <details style="margin-bottom:10px;">
        <summary class="muted-text" style="cursor:pointer;user-select:none;">📄 原本画像を確認する</summary>
        <div class="q-image-wrap${forceCls}" style="margin-top:8px;">
          <img src="${escapeHtml(assetUrl(q.imagePath))}" alt="${escapeHtml(q.title)}" loading="lazy" />
        </div>
      </details>
    `;
  }

  // ================= Theme =================
  function initTheme() {
    const saved = localStorage.getItem(STORAGE_KEYS.THEME);
    const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    applyTheme(saved || (prefersDark ? "dark" : "light"));
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem(STORAGE_KEYS.THEME, theme);
    $("themeIcon").textContent = theme === "dark" ? "☀️" : "🌙";
  }

  function toggleTheme() {
    applyTheme((document.documentElement.getAttribute("data-theme") || "light") === "dark" ? "light" : "dark");
  }

  // ================= Init =================
  async function init() {
    initTheme();
    bindEvents();

    try {
      const [qRes, cfgRes] = await Promise.all([
        fetch("./data/questions.json"),
        fetch("./api/config").catch(() => null),
      ]);
      if (!qRes.ok) throw new Error(`questions.json 読み込みエラー (${qRes.status})`);
      const dataset = await qRes.json();
      loadDatasetObject(dataset, "data/questions.json");

      if (cfgRes && cfgRes.ok) {
        const ct = cfgRes.headers.get("content-type") || "";
        if (ct.includes("application/json")) {
          const cfg = await cfgRes.json();
          if (cfg && cfg.mode === "local-server") {
            state.isLocalServer = true;
            state.serverConfig = cfg;
            if (cfg.savedAiSettings) {
              const srvAi = normalizeAiSettings(cfg.savedAiSettings);
              if ((srvAi.updatedAt || 0) > (state.aiSettings.updatedAt || 0)) {
                state.aiSettings = srvAi;
                saveAiSettings(false);
              }
            } else if ((state.aiSettings.updatedAt || 0) > 0) {
              saveAiSettings(true);
            }
          }
        }
      }
      updateAiStatusPill();
      $("loadingBanner").classList.add("hidden");
      switchView("dashboard");
    } catch (err) {
      $("loadingBanner").innerHTML = `
        <h3 class="danger-text">問題JSONの読み込みに失敗しました</h3>
        <p class="muted-text">${escapeHtml(err.message)}</p>
        <p class="muted-text">ローカルで確認する場合は <code>./start.sh</code> または <code>python3 server.py</code> で起動してアクセスしてください。</p>
      `;
    }
  }

  function loadDatasetObject(dataset, sourceLabel) {
    if (!dataset || !Array.isArray(dataset.questions)) {
      throw new Error("不正な問題JSON形式です（questions配列が必要です）。");
    }
    state.dataset = dataset;
    state.questions = dataset.questions;
    state.questionMap = new Map(state.questions.map((q) => [q.id, q]));

    const cats = (dataset.meta && dataset.meta.categories) || deriveCategories(state.questions);
    const catOpts = cats.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)} (${c.count}問)</option>`).join("");
    $("selCategory").innerHTML = catOpts;
    $("selWeakCategory").innerHTML = `<option value="all">全分野</option>` + catOpts;
    $("selBrowserCategory").innerHTML = `<option value="all">全分野</option>` + catOpts;

    const yearMap = new Map();
    for (const q of state.questions) {
      for (const a of q.appearances || []) {
        yearMap.set(a.era, {
          era: a.era,
          year: a.year,
          label: a.sessionLabel || `${a.era}（${a.year}年）`,
          count: (yearMap.get(a.era)?.count || 0) + 1,
        });
      }
    }
    const yearsSorted = [...yearMap.values()].sort((a, b) => b.year - a.year);
    $("selYear").innerHTML = yearsSorted
      .map((y) => `<option value="${y.era}">${escapeHtml(y.label)}（${y.year}年）— ${y.count}問</option>`)
      .join("");

    $("datasetInfoText").textContent = `読み込み済み: ${sourceLabel}（重複統合後 ${state.questions.length}問 / H28〜R07 延べ250問）`;
    $("brandSub").textContent = `2027年合格ナビ · IPA過去問 H28〜R07 (${state.questions.length}問)`;
  }

  function deriveCategories(questions) {
    const m = new Map();
    for (const q of questions) {
      if (!m.has(q.categoryId)) {
        m.set(q.categoryId, { id: q.categoryId, group: q.group, name: q.category, isPmCore: !!q.isPmCore, count: 0 });
      }
      m.get(q.categoryId).count++;
    }
    return [...m.values()];
  }

  // ================= View Switching =================
  function switchView(viewName) {
    state.currentView = viewName;
    document.querySelectorAll(".view").forEach((el) => el.classList.add("hidden"));
    document.querySelectorAll(".nav-tab").forEach((btn) => btn.classList.toggle("active", btn.dataset.view === viewName));
    $(`view-${viewName}`).classList.remove("hidden");

    if (viewName === "dashboard") renderDashboard();
    else if (viewName === "quiz") renderQuizViewState();
    else if (viewName === "weak") renderWeakView();
    else if (viewName === "browser") renderBrowserList();
    updateHeaderStats();
  }

  function computeGlobalStats() {
    const total = state.questions.length;
    let answeredUnique = 0, totalAttempts = 0, totalCorrect = 0, latestCorrect = 0;
    let highPriorityTotal = 0, highPriorityMastered = 0, weakCount = 0, reviewQueueCount = 0;

    for (const q of state.questions) {
      const rec = state.progress.records[q.id];
      const isSA = q.predictionRank === "S" || q.predictionRank === "A";
      if (isSA) highPriorityTotal++;
      if (rec && rec.attempts > 0) {
        answeredUnique++;
        totalAttempts += rec.attempts;
        totalCorrect += rec.correct;
        if (rec.lastResult === "correct") {
          latestCorrect++;
          if (isSA) highPriorityMastered++;
        }
        if (rec.reviewDue) reviewQueueCount++;
      }
      if (isWeakQuestion(q, 2, true, true)) weakCount++;
    }
    return {
      total,
      answeredUnique,
      answeredPct: total ? (answeredUnique / total) * 100 : 0,
      totalAttempts,
      totalCorrect,
      accuracyPct: totalAttempts ? (totalCorrect / totalAttempts) * 100 : 0,
      masteryPct: answeredUnique ? (latestCorrect / answeredUnique) * 100 : 0,
      highPriorityTotal,
      highPriorityMastered,
      highPriorityPct: highPriorityTotal ? (highPriorityMastered / highPriorityTotal) * 100 : 0,
      weakCount,
      reviewQueueCount,
    };
  }

  function updateHeaderStats() {
    const s = computeGlobalStats();
    $("miniAnswered").textContent = `${s.answeredPct.toFixed(0)}%`;
    $("miniAccuracy").textContent = `${s.accuracyPct.toFixed(0)}%`;
    $("navWeakCount").textContent = s.weakCount;
  }

  // ================= Dashboard =================
  function renderDashboard() {
    const s = computeGlobalStats();
    $("kpiAnsweredPct").textContent = `${s.answeredPct.toFixed(1)}%`;
    $("kpiAnsweredCount").textContent = `${s.answeredUnique} / ${s.total}問`;
    $("kpiAnsweredBar").style.width = `${s.answeredPct}%`;

    $("kpiAccuracyPct").textContent = `${s.accuracyPct.toFixed(1)}%`;
    $("kpiMasterySub").textContent = `最新習得率 ${s.masteryPct.toFixed(1)}%`;
    $("kpiAccuracyBar").style.width = `${s.accuracyPct}%`;

    $("kpiHighPriorityPct").textContent = `${s.highPriorityPct.toFixed(1)}%`;
    $("kpiHighPriorityCount").textContent = `${s.highPriorityMastered} / ${s.highPriorityTotal}問`;
    $("kpiHighPriorityBar").style.width = `${s.highPriorityPct}%`;

    $("kpiWeakCount").textContent = `${s.weakCount}問`;
    $("kpiReviewQueueSub").textContent = `復習待ち ${s.reviewQueueCount}問`;

    renderTrendChart();
    renderCategoryProgress();
    updateStartButtonLabel();
  }

  function renderTrendChart() {
    const sessions = state.progress.sessions.slice(-14);
    $("sessionCountLabel").textContent = `${state.progress.sessions.length}セッション完了`;
    const container = $("trendChartContainer");
    if (sessions.length === 0) {
      container.innerHTML = `<p class="empty-hint">演習を完了すると正答率の推移グラフが表示されます。</p>`;
      return;
    }
    const w = 560, h = 135, padL = 32, padR = 14, padT = 14, padB = 22;
    const plotW = w - padL - padR, plotH = h - padT - padB;
    const passY = padT + plotH * 0.4;
    const step = sessions.length > 1 ? plotW / (sessions.length - 1) : 0;
    const pts = sessions.map((s, idx) => {
      const pct = s.total ? (s.correct / s.total) * 100 : 0;
      return {
        x: sessions.length === 1 ? padL + plotW / 2 : padL + idx * step,
        y: padT + plotH * (1 - pct / 100),
        pct, s, idx,
      };
    });
    const polyline = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
    const circles = pts.map((p) => `
      <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4.5" fill="${p.pct >= 60 ? "var(--success)" : "var(--danger)"}" stroke="var(--surface)" stroke-width="2">
        <title>#${p.idx + 1} ${p.s.correct}/${p.s.total} (${p.pct.toFixed(0)}%)</title>
      </circle>
      <text x="${p.x.toFixed(1)}" y="${h - 5}" text-anchor="middle" font-size="10" fill="var(--text-muted)">${p.pct.toFixed(0)}%</text>
    `).join("");

    container.innerHTML = `
      <svg class="trend-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid meet">
        <line x1="${padL}" y1="${padT}" x2="${w - padR}" y2="${padT}" stroke="var(--border)" stroke-width="1" />
        <line x1="${padL}" y1="${padT + plotH}" x2="${w - padR}" y2="${padT + plotH}" stroke="var(--border)" stroke-width="1" />
        <line x1="${padL}" y1="${passY.toFixed(1)}" x2="${w - padR}" y2="${passY.toFixed(1)}" stroke="var(--warn)" stroke-dasharray="4 4" stroke-width="1.5" />
        <text x="${padL - 4}" y="${passY.toFixed(1)}" dy="3" text-anchor="end" font-size="10" fill="var(--warn)">60%</text>
        <text x="${padL - 4}" y="${padT + 4}" text-anchor="end" font-size="10" fill="var(--text-muted)">100</text>
        <text x="${padL - 4}" y="${padT + plotH}" text-anchor="end" font-size="10" fill="var(--text-muted)">0</text>
        ${pts.length > 1 ? `<polyline fill="none" stroke="var(--primary)" stroke-width="2.5" points="${polyline}" />` : ""}
        ${circles}
      </svg>
    `;
  }

  function renderCategoryProgress() {
    const cats = (state.dataset.meta && state.dataset.meta.categories) || deriveCategories(state.questions);
    const groups = [
      { title: "プロジェクトマネジメント中核分野（本番 約60%出題）", items: cats.filter((c) => c.isPmCore) },
      { title: "関連分野：開発・サービス・法務・セキュリティ（本番 約40%出題）", items: cats.filter((c) => !c.isPmCore) },
    ];
    let html = "";
    for (const g of groups) {
      html += `<div class="category-group-title">${escapeHtml(g.title)}</div>`;
      for (const c of g.items) {
        const qs = state.questions.filter((q) => q.categoryId === c.id);
        let ans = 0, cor = 0, att = 0;
        for (const q of qs) {
          const rec = state.progress.records[q.id];
          if (rec && rec.attempts > 0) { ans++; att += rec.attempts; cor += rec.correct; }
        }
        const ansPct = qs.length ? (ans / qs.length) * 100 : 0;
        const accPct = att ? (cor / att) * 100 : 0;
        html += `
          <div class="cat-row" data-cat-id="${escapeHtml(c.id)}" title="${escapeHtml(c.name)}の10問演習を開始">
            <div class="cat-name">${escapeHtml(c.name)}</div>
            <div class="cat-bars">
              <div class="cat-bar-mini"><div style="width:${ansPct}%;background:var(--primary)"></div></div>
              <div class="cat-bar-mini"><div style="width:${accPct}%;background:${accPct >= 60 ? "var(--success)" : att ? "var(--danger)" : "transparent"}"></div></div>
            </div>
            <div class="cat-stats">
              <div>解答 <strong>${ans}/${qs.length}</strong></div>
              <div>正答 <strong>${att ? accPct.toFixed(0) + "%" : "—"}</strong></div>
            </div>
          </div>
        `;
      }
    }
    $("categoryProgressList").innerHTML = html;
    $("categoryProgressList").querySelectorAll(".cat-row").forEach((row) => {
      row.addEventListener("click", () => {
        $("selMode").value = "category";
        onModeChange();
        $("selCategory").value = row.dataset.catId;
        $("selCount").value = "10";
        startQuizFromDashboard();
      });
    });
  }

  // ================= Queue Selection Engine =================
  function buildQuestionQueue({ mode, categoryId, era, count, mixReview, examRatio }) {
    let pool = [...state.questions];
    let modeLabel = "2027年出題予測優先";

    if (mode === "mock25") {
      count = 25; examRatio = true; modeLabel = "本番シミュレーション模試 (25問)";
    } else if (mode === "category") {
      pool = pool.filter((q) => q.categoryId === categoryId);
      modeLabel = `分野別: ${pool[0]?.category || categoryId}`;
      examRatio = false;
    } else if (mode === "year") {
      pool = pool
        .filter((q) => (q.appearances || []).some((a) => a.era === era))
        .sort((a, b) => {
          const qa = a.appearances.find((x) => x.era === era)?.questionNo || 99;
          const qb = b.appearances.find((x) => x.era === era)?.questionNo || 99;
          return qa - qb;
        });
      modeLabel = `年度別過去問: ${era}`;
      return { queue: pool.slice(0, count), modeLabel };
    } else if (mode === "weak") {
      pool = pool.filter((q) => isWeakQuestion(q, 2, true, true));
      if (pool.length === 0) pool = state.questions.filter((q) => (state.progress.records[q.id]?.wrong || 0) >= 1);
      pool.sort((a, b) => (state.progress.records[b.id]?.wrong || 0) - (state.progress.records[a.id]?.wrong || 0) || b.predictionScore - a.predictionScore);
      return { queue: pool.slice(0, count), modeLabel: "苦手問題集中" };
    } else if (mode === "review") {
      pool = pool.filter((q) => {
        const rec = state.progress.records[q.id];
        return rec && (rec.reviewDue || rec.wrong > 0);
      });
      pool.sort((a, b) => {
        const ra = state.progress.records[a.id], rb = state.progress.records[b.id];
        return (rb.reviewDue ? 1 : 0) - (ra.reviewDue ? 1 : 0) || rb.wrong - ra.wrong || b.predictionScore - a.predictionScore;
      });
      return { queue: pool.slice(0, count), modeLabel: "ミス問題・要復習優先" };
    } else if (mode === "unanswered") {
      pool = pool.filter((q) => !state.progress.records[q.id] || state.progress.records[q.id].attempts === 0);
      modeLabel = "未解答（2027予測優先）";
    } else if (mode === "random") {
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      return { queue: pool.slice(0, count), modeLabel: "ランダム演習" };
    }

    const scored = pool.map((q) => {
      const rec = state.progress.records[q.id];
      let priority = q.predictionScore;
      if (!rec || rec.attempts === 0) priority += 28;
      else if (rec.reviewDue) priority += 32 + Math.min(15, rec.wrong * 5);
      else if (rec.lastResult === "correct") priority -= 35 + Math.min(20, rec.correct * 4);
      priority += Math.random() * 4;
      return { q, priority };
    });
    scored.sort((a, b) => b.priority - a.priority);

    const chosen = [];
    const chosenIds = new Set();

    if (mixReview && mode !== "unanswered") {
      const due = state.questions
        .filter((q) => state.progress.records[q.id]?.reviewDue && pool.some((p) => p.id === q.id))
        .sort((a, b) => (state.progress.records[b.id]?.wrong || 0) - (state.progress.records[a.id]?.wrong || 0) || b.predictionScore - a.predictionScore);
      const reviewSlots = Math.min(3, Math.floor(count * 0.3), due.length);
      for (let i = 0; i < reviewSlots; i++) {
        chosen.push(due[i]);
        chosenIds.add(due[i].id);
      }
    }

    const limit = Math.min(count, pool.length);
    const remaining = Math.max(0, limit - chosen.length);
    if (examRatio && remaining > 0) {
      const targetPm = Math.round(limit * 0.6);
      const needPm = Math.max(0, targetPm - chosen.filter((q) => q.isPmCore).length);
      const needOther = Math.max(0, remaining - needPm);
      for (const item of scored.filter((x) => x.q.isPmCore && !chosenIds.has(x.q.id)).slice(0, needPm)) {
        chosen.push(item.q); chosenIds.add(item.q.id);
      }
      for (const item of scored.filter((x) => !x.q.isPmCore && !chosenIds.has(x.q.id)).slice(0, needOther)) {
        chosen.push(item.q); chosenIds.add(item.q.id);
      }
    }
    for (const item of scored) {
      if (chosen.length >= limit) break;
      if (!chosenIds.has(item.q.id)) { chosen.push(item.q); chosenIds.add(item.q.id); }
    }
    return { queue: chosen, modeLabel };
  }

  function parseTimerConfig() {
    if ($("selMode").value === "mock25") return { type: "session", totalSec: 2400 };
    const val = $("selTimer").value;
    if (val === "none") return { type: "none", totalSec: 0 };
    if (val === "custom") {
      const cType = $("selCustomTimerType").value;
      const cNum = Math.max(1, parseInt($("inpCustomTimerVal").value, 10) || 10);
      return { type: cType, totalSec: cType === "session" ? cNum * 60 : cNum };
    }
    const [type, secStr] = val.split(":");
    return { type, totalSec: parseInt(secStr, 10) || 600 };
  }

  function startQuizFromDashboard() {
    const mode = $("selMode").value;
    const count = mode === "mock25" ? 25 : parseInt($("selCount").value, 10) || 10;
    const originConfig = {
      mode,
      categoryId: $("selCategory").value,
      era: $("selYear").value,
      count,
      mixReview: $("chkMixReview").checked,
      examRatio: $("chkExamRatio").checked,
    };
    const { queue, modeLabel } = buildQuestionQueue(originConfig);
    if (queue.length === 0) {
      showToast("条件に一致する問題がありません。別のモードをお試しください。");
      return;
    }
    launchSession({ queue, modeLabel, timerConfig: parseTimerConfig(), isRetry: false, originConfig });
  }

  function launchSession({ queue, modeLabel, timerConfig, isRetry, originConfig }) {
    stopTimer();
    state.session = {
      queue,
      index: 0,
      modeLabel,
      timerConfig: timerConfig || { type: "none", totalSec: 0 },
      remainingSec: timerConfig ? timerConfig.totalSec : 0,
      paused: false,
      isRetry: !!isRetry,
      originConfig: originConfig || null,
      answeredCurrent: false,
      currentConfidence: "high",
      questionStartedAt: Date.now(),
      results: [],
      finished: false,
    };
    switchView("quiz");
    renderCurrentQuestion();
    startTimerIfNeeded();
  }

  // ================= Timer =================
  function stopTimer() {
    if (state.timerInterval) { clearInterval(state.timerInterval); state.timerInterval = null; }
  }

  function startTimerIfNeeded() {
    stopTimer();
    const sess = state.session;
    if (!sess || sess.finished) return;
    if (!sess.timerConfig || sess.timerConfig.type === "none") {
      $("quizTimerArea").classList.add("hidden");
      return;
    }
    $("quizTimerArea").classList.remove("hidden");
    if (sess.timerConfig.type === "perq") sess.remainingSec = sess.timerConfig.totalSec;
    updateTimerUI();
    state.timerInterval = setInterval(() => {
      if (!state.session || state.session.finished || state.session.paused) return;
      if (state.session.timerConfig.type === "perq" && state.session.answeredCurrent) return;
      state.session.remainingSec = Math.max(0, state.session.remainingSec - 1);
      updateTimerUI();
      if (state.session.remainingSec <= 0) onTimeUp();
    }, 1000);
  }

  function updateTimerUI() {
    const sess = state.session;
    if (!sess || sess.timerConfig.type === "none") return;
    const pct = sess.timerConfig.totalSec > 0 ? (sess.remainingSec / sess.timerConfig.totalSec) * 100 : 0;
    const disp = $("timerDisplay"), fill = $("timerBarFill");
    disp.textContent = formatTime(sess.remainingSec);
    fill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
    disp.classList.remove("warn", "danger");
    fill.classList.remove("warn", "danger");
    if (pct <= 10) { disp.classList.add("danger"); fill.classList.add("danger"); }
    else if (pct <= 25) { disp.classList.add("warn"); fill.classList.add("warn"); }
    $("btnPauseTimer").textContent = sess.paused ? "▶" : "⏸";
  }

  function onTimeUp() {
    const sess = state.session;
    if (!sess || sess.finished) return;
    if (sess.timerConfig.type === "perq") {
      if (!sess.answeredCurrent) {
        showToast("⏰ 時間切れ！未解答として採点しました。");
        submitAnswer(null, true);
      }
    } else if (sess.timerConfig.type === "session") {
      stopTimer();
      showToast("⏰ セット制限時間が終了しました！");
      if (!sess.answeredCurrent) recordTimeOutForIndex(sess.index);
      for (let i = sess.index + 1; i < sess.queue.length; i++) recordTimeOutForIndex(i);
      finishSession();
    }
  }

  function recordTimeOutForIndex(idx) {
    const q = state.session.queue[idx];
    const rec = getRecord(q.id);
    rec.attempts++; rec.wrong++; rec.wrongStreak++;
    rec.lastResult = "wrong"; rec.lastChoice = "時間切れ"; rec.reviewDue = true;
    rec.lastAnsweredAt = new Date().toISOString();
    state.session.results.push({ question: q, choice: "時間切れ", correct: false, confidence: "guess", elapsedSec: 0, timedOut: true });
    saveProgress();
  }

  // ================= Quiz UI =================
  function renderQuizViewState() {
    const sess = state.session;
    if (!sess) {
      $("quizEmptyState").classList.remove("hidden");
      $("quizActiveContainer").classList.add("hidden");
      $("quizSummaryContainer").classList.add("hidden");
      return;
    }
    $("quizEmptyState").classList.add("hidden");
    $("quizActiveContainer").classList.toggle("hidden", sess.finished);
    $("quizSummaryContainer").classList.toggle("hidden", !sess.finished);
  }

  function renderCurrentQuestion() {
    const sess = state.session;
    if (!sess || sess.finished) return;
    const q = sess.queue[sess.index];
    const rec = getRecord(q.id);

    sess.answeredCurrent = false;
    sess.currentConfidence = "high";
    sess.questionStartedAt = Date.now();
    state.aiConversation = [];

    if (sess.timerConfig.type === "perq") {
      sess.remainingSec = sess.timerConfig.totalSec;
      updateTimerUI();
    }

    $("quizCounter").textContent = `問 ${sess.index + 1} / ${sess.queue.length}`;
    $("quizModeBadge").textContent = sess.modeLabel;
    $("quizRetryBadge").classList.toggle("hidden", !sess.isRetry);

    $("qCategoryChip").textContent = q.category;
    $("qSubtheme").textContent = q.title;
    const rankEl = $("qRankBadge");
    rankEl.className = `rank-badge ${rankClass(q.predictionRank)}`;
    rankEl.textContent = formatRankLabel(q.predictionRank, true);
    rankEl.title = `2027年出題優先度ランク（過去10年の出題回数・周期・試験要綱の重点傾向から算出）`;
    updateBookmarkBtn(rec.bookmarked);

    $("qYearsList").innerHTML = (q.appearances || [])
      .map((a) => `<span class="year-pill">${escapeHtml(a.code)} (${a.year})</span>`).join("");
    $("qReasonsList").innerHTML = (q.predictionReasons || [])
      .map((r) => `<span class="reason-pill">${escapeHtml(r)}</span>`).join("");
    $("qCitationStrip").textContent = q.citation || "";

    const histStrip = $("qHistoryStrip");
    if (rec.attempts > 0) {
      const parts = [`過去の履歴: ${rec.attempts}回解答（正解 ${rec.correct} / ミス ${rec.wrong}）`];
      if (rec.lastChoice && rec.lastResult === "wrong") parts.push(`前回の誤答: 「${rec.lastChoice}」`);
      if (rec.reviewDue) parts.push("📌 要復習対象");
      histStrip.textContent = parts.join(" ｜ ");
      histStrip.classList.remove("hidden");
    } else {
      histStrip.classList.add("hidden");
    }

    $("qIdLabel").textContent = `ID: ${q.id}（${q.group}）`;
    state.showOriginalImage = !hasStructuredContent(q);

    document.querySelectorAll(".conf-btn").forEach((b) => { b.classList.toggle("active", b.dataset.conf === "high"); b.disabled = false; });
    renderQuestionMediaAndChoices(q);
    $("answerFeedbackPanel").classList.add("hidden");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function applyForceLightClass() {
    document.querySelectorAll(".q-image-wrap, .q-figure-wrap, .choice-fig-box").forEach((el) => {
      el.classList.toggle("force-light", state.forceLightImage);
    });
    $("btnToggleInvert").textContent = state.forceLightImage ? "ダーク反転に戻す" : "原本白背景";
  }

  function highlightAnsweredState(q, chosenChoice, isCorrect) {
    document.querySelectorAll("#choicesGrid .choice-btn").forEach((btn) => {
      btn.disabled = true;
      btn.classList.remove("correct", "wrong");
      const c = btn.dataset.choice;
      if (c === q.answer) btn.classList.add("correct");
      else if (c === chosenChoice && !isCorrect) btn.classList.add("wrong");
    });
    document.querySelectorAll("#qStructuredBody tr[data-choice-row]").forEach((tr) => {
      tr.classList.remove("correct", "wrong");
      const c = tr.dataset.choiceRow;
      if (c === q.answer) tr.classList.add("correct");
      else if (c === chosenChoice && !isCorrect) tr.classList.add("wrong");
    });
  }

  function renderQuestionMediaAndChoices(q) {
    const sess = state.session;
    const canStruct = hasStructuredContent(q);
    const useOrig = state.showOriginalImage || !canStruct;

    const toggleBtn = $("btnToggleOrigImage");
    toggleBtn.disabled = !canStruct;
    toggleBtn.textContent = useOrig ? "✨ 構造化表示に戻す" : "📄 原本画像で表示";

    const structEl = $("qStructuredBody");
    const imgWrap = $("qImageWrap");
    const img = $("qImage");
    img.src = assetUrl(q.imagePath);
    img.alt = q.citation || q.title;

    const grid = $("choicesGrid");
    grid.className = "choices-grid";

    if (useOrig) {
      structEl.classList.add("hidden");
      structEl.innerHTML = "";
      imgWrap.classList.remove("hidden");
      grid.innerHTML = CHOICES_ORDER.map(
        (c) => `<button class="choice-btn" data-choice="${c}"><span class="choice-key">${c}</span><span class="choice-shortcut">${CHOICE_SHORTCUTS[c]}</span></button>`
      ).join("");
    } else {
      imgWrap.classList.add("hidden");
      structEl.innerHTML = buildStructuredBlocksHtml(q, true);
      structEl.classList.remove("hidden");

      structEl.querySelectorAll("tr[data-choice-row]").forEach((tr) => {
        tr.addEventListener("click", () => {
          if (state.session && !state.session.answeredCurrent) submitAnswer(tr.dataset.choiceRow);
        });
      });

      const layout = q.choiceLayout;
      const forceCls = state.forceLightImage ? " force-light" : "";

      if (layout === "figure_grid" && q.choiceFigures) {
        grid.classList.add("layout-grid2", "layout-figgrid");
        grid.innerHTML = CHOICES_ORDER.map((c) => {
          const fig = q.choiceFigures[c];
          return `
            <button class="choice-btn" data-choice="${c}">
              <span class="choice-badge-col">
                <span class="choice-key">${c}</span>
                <span class="choice-shortcut">${CHOICE_SHORTCUTS[c]}</span>
              </span>
              ${fig ? `<span class="choice-fig-box${forceCls}"><img src="${escapeHtml(assetUrl(fig.path))}" alt="選択肢${c}" /></span>` : ""}
            </button>
          `;
        }).join("");
      } else if (layout === "table_grid" && q.choiceTables) {
        grid.classList.add("layout-grid2", "layout-figgrid");
        grid.innerHTML = CHOICES_ORDER.map((c) => `
          <button class="choice-btn" data-choice="${c}">
            <span class="choice-badge-col">
              <span class="choice-key">${c}</span>
              <span class="choice-shortcut">${CHOICE_SHORTCUTS[c]}</span>
            </span>
            <span class="choice-mini-table">${sanitizeTableHtml(q.choiceTables[c], false)}</span>
          </button>
        `).join("");
      } else if (layout === "table") {
        grid.innerHTML = CHOICES_ORDER.map(
          (c) => `<button class="choice-btn" data-choice="${c}"><span class="choice-key">${c}</span><span class="choice-shortcut">${CHOICE_SHORTCUTS[c]}</span></button>`
        ).join("");
      } else if (layout === "inline") {
        grid.innerHTML = CHOICES_ORDER.map(
          (c) => `<button class="choice-btn" data-choice="${c}"><span class="choice-key">${c}</span><span class="choice-content">${renderTextWithMath(q.choices[c] || "")}</span><span class="choice-shortcut">${CHOICE_SHORTCUTS[c]}</span></button>`
        ).join("");
      } else {
        const vals = CHOICES_ORDER.map((c) => String(q.choices?.[c] || ""));
        const isShortGrid = vals.every((v) => v.length > 0 && v.length <= 22 && !v.includes("\n") && !v.includes("\\frac"));
        grid.classList.add(isShortGrid ? "layout-grid2" : "layout-list");
        grid.innerHTML = CHOICES_ORDER.map(
          (c) => `
            <button class="choice-btn" data-choice="${c}">
              <span class="choice-badge-col">
                <span class="choice-key">${c}</span>
                <span class="choice-shortcut">${CHOICE_SHORTCUTS[c]}</span>
              </span>
              <span class="choice-content">${renderTextWithMath(q.choices?.[c] || "")}</span>
            </button>
          `
        ).join("");
      }
    }

    grid.querySelectorAll(".choice-btn").forEach((btn) => {
      btn.addEventListener("click", () => submitAnswer(btn.dataset.choice));
    });

    applyForceLightClass();

    if (sess && sess.answeredCurrent && sess.results.length > 0) {
      const last = sess.results[sess.results.length - 1];
      if (last && last.question.id === q.id) highlightAnsweredState(q, last.choice, last.correct);
    }
  }

  function updateBookmarkBtn(bookmarked) {
    const btn = $("btnToggleBookmark");
    btn.textContent = bookmarked ? "★ 苦手登録済" : "☆ 苦手登録";
    btn.classList.toggle("btn-danger-outline", bookmarked);
    btn.classList.toggle("btn-outline", !bookmarked);
  }

  function submitAnswer(choice, timedOut = false) {
    const sess = state.session;
    if (!sess || sess.answeredCurrent || sess.finished) return;
    sess.answeredCurrent = true;

    const q = sess.queue[sess.index];
    const rec = getRecord(q.id);
    const elapsedSec = Math.max(1, Math.round((Date.now() - sess.questionStartedAt) / 1000));
    const isCorrect = !timedOut && choice === q.answer;
    const conf = sess.currentConfidence;

    rec.attempts++;
    rec.totalTimeSec += elapsedSec;
    rec.lastChoice = timedOut ? "時間切れ" : choice;
    rec.lastConfidence = conf;
    rec.lastAnsweredAt = new Date().toISOString();

    if (isCorrect) {
      rec.correct++; rec.wrongStreak = 0; rec.lastResult = "correct";
      if (conf === "guess") { rec.guessedCorrectCount++; rec.reviewDue = true; }
      else rec.reviewDue = false;
    } else {
      rec.wrong++; rec.wrongStreak++; rec.lastResult = "wrong";
      if (choice && !rec.wrongChoices.includes(choice)) rec.wrongChoices.push(choice);
      rec.reviewDue = true;
    }
    saveProgress();
    updateHeaderStats();

    sess.results.push({ question: q, choice: timedOut ? "時間切れ" : choice, correct: isCorrect, confidence: conf, elapsedSec, timedOut });

    highlightAnsweredState(q, choice, isCorrect);
    document.querySelectorAll(".conf-btn").forEach((b) => (b.disabled = true));

    const banner = $("resultBanner");
    banner.className = `result-banner ${isCorrect ? "is-correct" : "is-wrong"}`;
    $("resultIcon").textContent = isCorrect ? "⭕" : "❌";
    if (isCorrect) {
      $("resultTitle").textContent = conf === "guess" ? "正解！（勘で解答 → 要復習に記録）" : "正解！";
      $("resultSub").textContent = `IPA公式正解は「${q.answer}」です`;
    } else {
      $("resultTitle").textContent = timedOut ? "時間切れ（不正解）" : `不正解（あなた：${choice} → 正解：${q.answer}）`;
      $("resultSub").textContent = rec.wrong >= 2 ? `累計${rec.wrong}回ミス（苦手問題に登録されました）` : "後から再出題キューに追加しました";
    }

    const isLast = sess.index + 1 >= sess.queue.length;
    $("btnNextQuestion").textContent = isLast ? "結果を見る [Enter] →" : "次の問題へ [Enter] →";

    $("explanationBody").textContent = q.explanation || "";
    renderCachedAiExplanation(q.id);

    $("txtQuestionMemo").value = rec.memo || "";
    $("memoSavedBadge").classList.add("hidden");

    resetAiChatForQuestion(q, timedOut ? "時間切れ" : choice, isCorrect);
    $("answerFeedbackPanel").classList.remove("hidden");
    setTimeout(() => banner.scrollIntoView({ behavior: "smooth", block: "nearest" }), 60);
  }

  function renderCachedAiExplanation(qId) {
    const cached = state.aiExplainCache[qId];
    const box = $("aiExplainBox");
    const bodyEl = $("aiExplainBody");
    if (cached) {
      bodyEl.classList.add("ai-md-rendered");
      bodyEl.innerHTML = renderAiMarkdownHtml(cached);
      box.classList.remove("hidden");
    } else {
      box.classList.add("hidden");
      bodyEl.classList.remove("ai-md-rendered");
      bodyEl.innerHTML = "";
    }
  }

  function nextQuestionOrFinish() {
    const sess = state.session;
    if (!sess || !sess.answeredCurrent) return;
    if (sess.index + 1 < sess.queue.length) { sess.index++; renderCurrentQuestion(); }
    else finishSession();
  }

  function finishSession() {
    stopTimer();
    const sess = state.session;
    if (!sess) return;
    sess.finished = true;

    const total = sess.results.length;
    const correctCount = sess.results.filter((r) => r.correct).length;
    const pct = total ? (correctCount / total) * 100 : 0;
    const avgSec = total ? Math.round(sess.results.reduce((a, r) => a + r.elapsedSec, 0) / total) : 0;
    const missedOrGuess = sess.results.filter((r) => !r.correct || r.confidence === "guess");
    const missedOnly = sess.results.filter((r) => !r.correct);

    state.progress.sessions.push({ date: new Date().toISOString(), mode: sess.modeLabel, total, correct: correctCount, avgSec, isRetry: sess.isRetry });
    if (state.progress.sessions.length > 100) state.progress.sessions = state.progress.sessions.slice(-100);
    saveProgress();
    updateHeaderStats();

    $("summaryRoundTag").textContent = sess.isRetry ? "🔁 再出題ラウンド完了" : `${sess.modeLabel} 完了`;
    $("summaryHeadline").textContent = `${total}問中 ${correctCount}問正解（${pct.toFixed(0)}%）`;
    $("summarySubtext").textContent =
      pct >= 80 ? "素晴らしい出来です！本試験でも余裕の合格水準です。"
      : pct >= 60 ? "午前II合格ライン（60%）をクリア！ミス問題を復習して盤石にしましょう。"
      : "合格ライン（60%）まであと一歩。ミスした問題をすぐ再出題して定着させましょう！";

    $("sumAccuracy").textContent = `${pct.toFixed(0)}%`;
    $("sumFraction").textContent = `${correctCount} / ${total}`;
    $("sumMistakes").textContent = `${missedOrGuess.length}問`;

    const retryBtn = $("btnRetryMissed");
    const retryTargets = missedOnly.length > 0 ? missedOnly : missedOrGuess;
    if (retryTargets.length > 0) {
      $("retryMissedCount").textContent = retryTargets.length;
      retryBtn.classList.remove("hidden");
      retryBtn.onclick = () => launchSession({
        queue: retryTargets.map((r) => r.question),
        modeLabel: `${sess.modeLabel}（ミス再出題）`,
        timerConfig: { type: "none", totalSec: 0 },
        isRetry: true,
        originConfig: sess.originConfig,
      });
    } else {
      retryBtn.classList.add("hidden");
    }

    $("summaryItemList").innerHTML = sess.results.map((r, i) => {
      const badge = r.correct
        ? r.confidence === "guess" ? `<span class="tag tag-warn">⭕ 勘で正解</span>` : `<span class="tag tag-success">⭕ 正解</span>`
        : `<span class="tag tag-danger">❌ 不正解 (${escapeHtml(r.choice)}→${escapeHtml(r.question.answer)})</span>`;
      return `
        <div class="summary-item" data-qid="${escapeHtml(r.question.id)}">
          <div class="summary-item-left">
            <span class="muted-text">#${i + 1}</span>
            ${badge}
            <span class="summary-item-title">[${escapeHtml(r.question.category)}] ${escapeHtml(r.question.title)}</span>
          </div>
          <div class="browser-row-right">
            <span class="tag ${rankClass(r.question.predictionRank)}">${escapeHtml(formatRankLabel(r.question.predictionRank, false))}</span>
          </div>
        </div>
      `;
    }).join("");
    $("summaryItemList").querySelectorAll(".summary-item").forEach((el) => el.addEventListener("click", () => openPreviewModal(el.dataset.qid)));

    renderQuizViewState();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  // ================= AI Engine (Direct Browser Gemini on GitHub Pages + Local Server Proxy) =================
  function canCallAiLive() {
    const p = state.aiSettings.provider;
    const key = (state.aiSettings.apiKey || "").trim();
    if (state.isLocalServer) {
      if (p === "ollama") return true;
      return Boolean(key || state.serverConfig.envKeys[p]);
    }
    // Static mode (GitHub Pages): Gemini supports direct CORS calls from browser
    return p === "gemini" && Boolean(key);
  }

  function updateAiStatusPill() {
    const pill = $("aiStatusPill");
    const pKey = state.aiSettings.provider || "gemini";
    const p = pKey.toUpperCase();
    const activeModel = (state.aiSettings.model || "").trim() || state.serverConfig.defaultModels[pKey] || "";
    pill.title = "クリックしてAIプロバイダ・モデル設定を開く";
    if (canCallAiLive()) {
      const modeTag = state.isLocalServer ? "ローカル" : "ブラウザ直接";
      pill.textContent = activeModel ? `${p} · ${activeModel} (${modeTag})` : `${p} 接続可 (${modeTag})`;
      pill.classList.add("ready");
    } else if (!state.isLocalServer && pKey !== "gemini") {
      pill.textContent = "静的サイトではGeminiのみ直接接続可";
      pill.classList.remove("ready");
    } else {
      pill.textContent = "APIキー未設定（設定またはプロンプトコピー利用可）";
      pill.classList.remove("ready");
    }
  }

  function buildBrowserSystemPrompt(q, userChoice) {
    const refs = (q.appearances || []).map((a) => `${a.sessionLabel || a.era} 問${a.questionNo}`).join(", ");
    const figNote = (q.figures && q.figures.length > 0) || q.choiceFigures ? "（※この問題には図・グラフが含まれています）\n" : "";
    return [
      "あなたはIPA プロジェクトマネージャ試験（午前II / 科目A-2）の専門講師です。",
      "2027年本試験に向けて、簡潔で論理的かつ分かりやすい日本語で回答してください。",
      "・正解の理由だけでなく、ア・イ・ウ・エ各選択肢の正誤理由や関連用語を明確に整理してください。",
      "・本番で使える覚え方・見分け方のコツも適宜添えてください。",
      "",
      `【出典】${q.citation || refs}`,
      `【分野】${q.group} / ${q.category}`,
      `【IPA公式正解】${q.answer}`,
      `【ユーザーの解答】${userChoice || "未解答"}`,
      "",
      "【問題文・選択肢（構造化テキスト）】",
      figNote + (q.questionText || "(テキストなし)"),
    ].join("\n");
  }

  async function requestAiCompletion(q, userChoice, messages, onProgress = null) {
    const p = state.aiSettings.provider;
    const apiKey = (state.aiSettings.apiKey || "").trim();
    const model = (state.aiSettings.model || "").trim() || state.serverConfig.defaultModels[p] || "gemini-helium";

    if (state.isLocalServer) {
      const res = await fetch("./api/ai-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: p,
          apiKey,
          model,
          baseUrl: state.aiSettings.baseUrl,
          question: q,
          userAnswer: userChoice,
          messages,
          stream: true,
        }),
      });
      const ctype = (res.headers.get("content-type") || "").toLowerCase();
      if (ctype.includes("text/event-stream") && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let buffer = "";
        let streamedText = "";
        let finalReply = null;

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const events = buffer.split("\n\n");
          buffer = events.pop() || "";

          for (const evt of events) {
            for (const rawLine of evt.split("\n")) {
              const line = rawLine.trim();
              if (!line.startsWith("data:")) continue;
              let payload;
              try {
                payload = JSON.parse(line.slice(5).trim());
              } catch {
                continue;
              }
              if (payload.type === "thinking" && onProgress && !streamedText) {
                onProgress(`🤔 思考中... (${payload.chars || 0}文字)`);
              } else if (payload.type === "delta" && payload.text) {
                streamedText += payload.text;
                if (onProgress) onProgress(streamedText);
              } else if (payload.type === "done") {
                finalReply = payload.reply || streamedText;
              } else if (payload.type === "error") {
                throw new Error(payload.error || "AI APIエラー");
              }
            }
          }
        }
        const completed = (finalReply ?? streamedText).trim();
        if (!completed) throw new Error("AIから空の応答が返りました。");
        return completed;
      }

      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "AI APIエラー");
      return data.reply;
    }

    // Direct browser Gemini call (works on GitHub Pages!)
    if (p !== "gemini") {
      throw new Error("静的ホスティング（GitHub Pages等）ではブラウザCORS制限のため Google Gemini API のみ直接接続できます。OpenAI / Anthropic / Ollama を使う場合はローカルで python3 server.py を起動してください。");
    }
    if (!apiKey) {
      throw new Error("Gemini APIキーが未設定です。右上の「⚙️ 設定」からAPIキーを入力するか、「プロンプトコピー」をご利用ください。");
    }
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const contents = messages.map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content }],
    }));
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: buildBrowserSystemPrompt(q, userChoice) }] },
        contents,
        generationConfig: { temperature: 0.4, maxOutputTokens: 1600 },
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message || `Gemini APIエラー (HTTP ${res.status})`);
    const parts = data?.candidates?.[0]?.content?.parts || [];
    const text = parts.map((x) => x.text || "").join("").trim();
    if (!text) throw new Error("Geminiから空の応答が返りました。");
    return text;
  }

  async function generateDetailedAiExplanation(forceRegenerate = false) {
    const sess = state.session;
    if (!sess) return;
    const q = sess.queue[sess.index];
    if (!forceRegenerate && state.aiExplainCache[q.id]) {
      renderCachedAiExplanation(q.id);
      return;
    }
    if (!canCallAiLive()) {
      showToast("⚙️ 設定から Gemini API キーを設定すると詳細解説を自動生成できます（プロンプトコピーも利用可）");
      openSettingsModal();
      return;
    }

    const btn = $("btnGenerateAiExplain");
    const regen = $("btnRegenerateAiExplain");
    btn.disabled = true;
    regen.disabled = true;
    $("aiExplainBox").classList.remove("hidden");
    $("aiExplainBody").classList.add("ai-md-rendered");
    $("aiExplainBody").innerHTML = renderAiMarkdownHtml("AIが全選択肢の詳細解説を作成しています...");

    try {
      const lastRes = sess.results[sess.results.length - 1];
      const prompt = [
        "この問題について、以下の構成で簡潔かつ分かりやすい解説を作成してください：",
        "1. 正解の根拠（なぜ公式正解が正しいのか）",
        "2. 各選択肢（ア・イ・ウ・エ）の正誤ポイント整理",
        "3. 2027年本試験に向けた覚え方・重要キーワード",
      ].join("\n");
      const reply = await requestAiCompletion(
        q,
        lastRes?.choice || "",
        [{ role: "user", content: prompt }],
        (partial) => { $("aiExplainBody").innerHTML = renderAiMarkdownHtml(partial); }
      );
      state.aiExplainCache[q.id] = reply;
      saveAiExplainCache();
      $("aiExplainBody").innerHTML = renderAiMarkdownHtml(reply);
      showToast("AI詳細解説を生成・保存しました！");
    } catch (err) {
      $("aiExplainBody").innerHTML = renderAiMarkdownHtml(`⚠️ 生成エラー: ${err.message}`);
    } finally {
      btn.disabled = false;
      regen.disabled = false;
    }
  }

  function resetAiChatForQuestion(q, userChoice, isCorrect) {
    const saved = getAiChatHistory(q.id);
    state.aiConversation = saved.map((m) => ({ role: m.role, content: m.content }));
    const intro = isCorrect
      ? `正解お見事です！「**${q.title}**」について深掘りしたい点や、他の選択肢の違いがあれば聞いてください。`
      : `「**${userChoice}**」を選択されました（IPA公式正解は「**${q.answer}**」）。なぜ誤りだったか、全選択肢の違いや覚え方のコツなど何でも質問してください。`;
    const box = $("aiMessages");
    box.innerHTML = `
      <div class="ai-msg assistant">
        <div class="ai-msg-role">AI講師</div>
        <div class="ai-msg-content">${renderAiMarkdownHtml(intro)}</div>
      </div>
    `;
    if (saved.length > 0) {
      const divider = document.createElement("div");
      divider.className = "ai-history-divider";
      divider.textContent = `保存済みの質問履歴（${saved.length}件）`;
      box.appendChild(divider);
      for (const m of saved) {
        appendAiMessage(m.role, m.content);
      }
    }
    $("btnClearAiChat").classList.toggle("hidden", saved.length === 0);
    $("inpAiQuestion").value = "";
    updateAiStatusPill();
  }

  function appendAiMessage(role, text) {
    const box = $("aiMessages");
    const div = document.createElement("div");
    div.className = `ai-msg ${role}`;
    const bodyHtml = role === "user" ? escapeHtml(text) : renderAiMarkdownHtml(text);
    div.innerHTML = `<div class="ai-msg-role">${role === "user" ? "あなた" : "AI講師"}</div><div class="ai-msg-content">${bodyHtml}</div>`;
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
    return div;
  }

  async function sendAiQuestion(questionText) {
    const sess = state.session;
    if (!sess || state.aiBusy) return;
    const text = (questionText || "").trim();
    if (!text) return;

    const q = sess.queue[sess.index];
    const lastRes = sess.results[sess.results.length - 1];
    const userChoice = lastRes ? lastRes.choice : "";

    appendAiMessage("user", text);
    state.aiConversation.push({ role: "user", content: text });
    $("inpAiQuestion").value = "";

    if (!canCallAiLive()) {
      state.aiConversation.pop();
      const hint = [
        "【AI API未設定のためオフライン案内】",
        `・出典: ${q.citation || q.id}`,
        `・IPA公式正解: ${q.answer}${userChoice && userChoice !== q.answer ? `（あなたの解答: ${userChoice}）` : ""}`,
        `・2027年予測根拠: ${(q.predictionReasons || []).join(" / ") || "IPA過去問収録"}`,
        "",
        "💡 右上の「⚙️ 設定」から Gemini API キーを設定すると、その場でAI講師と対話できます（GitHub Pagesでも動作）。",
        "また、右上の「プロンプトコピー」ボタンで問題文付きの質問文をコピーし、手元の ChatGPT / Gemini / Claude に貼り付けて聞くこともできます。",
      ].join("\n");
      appendAiMessage("assistant", hint);
      return;
    }

    state.aiBusy = true;
    $("btnAiSend").disabled = true;
    const thinkingEl = appendAiMessage("assistant", "考えています...");
    try {
      const contentEl = thinkingEl.querySelector(".ai-msg-content");
      const reply = await requestAiCompletion(q, userChoice, state.aiConversation, (partial) => {
        contentEl.innerHTML = renderAiMarkdownHtml(partial);
        $("aiMessages").scrollTop = $("aiMessages").scrollHeight;
      });
      contentEl.innerHTML = renderAiMarkdownHtml(reply);
      state.aiConversation.push({ role: "assistant", content: reply });
      saveAiChatHistory(q.id, state.aiConversation);
      $("btnClearAiChat").classList.remove("hidden");
    } catch (err) {
      state.aiConversation.pop();
      thinkingEl.querySelector(".ai-msg-content").innerHTML = renderAiMarkdownHtml(`⚠️ ${err.message}`);
    } finally {
      state.aiBusy = false;
      $("btnAiSend").disabled = false;
      $("aiMessages").scrollTop = $("aiMessages").scrollHeight;
    }
  }

  function copyExternalAiPrompt() {
    const sess = state.session;
    if (!sess) return;
    const q = sess.queue[sess.index];
    const lastRes = sess.results[sess.results.length - 1];
    const prompt = [
      "IPA プロジェクトマネージャ試験 午前II（科目A-2）の以下の過去問題について詳しく解説してください。",
      "",
      `【出典】${q.citation || q.id}`,
      `【分野】${q.category}`,
      `【自分の解答】${lastRes ? lastRes.choice : "未解答"}（IPA公式正解：${q.answer}）`,
      "",
      "【問題文（OCR抽出テキスト）】",
      q.questionText || "",
      "",
      "【質問】",
      "1. なぜ正解の選択肢が正しいのか、自分の選んだ選択肢がなぜ誤りなのか",
      "2. ア・イ・ウ・エすべての選択肢の用語・解説",
      "3. 本番で迷わないための覚え方のコツ",
    ].join("\n");
    navigator.clipboard.writeText(prompt).then(
      () => showToast("AI質問用プロンプトをクリップボードにコピーしました！"),
      () => showToast("クリップボードへのコピーに失敗しました。")
    );
  }

  // ================= Weak Questions & Markdown Export =================
  function getFilteredWeakQuestions() {
    const threshold = parseInt($("selWeakThreshold").value, 10) || 2;
    const catId = $("selWeakCategory").value;
    const incBook = $("chkIncludeBookmarked").checked;
    const incGuess = $("chkIncludeGuess").checked;
    const sortBy = $("selWeakSort").value;

    const list = state.questions.filter((q) => {
      if (catId !== "all" && q.categoryId !== catId) return false;
      return isWeakQuestion(q, threshold, incBook, incGuess);
    });
    list.sort((a, b) => {
      const ra = getRecord(a.id), rb = getRecord(b.id);
      if (sortBy === "wrongDesc") return rb.wrong - ra.wrong || b.predictionScore - a.predictionScore;
      if (sortBy === "predictDesc") return b.predictionScore - a.predictionScore || rb.wrong - ra.wrong;
      return (rb.lastAnsweredAt || "").localeCompare(ra.lastAnsweredAt || "");
    });
    return list;
  }

  function renderWeakView() {
    const list = getFilteredWeakQuestions();
    const container = $("weakListContainer");
    if (list.length === 0) {
      container.innerHTML = `
        <div class="card center-card">
          <h3>現在、条件に一致する苦手問題はありません 🎉</h3>
          <p class="muted-text">複数回ミスした問題や「☆ 苦手登録」した問題がここに自動で蓄積され、Markdownノートとして書き出せます。</p>
        </div>
      `;
      return;
    }

    container.innerHTML = list.map((q) => {
      const rec = getRecord(q.id);
      const years = (q.appearances || []).map((a) => a.code).join(", ");
      const aiCached = state.aiExplainCache[q.id];
      return `
        <div class="weak-card" data-qid="${escapeHtml(q.id)}">
          <div class="weak-card-head">
            <div>
              <div class="weak-meta-row">
                <span class="tag tag-danger">ミス ${rec.wrong}回 / 解答 ${rec.attempts}回</span>
                <span class="tag ${rankClass(q.predictionRank)}">${escapeHtml(formatRankLabel(q.predictionRank, true))}</span>
                <span class="q-cat-chip">${escapeHtml(q.category)}</span>
                ${rec.bookmarked ? `<span class="tag tag-warn">★ ブックマーク</span>` : ""}
                ${rec.guessedCorrectCount > 0 ? `<span class="tag tag-warn">勘で正解 ${rec.guessedCorrectCount}回</span>` : ""}
              </div>
              <div class="weak-card-title">${escapeHtml(q.title)}</div>
              <div class="muted-text">${escapeHtml(q.citation || years)} ｜ 正解: <strong>${escapeHtml(q.answer)}</strong>${rec.wrongChoices.length ? ` ｜ 過去の誤答: ${escapeHtml(rec.wrongChoices.join(", "))}` : ""}</div>
            </div>
            <div class="action-group">
              <button class="btn btn-xs btn-outline btn-weak-toggle-detail">問題・解説を見る</button>
              <button class="btn btn-xs btn-outline btn-weak-unmark">${rec.bookmarked ? "★ 解除" : "☆ 登録"}</button>
            </div>
          </div>

          <div class="weak-detail hidden">
            <div style="margin-top:10px;">
              ${buildReadOnlyQuestionHtml(q)}
            </div>
            <div class="explanation-body" style="margin:10px 0;">${aiCached ? renderAiMarkdownHtml(aiCached) : escapeHtml(q.explanation)}</div>
            ${buildSavedAiChatDetailsHtml(q.id)}
          </div>

          <div class="memo-section" style="margin-top:10px;padding-top:10px;">
            <label style="font-size:12px;font-weight:700;color:var(--text-secondary);display:block;margin-bottom:4px;">自分用メモ（Markdown出力に反映）</label>
            <textarea class="input memo-textarea weak-memo-input" rows="2" placeholder="なぜ間違えたか・覚えるキーワードを記入...">${escapeHtml(rec.memo || "")}</textarea>
          </div>
        </div>
      `;
    }).join("");

    container.querySelectorAll(".weak-card").forEach((card) => {
      const qid = card.dataset.qid;
      card.querySelector(".btn-weak-toggle-detail").addEventListener("click", (e) => {
        const isHidden = card.querySelector(".weak-detail").classList.toggle("hidden");
        e.target.textContent = isHidden ? "問題・解説を見る" : "閉じる";
      });
      card.querySelector(".btn-weak-unmark").addEventListener("click", () => {
        const rec = getRecord(qid);
        rec.bookmarked = !rec.bookmarked;
        saveProgress();
        renderWeakView();
        updateHeaderStats();
      });
      card.querySelector(".weak-memo-input").addEventListener("input", (e) => {
        getRecord(qid).memo = e.target.value;
        saveProgress();
      });
    });
  }

  function generateWeakMarkdown(list) {
    const incText = $("mdIncText").checked;
    const incExp = $("mdIncExplanation").checked;
    const incMemo = $("mdIncMemo").checked;
    const incImg = $("mdIncImage").checked;
    const stats = computeGlobalStats();
    const today = new Date().toISOString().slice(0, 10);

    const lines = [
      `# プロジェクトマネージャ試験 午前II（科目A-2）苦手問題復習ノート`,
      "",
      `- 出力日: ${today}`,
      `- 対象件数: **${list.length}問**`,
      `- 全体進捗: 解答率 ${stats.answeredPct.toFixed(1)}%（${stats.answeredUnique}/${stats.total}問） / 通算正答率 ${stats.accuracyPct.toFixed(1)}%`,
      `- 問題出典: 独立行政法人情報処理推進機構（IPA）公表 プロジェクトマネージャ試験 午前Ⅱ 過去問題（一部トリミング・OCR化）`,
      "",
      "## 一覧サマリー",
      "",
      "| # | 分野 | テーマ | 過去出題 | 2027予測 | ミス回数 | 正解 |",
      "|---|---|---|---|---|---|---|",
    ];
    list.forEach((q, idx) => {
      const rec = getRecord(q.id);
      const years = (q.appearances || []).map((a) => a.code).join(", ");
      lines.push(`| ${idx + 1} | ${q.category} | ${q.title} | ${years} | ${formatRankLabel(q.predictionRank, false)} | ${rec.wrong}回 | **${q.answer}** |`);
    });
    lines.push("", "---", "");

    list.forEach((q, idx) => {
      const rec = getRecord(q.id);
      const years = (q.appearances || []).map((a) => a.code).join(", ");
      lines.push(`## ${idx + 1}. [${q.category}] ${q.title}`, "");
      lines.push(`- **出典**: ${q.citation || years}`);
      lines.push(`- **過去出題**: ${years} | **2027年予測**: **${formatRankLabel(q.predictionRank, true)}**`);
      lines.push(`- **学習記録**: 解答 ${rec.attempts}回 / 正解 ${rec.correct}回 / **ミス ${rec.wrong}回**${rec.wrongChoices.length ? `（過去の誤答: ${rec.wrongChoices.join(", ")}）` : ""}`);
      lines.push(`- **IPA公式正解**: **${q.answer}**`, "");

      if (incText) {
        lines.push("### 問題", "");
        if (q.stem) lines.push(q.stem, "");
        else if (q.questionText) lines.push(q.questionText, "");

        if (incImg && Array.isArray(q.figures) && q.figures.length > 0) {
          q.figures.forEach((fig, fi) => lines.push(`![${q.title} 図${fi + 1}](${fig.path})`, ""));
        }
        if (Array.isArray(q.tables) && q.tables.length > 0) {
          q.tables.forEach((tbl) => {
            const mdTbl = htmlTableToMarkdown(tbl.html);
            if (mdTbl) lines.push(mdTbl, "");
          });
        }
        if (q.choiceLayout === "table" && q.choiceTableHtml) {
          const mdChoiceTbl = htmlTableToMarkdown(q.choiceTableHtml);
          if (mdChoiceTbl) lines.push(mdChoiceTbl, "");
        } else if (q.choiceLayout === "figure_grid" && q.choiceFigures) {
          CHOICES_ORDER.forEach((c) => {
            const fig = q.choiceFigures[c];
            lines.push(incImg && fig ? `- **${c}**: ![選択肢${c}](${fig.path})` : `- **${c}**: [図${c}]`);
          });
          lines.push("");
        } else if (q.choices) {
          CHOICES_ORDER.forEach((c) => lines.push(`- **${c}**: ${(q.choices[c] || "").replace(/\n/g, " ")}`));
          lines.push("");
        }
      }
      if (incImg && (!incText || (!(q.figures && q.figures.length) && !q.choiceFigures))) {
        lines.push(`[原本問題画像](${q.imagePath})`, "");
      }
      if (incExp) {
        const exp = state.aiExplainCache[q.id] || q.explanation;
        if (exp) lines.push(state.aiExplainCache[q.id] ? "### AI詳細解説" : "### 解答ガイド", "", exp, "");
      }
      if (incMemo && rec.memo && rec.memo.trim()) lines.push("### 自分用メモ", "", `> ${rec.memo.trim().replace(/\n/g, "\n> ")}`, "");
      lines.push("---", "");
    });
    return lines.join("\n");
  }

  // ================= Browser =================
  function getFilteredBrowserQuestions() {
    const query = ($("inpBrowserSearch").value || "").trim().toLowerCase();
    const catId = $("selBrowserCategory").value;
    const rank = $("selBrowserRank").value;
    const status = $("selBrowserStatus").value;
    const sortBy = $("selBrowserSort").value;

    const list = state.questions.filter((q) => {
      if (catId !== "all" && q.categoryId !== catId) return false;
      if (rank !== "all" && q.predictionRank !== rank) return false;
      const rec = state.progress.records[q.id];
      if (status === "unanswered" && rec && rec.attempts > 0) return false;
      if (status === "wrong" && (!rec || rec.lastResult !== "wrong")) return false;
      if (status === "correct" && (!rec || rec.lastResult !== "correct")) return false;
      if (status === "weak" && !isWeakQuestion(q, 2, true, true)) return false;
      if (query) {
        const hay = [q.id, q.category, q.title, q.questionText, q.citation, ...(q.appearances || []).map((a) => `${a.code} ${a.year} ${a.sessionLabel}`)].join(" ").toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      if (sortBy === "predictDesc") return b.predictionScore - a.predictionScore;
      if (sortBy === "yearDesc") return b.latestYear - a.latestYear || b.predictionScore - a.predictionScore;
      if (sortBy === "countDesc") return b.appearanceCount - a.appearanceCount || b.predictionScore - a.predictionScore;
      return a.id.localeCompare(b.id);
    });
    return list;
  }

  function renderBrowserList() {
    const list = getFilteredBrowserQuestions();
    $("browserCountLabel").textContent = `${list.length} / ${state.questions.length}件表示`;
    const container = $("browserList");
    if (list.length === 0) {
      container.innerHTML = `<div class="card center-card"><p class="muted-text">条件に一致する問題が見つかりませんでした。</p></div>`;
      return;
    }

    container.innerHTML = list.map((q) => {
      const rec = state.progress.records[q.id];
      let statusBadge = `<span class="tag tag-c">未解答</span>`;
      if (rec && rec.attempts > 0) {
        statusBadge = rec.lastResult === "correct"
          ? `<span class="tag tag-success">⭕ 正解 (${rec.correct}/${rec.attempts})</span>`
          : `<span class="tag tag-danger">❌ ミス (${rec.wrong}回)</span>`;
      }
      const years = (q.appearances || []).slice(0, 3).map((a) => a.code).join(", ") + (q.appearances.length > 3 ? ` 他${q.appearances.length - 3}` : "");
      return `
        <div class="browser-row" data-qid="${escapeHtml(q.id)}">
          <div class="browser-row-left">
            <span class="tag ${rankClass(q.predictionRank)}">${escapeHtml(formatRankLabel(q.predictionRank, false))}</span>
            <span class="q-cat-chip">${escapeHtml(q.category)}</span>
            <span class="browser-row-title">${escapeHtml(q.title)}</span>
          </div>
          <div class="browser-row-right">
            <span class="muted-text">${escapeHtml(years)}</span>
            ${statusBadge}
          </div>
        </div>
      `;
    }).join("");

    container.querySelectorAll(".browser-row").forEach((row) => row.addEventListener("click", () => openPreviewModal(row.dataset.qid)));
  }

  // ================= Preview Modal =================
  function openPreviewModal(qId) {
    const q = state.questionMap.get(qId);
    if (!q) return;
    const rec = getRecord(qId);
    const years = (q.appearances || []).map((a) => `${a.code}(${a.year})`).join(", ");
    const aiCached = state.aiExplainCache[q.id];

    $("previewModalTitle").textContent = `[${q.category}] ${q.title}`;
    $("previewModalBody").innerHTML = `
      <div class="q-meta-tags" style="margin-bottom:10px;">
        <div class="q-years">
          <span class="tag ${rankClass(q.predictionRank)}">${escapeHtml(formatRankLabel(q.predictionRank, true))}</span>
          <span class="year-pill">${escapeHtml(years)}</span>
          <span class="tag tag-success">正解: ${escapeHtml(q.answer)}</span>
        </div>
        <button class="btn btn-sm btn-primary" id="btnPracticeSingleFromModal">この1問を演習</button>
      </div>
      <div class="q-citation-strip">${escapeHtml(q.citation || "")}</div>
      ${buildReadOnlyQuestionHtml(q)}
      <h4 style="margin:14px 0 6px;">${aiCached ? "AI詳細解説" : "解答ガイド"}</h4>
      <div class="explanation-body">${aiCached ? renderAiMarkdownHtml(aiCached) : escapeHtml(q.explanation)}</div>
      ${buildSavedAiChatDetailsHtml(q.id)}
      ${rec.memo ? `<h4 style="margin:14px 0 6px;">自分用メモ</h4><p>${escapeHtml(rec.memo)}</p>` : ""}
    `;
    $("previewModal").classList.remove("hidden");
    $("btnPracticeSingleFromModal").addEventListener("click", () => {
      $("previewModal").classList.add("hidden");
      launchSession({ queue: [q], modeLabel: "個別復習", timerConfig: { type: "none", totalSec: 0 }, isRetry: false });
    });
  }

  // ================= Settings Modal =================
  let modalEditingProvider = "gemini";

  function openSettingsModal() {
    const p = state.aiSettings.provider || "gemini";
    modalEditingProvider = p;
    $("selAiProvider").value = p;
    $("inpAiModel").value =
      (state.aiSettings.modelsByProvider && state.aiSettings.modelsByProvider[p]) ||
      state.aiSettings.model ||
      state.serverConfig.defaultModels[p] ||
      "";
    $("inpAiApiKey").value =
      (state.aiSettings.apiKeysByProvider && state.aiSettings.apiKeysByProvider[p]) ??
      state.aiSettings.apiKey ??
      "";
    $("inpAiBaseUrl").value =
      (state.aiSettings.baseUrlsByProvider && state.aiSettings.baseUrlsByProvider[p]) ||
      state.aiSettings.baseUrl ||
      state.serverConfig.ollamaBaseUrl ||
      "http://localhost:11434/v1";
    syncAiSettingsVisibility();
    $("settingsModal").classList.remove("hidden");
  }

  function persistCurrentModalAiSettings() {
    const p = $("selAiProvider").value || "gemini";
    const typedModel = ($("inpAiModel").value || "").trim();
    const typedKey = ($("inpAiApiKey").value || "").trim();
    const typedUrl = ($("inpAiBaseUrl").value || "").trim();

    const modelsMap = { ...(state.aiSettings.modelsByProvider || {}) };
    const urlsMap = { ...(state.aiSettings.baseUrlsByProvider || {}) };
    const keysMap = { ...(state.aiSettings.apiKeysByProvider || {}) };

    const effectiveModel = typedModel || state.serverConfig.defaultModels[p] || "";
    const effectiveUrl = typedUrl || state.serverConfig.ollamaBaseUrl || "http://localhost:11434/v1";

    modelsMap[p] = effectiveModel;
    if (p === "ollama" || p === "openai") urlsMap[p] = effectiveUrl;
    if (p !== "ollama") keysMap[p] = typedKey;

    state.aiSettings = {
      provider: p,
      model: effectiveModel,
      apiKey: p === "ollama" ? "" : typedKey,
      baseUrl: effectiveUrl,
      modelsByProvider: modelsMap,
      baseUrlsByProvider: urlsMap,
      apiKeysByProvider: keysMap,
      updatedAt: Date.now(),
    };
    modalEditingProvider = p;
    saveAiSettings(true);
    updateAiStatusPill();
  }

  function closeSettingsModal() {
    if (!$("settingsModal").classList.contains("hidden")) {
      persistCurrentModalAiSettings();
      $("settingsModal").classList.add("hidden");
    }
  }

  const MODEL_SUGGESTIONS = {
    gemini: ["gemini-helium", "gemini-4-argon", "gemini-4-hydrogen", "gemini-4-neon", "gemini-4-carbon"],
    openai: ["gpt-6-luna", "gpt-6.2-sol", "gpt-6.3-astra", "gpt-5-mini"],
    anthropic: ["claude-sonnet-5-6", "claude-opus-5-6", "claude-haiku-5-5"],
    ollama: ["gemma3", "qwen3", "llama4"],
  };

  function syncAiSettingsVisibility() {
    const p = $("selAiProvider").value;
    $("grpAiBaseUrl").classList.toggle("hidden", p !== "ollama" && p !== "openai");
    $("grpAiApiKey").classList.toggle("hidden", p === "ollama");
    const hasEnv = state.isLocalServer && state.serverConfig.envKeys[p];
    $("envKeyHint").textContent = hasEnv ? "（ローカル .env に設定済み ✓）" : "";
    $("inpAiModel").placeholder = state.serverConfig.defaultModels[p] || "";
    const dl = $("aiModelSuggestions");
    if (dl) {
      dl.innerHTML = (MODEL_SUGGESTIONS[p] || []).map((m) => `<option value="${escapeHtml(m)}"></option>`).join("");
    }
  }

  function downloadFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  }

  function onModeChange() {
    const mode = $("selMode").value;
    $("grpCategory").classList.toggle("hidden", mode !== "category");
    $("grpYear").classList.toggle("hidden", mode !== "year");
    const isMock = mode === "mock25";
    $("selCount").disabled = isMock;
    $("selTimer").disabled = isMock;
    if (isMock) {
      $("selCount").value = "25";
      $("selTimer").value = "session:2400";
      $("grpCustomTimer").classList.add("hidden");
    }
    updateStartButtonLabel();
  }

  function updateStartButtonLabel() {
    const mode = $("selMode").value;
    const count = mode === "mock25" ? 25 : parseInt($("selCount").value, 10) || 10;
    $("btnStartQuiz").textContent = mode === "mock25" ? "本番模試（25問・40分）をスタート →" : count === 999 ? "該当全問の演習をスタート →" : `${count}問演習をスタート →`;
  }

  // ================= Event Bindings =================
  function bindEvents() {
    document.querySelectorAll(".nav-tab").forEach((btn) => btn.addEventListener("click", () => switchView(btn.dataset.view)));
    $("brandHome").addEventListener("click", () => switchView("dashboard"));
    $("btnTheme").addEventListener("click", toggleTheme);
    $("btnQuickWeakReview").addEventListener("click", () => switchView("weak"));
    $("btnGoDashboardFromEmpty").addEventListener("click", () => switchView("dashboard"));

    $("selMode").addEventListener("change", onModeChange);
    $("selCount").addEventListener("change", updateStartButtonLabel);
    $("selTimer").addEventListener("change", () => $("grpCustomTimer").classList.toggle("hidden", $("selTimer").value !== "custom"));
    $("btnStartQuiz").addEventListener("click", startQuizFromDashboard);

    document.querySelectorAll(".conf-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!state.session || state.session.answeredCurrent) return;
        state.session.currentConfidence = btn.dataset.conf;
        document.querySelectorAll(".conf-btn").forEach((b) => b.classList.toggle("active", b === btn));
      });
    });
    // Choice buttons are dynamically rendered & bound inside renderQuestionMediaAndChoices()

    $("btnNextQuestion").addEventListener("click", nextQuestionOrFinish);
    $("btnPauseTimer").addEventListener("click", () => {
      if (!state.session) return;
      state.session.paused = !state.session.paused;
      updateTimerUI();
      showToast(state.session.paused ? "タイマーを一時停止しました" : "タイマーを再開しました");
    });
    $("btnQuitQuiz").addEventListener("click", () => {
      if (!state.session) return;
      if (state.session.results.length > 0 && !confirm("演習を終了してダッシュボードに戻りますか？（これまでの解答は保存されています）")) return;
      stopTimer(); state.session = null; switchView("dashboard");
    });

    $("btnToggleBookmark").addEventListener("click", () => {
      if (!state.session) return;
      const q = state.session.queue[state.session.index];
      const rec = getRecord(q.id);
      rec.bookmarked = !rec.bookmarked;
      saveProgress();
      updateBookmarkBtn(rec.bookmarked);
      updateHeaderStats();
      showToast(rec.bookmarked ? "苦手問題に登録しました" : "苦手登録を解除しました");
    });

    $("btnToggleInvert").addEventListener("click", () => {
      state.forceLightImage = !state.forceLightImage;
      applyForceLightClass();
    });
    $("btnToggleOrigImage").addEventListener("click", () => {
      if (!state.session) return;
      const q = state.session.queue[state.session.index];
      if (!hasStructuredContent(q)) return;
      state.showOriginalImage = !state.showOriginalImage;
      renderQuestionMediaAndChoices(q);
    });

    let memoTimer = null;
    $("txtQuestionMemo").addEventListener("input", (e) => {
      if (!state.session) return;
      getRecord(state.session.queue[state.session.index].id).memo = e.target.value;
      saveProgress();
      clearTimeout(memoTimer);
      memoTimer = setTimeout(() => $("memoSavedBadge").classList.remove("hidden"), 250);
    });

    $("btnGenerateAiExplain").addEventListener("click", () => generateDetailedAiExplanation(false));
    $("btnRegenerateAiExplain").addEventListener("click", () => generateDetailedAiExplanation(true));

    $("aiChatForm").addEventListener("submit", (e) => { e.preventDefault(); sendAiQuestion($("inpAiQuestion").value); });
    document.querySelectorAll("#aiQuickPrompts .chip-btn").forEach((btn) => btn.addEventListener("click", () => sendAiQuestion(btn.dataset.prompt)));
    $("btnCopyAiPrompt").addEventListener("click", copyExternalAiPrompt);
    $("btnClearAiChat").addEventListener("click", () => {
      const sess = state.session;
      if (!sess || state.aiBusy) return;
      const q = sess.queue[sess.index];
      const lastRes = sess.results[sess.results.length - 1];
      saveAiChatHistory(q.id, []);
      resetAiChatForQuestion(q, lastRes ? lastRes.choice : "", lastRes ? lastRes.correct : false);
      showToast("この問題のAI会話履歴をクリアしました。");
    });

    $("btnNextSet").addEventListener("click", () => {
      if (state.session && state.session.originConfig) {
        const cfg = state.session.originConfig;
        const { queue, modeLabel } = buildQuestionQueue(cfg);
        if (queue.length > 0) {
          launchSession({ queue, modeLabel, timerConfig: state.session.timerConfig, isRetry: false, originConfig: cfg });
          return;
        }
      }
      startQuizFromDashboard();
    });
    $("btnBackDashboard").addEventListener("click", () => switchView("dashboard"));

    ["selWeakThreshold", "selWeakCategory", "selWeakSort", "chkIncludeBookmarked", "chkIncludeGuess"].forEach((id) => $(id).addEventListener("change", renderWeakView));
    $("btnPracticeWeak").addEventListener("click", () => {
      const list = getFilteredWeakQuestions();
      if (list.length === 0) return showToast("演習対象の苦手問題がありません。");
      launchSession({ queue: list.slice(0, 10), modeLabel: "苦手問題集中復習", timerConfig: { type: "none", totalSec: 0 }, isRetry: false });
    });
    $("btnCopyMarkdown").addEventListener("click", () => {
      const list = getFilteredWeakQuestions();
      if (list.length === 0) return showToast("出力対象の苦手問題がありません。");
      navigator.clipboard.writeText(generateWeakMarkdown(list)).then(
        () => showToast(`苦手問題 ${list.length}問のMarkdownをコピーしました！`),
        () => showToast("クリップボードへのコピーに失敗しました。")
      );
    });
    $("btnDownloadMarkdown").addEventListener("click", () => {
      const list = getFilteredWeakQuestions();
      if (list.length === 0) return showToast("出力対象の苦手問題がありません。");
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
      downloadFile(`pm_a2_weak_questions_${stamp}.md`, generateWeakMarkdown(list), "text/markdown;charset=utf-8");
      showToast(`pm_a2_weak_questions_${stamp}.md をダウンロードしました！`);
    });

    ["inpBrowserSearch", "selBrowserCategory", "selBrowserRank", "selBrowserStatus", "selBrowserSort"].forEach((id) => {
      $(id).addEventListener(id === "inpBrowserSearch" ? "input" : "change", renderBrowserList);
    });
    $("btnPracticeFiltered").addEventListener("click", () => {
      const list = getFilteredBrowserQuestions();
      if (list.length === 0) return showToast("絞り込み結果が0件です。");
      launchSession({ queue: list.slice(0, 10), modeLabel: "絞り込み演習", timerConfig: { type: "none", totalSec: 0 }, isRetry: false });
    });

    $("btnSettings").addEventListener("click", openSettingsModal);
    $("aiStatusPill").addEventListener("click", openSettingsModal);
    $("btnCloseSettings").addEventListener("click", closeSettingsModal);
    $("settingsModal").addEventListener("click", (e) => { if (e.target === $("settingsModal")) closeSettingsModal(); });
    $("selAiProvider").addEventListener("change", () => {
      const prevP = modalEditingProvider;
      const nextP = $("selAiProvider").value;
      const modelsMap = { ...(state.aiSettings.modelsByProvider || {}) };
      const urlsMap = { ...(state.aiSettings.baseUrlsByProvider || {}) };
      const keysMap = { ...(state.aiSettings.apiKeysByProvider || {}) };
      const prevTypedModel = ($("inpAiModel").value || "").trim();
      if (prevTypedModel) modelsMap[prevP] = prevTypedModel;
      if (prevP === "ollama" || prevP === "openai") {
        const prevUrl = ($("inpAiBaseUrl").value || "").trim();
        if (prevUrl) urlsMap[prevP] = prevUrl;
      }
      if (prevP !== "ollama") keysMap[prevP] = ($("inpAiApiKey").value || "").trim();
      state.aiSettings.modelsByProvider = modelsMap;
      state.aiSettings.baseUrlsByProvider = urlsMap;
      state.aiSettings.apiKeysByProvider = keysMap;

      $("inpAiModel").value = modelsMap[nextP] || state.serverConfig.defaultModels[nextP] || "";
      $("inpAiBaseUrl").value =
        urlsMap[nextP] ||
        (nextP === "openai" ? "https://api.openai.com/v1" : state.serverConfig.ollamaBaseUrl || "http://localhost:11434/v1");
      $("inpAiApiKey").value = keysMap[nextP] ?? "";
      syncAiSettingsVisibility();
      persistCurrentModalAiSettings();
    });
    ["inpAiModel", "inpAiApiKey", "inpAiBaseUrl"].forEach((id) => {
      $(id).addEventListener("change", persistCurrentModalAiSettings);
      $(id).addEventListener("input", persistCurrentModalAiSettings);
    });
    $("btnSaveAiSettings").addEventListener("click", () => {
      persistCurrentModalAiSettings();
      $("settingsModal").classList.add("hidden");
      showToast(`AI設定を保存しました（${state.aiSettings.provider.toUpperCase()} · ${state.aiSettings.model}）`);
    });

    $("inpLoadQuestionsJson").addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        loadDatasetObject(JSON.parse(await file.text()), file.name);
        renderDashboard();
        showToast(`${file.name}（${state.questions.length}問）を読み込みました！`);
      } catch (err) {
        showToast(`JSON読み込み失敗: ${err.message}`);
      }
      e.target.value = "";
    });
    $("btnDownloadQuestionsJson").addEventListener("click", () => {
      if (!state.dataset) return;
      downloadFile("questions.json", JSON.stringify(state.dataset, null, 2), "application/json;charset=utf-8");
      showToast("questions.json をダウンロードしました！");
    });
    $("btnExportProgress").addEventListener("click", () => {
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
      downloadFile(`pm_a2_progress_${stamp}.json`, JSON.stringify(state.progress, null, 2), "application/json;charset=utf-8");
      showToast("学習進捗をJSONバックアップしました！");
    });
    $("inpImportProgress").addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        if (!parsed || typeof parsed.records !== "object") throw new Error("進捗JSON形式が不正です。");
        state.progress = {
          version: 1,
          records: parsed.records,
          sessions: parsed.sessions || [],
          aiChats: parsed.aiChats && typeof parsed.aiChats === "object" ? parsed.aiChats : {},
        };
        saveProgress();
        renderDashboard();
        updateHeaderStats();
        showToast("学習進捗を復元しました！");
      } catch (err) {
        showToast(`復元エラー: ${err.message}`);
      }
      e.target.value = "";
    });
    $("btnResetProgress").addEventListener("click", () => {
      if (!confirm("すべての学習進捗・苦手登録・メモを初期化しますか？")) return;
      state.progress = defaultProgress();
      saveProgress();
      renderDashboard();
      updateHeaderStats();
      showToast("学習進捗を初期化しました。");
    });

    $("btnClosePreview").addEventListener("click", () => $("previewModal").classList.add("hidden"));
    $("previewModal").addEventListener("click", (e) => { if (e.target === $("previewModal")) $("previewModal").classList.add("hidden"); });

    document.addEventListener("keydown", (e) => {
      if (state.currentView !== "quiz" || !state.session || state.session.finished) return;
      const tag = (document.activeElement?.tagName || "").toUpperCase();
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (!$("settingsModal").classList.contains("hidden") || !$("previewModal").classList.contains("hidden")) return;
      if (!state.session.answeredCurrent) {
        const map = { "1": "ア", a: "ア", "2": "イ", i: "イ", "3": "ウ", u: "ウ", "4": "エ", e: "エ" };
        if (map[e.key.toLowerCase()]) { e.preventDefault(); submitAnswer(map[e.key.toLowerCase()]); }
      } else if (e.key === "Enter") {
        e.preventDefault(); nextQuestionOrFinish();
      }
    });
  }

  document.addEventListener("DOMContentLoaded", init);
})();
