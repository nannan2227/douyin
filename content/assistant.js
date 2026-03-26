(function () {
  const ROOT_ID = "dy-comment-assistant-root";
  const STORAGE_KEYS = {
    replied: "dy_ca_replied_users",
    nextTpl: "dy_ca_next_template_index",
    deletedLogs: "dy_ca_deleted_comment_logs"
  };

  const DEFAULT_TEMPLATES = [
    "你好呀！资料与进群方式在我主页「置顶链接」，点进去即可加入粉丝群。需要我再帮你对一下细节的话，进群留言我就看到啦。",
    "你好～想了解的内容我整理在粉丝群里了。请先点我主页「置顶链接」进群，进群后按置顶指引操作即可。",
    "你好！最新资料会在粉丝群更新。麻烦先点我主页「置顶链接」进入群；若你有具体问题，进群后跟我说一声即可。"
  ];

  /** @type {{ templates: string[], cooldownMs: number, replyBtnText: string, batchReplyText: string, batchSelectLimit: number }} */
  let settings = {
    templates: DEFAULT_TEMPLATES,
    cooldownMs: 24 * 60 * 60 * 1000,
    replyBtnText: "回复",
    batchReplyText: "详细都在粉丝群里，点我主页置顶链接加入，一起交流。",
    batchSelectLimit: 20
  };

  /** @type {Map<string, number>} */
  let repliedMap = new Map();
  let nextTemplateIndex = 0;
  let scanTimer = null;
  let mo = null;
  let scanAllRunning = false;
  let auditResult = "";
  const debugLogs = [];
  let pickerMode = false;
  let minimized = false;
  let selectedCountLive = 0;
  let loopEnabled = false;
  let loopTimer = null;
  let loopRound = 0;
  let sentTriggerPending = false;
  let deletedLogs = [];
  let riskItems = [];
  let batchStopRequested = false;

  function normalizeUser(name) {
    return String(name || "")
      .trim()
      .replace(/\s+/g, " ")
      .slice(0, 64);
  }

  function toast(msg) {
    const el = document.createElement("div");
    el.className = "dy-ca-toast";
    el.textContent = msg;
    document.documentElement.appendChild(el);
    setTimeout(() => el.remove(), 3200);
  }

  function startLoopWatcher() {
    stopLoopWatcher();
    loopEnabled = true;
    loopRound = 0;
    logStep("循环模式已开启：等待你手动发送后自动下一轮");
    loopTimer = window.setInterval(async () => {
      if (!loopEnabled || scanAllRunning) return;
      if (sentTriggerPending) return;
      const modal = findBatchReplyModal();
      if (modal) return; // 仍在弹窗内，等待用户发送/取消

      // 弹窗关闭后，进入下一轮
      loopRound += 1;
      auditResult = `循环模式：第 ${loopRound} 轮准备中...`;
      renderList();
      logStep(`检测到弹窗已关闭，开始第 ${loopRound} 轮`);
      try {
        await randomSleep(1000, 3000);
        const url = new URL(location.href);
        url.searchParams.set("dyca_loop", "1");
        location.href = url.toString();
      } catch (_) {
        // 忽略
      }
    }, 1200);
  }

  function stopLoopWatcher() {
    if (loopTimer) {
      clearInterval(loopTimer);
      loopTimer = null;
    }
    loopEnabled = false;
    sentTriggerPending = false;
    const loopBtn = document.getElementById("dy-ca-loop");
    if (loopBtn) loopBtn.textContent = "开启循环";
  }

  async function scheduleNextLoopRound(reason) {
    if (sentTriggerPending) return;
    sentTriggerPending = true;
    logStep(`准备下一轮：${reason}`);
    await randomSleep(1200, 2600);
    const url = new URL(location.href);
    url.searchParams.set("dyca_loop", "1");
    location.href = url.toString();
  }

  function logStep(msg) {
    const line = `${new Date().toLocaleTimeString()} ${msg}`;
    debugLogs.unshift(line);
    if (debugLogs.length > 12) debugLogs.pop();
    const logEl = document.getElementById("dy-ca-debug-log");
    if (logEl) {
      logEl.innerHTML = debugLogs.map((x) => `<div>${x}</div>`).join("");
    }
  }

  function loadSettings(cb) {
    chrome.storage.sync.get(
      {
        templates: DEFAULT_TEMPLATES,
        cooldownHours: 24,
        replyBtnText: "回复",
        batchReplyText: "详细都在粉丝群里，点我主页置顶链接加入，一起交流。",
        batchSelectLimit: 20
      },
      (data) => {
        const t = Array.isArray(data.templates) ? data.templates : DEFAULT_TEMPLATES;
        const h = Math.min(168, Math.max(1, Number(data.cooldownHours) || 24));
        settings.templates = [t[0], t[1], t[2]].map((s) => String(s || "").trim()).filter(Boolean);
        if (settings.templates.length < 3) settings.templates = DEFAULT_TEMPLATES.slice();
        settings.cooldownMs = h * 60 * 60 * 1000;
        settings.replyBtnText = String(data.replyBtnText || "回复").trim() || "回复";
        settings.batchReplyText = String(data.batchReplyText || "").trim() || "详细都在粉丝群里，点我主页置顶链接加入，一起交流。";
        settings.batchSelectLimit = Math.min(20, Math.max(1, Number(data.batchSelectLimit) || 20));
        cb();
      }
    );
  }

  function loadLocal(cb) {
    chrome.storage.local.get([STORAGE_KEYS.replied, STORAGE_KEYS.nextTpl, STORAGE_KEYS.deletedLogs], (data) => {
      const raw = data[STORAGE_KEYS.replied];
      repliedMap = new Map();
      if (raw && typeof raw === "object") {
        const now = Date.now();
        const maxAge = 7 * 24 * 60 * 60 * 1000;
        Object.keys(raw).forEach((k) => {
          const ts = raw[k];
          if (typeof ts === "number" && now - ts < maxAge) {
            repliedMap.set(k, ts);
          }
        });
      }
      nextTemplateIndex = Number(data[STORAGE_KEYS.nextTpl]) || 0;
      if (nextTemplateIndex < 0 || nextTemplateIndex > 2) nextTemplateIndex = 0;
      deletedLogs = Array.isArray(data[STORAGE_KEYS.deletedLogs]) ? data[STORAGE_KEYS.deletedLogs].slice(0, 80) : [];
      persistReplied();
      cb();
    });
  }

  function persistReplied() {
    const obj = {};
    repliedMap.forEach((v, k) => {
      obj[k] = v;
    });
    chrome.storage.local.set({ [STORAGE_KEYS.replied]: obj });
  }

  function persistNextTpl() {
    chrome.storage.local.set({ [STORAGE_KEYS.nextTpl]: nextTemplateIndex });
  }

  function persistDeletedLogs() {
    chrome.storage.local.set({ [STORAGE_KEYS.deletedLogs]: deletedLogs.slice(0, 80) });
  }

  function isCoolingDown(userKey) {
    const last = repliedMap.get(userKey);
    if (!last) return false;
    return Date.now() - last < settings.cooldownMs;
  }

  function markReplied(userKey) {
    repliedMap.set(userKey, Date.now());
    persistReplied();
  }

  function getNextTemplate() {
    const tpls = settings.templates;
    const text = tpls[nextTemplateIndex % 3];
    nextTemplateIndex = (nextTemplateIndex + 1) % 3;
    persistNextTpl();
    return text;
  }

  /** 遍历包含 Shadow DOM 的节点树 */
  function walkNodes(root, visit) {
    visit(root);
    const children = root.children ? Array.from(root.children) : [];
    for (const c of children) walkNodes(c, visit);
    if (root.shadowRoot) walkNodes(root.shadowRoot, visit);
  }

  /** 收集文档内所有元素（含 shadow） */
  function getAllElements() {
    const out = [];
    walkNodes(document.documentElement, (n) => {
      if (n && n.nodeType === 1) out.push(n);
    });
    return out;
  }

  function visible(el) {
    if (!el || el.nodeType !== 1) return false;
    const st = window.getComputedStyle(el);
    if (st.display === "none" || st.visibility === "hidden" || Number(st.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function buttonText(el) {
    const t = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
    return t;
  }

  function findReplyButtons() {
    const label = settings.replyBtnText;
    const els = getAllElements();
    const set = new Set();
    for (const el of els) {
      const txt = buttonText(el);
      if (!txt) continue;
      if (txt !== label && !txt.startsWith(label)) continue;
      if (txt.length > label.length + 20) continue;
      if (!visible(el)) continue;
      const resolved =
        el.tagName === "BUTTON" || el.getAttribute("role") === "button"
          ? el
          : el.closest("button, [role='button']");
      if (!resolved) continue;
      if (!visible(resolved)) continue;
      set.add(resolved);
    }
    return Array.from(set);
  }

  function findRowContainer(btn) {
    let el = btn;
    for (let i = 0; i < 12; i++) {
      if (!el || !el.parentElement) break;
      el = el.parentElement;
      const text = (el.innerText || "").trim();
      if (text.length > 8 && text.length < 4000) return el;
    }
    return btn.parentElement || btn;
  }

  function cleanLines(lines) {
    const noise = new Set(["回复", "删除", "举报", "点赞", "更多", "收起", "展开"]);
    return lines.filter((l) => l && !noise.has(l) && l.length < 800);
  }

  function parseRow(rowEl, btn) {
    const raw = (rowEl.innerText || "").split("\n").map((s) => s.trim()).filter(Boolean);
    const lines = cleanLines(raw);
    let nickname = "访客";
    let comment = "";

    if (lines.length >= 1) {
      const first = lines[0];
      if (first.length <= 48) nickname = first;
      else nickname = first.slice(0, 32) + "…";
    }
    if (lines.length >= 2) {
      comment = lines.slice(1).join("\n");
    } else {
      comment = "";
    }

    if (!comment && lines.length === 1) {
      comment = "(无正文或结构未识别)";
    }

    const nk = normalizeUser(nickname);
    const key = nk + "|" + comment.slice(0, 120);
    return { nickname: nk || "访客", comment, key, button: btn, rowEl };
  }

  function dedupeItems(items) {
    const seen = new Set();
    const out = [];
    for (const it of items) {
      if (seen.has(it.key)) continue;
      seen.add(it.key);
      out.push(it);
    }
    return out;
  }

  function scanComments() {
    const buttons = findReplyButtons();
    const items = [];
    for (const btn of buttons) {
      const row = findRowContainer(btn);
      const parsed = parseRow(row, btn);
      items.push(parsed);
    }
    return dedupeItems(items);
  }

  function findDeleteButtons() {
    const nodes = getVisibleTextNodes();
    const out = [];
    for (const el of nodes) {
      const txt = buttonText(el);
      if (txt !== "删除" && !txt.includes("删除")) continue;
      const btn = isProbablyClickable(el) ? el : el.closest("button, [role='button'], span, div");
      if (!btn || !visible(btn)) continue;
      out.push(btn);
    }
    return Array.from(new Set(out));
  }

  function classifyRiskComment(text) {
    const t = String(text || "").toLowerCase();
    const rules = [
      { k: "vx", w: 3 }, { k: "v:", w: 2 }, { k: "v信", w: 3 }, { k: "微", w: 1 },
      { k: "微信", w: 3 }, { k: "加我", w: 2 }, { k: "私聊", w: 2 }, { k: "私信", w: 2 },
      { k: "联系我", w: 2 }, { k: "进群", w: 2 }, { k: "拉群", w: 2 }, { k: "主页有", w: 1 },
      { k: "我这边", w: 1 }, { k: "咨询我", w: 2 }, { k: "低价", w: 1 }, { k: "代做", w: 2 }
    ];
    let score = 0;
    for (const r of rules) {
      if (t.includes(r.k)) score += r.w;
    }
    return score >= 3 ? { risky: true, score } : { risky: false, score };
  }

  function scanRiskComments() {
    const dels = findDeleteButtons();
    const out = [];
    for (const delBtn of dels) {
      const row = findRowContainer(delBtn);
      const parsed = parseRow(row, delBtn);
      const c = classifyRiskComment(parsed.comment);
      if (!c.risky) continue;
      out.push({ ...parsed, score: c.score, deleteBtn: delBtn });
    }
    const dedup = dedupeItems(out).slice(0, 50);
    return dedup;
  }

  function clickConfirmDelete() {
    const ok =
      findClickableByExactText("确定") ||
      findClickableByExactText("确认") ||
      findClickableByExactText("删除");
    if (ok) {
      clickEl(ok);
      return true;
    }
    return false;
  }

  async function deleteRiskItem(item) {
    if (!item || !item.deleteBtn) return;
    clickEl(item.deleteBtn);
    await randomSleep(500, 1200);
    clickConfirmDelete();
    deletedLogs.unshift({
      time: new Date().toLocaleString(),
      nickname: item.nickname,
      comment: item.comment.slice(0, 220),
      score: item.score
    });
    persistDeletedLogs();
  }

  function pickEditable() {
    const els = getAllElements();
    const candidates = [];
    for (const el of els) {
      if (el.tagName === "TEXTAREA") {
        if (visible(el)) candidates.push(el);
      } else if (el.getAttribute && el.getAttribute("contenteditable") === "true") {
        if (visible(el)) candidates.push(el);
      }
    }
    if (!candidates.length) return null;
    candidates.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return rb.width * rb.height - ra.width * ra.height;
    });
    return candidates[0];
  }

  function setValue(el, text) {
    if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
      el.focus();
      el.value = text;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return;
    }
    el.focus();
    el.innerText = text;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function clickEl(el) {
    try {
      el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
    } catch (_) {
      el.click();
    }
  }

  function randInt(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
  }

  async function randomSleep(minMs = 1000, maxMs = 3000) {
    await sleep(randInt(minMs, maxMs));
  }

  function escapeCssToken(token) {
    return String(token || "").replace(/([ !"#$%&'()*+,./:;<=>?@[\\\]^`{|}~])/g, "\\$1");
  }

  function getCssPath(el) {
    if (!el || !el.tagName) return "";
    const parts = [];
    let cur = el;
    for (let i = 0; i < 5 && cur && cur.nodeType === 1; i++) {
      let part = cur.tagName.toLowerCase();
      if (cur.id) {
        part += `#${escapeCssToken(cur.id)}`;
        parts.unshift(part);
        break;
      }
      const cls = (cur.className || "").toString().trim().split(/\s+/).filter(Boolean).slice(0, 2).map(escapeCssToken);
      if (cls.length) part += "." + cls.join(".");
      parts.unshift(part);
      cur = cur.parentElement;
    }
    return parts.join(" > ");
  }

  function getVisibleTextNodes() {
    return getAllElements().filter((el) => visible(el) && buttonText(el));
  }

  function findClickableByExactText(text) {
    const nodes = getVisibleTextNodes();
    for (const el of nodes) {
      const txt = buttonText(el);
      if (txt !== text) continue;
      const resolved = isProbablyClickable(el) ? el : el.closest("button, [role='button'], [role='option'], li, label, span, div");
      if (resolved && visible(resolved)) return resolved;
    }
    return null;
  }

  function findClickableByContainsText(text) {
    const nodes = getVisibleTextNodes();
    for (const el of nodes) {
      const txt = buttonText(el);
      if (!txt || !txt.includes(text)) continue;
      if (txt.length > 32) continue;
      const resolved = isProbablyClickable(el) ? el : el.closest("button, [role='button'], [role='option'], li, label, span, div");
      if (resolved && visible(resolved)) return resolved;
    }
    return null;
  }

  function getCheckboxCandidates() {
    const nodes = getAllElements();
    const out = [];
    const byKnownClass = nodes
      .filter((el) => visible(el) && el.classList && el.classList.contains("douyin-creator-interactive-checkbox-inner-display"))
      .map((el) => el.closest(".douyin-creator-interactive-checkbox") || el)
      .filter(Boolean);
    if (byKnownClass.length) return Array.from(new Set(byKnownClass));
    for (const el of nodes) {
      if (!visible(el)) continue;
      const tag = el.tagName;
      if (tag === "INPUT" && el.getAttribute("type") === "checkbox") {
        out.push(el);
        continue;
      }
      if (el.getAttribute("role") === "checkbox") {
        out.push(el);
        continue;
      }
      const cls = (el.className || "").toString();
      if (/checkbox/i.test(cls) && isProbablyClickable(el)) {
        out.push(el);
      }
    }
    return out;
  }

  function countCheckedCheckboxes() {
    const cbs = getCheckboxCandidates();
    let n = 0;
    for (const cb of cbs) {
      const host = cb.closest(".douyin-creator-interactive-checkbox") || cb;
      if (isChecked(host)) n += 1;
    }
    return n;
  }

  function getBestCommentScroller() {
    const candidates = getAllElements().filter((el) => {
      if (!visible(el)) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 240 || r.height < 200) return false;
      const st = window.getComputedStyle(el);
      if (!["auto", "scroll", "overlay"].includes(st.overflowY)) return false;
      return el.scrollHeight > el.clientHeight + 20;
    });
    candidates.sort((a, b) => b.clientHeight - a.clientHeight);
    return candidates[0] || null;
  }

  function getBestCheckboxScroller() {
    // 优先从勾选框所在区域找可滚动容器，提升在批量弹窗/管理页里的准确度
    const cbs = getCheckboxCandidates();
    if (!cbs.length) return null;
    let best = null;
    let bestScore = 0;
    const hosts = cbs
      .map((cb) => cb.closest(".douyin-creator-interactive-checkbox") || cb)
      .filter(Boolean);
    for (const host of hosts.slice(0, 12)) {
      let p = host;
      for (let i = 0; i < 8 && p; i++) {
        const st = p.nodeType === 1 ? window.getComputedStyle(p) : null;
        if (st) {
          if (["auto", "scroll", "overlay"].includes(st.overflowY) && p.scrollHeight > p.clientHeight + 20) {
            const score = (p.scrollHeight - p.clientHeight) + p.clientHeight;
            if (score > bestScore) {
              bestScore = score;
              best = p;
            }
          }
        }
        p = p.parentElement;
      }
    }
    return best || getBestCommentScroller();
  }

  async function selectUnrepliedUpToLimit(limit) {
    // 批量优先（全选/智能选择），并在计数没涨时滚动重试。
    // 只有当勾选数达到 limit 或“疑似已经没有更多可选”时才结束。
    let selected = countCheckedCheckboxes();
    selectedCountLive = selected;
    renderList();

    const scroller = getBestCheckboxScroller();
    let stagnantRounds = 0;
    let lastSelected = selected;
    let lastCandCount = getCheckboxCandidates().length;

    for (let round = 0; round < 10; round++) {
      if (batchStopRequested) {
        logStep("已停止：中止批量勾选流程");
        break;
      }
      if (selected >= limit) break;

      // 先点“全选/智能选择”
      const selectAllBtn = findSelectAllButtons();
      if (selectAllBtn && visible(selectAllBtn)) {
        logStep("批量勾选：点击全选/智能选择");
        clickEl(selectAllBtn);
        await randomSleep(900, 1600);
        if (batchStopRequested) break;
        selected = countCheckedCheckboxes();
        selectedCountLive = Math.min(limit, selected);
        renderList();
      }

      if (selected >= limit) break;

      // 再滚动加载更多，再继续批量全选
      if (scroller) {
        const prevTop = scroller.scrollTop;
        scroller.scrollTop = Math.min(scroller.scrollTop + Math.floor(scroller.clientHeight * 0.9), scroller.scrollHeight);
        await randomSleep(900, 1600);
        if (batchStopRequested) break;
        const candCount = getCheckboxCandidates().length;
        const topUnchanged = scroller.scrollTop === prevTop;
        if (selected === lastSelected && candCount === lastCand && topUnchanged) {
          stagnantRounds += 1;
        } else if (selected === lastSelected && candCount === lastCand) {
          stagnantRounds += 1;
        } else {
          stagnantRounds = 0;
          lastSelected = selected;
          lastCandCount = candCount;
        }
        if (stagnantRounds >= 4) break;
      } else {
        break;
      }
    }

    // 兜底：如果全选入口完全不可用且只勾到 1 个，才用逐个兜底补齐
    if (selected < 2 && !findSelectAllButtons()) {
      logStep("全选入口缺失/无效：使用逐个勾选兜底");
      const s2 = await selectUsersUpToLimit(limit);
      selected = s2 || countCheckedCheckboxes();
      selectedCountLive = Math.min(limit, selected);
      renderList();
    }
    return Math.min(limit, countCheckedCheckboxes());
  }

  async function selectUsersUpToLimit(limit) {
    let selected = 0;
    let stagnantRounds = 0;
    const scroller = getBestCommentScroller();
    let lastCount = 0;

    while (selected < limit && stagnantRounds < 6) {
      if (batchStopRequested) {
        logStep("已停止：中止逐个勾选流程");
        break;
      }
      const cbs = getCheckboxCandidates();
      let clickedThisRound = 0;
      for (const cb of cbs) {
        if (batchStopRequested) break;
        if (selected >= limit) break;
        const host = cb.closest(".douyin-creator-interactive-checkbox") || cb;
        const rect = host.getBoundingClientRect();
        if (isChecked(host)) continue;
        if (rect.left > window.innerWidth * 0.45) continue;
        clickEl(host);
        selected = Math.min(limit, countCheckedCheckboxes());
        selectedCountLive = selected;
        renderList();
        clickedThisRound += 1;
        await randomSleep(900, 1600);
        if (batchStopRequested) break;
      }

      selected = Math.min(limit, countCheckedCheckboxes());
      selectedCountLive = selected;
      renderList();
      if (selected >= limit) break;
      if (!scroller) break;

      const prevTop = scroller.scrollTop;
      scroller.scrollTop = Math.min(scroller.scrollTop + Math.floor(scroller.clientHeight * 0.85), scroller.scrollHeight);
      await randomSleep(1000, 2200);
      if (selected === lastCount && scroller.scrollTop === prevTop && clickedThisRound === 0) {
        stagnantRounds += 1;
      } else if (selected === lastCount && clickedThisRound === 0) {
        stagnantRounds += 1;
      } else {
        stagnantRounds = 0;
      }
      lastCount = selected;
    }
    return selected;
  }

  function isChecked(el) {
    if (!el) return false;
    if (el.tagName === "INPUT" && el.getAttribute("type") === "checkbox") return !!el.checked;
    const aria = el.getAttribute("aria-checked");
    if (aria === "true") return true;
    const cls = ((el.className || "").toString() || "").toLowerCase();
    if (cls.includes("unchecked") || cls.includes("un-checked")) return false;
    if (/(^|[^a-z])checked([^a-z]|$)/.test(cls) || cls.includes("selected") || cls.includes("is-checked")) return true;
    const parent = el.closest(".douyin-creator-interactive-checkbox") || el.closest("[class]");
    const parentCls = (((parent && parent.className) || "").toString() || "").toLowerCase();
    if (parentCls.includes("unchecked") || parentCls.includes("un-checked")) return false;
    return /(^|[^a-z])checked([^a-z]|$)/.test(parentCls) || parentCls.includes("selected") || parentCls.includes("is-checked");
  }

  function findBatchReplyModal() {
    const textareas = getAllElements().filter((el) => {
      if (!visible(el)) return false;
      if (el.tagName === "TEXTAREA") return true;
      if (el.getAttribute("contenteditable") === "true") return true;
      return false;
    });
    for (const input of textareas) {
      let p = input;
      for (let i = 0; i < 8; i++) {
        if (!p || !p.parentElement) break;
        p = p.parentElement;
        const txt = buttonText(p);
        const r = p.getBoundingClientRect();
        if (/批量回复/.test(txt) && r.width > 260 && r.height > 150) return p;
      }
    }
    return null;
  }

  function isUnrepliedFilterActive() {
    const nodes = getVisibleTextNodes();
    for (const el of nodes) {
      const txt = buttonText(el);
      if (txt !== "未回复" && !txt.includes("未回复")) continue;
      const container = el.closest("[role='tab'],button,[role='menuitem'],[role='option'],li,div,span") || el;
      const ariaSel = container.getAttribute("aria-selected");
      const ariaPressed = container.getAttribute("aria-pressed");
      const cls = ((container.className || "").toString() || "").toLowerCase();
      if (ariaSel === "true" || ariaPressed === "true") return true;
      if (cls.includes("active") || cls.includes("selected") || cls.includes("current")) return true;
    }
    return false;
  }

  function findSelectAllButtons() {
    const texts = ["全选", "选择全部", "勾选全部", "批量勾选", "智能选择", "自动勾选", "一键选择"];
    for (const t of texts) {
      const btn = findClickableByExactText(t) || findClickableByContainsText(t);
      if (btn && visible(btn)) return btn;
    }
    return null;
  }

  function isBatchManageMode() {
    const exitBtn =
      findClickableByExactText("退出批量管理") ||
      findClickableByContainsText("退出批量管理");
    if (exitBtn) return true;
    return getCheckboxCandidates().length > 0;
  }

  async function attemptBatchSelectUpToLimit(limit) {
    let selected = countCheckedCheckboxes();
    selectedCountLive = selected;
    renderList();
    if (selected >= limit) return selected;

    // 1) 优先尝试“全选/智能选择”类按钮（只点击一次，避免逐个勾选）
    const selectAllBtn = findSelectAllButtons();
    if (selectAllBtn) {
      logStep("检测到批量勾选入口，点击全选/智能选择");
      clickEl(selectAllBtn);
      await randomSleep();
      selected = countCheckedCheckboxes();
      selectedCountLive = selected;
      renderList();
      if (selected > 0) return selected;
    } else {
      logStep("未找到全选/智能选择按钮，跳过该步骤");
    }

    // 2) 尝试点“最上方”的主复选框（通常是表头全选）
    const cbs = getCheckboxCandidates();
    if (cbs && cbs.length) {
      const hosts = cbs
        .map((c) => c.closest(".douyin-creator-interactive-checkbox") || c)
        .filter(Boolean);
      hosts.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
      const master = hosts[0];
      if (master && !isChecked(master)) {
        logStep("尝试点击表头主复选框");
        clickEl(master);
        await randomSleep();
        selected = countCheckedCheckboxes();
        selectedCountLive = selected;
        renderList();
        if (selected > 0) return selected;
      }
    }

    return selected;
  }

  function findBatchToolbarReplyButton() {
    const nodes = getVisibleTextNodes();
    let best = null;
    for (const el of nodes) {
      const txt = buttonText(el);
      if (txt !== "回复") continue;
      const resolved = isProbablyClickable(el) ? el : el.closest("button, [role='button'], span, div");
      if (!resolved || !visible(resolved)) continue;
      const r = resolved.getBoundingClientRect();
      if (r.left < window.innerWidth * 0.5) continue;
      if (r.top < 120 || r.top > window.innerHeight - 120) continue;
      best = resolved;
      break;
    }
    return best;
  }

  function clickPrimaryBatchEntry() {
    const direct = document.querySelector(
      "div.right-EN20ei > div.container-gaw9Uz > button.douyin-creator-interactive-button.douyin-creator-interactive-button-primary > span.douyin-creator-interactive-button-content > span.douyin-creator-interactive-button-content-right"
    );
    if (direct && visible(direct)) {
      const btn = direct.closest("button") || direct;
      clickEl(btn);
      return true;
    }
    // 兜底：按 class 片段找同一入口
    const fallback = getAllElements().find((el) => {
      if (!visible(el)) return false;
      const cls = (el.className || "").toString();
      return cls.includes("douyin-creator-interactive-button-content-right");
    });
    if (fallback) {
      const btn = fallback.closest("button") || fallback;
      clickEl(btn);
      return true;
    }
    return false;
  }

  function findDropdownOptionNear(anchorEl, text) {
    if (!anchorEl) return null;
    const ar = anchorEl.getBoundingClientRect();
    const nodes = getVisibleTextNodes();
    let best = null;
    let bestDistance = Number.MAX_SAFE_INTEGER;
    for (const el of nodes) {
      const txt = buttonText(el);
      if (txt !== text) continue;
      const resolved = isProbablyClickable(el) ? el : el.closest("li, [role='option'], [role='menuitem'], div, span");
      if (!resolved || !visible(resolved)) continue;
      const r = resolved.getBoundingClientRect();
      // 下拉项应该在锚点附近且一般在其下方
      const dx = Math.abs(r.left - ar.left);
      const dy = r.top - ar.top;
      if (dy < -10 || dy > 260) continue;
      if (dx > 260) continue;
      const score = dx + Math.abs(dy);
      if (score < bestDistance) {
        bestDistance = score;
        best = resolved;
      }
    }
    return best;
  }

  async function selectUnrepliedFilter() {
    logStep("开始执行筛选：全部评论 -> 未回复");
    if (isUnrepliedFilterActive()) {
      logStep("未回复筛选已处于激活状态，跳过筛选步骤");
      return true;
    }
    const allComments =
      findClickableByExactText("全部评论") ||
      findClickableByContainsText("全部评论");
    if (!allComments) {
      logStep("未找到“全部评论”筛选入口");
      return false;
    }
    clickEl(allComments);
    logStep("已点击筛选：全部评论");
    await randomSleep();

    const unreplied =
      findDropdownOptionNear(allComments, "未回复") ||
      findClickableByExactText("未回复") ||
      findClickableByContainsText("未回复");
    if (!unreplied) {
      logStep("未找到“未回复”选项");
      return false;
    }
    clickEl(unreplied);
    logStep("已选择筛选：未回复");
    await randomSleep();
    return true;
  }

  async function waitBatchReplyModal(timeoutMs) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (batchStopRequested) return null;
      const modal = findBatchReplyModal();
      if (modal) return modal;
      await sleep(150);
    }
    return null;
  }

  async function runPrepareBatchFlow() {
    if (scanAllRunning) return;
    scanAllRunning = true;
    batchStopRequested = false;
    auditResult = "批量准备中...";
    renderList();
    try {
      logStep("开始执行批量准备流程");
      if (batchStopRequested) {
        auditResult = "已停止批量准备。";
        toast(auditResult);
        return;
      }
      const opened = clickPrimaryBatchEntry();
      if (opened) {
        logStep("已点击批量入口（指定元素）");
      } else {
        logStep("未命中指定批量入口，尝试文本兜底");
      }
      await randomSleep();
      if (batchStopRequested) throw new Error("batch_stop");

      // 如果弹窗已打开（你之前点过回复），就直接填文案并结束
      const existingModal = findBatchReplyModal();
      if (existingModal) {
        logStep("检测到批量回复弹窗已打开，跳过后续勾选步骤");
        const input =
          existingModal.querySelector("textarea") ||
          existingModal.querySelector("input") ||
          existingModal.querySelector("[contenteditable='true']");
        if (input) {
          const cur = (input.value || input.innerText || input.textContent || "").trim();
          if (cur !== settings.batchReplyText.trim()) {
            setValue(input, settings.batchReplyText);
            logStep("已自动填入批量回复文案");
          } else {
            logStep("批量回复文案已是当前设置，无需重复填入");
          }
          auditResult = "批量回复弹窗已打开：请你手动点发送。";
          toast(auditResult);
          return;
        }
      }

      if (!isBatchManageMode()) {
        const batchManage = findClickableByExactText("批量管理") || findClickableByContainsText("批量管理");
        if (!batchManage) {
          logStep("失败：未找到批量管理按钮");
          toast("未找到“批量管理”按钮。");
          return;
        }
        clickEl(batchManage);
        logStep("已进入批量管理");
      } else {
        logStep("已在批量管理模式，跳过批量管理点击");
      }
      await randomSleep();
      await selectUnrepliedFilter();
      if (batchStopRequested) throw new Error("batch_stop");

      const limit = settings.batchSelectLimit;
      let selected = countCheckedCheckboxes();
      selectedCountLive = selected;
      renderList();
      if (selected >= limit) {
        logStep(`已有已勾选用户 ${selected}，跳过勾选步骤`);
      } else {
        logStep("开始批量勾选（批量优先+验证计数+滚动重试）");
        selected = await selectUnrepliedUpToLimit(limit);
      }

      if (!selected) {
        logStep("失败：没有选中任何用户");
        toast("未选中可回复用户，请确认当前有“未回复”评论。");
        return;
      }
      logStep(`已勾选用户：${selected}`);

      let modal = findBatchReplyModal();
      if (!modal) {
        const replyBtn = findBatchToolbarReplyButton() || findClickableByExactText("回复") || findClickableByContainsText("回复");
        if (!replyBtn) {
          logStep("失败：未找到批量回复按钮");
          toast("未找到批量“回复”按钮。");
          return;
        }
        clickEl(replyBtn);
        logStep("已点击批量回复");
        await randomSleep();
        if (batchStopRequested) throw new Error("batch_stop");
        modal = await waitBatchReplyModal(2600);
      } else {
        logStep("批量回复弹窗已打开，跳过点击回复按钮");
      }

      if (!modal) {
        logStep("失败：未识别到批量回复弹窗");
        toast("未找到“批量回复”弹窗。");
        return;
      }
      logStep("已识别批量回复弹窗");

      const input =
        modal.querySelector("textarea") ||
        modal.querySelector("input") ||
        modal.querySelector("[contenteditable='true']");
      if (!input) {
        logStep("失败：弹窗内未找到输入框");
        toast("未找到批量回复输入框。");
        return;
      }
      const cur = (input.value || input.innerText || input.textContent || "").trim();
      if (cur !== settings.batchReplyText.trim()) {
        setValue(input, settings.batchReplyText);
        logStep("已自动填入批量回复文案");
      } else {
        logStep("批量回复文案已是当前设置，无需重复填入");
      }
      if (!loopEnabled) {
        startLoopWatcher();
        const loopBtn = document.getElementById("dy-ca-loop");
        if (loopBtn) loopBtn.textContent = "停止循环";
        logStep("已自动开启循环模式（发送后自动下一轮）");
      }
      auditResult = `批量准备完成：已勾选 ${selected} 人并填入文案，请你手动点发送。`;
      toast(auditResult + "（请手动确认后发送）");
    } catch (_) {
      if (batchStopRequested) {
        logStep("已停止：批量准备被中止");
        auditResult = "已停止批量准备。你可以重新点击批量准备20。";
        toast(auditResult);
      } else {
        logStep("异常：页面结构变化或节点状态异常");
        auditResult = "批量准备失败：页面结构变化，请刷新后重试。";
        toast(auditResult);
      }
    } finally {
      scanAllRunning = false;
      batchStopRequested = false;
      renderList();
    }
  }

  async function runSelectTop20Only() {
    if (scanAllRunning) return;
    scanAllRunning = true;
    batchStopRequested = false;
    auditResult = "选择未回复前20中...";
    renderList();
    try {
      logStep("选择流程：批量入口 -> 批量管理 -> 未回复 -> 勾选<=20（不打开回复弹窗）");
      const opened = clickPrimaryBatchEntry();
      if (opened) logStep("已点击批量入口（指定元素）");
      await randomSleep();

      const existingModal = findBatchReplyModal();
      if (existingModal) {
        logStep("检测到批量回复弹窗已打开：本操作不执行，避免误操作");
        toast("请先关闭“批量回复”弹窗再进行此操作。");
        return;
      }

      if (!isBatchManageMode()) {
        const batchManage = findClickableByExactText("批量管理") || findClickableByContainsText("批量管理");
        if (!batchManage) {
          logStep("失败：未找到批量管理按钮");
          toast("未找到“批量管理”按钮。");
          return;
        }
        clickEl(batchManage);
        logStep("已进入批量管理");
      } else {
        logStep("已在批量管理模式，跳过批量管理点击");
      }
      await randomSleep();

      await selectUnrepliedFilter();

      const limit = 20;
      const selected = await selectUnrepliedUpToLimit(limit);
      selectedCountLive = Math.min(limit, selected || 0);
      auditResult = `已勾选未回复用户：${selectedCountLive}/20。请你手动点“回复”。`;
      toast(auditResult);
      renderList();
    } catch (_) {
      if (batchStopRequested) {
        logStep("已停止：中止选择未回复前20流程");
        auditResult = "已停止选择未回复前20。你可以重新点击“一键选择未回复20”。";
        toast(auditResult);
      } else {
        auditResult = "选择未回复前20失败：页面结构变化，请刷新后重试。";
        toast(auditResult);
      }
    } finally {
      scanAllRunning = false;
      batchStopRequested = false;
      renderList();
    }
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function isProbablyClickable(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.tagName === "BUTTON") return true;
    if (el.getAttribute("role") === "button" || el.getAttribute("role") === "option") return true;
    const st = window.getComputedStyle(el);
    return st.cursor === "pointer";
  }

  function findTopScrollable() {
    const els = getAllElements();
    let best = null;
    let bestScore = 0;
    for (const el of els) {
      if (!visible(el)) continue;
      if (!el.scrollHeight || !el.clientHeight) continue;
      const overflow = window.getComputedStyle(el).overflowY;
      if (!["auto", "scroll", "overlay"].includes(overflow)) continue;
      const score = (el.scrollHeight - el.clientHeight) + el.clientHeight;
      if (score > bestScore) {
        bestScore = score;
        best = el;
      }
    }
    return best;
  }

  async function autoScrollCollect(rounds) {
    const seen = new Set();
    for (const it of scanComments()) seen.add(it.key);
    const scroller = findTopScrollable();
    for (let i = 0; i < rounds; i++) {
      if (scroller) {
        scroller.scrollTop = Math.min(scroller.scrollTop + Math.floor(scroller.clientHeight * 0.9), scroller.scrollHeight);
      } else {
        window.scrollBy(0, Math.floor(window.innerHeight * 0.9));
      }
      await sleep(700);
      for (const it of scanComments()) seen.add(it.key);
    }
    return seen;
  }

  function findWorkFilterTrigger() {
    const els = getAllElements();
    let candidate = null;
    for (const el of els) {
      if (!visible(el)) continue;
      const txt = buttonText(el);
      if (!txt || txt.length > 40) continue;
      if (!/视频发布|全部作品|作品/.test(txt)) continue;
      const resolved = isProbablyClickable(el) ? el : el.closest("button, [role='button'], [role='option']");
      if (!resolved || !visible(resolved)) continue;
      candidate = resolved;
      if (/视频发布|全部作品/.test(txt)) return candidate;
    }
    return candidate;
  }

  function findWorkDrawerRoot() {
    const els = getAllElements();
    let best = null;
    let bestArea = 0;
    for (const el of els) {
      if (!visible(el)) continue;
      const txt = buttonText(el);
      if (!txt || txt.length > 2000) continue;
      if (!/作品列表/.test(txt)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 220 || r.height < 300) continue;
      const area = r.width * r.height;
      if (area > bestArea) {
        bestArea = area;
        best = el;
      }
    }
    return best;
  }

  function collectWorkOptionsFromDrawer(drawerRoot) {
    if (!drawerRoot) return [];
    const all = Array.from(drawerRoot.querySelectorAll("*"));
    const out = [];
    for (const el of all) {
      if (!visible(el)) continue;
      const txt = buttonText(el);
      if (!txt) continue;
      // 作品项通常包含“发布于”
      if (!/发布于/.test(txt)) continue;
      const clickRow = el.closest("li, [role='option'], [role='button'], button, div");
      if (!clickRow || !visible(clickRow)) continue;
      if (!isProbablyClickable(clickRow) && clickRow.tagName !== "DIV") continue;
      const title = txt.split("发布于")[0].trim().slice(0, 40) || "未命名作品";
      // 去掉“作品列表”标题容器
      if (/^作品列表$/.test(title)) continue;
      const rowRect = clickRow.getBoundingClientRect();
      if (rowRect.height < 36) continue;
      out.push({ text: title, el: clickRow });
    }
    // 以纵向位置排序，接近人工选择顺序
    out.sort((a, b) => a.el.getBoundingClientRect().top - b.el.getBoundingClientRect().top);
    // 去重（相同 top 或相同 text 连续出现）
    const deduped = [];
    const seen = new Set();
    for (const item of out) {
      const top = Math.round(item.el.getBoundingClientRect().top);
      const key = `${item.text}|${top}`;
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(item);
    }
    return deduped.slice(0, 80);
  }

  async function openWorkDrawer() {
    const trigger = findWorkFilterTrigger();
    if (!trigger) return null;
    clickEl(trigger);
    await sleep(500);
    return findWorkDrawerRoot();
  }

  async function closeWorkDrawerByMask() {
    const els = getAllElements();
    // 抽屉打开后通常有遮罩，点击左侧灰层关闭
    const masks = els.filter((el) => {
      if (!visible(el)) return false;
      const r = el.getBoundingClientRect();
      if (r.width < window.innerWidth * 0.4 || r.height < window.innerHeight * 0.6) return false;
      const st = window.getComputedStyle(el);
      if (st.position !== "fixed" && st.position !== "absolute") return false;
      return st.backgroundColor.includes("rgba") || Number(st.opacity) > 0;
    });
    if (masks.length) {
      clickEl(masks[0]);
      await sleep(300);
    }
  }

  async function runScanAllWorks() {
    if (scanAllRunning) return;
    scanAllRunning = true;
    auditResult = "巡检中...";
    renderList();
    try {
      const totalSeen = new Set();
      let workCount = 0;
      const firstDrawer = await openWorkDrawer();
      if (firstDrawer) {
        const firstOptions = collectWorkOptionsFromDrawer(firstDrawer);
        const optionCount = firstOptions.length;
        await closeWorkDrawerByMask();

        for (let i = 0; i < optionCount; i++) {
          const drawer = await openWorkDrawer();
          if (!drawer) break;
          const options = collectWorkOptionsFromDrawer(drawer);
          const opt = options[i];
          if (!opt) {
            await closeWorkDrawerByMask();
            break;
          }
          const workName = opt.text;
          clickEl(opt.el);
          workCount += 1;
          await sleep(1300);
          const partial = await autoScrollCollect(5);
          partial.forEach((k) => totalSeen.add(k));
          auditResult = `巡检中：第 ${workCount} 个作品（${workName}），已识别 ${totalSeen.size} 条。`;
          renderList();
        }
      }
      if (workCount === 0) {
        const partial = await autoScrollCollect(10);
        partial.forEach((k) => totalSeen.add(k));
      }
      auditResult = `巡检完成：${workCount || 1} 个维度，识别 ${totalSeen.size} 条评论（去重后）。`;
      toast(auditResult);
    } catch (e) {
      auditResult = "巡检失败：页面结构发生变化，请刷新后重试。";
      toast(auditResult);
    } finally {
      scanAllRunning = false;
      renderList();
    }
  }

  function buildPanel() {
    if (document.getElementById(ROOT_ID)) return;

    const root = document.createElement("div");
    root.id = ROOT_ID;
    root.innerHTML = `
      <div class="dy-ca-header">
        <div class="dy-ca-title">评论助手（方案B）</div>
        <div class="dy-ca-actions">
          <button class="dy-ca-btn primary" id="dy-ca-batch-prepare" type="button">批量准备20</button>
          <button class="dy-ca-btn" id="dy-ca-loop" type="button">开启循环</button>
          <button class="dy-ca-btn" id="dy-ca-stop" type="button">停止循环</button>
          <button class="dy-ca-btn" id="dy-ca-batch-pick" type="button">批量选择<=20</button>
          <button class="dy-ca-btn" id="dy-ca-pick-top20" type="button">一键选择未回复20</button>
          <button class="dy-ca-btn" id="dy-ca-risk-scan" type="button">扫描疑似截流</button>
          <button class="dy-ca-btn" id="dy-ca-pick" type="button">元素选取</button>
          <button class="dy-ca-btn" id="dy-ca-min" type="button">最小化</button>
          <button class="dy-ca-btn" id="dy-ca-refresh" type="button">刷新状态</button>
          <button class="dy-ca-btn" id="dy-ca-stop-batch" type="button">停止批量</button>
        </div>
        <button id="dy-ca-fab" type="button" aria-label="展开面板">评</button>
      </div>
      <div class="dy-ca-body">
        <div class="dy-ca-hint">
          调试模式：仅执行批量流程（未回复筛选 → 批量管理 → 勾选最多 ${settings.batchSelectLimit} 人 → 打开批量回复弹窗 → 自动填文案）。<br/>
          发送仍需你手动点击。
        </div>
        <div class="dy-ca-hint" id="dy-ca-audit"></div>
        <div class="dy-ca-hint" id="dy-ca-counter"></div>
        <div class="dy-ca-hint" id="dy-ca-risk"></div>
        <div class="dy-ca-hint" id="dy-ca-debug-log"></div>
      </div>
    `;
    document.documentElement.appendChild(root);

    root.querySelector("#dy-ca-refresh").addEventListener("click", () => {
      const url = new URL(location.href);
      if (loopEnabled) url.searchParams.set("dyca_loop", "1");
      location.href = url.toString();
    });
    root.querySelector("#dy-ca-batch-prepare").addEventListener("click", () => runPrepareBatchFlow());
    root.querySelector("#dy-ca-stop-batch").addEventListener("click", () => {
      batchStopRequested = true;
      toast("已请求停止批量流程…");
      renderList();
    });
    root.querySelector("#dy-ca-pick-top20").addEventListener("click", () => runSelectTop20Only());
    root.querySelector("#dy-ca-risk-scan").addEventListener("click", () => {
      riskItems = scanRiskComments();
      auditResult = `疑似截流评论：${riskItems.length} 条（请人工确认后删除）`;
      logStep(`风险扫描完成：${riskItems.length} 条`);
      renderList();
    });
    root.querySelector("#dy-ca-loop").addEventListener("click", () => {
      const btn = root.querySelector("#dy-ca-loop");
      if (!loopEnabled) {
        startLoopWatcher();
        btn.textContent = "停止循环";
        toast("循环模式已开启：你每次手动发送后，会自动刷新并准备下一轮。");
      } else {
        stopLoopWatcher();
        btn.textContent = "开启循环";
        toast("循环模式已停止。");
      }
    });
    root.querySelector("#dy-ca-stop").addEventListener("click", () => {
      stopLoopWatcher();
      const loopBtn = root.querySelector("#dy-ca-loop");
      if (loopBtn) loopBtn.textContent = "开启循环";
      toast("循环模式已停止。");
      renderList();
    });
    root.querySelector("#dy-ca-batch-pick").addEventListener("click", async () => {
      logStep("手动触发：批量选择<=20");
      const n = await selectUnrepliedUpToLimit(settings.batchSelectLimit);
      selectedCountLive = Math.min(settings.batchSelectLimit, n || 0);
      auditResult = `批量选择完成：已勾选 ${selectedCountLive} 人（<=${settings.batchSelectLimit}）。请你手动点回复。`;
      toast(auditResult);
      renderList();
    });
    root.querySelector("#dy-ca-min").addEventListener("click", () => {
      minimized = true;
      document.documentElement.classList.add("dy-ca-minimized");
    });
    root.querySelector("#dy-ca-fab").addEventListener("click", () => {
      minimized = false;
      document.documentElement.classList.remove("dy-ca-minimized");
    });
    root.querySelector("#dy-ca-pick").addEventListener("click", () => {
      pickerMode = !pickerMode;
      root.querySelector("#dy-ca-pick").textContent = pickerMode ? "退出选取" : "元素选取";
      toast(pickerMode ? "元素选取已开启：点击页面任意元素查看信息" : "元素选取已关闭");
    });
  }

  function renderList() {
    const audit = document.getElementById("dy-ca-audit");
    if (audit) audit.textContent = auditResult || "点击「批量准备20」开始调试。";
    const counter = document.getElementById("dy-ca-counter");
    if (counter) counter.textContent = `勾选计数：${selectedCountLive}/${settings.batchSelectLimit}`;
    const risk = document.getElementById("dy-ca-risk");
    if (risk) {
      if (!riskItems.length) {
        risk.innerHTML = `<div>风险列表：暂无（已记录删除 ${deletedLogs.length} 条）</div>`;
      } else {
        const rows = riskItems
          .slice(0, 6)
          .map((it, idx) => {
            const t = (it.comment || "").replace(/</g, "&lt;").slice(0, 50);
            return `<div style="margin:4px 0;">
              <span>[${idx + 1}] ${it.nickname}（分值${it.score}）: ${t}</span>
              <button class="dy-ca-btn" data-risk-del="${idx}" type="button" style="margin-left:6px;">确认删除</button>
            </div>`;
          })
          .join("");
        risk.innerHTML = `<div>风险列表（前6条）：</div>${rows}<div style="margin-top:4px;">已记录删除：${deletedLogs.length} 条</div>`;
      }
      risk.querySelectorAll("button[data-risk-del]").forEach((b) => {
        b.addEventListener("click", async (e) => {
          const idx = Number(e.currentTarget.getAttribute("data-risk-del"));
          const item = riskItems[idx];
          if (!item) return;
          await deleteRiskItem(item);
          riskItems.splice(idx, 1);
          auditResult = `已删除并记录：${item.nickname}`;
          renderList();
        });
      });
    }
    const logEl = document.getElementById("dy-ca-debug-log");
    if (logEl) {
      logEl.innerHTML = debugLogs.length
        ? debugLogs.map((x) => `<div>${x}</div>`).join("")
        : "<div>暂无调试日志</div>";
    }
  }

  function scheduleScan() {
    if (scanTimer) clearTimeout(scanTimer);
    scanTimer = window.setTimeout(() => {
      renderList();
    }, 600);
  }

  function startObserver() {
    if (mo) mo.disconnect();
    mo = new MutationObserver(() => scheduleScan());
    mo.observe(document.documentElement, { childList: true, subtree: true });
  }

  function init() {
    loadSettings(() => {
      loadLocal(() => {
        buildPanel();
        renderList();
        startObserver();
        window.addEventListener("hashchange", () => scheduleScan());
        // 页面刷新后，若已开启循环模式则自动继续准备
        const params = new URLSearchParams(location.search);
        if (params.get("dyca_loop") === "1") {
          loopEnabled = true;
          const loopBtn = document.getElementById("dy-ca-loop");
          if (loopBtn) loopBtn.textContent = "停止循环";
          window.setTimeout(() => {
            runPrepareBatchFlow();
            startLoopWatcher();
          }, 1200);
        }
      });
    });

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "sync") {
        loadSettings(() => {
          const hint = document.querySelector("#dy-comment-assistant-root .dy-ca-hint");
          if (hint) {
            hint.innerHTML = `调试模式：仅执行批量流程（未回复筛选 → 批量管理 → 勾选最多 ${settings.batchSelectLimit} 人 → 打开批量回复弹窗 → 自动填文案）。<br/>发送仍需你手动点击。`;
          }
          renderList();
        });
      }
    });

    document.addEventListener(
      "click",
      (e) => {
        if (!pickerMode) return;
        const panel = document.getElementById(ROOT_ID);
        if (panel && panel.contains(e.target)) return;
        e.preventDefault();
        e.stopPropagation();
        const el = e.target;
        const txt = buttonText(el).slice(0, 80);
        const css = getCssPath(el);
        const cls = ((el.className || "").toString() || "").slice(0, 120);
        logStep(`选中元素: <${el.tagName.toLowerCase()}> text="${txt}"`);
        logStep(`class: ${cls || "(none)"}`);
        logStep(`css: ${css || "(empty)"}`);
      },
      true
    );

    // 循环模式下，监听用户手动点“发送”，直接触发下一轮刷新
    document.addEventListener(
      "click",
      async (e) => {
        if (!loopEnabled) return;
        const t = e.target;
        if (!t || t.nodeType !== 1) return;
        const modal = findBatchReplyModal();
        if (!modal) return;
        const btn = t.closest("button, [role='button']");
        if (!btn || !modal.contains(btn)) return;
        const txt = buttonText(btn);
        const cls = ((btn.className || "").toString() || "").toLowerCase();
        const likelySend = txt.includes("发送") || (cls.includes("primary") && !txt.includes("取消"));
        if (!likelySend) return;
        logStep("检测到你已点击发送，准备自动进入下一轮");
        await scheduleNextLoopRound("手动发送后");
      },
      true
    );
  }

  init();
})();
