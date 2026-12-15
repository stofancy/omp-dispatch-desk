/* 调度台：只读 /data.json，计数和判定由服务端提供。
 * 路由：#/ 总览 · #/map 进度图 · #/done 交付 · #/feeds 接收与分拣
 *       #/t/<任务>[/items|map|asks|proc|watch|info|log]，旧 artifacts 等同 proc
 *       #/f/<路径> 文件阅读 · #/s/<任务> 一屏摘要 */
"use strict";

let data, costData, costLoading = false, costError = "", costFetchedAt = 0, rt, tasks, q = "", sel = null, flt = null, nextFlt = null, shelf = "all";
// 注意力工具状态：专注队列、待发送回复托盘、离开后的变化回顾。都只在浏览器本地，不改任务表。
let focusOpen = false, focusKey = null, focusLast = 0, focusDone = false;
let replyTray = [], trayOpen = false;
let recap = null, recapSeen = false, recapBase = null;
let drawerOpener = null, popReturnFocus = null;
const TRAY_KEY = "dispatch-desk-replies-v1", RECAP_KEY = "dispatch-desk-seen-v1";
const folds = new Map();
const STALE = "看板服务在跑旧程序，重启常驻服务后生效";
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const enc = encodeURIComponent, dec = decodeURIComponent;
const G = { you: "◆", blocked: "■", active: "●", waiting: "○", parked: "‖", done: "✓", cancelled: "×", notours: "→" };
const L = { you: "等你", blocked: "卡住", active: "进行中", waiting: "等别人", parked: "搁置", done: "完成", cancelled: "取消", notours: "不归我们" };
const ORDER = ["you", "blocked", "active", "waiting", "parked", "done", "cancelled", "notours"];
const g = (k, t) => `<i class="g g-${k}" title="${esc(t ?? L[k])}">${G[k] ?? "·"}</i>`;
const isOpen = i => !["done", "cancelled", "notours"].includes(i.kind);
const asOf = () => new Date(data.generated);
const hm = ts => (ts ? new Date(ts).toLocaleString("sv-SE").slice(5, 16) : "");
const day = ts => new Date(ts).toLocaleString("sv-SE").slice(0, 10);
const ago = ts => { if (!ts) return "—"; const m = Math.max(0, Math.round((asOf() - new Date(ts)) / 6e4)); return m < 60 ? `${m} 分钟前` : m < 2880 ? `${Math.round(m / 60)} 小时前` : `${Math.round(m / 1440)} 天前`; };
const when = hm;
const T = name => tasks.get(name);
const labelOf = t => (t?.title || t?.name || "");
const codeOf = t => (t?.title && t.title !== t.name ? t.name : "");
const taskCostOf = name => costData?.available ? costData.tasks.find(x => x.task === name) : undefined;
const itemCostOf = (task, id) => taskCostOf(task)?.items?.[id];
const taskHref = (name, tab = "items") => `#/t/${enc(name)}${tab === "items" ? "" : `/${tab}`}`;
const keyOf = (task, id) => `${enc(task)}/${enc(id)}`;
const due = i => isOpen(i) && !!i.chase && i.chase <= data.today;
const cut = (s, n) => (s && s.length > n ? s.slice(0, n) + "…" : s ?? "");
const toast = s => { const t = $("#toast"); t.textContent = s; t.classList.add("on"); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("on"), 1800); };
const link = s => /^https?:\/\//.test(s ?? "") ? ext(s, s.replace(/^https?:\/\/(www\.)?/, "")) : esc(s);
function fileLink(f, text = f.name) {
  if (f.url) return `<a class="lk" href="${esc(f.url)}" target="_blank" rel="noreferrer">${esc(text)} ↗</a>`;
  if (f.path) return `<a class="lk" href="#/f/${enc(f.path)}">${esc(text)}</a>`;
  return `<span class="dead" title="文件已不在任务材料里">${esc(text)}</span>`;
}
const outLink = o => o.ref ? fileLink(o, o.title) : `<span class="noref">${esc(o.title)}</span>`;
const noOutput = (t, full = false) => endKind(t) !== "done"
  ? "未登记正式产出"
  : t.lacksOutput
    ? `<b>${full ? "已记完成，" : ""}还没登记正式产出</b>，等主会话补登记`
    : /^完成/.test(t.status) ? "早于规则，没登记正式产出" : "未登记正式产出";
const BALL = { you: "等你", us: "在做", them: "等别人", none: "没人推" };
const BALLS = Object.keys(BALL);
// 完成口径统一：只有明确记“完成/done”的任务才算交付；取消、不归我们、仅关闭仍算关闭，但不算交付。
const closedAll = () => data.tasks.filter(t => t.closed && !t.daily).sort((a, b) => (b.closedAt ?? b.updated).localeCompare(a.closedAt ?? a.updated));
const shut = () => closedAll().filter(t => endKind(t) === "done");
const todayDelivered = () => { const names = new Set(data.stats?.today ?? []); return shut().filter(t => names.has(t.name)); };
const pick = (ids, list, key) => ids.map(id => list.find(x => x[key] === id));
const mineOf = (t, m = t.mine) => ({ asks: pick(m.asks, t.askLog, "n"), items: pick(m.items, t.items, "id"), n: t.mine.n });
const SEG = ORDER.slice(0, 6);
const kn = (t, k) => t.counts[k] ?? 0;
const shutN = t => t.progress.closed;
const bar = t => (t.items.length
  ? `<span class="bar" title="${esc([...SEG.filter(k => kn(t, k)).map(k => `${L[k]} ${kn(t, k)}`), `已关 ${shutN(t)}/${t.items.length}`].join(" · "))}">${[...SEG.map(k => [k, kn(t, k)]), ["shut", shutN(t)]].filter(([, c]) => c).map(([k, c]) => `<i class="s-${k}" style="flex:${c}"></i>`).join("")}</span>`
  : `<span class="bar" title="还没有事项"></span>`);
const tstat = t => (t.closed || t.daily || !t.items.length ? "" : `<div class="tstat">${bar(t)}<span>${SEG.filter(k => kn(t, k)).map(k => `${g(k)} ${L[k]} ${kn(t, k)}`).join("　")}　<span class="dim">已关 ${shutN(t)}/${t.items.length}</span></span></div>`);
const reply = a => `${a.n} ${a.recommend ?? a.options?.[0]?.option ?? ""}`.trim();
const trayAttrs = (t, a) => ` data-tray-key="ask:${esc(t.name)}:${a.n}" data-tray-task="${esc(t.name)}" data-tray-name="${esc(labelOf(t))}" data-tray-no="${a.n}" data-tray-title="${esc(cut(a.pend?.title ?? a.text, 140))}"`;
const copyBtn = (a, t) => `<div class="act"><button class="btn primary" data-copy="${esc(reply(a))}"${t ? trayAttrs(t, a) : ""}>复制回复「${esc(reply(a))}」</button><span class="dim" style="font-size:12px">到会话里粘贴发出</span></div>`;

// ---------- 图标：随仓库内联，离线可用；只用线条，不依赖字体或外部 CDN ----------
const ICON_PATHS = {
  home: `<rect x="3.5" y="3.5" width="7" height="7" rx="1.8"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.8"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.8"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.8"/>`,
  map: `<path d="M4 7h5l3 10h3l3-8h2"/><circle cx="4" cy="7" r="1.3" fill="currentColor" stroke="none"/><circle cx="20" cy="9" r="1.3" fill="currentColor" stroke="none"/>`,
  done: `<circle cx="12" cy="12" r="8.5"/><path d="m8 12.3 2.6 2.7L16 9.2"/>`,
  cost: `<path d="M5 19V11M10 19V6M15 19v-5M20 19V4"/>`,
  inbox: `<path d="M4 5.5h16v13H4z"/><path d="m4 6 8 7 8-7"/>`,
  copy: `<rect x="8" y="8" width="11" height="11" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>`,
  arrow: `<path d="M5 12h14m-5-5 5 5-5 5"/>`,
  check: `<path d="m5 12.5 4.5 4.5L19 7.5"/>`,
  clock: `<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>`,
  focus: `<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><path d="M12 1.5v3M12 19.5v3M1.5 12h3M19.5 12h3"/>`,
  spark: `<path d="M12 2.8l1.9 5.8 5.8 1.9-5.8 1.9L12 18.2l-1.9-5.8L4.3 10.5l5.8-1.9L12 2.8z"/><path d="M19 16.5l.7 2.1 2.1.7-2.1.7-.7 2.1-.7-2.1-2.1-.7 2.1-.7.7-2.1z" fill="currentColor" stroke="none"/>`,
};
const ic = (name, size = 18) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name] ?? ICON_PATHS.home}</svg>`;

// ---------- 主题与响应式侧栏 ----------
const theme = () => document.documentElement.dataset.theme === "light" ? "light" : "dark";
function setTheme(next) {
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("dispatch-desk-theme", next); } catch {}
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", next === "light" ? "#f2f5f9" : "#080b11");
  const btn = $("#theme-toggle");
  if (btn) btn.setAttribute("aria-label", next === "light" ? "切换到深色主题" : "切换到浅色主题");
}
function setSide(open) {
  document.body.classList.toggle("side-open", open);
  const bd = $("#side-backdrop");
  if (bd) bd.hidden = !open;
  const btn = $(".menu-btn");
  if (btn) btn.setAttribute("aria-expanded", String(open));
}

// ---------- 骨架 ----------
function chrome(r) {
  const st = data.stats, n = st.you.n;
  const doneN = shut().length;
  const bad = sick(data), warn = data.monitors.health.some(h => h.state === "partial");
  const nav = (mobile) => {
    const item = (page, href, label, icon, badge = "", alert = false, title = "") => {
      const cur = r.page === page ? " cur" : "";
      const cls = mobile ? `mnav-link${cur}` : `nav-link${cur}`;
      return `<a class="${cls}" href="${href}"${r.page === page ? ' aria-current="page"' : ""}${title ? ` title="${esc(title)}"` : ""}><span class="nav-ico">${ic(icon)}</span><span class="${mobile ? "mnav-label" : "nav-label"}">${label}</span>${badge !== "" ? `<span class="nav-badge${alert ? " alert" : ""}">${badge}</span>` : ""}</a>`;
    };
    const feedsAlert = bad.length > 0 || warn;
    const feedsBadge = mobile ? (feedsAlert ? "!" : "") : "";
    return item("now", "#/", "总览", "home", n ? String(n) : "", !!n, n ? `等你 ${n} 件` : "") +
      item("map", "#/map", mobile ? "进度" : "进度图", "map") +
      item("done", "#/done", "交付", "done", String(doneN)) +
      item("cost", "#/cost", "开销", "cost") +
      (mobile ? item("feeds", "#/feeds", "接收", "inbox", feedsBadge, feedsAlert, "接收与分拣") : "");
  };
  setMarkup($("#nav"), nav(false));
  setMarkup($("#mobile-nav"), nav(true));
  const lamp = $("#lamp");
  const none = !data.monitors.health.length;
  lamp.className = `lamp${none ? " warn" : bad.some(h => h.state === "down") ? " bad" : bad.length ? " late" : warn ? " warn" : ""}`;
  const lampText = `${none ? "等待接收程序报到" : bad.length ? `${bad.map(h => h.label).join("、")} 异常` : warn ? "接收有报错" : "接收正常"} · ${when(data.generated)}`;
  lamp.textContent = lampText;
  lamp.title = lampText;
  lamp.setAttribute("aria-label", `接收与分拣：${lampText}`);
  const themeBtn = $("#theme-toggle");
  if (themeBtn) themeBtn.setAttribute("aria-label", theme() === "light" ? "切换到深色主题" : "切换到浅色主题");
  document.title = `${n ? `等你 ${n} · ` : ""}调度台`;
}

function side(r) {
  const st = data.stats, n = st.you.n;
  const row = t => {
    const b = t.closed ? "done" : { you: "you", us: "active", them: "waiting", none: "parked" }[t.ball];
    const m = t.mine, tot = t.items.length, nb = kn(t, "blocked"), nc = t.chaseDue;
    const bd = [m.asks.length && `<em class="bd w">拍板 ${m.asks.length}</em>`, m.items.length && `<em class="bd w">动手 ${m.items.length}</em>`, !t.closed && nb && `<em class="bd r">卡住 ${nb}</em>`, !t.closed && nc && `<em class="bd">催 ${nc}</em>`].filter(Boolean).join("");
    return `<a class="tr${t.closed ? " closed" : ""}${r.task === t.name ? " cur" : ""}" href="#/t/${enc(t.name)}" title="${esc(codeOf(t) ? `${t.name} · ${t.title}` : t.name)}">${g(b, t.closed ? t.status : BALL[t.ball])}<span class="nm">${esc(labelOf(t))}</span><span class="ct">${t.closed ? hm(t.closedAt ?? t.updated).slice(0, 5) : tot ? `${shutN(t)}/${tot}` : "—"}</span>${t.closed ? "" : bar(t)}${bd ? `<span class="bds">${bd}</span>` : ""}</a>`;
  };
  const by = k => st.balls[k].map(T).sort((a, b) => b.updated.localeCompare(a.updated));
  const sec = k => {
    const list = by(k);
    if (!list.length) return "";
    const title = k === "you" ? `需要你 · ${list.length}` : k === "us" ? `在做 · ${list.length}` : k === "them" ? `等别人 · ${list.length}` : `没人推 · ${list.length}`;
    return `<div class="sh${k === "you" ? " warm" : ""}"><span>${title}</span></div>${list.map(row).join("")}`;
  };
  const so = folds.get("side") ?? false;
  const closed = shut();
  const count = $("#side-count");
  if (count) count.textContent = `${st.open} 个未关`;
  return `<div class="sh"><span>按轮到谁</span></div>`
    + BALLS.map(sec).join("")
    + `<div class="sh"><span>已交付 · ${closed.length} 个</span><button data-fold="side" aria-expanded="${so}">${so ? "收起" : "展开"}</button></div>${so ? closed.map(row).join("") : ""}`;
}

// ---------- 总览 ----------
// 汇报原文和核对、放行状态：和会话里的待定面板是同一份
// 只有真的有汇报文件时才显示汇报行；没有汇报时问题文字本身已经在标题里，不再提示「没有汇报文件」制造噪音。
const pendLine = p => p?.path ? `<div class="ln"><i>汇报</i> ${fileLink({ path: p.path, name: "打开原文" })}${p.status ? ` <span class="tagl">${esc(p.status)}</span>` : ""}</div>` : "";
function askTicket(t, a) {
  const it = a.item && t.items.find(i => i.id === a.item);
  const read = it ? it.artifacts.filter(x => x.path || x.url).slice(0, 3) : [];
  const ta = trayAttrs(t, a);
  const opts = (a.options ?? []).map((o, idx) => {
    const cmd = `${a.n} ${o.option}`.trim();
    const rec = o.option === a.recommend;
    const key = String.fromCharCode(65 + idx);
    return `<li class="${rec ? "rec" : ""}"><button class="optb" data-copy="${esc(cmd)}"${ta} title="点击复制「${esc(cmd)}」"><span class="opt-key">${key}</span><span class="opt-body"><span class="opt-head"><b>${esc(o.option)}</b>${rec ? `<span class="opt-badge">推荐</span>` : ""}</span><span class="opt-desc">${esc(o.consequence)}</span></span><span class="opt-copy">${rec ? "复制推荐回复" : "复制这一项"} ↗</span></button></li>`;
  }).join("");
  const text = reply(a);
  return `<article class="tk" data-scroll-ask="${a.n}">
    <div class="tk-top"><span class="tk-kind">${a.send ? "待你放行" : "需要你拍板"}</span><span class="tk-meta">#${a.n} · ${esc(labelOf(t))} · 等了 ${ago(a.opened).replace("前", "")}</span></div>
    <h3 class="tk-q">${esc(a.pend?.title ?? a.text)}</h3>${pendLine(a.pend)}
    ${it ? `<div class="ln"><i>关于</i> <button class="lk" data-item="${enc(t.name)}/${enc(it.id)}">${esc(it.id)} ${esc(it.title)}</button></div>` : ""}
    ${read.length ? `<div class="ln tk-read"><i>先看</i>${read.map(x => fileLink(x)).join("")}${it.artifacts.length > read.length ? `<i>另有 ${it.artifacts.length - read.length} 份</i>` : ""}</div>` : ""}
    ${a.background ? `<div class="ln"><i>背景</i> ${esc(a.background)}</div>` : ""}
    ${opts ? `<ul class="opts">${opts}</ul>` : ""}
    ${a.recommend && a.why ? `<div class="tk-why"><b>推荐理由</b> ${esc(a.why)}</div>` : ""}
    <div class="tk-foot"><div class="act"><button class="btn primary" data-copy="${esc(text)}"${ta}>复制回复「${esc(text)}」</button><span class="hint">${opts ? "点选项可直接复制；" : ""}到会话粘贴发出</span></div></div>
  </article>`;
}
function itemTicket(t, i) {
  const read = (i.artifacts ?? []).filter(x => x.path || x.url).slice(0, 3);
  return `<article class="tk" data-scroll-item="${keyOf(t.name, i.id)}">
    <div class="tk-top"><span class="tk-kind">需要你动手</span><span class="tk-meta">${esc(i.id)} · ${esc(labelOf(t))} · ${ago(i.updated)}</span></div>
    <h3 class="tk-q">${esc(i.pend?.title ?? i.title)}</h3>${pendLine(i.pend)}
    ${i.next ? `<div class="ln"><i>要你做</i> ${esc(i.next)}</div>` : ""}
    ${read.length ? `<div class="ln tk-read"><i>先看</i>${read.map(x => fileLink(x)).join("")}${i.artifacts.length > read.length ? `<i>另有 ${i.artifacts.length - read.length} 份</i>` : ""}</div>` : ""}
    <div class="tk-foot"><div class="act"><button class="btn primary" data-item="${enc(t.name)}/${enc(i.id)}">打开事项详情 →</button></div></div>
  </article>`;
}

function stepOf(t, b) {
  const tag = (s, strong) => `<span class="tagl${strong ? " strong" : ""}">${esc(s)}</span>`;
  const stale = t.unrecorded ? tag("交回后没记账") : "";
  if (b === "us") {
    const i = ["blocked", "active"].map(k => t.items.find(x => x.kind === k)).find(Boolean);
    if (!i) return "";
    const extra = i.kind === "blocked" ? tag("卡住", true) : "";
    return `<div class="tstep"><span class="tstep-main">${g(i.kind)} <span class="mono">${esc(i.id)}</span> ${esc(i.title)}${extra}${stale}</span>${i.next ? `<span class="tstep-sub">${esc(i.next)}</span>` : ""}</div>`;
  }
  if (b === "them") {
    const w = t.items.filter(i => i.kind === "waiting").sort((a, c) => (a.chase ?? "9").localeCompare(c.chase ?? "9"));
    const i = w[0], blind = data.monitors.tasks[t.name]?.watch.filter(x => x.observed === false).length ?? 0;
    if (!i) return "";
    return `<div class="tstep"><span class="tstep-main">${g("waiting")} <span class="mono">${esc(i.id)}</span> ${esc(i.title)}${w.length > 1 ? tag(`另有 ${w.length - 1} 项也在等`) : ""}${i.chase ? tag(due(i) ? `催办日 ${i.chase.slice(5)} 已到` : `${i.chase.slice(5)} 催`, due(i)) : ""}${stale}</span>
      <span class="tstep-sub">等 ${esc(i.waitingOn || "（没写等谁）")}${i.next ? ` · ${esc(i.next)}` : ""}${blind ? ` · ${blind} 个登记的链接没程序盯` : ""}</span></div>`;
  }
  if (!t.items.length) { const w = predsT(t).filter(p => !p.closed); return `<div class="tstep"><span class="tstep-main"><span class="dim">已立项，还没开工</span>${w.length ? tag(`排在 ${w.map(p => labelOf(p)).join("、")} 之后`) : ""}</span><span class="tstep-sub">立项于 ${hm(t.born)}，还没有事项</span></div>`; }
  const p = t.items.find(i => i.kind === "parked");
  if (p) return `<div class="tstep"><span class="tstep-main">${g("parked")} <span class="mono">${esc(p.id)}</span> ${esc(p.title)}${due(p) ? tag(`催办日 ${p.chase.slice(5)} 已到`, true) : ""}${stale}</span><span class="tstep-sub">搁置：${esc(p.next ?? p.status)}</span></div>`;
  return `<div class="tstep"><span class="tstep-main">${stale}<span class="dim">事项都关了，任务还没记完成</span></span><span class="tstep-sub">等主会话验收后记完成，或继续加事项</span></div>`;
}
const shortModel = m => String(m ?? "").replace(/^claude-/, "");
const tokSum = tk => (tk?.input ?? 0) + (tk?.output ?? 0) + (tk?.cacheRead ?? 0) + (tk?.cacheWrite ?? 0);
const cacheHitPct = tk => {
  const denom = (tk?.input ?? 0) + (tk?.cacheRead ?? 0) + (tk?.cacheWrite ?? 0);
  return denom > 0 ? `${((tk.cacheRead / denom) * 100).toFixed(1)}%` : "";
};
function costChip({ model, tokens, usd, genSec, href }) {
  const total = tokSum(tokens);
  const hit = cacheHitPct(tokens);
  const parts = [
    model && `<span class="cm">${esc(shortModel(model))}</span>`,
    total && `${fmtTok(total)} tok`,
    hit && `缓存命中 ${hit}`,
    `<b>${fmtUsd(usd)}</b>`,
    genSec ? fmtDur(genSec) : "",
  ].filter(Boolean).join(`<span class="sep">·</span>`);
  const pop = `<div class="cost-pop"><div class="cp-h"><span>Token 用量</span><b>${total.toLocaleString()} tok</b></div>
    <div class="cp-r"><span>缓存命中</span><span>${hit || "—"}</span></div>
    <div class="cp-r"><span>未缓存输入</span><span>${(tokens?.input ?? 0).toLocaleString()} tok</span></div>
    <div class="cp-r"><span>缓存写入</span><span>${(tokens?.cacheWrite ?? 0).toLocaleString()} tok</span></div>
    <div class="cp-r"><span>缓存读取</span><span>${(tokens?.cacheRead ?? 0).toLocaleString()} tok</span></div>
    <div class="cp-r"><span>输出</span><span>${(tokens?.output ?? 0).toLocaleString()} tok</span></div></div>`;
  const tag = href ? `<a class="cost-chip" href="${href}">${parts}</a>` : `<span class="cost-chip">${parts}</span>`;
  return `<span class="cost-wrap">${tag}${pop}</span>`;
}
const ledgerRow = (t, b) => {
  const tc = taskCostOf(t.name);
  const m = tc?.byModel?.[0]?.model;
  const duePrs = (data.stats.chase ?? []).filter(r => r.task === t.name && r.url);
  const outN = (t.outputs ?? []).length;
  return `<article class="trow" data-go="${enc(t.name)}" tabindex="0" role="link" aria-label="打开任务：${esc(labelOf(t))}">
    <div class="trow-main"><div class="trow-title"><h3>${esc(labelOf(t))}</h3>${codeOf(t) ? `<span class="trow-code">${esc(codeOf(t))}</span>` : ""}</div>
      <div class="trow-step st">${stepOf(t, b)}${duePrs.length ? `<span class="outs">催办到期 PR ${duePrs.map(r => `<a class="lk" href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.id)}</a>`).join(" ")}</span>` : ""}${outN ? `<span class="outs">正式产出 ${outN} 份</span>` : ""}</div></div>
    <div class="trow-side"><div class="trow-progress">${bar(t)}<small>${t.items.length ? `已关 ${shutN(t)}/${t.items.length}` : "暂无事项"}</small></div><div class="trow-age">${ago(t.updated)}${tc?.total.calls ? `<span class="cost-tag">${m ? `${esc(shortModel(m))} · ` : ""}${fmtUsd(tc.total.usd)}</span>` : ""}</div></div>
  </article>`;
};
const shipRow = t => {
  const tc = taskCostOf(t.name);
  const m = tc?.byModel?.[0]?.model;
  const kind = endKind(t);
  return `<article class="srow" data-go="${enc(t.name)}" tabindex="0" role="link" aria-label="打开任务：${esc(labelOf(t))}"><div><div class="nm">${esc(labelOf(t))}</div>${codeOf(t) ? `<span class="ti mono">${esc(codeOf(t))}</span>` : ""}</div>
  <div>${(t.outputs ?? []).length ? t.outputs.map(o => `<div class="out"><span class="k">${esc(o.kind)}</span>${outLink(o)}</div>`).join("") : `<span class="miss">${noOutput(t)}</span>`}</div>
  <div class="meta"><b class="ship-tag ${kind}">${END_TAG[kind] || END_TAG.closed}</b> · ${esc(t.status)} · ${hm(t.closedAt ?? t.updated).slice(6)}${tc?.total.calls ? ` · <b class="cost-inline">${m ? `${esc(shortModel(m))} ` : ""}${fmtUsd(tc.total.usd)}</b>` : ""}<br>${[t.reopens && `重开过 ${t.reopens} 次`, `过程产物 ${t.proc?.length ?? 0}`].filter(Boolean).join(" · ")}</div></article>`;
};

const FLT = { you: "等你的事", blocked: "有事项卡住的任务", chase: "催办到期的任务", us: "在做的任务", them: "等别人的任务", none: "没人推的任务", today: "今天交付的任务" };
function moreOn(t) {
  const { blocked, chase } = data.stats;
  const refs = new Set(blocked.filter(r => r.task === t.name).map(r => r.id));
  for (const { task, id } of chase) if (task === t.name && t.items.find(i => i.id === id)?.kind !== "you") refs.add(id);
  return [...t.items.filter(i => refs.has(i.id)), ...chase.filter(r => r.task === t.name && r.url).map(r => ({ id: r.id, title: "PR 没有事项在追", kind: "waiting", url: r.url }))];
}
// ---------- 专注队列：一次只处理一件非你不可的事 ----------
// 先跨所有任务列拍板，再跨所有任务列动手；每组仍带着自己的任务，归属、任务数和筛选都不会乱。
function pendingByTask(st = data.stats) {
  const buckets = (st?.you?.tasks ?? []).map(m => {
    const t = T(m.task);
    const asks = (m.asks ?? []).map(n => t?.askLog.find(a => a.n === n && a.state === "open")).filter(Boolean).sort((a, b) => String(a.opened ?? "").localeCompare(String(b.opened ?? "")));
    const items = (m.items ?? []).map(id => t?.items.find(i => i.id === id)).filter(Boolean).sort((a, b) => String(a.updated ?? "").localeCompare(String(b.updated ?? "")));
    return t ? { t, asks, items } : null;
  }).filter(Boolean);
  const askGroups = buckets.filter(g => g.asks.length).sort((a, b) => String(a.asks[0].opened ?? "").localeCompare(String(b.asks[0].opened ?? "")) || a.t.name.localeCompare(b.t.name));
  const itemGroups = buckets.filter(g => g.items.length).sort((a, b) => String(a.items[0].updated ?? "").localeCompare(String(b.items[0].updated ?? "")) || a.t.name.localeCompare(b.t.name));
  return { askGroups, itemGroups };
}
function pendingTickets() {
  const st = data?.stats;
  if (!st?.you) return [];
  const out = [];
  const { askGroups, itemGroups } = pendingByTask(st);
  for (const { t, asks } of askGroups) for (const a of asks) out.push({ type: "ask", t, a, key: `ask:${t.name}:${a.n}` });
  for (const { t, items } of itemGroups) for (const i of items) out.push({ type: "item", t, i, key: `item:${t.name}:${i.id}` });
  return out;
}

// ---------- 待发送回复托盘：复制过但还没粘贴到会话的回复，先替用户记住 ----------
function safeGet(key) { try { return typeof localStorage === "undefined" ? null : localStorage.getItem(key); } catch { return null; } }
function safeSet(key, value) { try { if (typeof localStorage === "undefined") return; if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch {} }
function loadTray() {
  try {
    const raw = safeGet(TRAY_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    replyTray = Array.isArray(parsed) ? parsed.filter(e => e && typeof e.key === "string" && typeof e.reply === "string") : [];
  } catch { replyTray = []; }
}
function saveTray() { safeSet(TRAY_KEY, replyTray.length ? JSON.stringify(replyTray) : null); }
function reconcileTray() {
  if (!replyTray.length || !data?.stats) return;
  const keys = new Set(pendingTickets().map(x => x.key));
  const next = replyTray.filter(e => keys.has(e.key));
  if (next.length !== replyTray.length) { replyTray = next; saveTray(); }
}
function addReply(key, task, name, no, title, replyText) {
  if (!key || !replyText) return;
  const entry = { key, task, name, no: Number(no) || 0, title, reply: replyText, ts: new Date().toISOString() };
  replyTray = [entry, ...replyTray.filter(e => e.key !== key)];
  saveTray(); renderTray();
}
function removeReply(key) {
  replyTray = replyTray.filter(e => e.key !== key);
  if (!replyTray.length) trayOpen = false;
  saveTray(); renderTray();
  if (focusOpen) renderFocus();
}
function renderTray() {
  const fab = $("#tray");
  if (!fab) return;
  fab.hidden = !replyTray.length;
  if (!replyTray.length) setMarkup(fab, "");
  else setMarkup(fab, `<button class="tray-fab${trayOpen ? " on" : ""}" data-act="tray-toggle" aria-expanded="${trayOpen}" title="已复制、还没粘贴到会话的回复"><span class="tray-fab-ico">${ic("copy", 16)}</span><span>待发送</span><b>${replyTray.length}</b></button>`);
  const panel = $("#tray-panel");
  if (!panel) return;
  const open = trayOpen && replyTray.length > 0;
  panel.hidden = !open;
  if (!open) { setMarkup(panel, ""); return; }
  setMarkup(panel, `<aside class="tray-box" role="dialog" aria-label="待发送回复"><header class="tray-head"><div><b>待发送回复</b><span>${replyTray.length} 件 · 复制后到会话粘贴</span></div><button class="ghost" data-act="tray-close" aria-label="关闭回复托盘">×</button></header><div class="tray-list">${replyTray.map(e => `<article class="tray-item"><div class="tray-item-head"><span class="tray-task">${esc(e.name || e.task)}</span><span class="tray-no">#${esc(e.no)}</span><button class="tray-x" data-tray-remove="${esc(e.key)}" title="从托盘移除" aria-label="从托盘移除">×</button></div><p class="tray-q">${esc(e.title)}</p><div class="tray-reply"><code>${esc(e.reply)}</code><button class="btn small primary" data-copy="${esc(e.reply)}">复制</button></div></article>`).join("")}</div><footer class="tray-foot">看板只读：去会话粘贴发出；答复落账后，这里会自动消失。</footer></aside>`);
}

// ---------- 专注队列渲染与键盘操作 ----------
function focusModel() {
  const list = pendingTickets();
  if (!list.length) return { list, idx: -1, cur: null };
  let idx = list.findIndex(x => x.key === focusKey);
  if (idx < 0) idx = Math.min(Math.max(focusLast, 0), list.length - 1);
  return { list, idx, cur: list[idx] };
}
function focusBar(list, idx) {
  const dots = list.map((x, i) => `<i class="${replyTray.some(e => e.key === x.key) ? "copied" : i === idx ? "cur" : i < idx ? "seen" : ""}"></i>`).join("");
  return `<header class="focus-bar"><div class="focus-brand"><span class="focus-mark">${ic("focus", 19)}</span><div><b>专注队列</b><small>只看现在非你不可的</small></div></div><div class="focus-progress-wrap"><span class="focus-count">${list.length ? `<b>${idx + 1}</b> / ${list.length}` : "已清空"}</span><div class="focus-progress" aria-hidden="true">${dots}</div></div><div class="focus-actions"><button class="btn small tray-open-btn" data-act="tray-toggle"${replyTray.length ? "" : " disabled"}>${ic("copy", 13)} 待发送 <b>${replyTray.length}</b></button><button class="btn small" data-act="focus-close">退出 <kbd>Esc</kbd></button></div></header>`;
}
function focusHtml() {
  const m = focusModel(), list = m.list, idx = m.idx, cur = m.cur;
  if (!list.length) return `<div class="focus-shell">${focusBar(list, -1)}<main class="focus-stage"><article class="focus-card focus-complete"><div class="focus-complete-icon">${ic("check", 30)}</div><div class="focus-eyebrow">队列已清空</div><h2>现在没有需要你处理的事</h2><p>新的决定出现时，这里会自动出现；你可以先回到总览看看谁在推进。</p><div class="focus-complete-actions"><button class="btn primary" data-act="focus-close">回到总览</button></div></article></main></div>`;
  if (focusDone) return `<div class="focus-shell">${focusBar(list, idx)}<main class="focus-stage"><article class="focus-card focus-complete"><div class="focus-complete-icon">${ic("check", 30)}</div><div class="focus-eyebrow">这一轮全部复制</div><h2>${replyTray.length} 条回复在待发送托盘里</h2><p>看板只读，还没有替你发出去。到会话逐个粘贴发送；答复落账后，它们会自动从待办和托盘里消失。</p><div class="focus-complete-actions"><button class="btn primary" data-act="tray-toggle">打开回复托盘 →</button><button class="btn" data-act="focus-reset">还有 ${list.length} 件待办，继续看</button><button class="btn" data-act="focus-close">回到总览</button></div><div class="focus-complete-note">小提示：在托盘里点任意一条可以再次复制。</div></article></main></div>`;
  const copied = replyTray.some(e => e.key === cur.key);
  let card;
  if (cur.type === "ask") {
    const { t, a } = cur;
    const it = a.item && t.items.find(i => i.id === a.item);
    const read = it ? it.artifacts.filter(x => x.path || x.url).slice(0, 4) : [];
    const text = reply(a);
    const opts = (a.options ?? []).map((o, oi) => {
      const cmd = `${a.n} ${o.option}`.trim();
      const rec = o.option === a.recommend;
      return `<button class="fopt${rec ? " rec" : ""}" data-focus-copy="${esc(cmd)}" data-focus-advance="1"><span class="fopt-key">${oi + 1}</span><span class="fopt-body"><span class="fopt-title"><b>${esc(o.option)}</b>${rec ? `<span class="opt-badge">推荐</span>` : ""}</span><span class="fopt-desc">${esc(o.consequence)}</span></span><span class="fopt-go">复制并下一件 <kbd>${oi + 1}</kbd></span></button>`;
    }).join("");
    card = `<article class="focus-card focus-ask${copied ? " copied-card" : ""}"><div class="focus-meta"><span class="tk-kind">${a.send ? "待你放行" : "需要你拍板"}</span><span>#${a.n} · ${esc(labelOf(t))}</span><span class="focus-wait">等了 ${ago(a.opened).replace("前", "")}</span>${copied ? `<span class="focus-copied-badge">${ic("check", 12)} 已复制待发送</span>` : ""}</div><h2 class="focus-q">${esc(a.pend?.title ?? a.text)}</h2>${a.pend?.path ? `<div class="focus-evidence">${fileLink({ path: a.pend.path, name: "打开汇报原文" })}${a.pend.status ? `<span class="tagl">${esc(a.pend.status)}</span>` : ""}</div>` : ""}${a.background ? `<p class="focus-bg">${esc(a.background)}</p>` : ""}${it || read.length ? `<div class="focus-context">${it ? `<button class="focus-about" data-focus-open="${keyOf(t.name, it.id)}"><span>关于</span><b>${esc(it.id)} ${esc(it.title)}</b><i>→</i></button>` : ""}${read.length ? `<span class="focus-read"><span>先看</span>${read.map(x => fileLink(x)).join("")}</span>` : ""}</div>` : ""}${opts ? `<div class="focus-opts">${opts}</div>` : ""}${a.recommend && a.why ? `<div class="focus-why"><b>推荐理由</b><span>${esc(a.why)}</span></div>` : ""}<footer class="focus-foot"><div class="focus-primary-wrap"><button class="btn primary focus-copy" data-focus-copy="${esc(text)}" data-focus-advance="1">${copied ? "再次复制" : "复制推荐回复"}「${esc(text)}」<kbd>Enter</kbd></button><span class="focus-hint">复制不会提交；到会话粘贴发出后，这里会自动更新。</span></div><div class="focus-nav"><button class="btn" data-focus-prev title="上一件（←）">← 上一件</button><button class="btn" data-focus-next title="下一件（→）">下一件 →</button></div></footer></article>`;
  } else {
    const { t, i } = cur;
    const read = (i.artifacts ?? []).filter(x => x.path || x.url).slice(0, 4);
    card = `<article class="focus-card focus-item"><div class="focus-meta"><span class="tk-kind cold">需要你动手</span><span>${esc(i.id)} · ${esc(labelOf(t))}</span><span class="focus-wait">${ago(i.updated)}</span></div><h2 class="focus-q">${esc(i.pend?.title ?? i.title)}</h2>${i.next ? `<div class="focus-next"><span>要你做</span><b>${esc(i.next)}</b></div>` : ""}${read.length ? `<div class="focus-context"><span class="focus-read"><span>先看</span>${read.map(x => fileLink(x)).join("")}</span></div>` : ""}<footer class="focus-foot"><div class="focus-primary-wrap"><button class="btn primary focus-copy" data-focus-open="${keyOf(t.name, i.id)}">打开事项详情 →</button><span class="focus-hint">这一步需要你本人完成；完成后让负责 agent 更新任务表。</span></div><div class="focus-nav"><button class="btn" data-focus-prev title="上一件（←）">← 上一件</button><button class="btn" data-focus-next title="下一件（→）">下一件 →</button></div></footer></article>`;
  }
  return `<div class="focus-shell">${focusBar(list, idx)}<main class="focus-stage"><div class="focus-stack" aria-hidden="true"><i></i><i></i><i></i></div>${card}</main><footer class="focus-footnote">按数字键复制对应选项并自动进入下一件 · ← → 切换 · 复制不会提交，先放在待发送托盘</footer></div>`;
}
function renderFocus() {
  const el = $("#focus");
  if (!el) return;
  el.hidden = !focusOpen;
  if (document.body) document.body.classList.toggle("focus-open", focusOpen);
  if (!focusOpen) { setMarkup(el, ""); return; }
  const m = focusModel();
  if (m.cur) { focusKey = m.cur.key; focusLast = m.idx; }
  setMarkup(el, focusHtml());
  const ae = document.activeElement;
  if (focusOpen && el.focus && (!ae || ae === document.body || (ae.closest && !ae.closest("#focus, #tray-panel")))) el.focus({ preventScroll: true });
}
function openFocus() {
  const list = pendingTickets();
  if (!list.length) return;
  focusOpen = true; focusDone = false; focusLast = 0; focusKey = list[0].key; trayOpen = false;
  renderTray(); renderFocus();
  const el = $("#focus");
  if (el && el.focus) el.focus({ preventScroll: true });
}
function closeFocus() { focusOpen = false; focusDone = false; renderFocus(); }
function moveFocus(delta) {
  if (!focusOpen) return;
  const m = focusModel();
  if (!m.list.length) return;
  focusDone = false;
  const ni = (m.idx + delta + m.list.length) % m.list.length;
  focusKey = m.list[ni].key; focusLast = ni; renderFocus();
}
function advanceAfterCopy(fromKey) {
  if (!focusOpen || focusDone) return;
  const list = pendingTickets();
  if (!list.length) { focusDone = true; renderFocus(); return; }
  const copied = new Set(replyTray.map(e => e.key));
  let start = list.findIndex(x => x.key === fromKey);
  if (start < 0) start = 0;
  for (let step = 1; step <= list.length; step++) {
    const at = (start + step) % list.length, cand = list[at];
    if (!copied.has(cand.key)) { focusDone = false; focusKey = cand.key; focusLast = at; renderFocus(); return; }
  }
  focusDone = true; renderFocus();
}
async function handleFocusCopy(text, el, advance) {
  const cur = focusModel().cur;
  if (!cur) return false;
  const ok = await copy(text, el);
  if (!ok) return false;
  if (cur.type === "ask") addReply(cur.key, cur.t.name, labelOf(cur.t), cur.a.n, cut(cur.a.pend?.title ?? cur.a.text, 140), text);
  if (advance) setTimeout(() => advanceAfterCopy(cur.key), 300);
  else setTimeout(() => { if (focusOpen) renderFocus(); }, 700);
  return true;
}

// ---------- 离开后的变化回顾：只存最小快照；旧快照兼容 ----------
const END_LABEL = { done: "完成", cancelled: "取消", notours: "不归我们", closed: "仅关闭" };
const END_TAG = { done: "完成 · 交付", cancelled: "取消", notours: "不归我们", closed: "仅关闭" };
const PR_STATE_LABEL = { open: "在途", merged: "已合并", closed: "已关闭" };
const PR_CHANGE = { merged: ["实际合并", "green"], recorded: ["已记录", "cool"], state: ["状态有变化", "amber"], activity: ["有动态", "warm"], updated: ["有更新", "cool"] };
const linksIn = s => [...String(s ?? "").matchAll(/https?:\/\/(?:(?:www\.)?github\.com\/[^/\s?#]+\/[^/\s?#]+\/pull\/\d+|dev\.azure\.com\/[^/\s?#]+\/[^/\s?#]+\/_git\/[^/\s?#]+\/pullrequest\/\d+|[^/\s?#]+\/[^/\s?#]+\/[^/\s?#]+\/pulls\/\d+)/gi)].map(m => m[0]);
function sig(s) { let a = 2166136261 >>> 0, b = 5381 >>> 0; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 16777619) >>> 0; b = (Math.imul(b, 33) + c) >>> 0; } return a.toString(36) + b.toString(36); }
function normPrUrl(raw) { const s = String(raw ?? "").trim(); if (!/^https?:\/\//i.test(s)) return ""; const clean = s.replace(/[?#].*$/, "").replace(/\/+$/, ""); const m = /^(https?:\/\/)([^/]+)(.*)$/i.exec(clean); return m ? `${m[1].toLowerCase()}${m[2].toLowerCase()}${m[3]}` : ""; }
function prShort(url) { const u = String(url ?? ""); const gh = /github\.com\/[^/]+\/([^/]+)\/pull\/(\d+)/i.exec(u); if (gh) return `${gh[1]}#${gh[2]}`; const gt = /^https?:\/\/[^/]+\/[^/]+\/([^/]+)\/pulls\/(\d+)/i.exec(u); if (gt) return `${gt[1]}#${gt[2]}`; const ado = /dev\.azure\.com\/[^/]+\/[^/]+\/_git\/([^/]+)\/pullrequest\/(\d+)/i.exec(u); if (ado) return `${ado[1]}!${ado[2]}`; try { const p = new URL(u); return `${p.hostname}${p.pathname}`.replace(/\/$/, ""); } catch { return u; } }
// 关闭不等于交付：只有明确记完成的任务才算交付；取消、不归我们、仅关闭分开数。
function endKind(t) { if (!t?.closed) return "open"; const s = String(t.status ?? "").trim(); if (/^(完成|已完成|done)/i.test(s)) return "done"; if (/^(取消|cancelled|canceled)/i.test(s)) return "cancelled"; if (/^不归我们/.test(s)) return "notours"; return "closed"; }
function fallbackTaskPrs(t) {
  const rows = new Map();
  const add = (raw, source) => { for (const link of linksIn(raw)) { const url = normPrUrl(link); if (!url) continue; const k = source === "watch" || source === "产出" ? source : source; if (!rows.has(url)) rows.set(url, { key: url, url, label: prShort(url), from: [] }); const e = rows.get(url); if (source && !e.from.includes(source)) e.from.push(source); } };
  for (const w of t.watch ?? []) add(w, "watch");
  for (const o of t.outputs ?? []) add(o.url || o.ref || "", "产出");
  for (const i of t.items ?? []) { add(i.pr, i.id); add(i.source, i.id); for (const a of i.artifacts ?? []) if (a.url) add(a.url, i.id); }
  return [...rows.values()];
}
function collectDeskFacts() {
  const ts = Date.now();
  const pending = pendingTickets();
  const blocked = (data?.stats?.blocked ?? []).map(r => { const t = T(r.task), i = t?.items.find(x => x.id === r.id); return { key: `${r.task}/${r.id}`, task: r.task, taskName: labelOf(t) || r.task, id: r.id, title: i?.title ?? r.id }; });
  const ended = (data?.tasks ?? []).filter(t => t.closed && !t.daily).map(t => ({ name: t.name, kind: endKind(t), title: labelOf(t) || t.name, status: t.status || "", t }));
  const prs = [];
  for (const t of data?.tasks ?? []) {
    const rows = Array.isArray(t.prs) ? t.prs : fallbackTaskPrs(t);
    for (const p of rows) {
      const url = normPrUrl(p.url); if (!url) continue;
      const out = (t.outputs ?? []).find(o => o.kind === "PR" && linksIn(`${o.url ?? ""} ${o.ref ?? ""}`).some(x => normPrUrl(x) === url));
      const sources = [...new Set([...(Array.isArray(p.from) ? p.from : []).map(String), ...(out ? ["产出"] : [])])].sort();
      const label = p.label || prShort(url);
      const title = out?.title || "";
      const state = ["open", "merged", "closed"].includes(p.state) ? p.state : "";
      const updated = typeof p.updated === "string" ? p.updated : "";
      // 故意不取 seen：轮询时间不是 PR 的变化。
      const fp = sig([label, title, sources.join(",")].join("|"));
      prs.push({ url, hash: sig(`pr|${url}`), task: t.name, taskName: labelOf(t) || t.name, title: title || label, label, sources, state, updated, fp });
    }
  }
  const outputs = [];
  for (const t of data?.tasks ?? []) for (const o of t.outputs ?? []) {
    // 正式产出与 src/table.ts 的 changedOutputs 一样以标题为身份：同任务同标题换 ref/kind 算更新，不算新增。
    const title = String(o.title ?? "");
    const id = sig(title || `${o.kind || ""}|${o.path || o.url || o.ref || ""}`);
    const fp = sig([o.kind, o.title || "", o.path || o.url || o.ref || ""].join("|"));
    const p = linksIn(`${o.url ?? ""} ${o.ref ?? ""}`)[0];
    outputs.push({ ...o, task: t.name, taskName: labelOf(t) || t.name, id, fp, prUrl: p ? normPrUrl(p) : "" });
  }
  return { ts, pending, blocked, ended, prs, outputs };
}
function snapshotFromFacts(f) {
  return {
    v: 3, ts: f.ts,
    pending: f.pending.map(x => x.key).sort(),
    blocked: f.blocked.map(x => x.key).sort(),
    ended: f.ended.map(x => [x.name, x.kind]).sort((a, b) => a[0].localeCompare(b[0])),
    prs: f.prs.map(x => [x.task, x.hash, x.state, x.updated, x.fp]).sort(),
    outputs: f.outputs.map(x => [x.task, x.id, x.fp]).sort(),
  };
}
function deskSnapshot() { return snapshotFromFacts(collectDeskFacts()); }
function recapBetween(prev, facts) {
  if (!prev || typeof prev !== "object" || Array.isArray(prev)) return null;
  const prevTs = Number.isFinite(Number(prev.ts)) ? Number(prev.ts) : 0;
  const isV3 = Number(prev.v) === 3;
  const strings = v => Array.isArray(v) ? v.filter(x => typeof x === "string") : [];
  const prevPending = new Set(strings(prev.pending));
  const nowKeys = new Set(facts.pending.map(x => x.key));
  const newPending = facts.pending.filter(x => !prevPending.has(x.key));
  const cleared = [...prevPending].filter(k => !nowKeys.has(k)).length;
  const prevEndedRows = Array.isArray(prev.ended) ? prev.ended.filter(e => Array.isArray(e) && typeof e[0] === "string") : [];
  const prevLegacyClosed = Array.isArray(prev.closed) ? strings(prev.closed) : [];
  const hasEnded = Array.isArray(prev.ended) || Array.isArray(prev.closed);
  const prevEndedNames = new Set([...prevEndedRows.map(e => e[0]), ...prevLegacyClosed]);
  const newEnded = hasEnded ? facts.ended.filter(x => !prevEndedNames.has(x.name)) : [];
  const delivered = newEnded.filter(x => x.kind === "done");
  const otherClosed = newEnded.filter(x => x.kind !== "done");
  const prevBlocked = new Set(strings(prev.blocked));
  const blocked = facts.blocked.filter(x => !prevBlocked.has(x.key));
  const prevPrRows = isV3 && Array.isArray(prev.prs) ? prev.prs.filter(e => Array.isArray(e) && typeof e[0] === "string" && typeof e[1] === "string") : [];
  const prevOutRows = isV3 && Array.isArray(prev.outputs) ? prev.outputs.filter(e => Array.isArray(e) && typeof e[0] === "string" && typeof e[1] === "string") : [];
  const hasPrs = isV3 && Array.isArray(prev.prs) && !(prev.prs.length > 0 && prevPrRows.length === 0);
  const hasOutputs = isV3 && Array.isArray(prev.outputs) && !(prev.outputs.length > 0 && prevOutRows.length === 0);
  const limited = !hasPrs || !hasOutputs || !hasEnded;
  const prChanges = [], legacyPrs = [];
  if (hasPrs) {
    // v3: [task, hash, state, updated, fp]，只存状态与动态时间，不存轮询时间 seen。
    const prevPr = new Map(prevPrRows.map(e => [`${e[0]}|${e[1]}`, { state: typeof e[2] === "string" ? e[2] : "", updated: typeof e[3] === "string" ? e[3] : "", fp: typeof e[4] === "string" ? e[4] : "" }]));
    for (const p of facts.prs) {
      const old = prevPr.get(`${p.task}|${p.hash}`);
      if (!old) {
        if (p.state === "merged") prChanges.push({ ...p, change: "merged", detail: "新增记录 · 当前状态已合并" });
        else prChanges.push({ ...p, change: "recorded", detail: p.state ? `新增记录 · 当前状态：${PR_STATE_LABEL[p.state]}` : "新增记录 · 状态未读到" });
      } else if (p.state === "merged" && old.state !== "merged") {
        prChanges.push({ ...p, change: "merged", detail: old.state ? `状态：${PR_STATE_LABEL[old.state] || old.state} → 已合并` : "当前状态已合并" });
      } else if (old.state && p.state && old.state !== p.state) {
        prChanges.push({ ...p, change: "state", detail: `状态：${PR_STATE_LABEL[old.state] || old.state} → ${PR_STATE_LABEL[p.state] || p.state}` });
      } else if (old.updated && p.updated && old.updated !== p.updated) {
        prChanges.push({ ...p, change: "activity", detail: "PR 更新时间有变化（不等于新提交）" });
      } else if (old.fp !== p.fp) {
        prChanges.push({ ...p, change: "updated", detail: "PR 登记信息有更新" });
      }
    }
  } else {
    // 旧快照没有 PR 历史：只展示当前可核实的登记与状态，绝不判断新增或状态变化。
    for (const p of facts.prs) legacyPrs.push({ ...p, change: p.state === "merged" ? "merged" : "recorded", detail: p.state ? `当前状态：${PR_STATE_LABEL[p.state]}` : "当前状态未读到" });
  }
  let outputChanges = [];
  if (hasOutputs) {
    const prevOut = new Map(prevOutRows.map(e => [`${e[0]}|${e[1]}`, typeof e[2] === "string" ? e[2] : ""]));
    outputChanges = facts.outputs.map(o => { const old = prevOut.get(`${o.task}|${o.id}`); if (old === undefined) return { ...o, change: "added", detail: "新增" }; if (old !== o.fp) return { ...o, change: "updated", detail: "更新" }; return null; }).filter(Boolean);
    outputChanges = outputChanges.filter(o => !(o.kind === "PR" && o.prUrl && facts.prs.some(p => p.url === o.prUrl)));
  }
  const total = newPending.length + cleared + delivered.length + otherClosed.length + blocked.length + prChanges.length + outputChanges.length;
  if (!total) return null;
  return { gapMs: Math.max(0, facts.ts - prevTs), newPending, cleared, delivered, otherClosed, blocked, prs: prChanges, legacyPrs, outputs: outputChanges, limited };
}
function initRecap() {
  const raw = safeGet(RECAP_KEY);
  let prev = null;
  try { prev = raw ? JSON.parse(raw) : null; } catch {}
  const facts = collectDeskFacts();
  if (!prev || typeof prev !== "object" || Array.isArray(prev)) { recapBase = snapshotFromFacts(facts); safeSet(RECAP_KEY, JSON.stringify(recapBase)); recap = null; return; }
  recapBase = prev; recap = recapBetween(prev, facts);
}
function refreshRecap() { if (recapSeen && recapBase) recap = recapBetween(recapBase, collectDeskFacts()); }
function acknowledgeRecap() { recap = null; recapBase = deskSnapshot(); safeSet(RECAP_KEY, JSON.stringify(recapBase)); folds.delete("recap"); }
function saveSeen(force = false) { if (!data?.stats) return; if (recap && !force) return; safeSet(RECAP_KEY, JSON.stringify(deskSnapshot())); }
function recapGap(ms) {
  if (ms < 60e3) return "一小会儿";
  if (ms < 3600e3) return `${Math.max(1, Math.round(ms / 60e3))} 分钟`;
  if (ms < 86400e3) return `${Math.max(1, Math.round(ms / 3600e3))} 小时`;
  return `${Math.max(1, Math.round(ms / 86400e3))} 天`;
}
function recapBanner() {
  if (!recap) return "";
  const r = recap, gap = recapGap(r.gapMs);
  const chips = [
    r.prs.length ? `<span class="rc-chip cool"><b>${r.prs.length}</b> 项 PR 变化</span>` : "",
    r.outputs.length ? `<span class="rc-chip"><b>${r.outputs.length}</b> 份产出变化</span>` : "",
    r.newPending.length ? `<span class="rc-chip warm"><b>+${r.newPending.length}</b> 件新待办</span>` : "",
    r.blocked.length ? `<span class="rc-chip red"><b>+${r.blocked.length}</b> 处新卡住</span>` : "",
    r.delivered.length ? `<span class="rc-chip green"><b>+${r.delivered.length}</b> 个交付</span>` : "",
    r.otherClosed.length ? `<span class="rc-chip muted"><b>${r.otherClosed.length}</b> 个其他关闭</span>` : "",
    r.cleared ? `<span class="rc-chip muted"><b>−${r.cleared}</b> 件离开待办</span>` : "",
  ].filter(Boolean).join("");
  const taskLink = name => name ? `<a class="lk" href="#/t/${enc(name)}">任务 →</a>` : "";
  const prRow = p => {
    const [tag, cls] = PR_CHANGE[p.change] || PR_CHANGE.recorded;
    const main = p.title && p.title !== p.label ? p.title : p.label;
    const meta = [p.title && p.title !== p.label ? p.label : "", p.taskName, p.detail].filter(Boolean).join(" · ");
    return `<li class="rc-item"><span class="rc-tag ${cls}">${tag}</span><div class="rc-item-main"><b>${esc(main)}</b><span class="rc-meta">${esc(meta)}</span></div><span class="rc-links"><a class="lk" href="${esc(p.url)}" target="_blank" rel="noopener">打开 PR ↗</a>${taskLink(p.task)}</span></li>`;
  };
  const prRows = r.prs.map(prRow).join("");
  const legacyRows = (r.legacyPrs || []).map(prRow).join("");
  const outRows = r.outputs.map(o => { const target = o.url || o.path; const link = target ? fileLink({ path: o.path, url: o.url, name: o.title || o.kind }, o.title || o.kind) : (o.ref && /^https?:\/\//.test(o.ref) ? `<a class="lk" href="${esc(o.ref)}" target="_blank" rel="noopener">${esc(o.title || o.kind)} ↗</a>` : esc(o.title || o.kind)); return `<li class="rc-item"><span class="rc-tag ${o.change === "added" ? "cool" : "amber"}">${o.change === "added" ? "新增" : "更新"}</span><div class="rc-item-main"><b>${esc(o.kind)} · ${link}</b><span class="rc-meta">${esc(o.taskName)}${o.detail ? ` · ${esc(o.detail)}` : ""}</span></div><span class="rc-links">${taskLink(o.task)}</span></li>`; }).join("");
  const pendingRows = r.newPending.map(x => { const isAsk = x.type === "ask"; const title = isAsk ? (x.a.pend?.title ?? x.a.text) : (x.i.pend?.title ?? x.i.title); const href = isAsk ? `#/t/${enc(x.t.name)}/asks` : `#/t/${enc(x.t.name)}`; return `<li class="rc-item"><span class="rc-tag warm">${isAsk ? "拍板" : "动手"}</span><div class="rc-item-main"><b>${esc(title)}</b><span class="rc-meta">${esc(labelOf(x.t))}${isAsk ? ` · #${x.a.n}` : ` · ${esc(x.i.id)}`}</span></div><span class="rc-links"><a class="lk" href="${href}">去任务 →</a></span></li>`; }).join("");
  const blockRows = r.blocked.map(b => `<li class="rc-item"><span class="rc-tag red">卡住</span><div class="rc-item-main"><b>${esc(b.title)}</b><span class="rc-meta">${esc(b.taskName)} · ${esc(b.id)}</span></div><span class="rc-links"><a class="lk" href="#/t/${enc(b.task)}">去任务 →</a></span></li>`).join("");
  const endedMeta = x => { const s = String(x.status ?? "").trim(); const badge = END_TAG[x.kind] || END_LABEL[x.kind] || x.kind; if (!s || s === x.title || s === badge || s === END_LABEL[x.kind] || (x.kind === "closed" && /^closed$/i.test(s)) || (x.kind === "done" && /^(完成|已完成|done)$/i.test(s))) return ""; return `<span class="rc-meta">${esc(s)}</span>`; };
  const doneRows = r.delivered.map(x => `<li class="rc-item"><span class="rc-tag green">${END_TAG.done}</span><div class="rc-item-main"><b>${esc(x.title)}</b>${endedMeta(x)}</div><span class="rc-links">${taskLink(x.name)}</span></li>`).join("");
  const otherRows = r.otherClosed.map(x => `<li class="rc-item"><span class="rc-tag muted">${END_TAG[x.kind] || END_LABEL[x.kind] || "仅关闭"}</span><div class="rc-item-main"><b>${esc(x.title)}</b>${endedMeta(x)}</div><span class="rc-links">${taskLink(x.name)}</span></li>`).join("");
  const section = (title, rows, note = "") => rows ? `<section class="rc-section"><h4>${title}${note ? `<small>${note}</small>` : ""}</h4><ul class="rc-list">${rows}</ul></section>` : "";
  const left = [section("PR 变化", prRows), section("PR（旧快照无历史，仅列当前可核实记录）", legacyRows), section("正式产出", outRows)].filter(Boolean).join("");
  const right = [section("新增待办", pendingRows), section("新增卡点", blockRows), section("已完成 · 计入交付", doneRows), section("其他关闭（不算交付）", otherRows)].filter(Boolean).join("");
  const open = folds.get("recap") ?? false;
  return `<details class="recap" data-g="recap"${open ? " open" : ""}><summary class="recap-summary"><span class="recap-spark">${ic("spark", 17)}</span><span class="recap-main"><span class="recap-title">${gap === "一小会儿" ? "刚刚这一小会儿，调度台有新变化" : `你离开的 ${gap}里，调度台有新变化`}</span><span class="recap-chips">${chips}</span></span><span class="recap-toggle"><span class="recap-toggle-text">${open ? "收起明细" : "展开明细"}</span><i aria-hidden="true">▾</i></span></summary><div class="recap-body"><div class="rc-cols"><div class="rc-col">${left}</div><div class="rc-col">${right}</div></div>${r.limited ? `<p class="rc-note">旧版快照没有完整的 PR / 产出历史；本次只把当前可核实的记录和能确定的关闭变化列出，不推测新增、状态变化或合并。PR 与产出变化从现在起开始追踪。</p>` : ""}<div class="rc-foot"><span>PR 状态来自任务表轮询记录；「有动态」只表示 updated 时间变化，不等于新提交；没有状态记录不等于合并。</span><button class="btn small" data-act="recap-ok">知道了</button></div></div></details>`;
}



function pageNow() {
  const st = data.stats, { n, asks: na, items: ni, oldest } = st.you;
  const { balls } = st;
  const filtered = st[flt];
  const hit = t => !flt || flt === t.ball || (Array.isArray(filtered) && filtered.some(ref => ref.task === t.name));
  const buckets = pendingByTask(st);
  const askGroups = buckets.askGroups.filter(({ t }) => hit(t));
  const itemGroups = buckets.itemGroups.filter(({ t }) => hit(t));
  const pendingTaskCount = new Set([...askGroups, ...itemGroups].map(g => g.t.name)).size;
  const askCount = askGroups.reduce((s, g) => s + g.asks.length, 0);
  const itemCount = itemGroups.reduce((s, g) => s + g.items.length, 0);
  const pendingTicketCount = askCount + itemCount;
  const by = k => balls[k].map(T).filter(hit).sort((a, b) => b.updated.localeCompare(a.updated));
  const us = by("us"), them = by("them"), none = by("none");
  const todayDone = todayDelivered();
  const td = !flt || flt === "today" ? todayDone : [];
  const names = l => [...new Set(l.map(x => labelOf(T(x.task)) || x.task))].join("、");
  const calm = [balls.us.length && `${balls.us.length} 个在做`, balls.them.length && `${balls.them.length} 个等别人`, balls.none.length && `${balls.none.length} 个没人推`].filter(Boolean).join("，");
  const tile = (k, label, num, unit, sub, cls) => `<button class="tile${num ? ` hot ${cls}` : ""}${flt === k ? " on" : ""}" data-flt="${k}" title="点一下只看这些"><span class="lb">${label}</span><span class="n"><b>${num}</b><i>${unit}</i></span><span class="ds">${esc(sub)}</span></button>`;
  const tiles = tile("blocked", "卡住", st.blocked.length, "项", st.blocked.length ? `在 ${names(st.blocked)}` : "无阻塞", "red")
    + tile("chase", "催办到期", st.chase.length, "项", st.chase.length ? `归主会话催` : "无到期", "amber")
    + tile("none", "没人推", balls.none.length, "个", balls.none.length ? "未开工或搁置" : "都在推进", "")
    + tile("today", "今天交付", todayDone.length, "个", `已交付 ${shut().length} 个`, "cold");
  const sn = (k, label, num, unit = "个") => `<button class="sn${num ? "" : " zero"}${flt === k ? " on" : ""}" data-flt="${k}" aria-pressed="${flt === k}">${label}<b>${num}</b>${unit}</button>`;
  const mix = BALLS.map(k => {
    const count = balls[k].length;
    return count ? `<i class="s-${k}" style="flex:${count}" title="${BALL[k]} ${count} 个任务"></i>` : "";
  }).join("");
  const dist = `<div class="dist"><div class="mix" aria-hidden="true">${mix}</div>
    <div class="row3"><span>没关的任务 <b class="tot">${st.open}</b> 个：</span>${BALLS.map(k => sn(k, k === "you" ? "有事等你" : BALL[k], balls[k].length)).join("")}
    <span class="sep"></span>
    <button class="sn${st.odd.length ? "" : " zero"}" data-jump="odd"${st.odd.length ? "" : " disabled"}>账面要整理<b>${st.odd.length}</b>处</button></div></div>`;
  const band = (k, title, num, unit, sub, body) => `<section class="band b-${k}"><div class="gut"><b>${title}</b><span class="n">${num}<span class="u">${unit}</span></span><small>${sub}</small></div><div>${body}</div></section>`;
  const gn = pendingTicketCount;
  const oo = folds.get("odd") ?? false, fo = folds.get("foot") ?? false;
  const ans = (data.answered ?? []).filter(a => a.by === "operator");
  const actions = data.actions ?? [];
  const shown = pendingTaskCount + us.length + them.length + none.length + td.length;
  const headline = flt ? FLT[flt] : n ? (na && ni ? `${na} 件拍板，${ni} 件动手` : na ? `${na} 件拍板` : `${ni} 件动手`) : "目前没有需要你处理的事";
  const lede = flt
    ? (shown ? `当前列出 ${shown} 个任务；点下面的分类可以换一个视角。` : "这个视角下现在没有任务。")
    : n
      ? `最久等了 <b>${ago(oldest).replace("前", "")}</b>。${st.chase.length ? `另有 <b>${st.chase.length}</b> 项催办到期，归主会话跟进。` : ""}`
      : `${calm ? `${calm}。` : "没有未关闭的任务。"}${st.chase.length ? `另有 <b>${st.chase.length}</b> 项催办到期，归主会话跟进。` : ""}`;
  const overviewCopy = `<div class="overview-copy"><div class="eye">${esc(data.today)} · 总览 · 数据截至 ${hm(data.generated)}</div>
      <h1>${esc(headline)}</h1><p class="lede">${lede}</p>
      ${!flt && n ? `<div class="overview-actions"><button class="btn primary focus-enter" data-act="focus-open">${ic("focus", 14)} 进入专注队列 <b>${n}</b></button><button class="btn" data-flt="you">只看需要你的</button><span class="pill-note">${ni ? `${ni} 件要你动手` : "全部是拍板"}${na && ni ? ` · ${na} 件要你拍板` : ""}</span></div>` : ""}
    </div>`;
  const control = `<div class="control-bar">${dist}${flt ? "" : holdChips(true)}</div>`;
  const taskHead = t => `<div class="gh"><a href="#/t/${enc(t.name)}">${esc(labelOf(t))}</a>${codeOf(t) ? `<span class="code">${esc(codeOf(t))}</span>` : ""}${t.closed ? "<span>任务已关闭</span>" : ""}</div>`;
  const moreLine = t => { const more = moreOn(t); return more.length ? `<div class="tk-more"><span>这个任务另有：</span>${more.map(i => `${i.url ? `<a class="lk" href="${esc(i.url)}" target="_blank" rel="noopener">${g(i.kind)} ${esc(i.id)} ${esc(i.title)}</a>` : `<button class="lk" data-item="${enc(t.name)}/${enc(i.id)}">${g(i.kind)} ${esc(i.id)} ${esc(i.title)}</button>`}<span class="tagl">${i.kind === "blocked" ? "卡住" : "催办日已到"}</span>`).join("")}</div>` : ""; };
  const askHtml = askGroups.map(({ t, asks }) => `<div class="grp" id="g-${enc(t.name)}">${taskHead(t)}${moreLine(t)}${asks.map(a => askTicket(t, a)).join("")}</div>`).join("");
  const itemHtml = itemGroups.map(({ t, items }) => `<div class="grp" id="g-${enc(t.name)}-items">${taskHead(t)}${askGroups.some(g => g.t.name === t.name) ? "" : moreLine(t)}${items.map(i => itemTicket(t, i)).join("")}</div>`).join("");
  const ticketBand = pendingTaskCount ? band("you", flt && flt !== "you" ? "相关待办" : "需要你处理", gn, "件", `${pendingTaskCount} 个任务`, `${askCount ? `<div class="need-phase"><div class="need-phase-title">先拍板 · ${askCount}</div>${askHtml}</div>` : ""}${itemCount ? `<div class="need-phase"><div class="need-phase-title">再动手 · ${itemCount}</div>${itemHtml}</div>` : ""}`) : "";
  return `${recapBanner()}<div class="now-page${!flt && n ? " attention" : ""}">${overviewCopy}<div class="tiles">${tiles}</div>${ticketBand}<div class="now-control">${flt ? `<div class="fnote"><span>只看：<b>${FLT[flt]}</b>${shown ? "" : "　现在没有"}</span><button class="btn small" data-flt="">看全部</button></div>` : ""}${control}</div><div class="now-rest">
    ${us.length ? band("us", "在做", us.length, "个任务", "负责 agent、审查者或主会话在推", us.map(t => ledgerRow(t, "us")).join("")) : ""}
    ${them.length ? band("them", "等别人", them.length, "个任务", "催办归主会话；到期没提，你说一声", them.map(t => ledgerRow(t, "them")).join("")) : ""}
    ${none.length ? band("none", "没人推", none.length, "个任务", "没开工、搁置，或等记完成", none.map(t => ledgerRow(t, "none")).join("")) : ""}
    ${td.length ? band("today", "今天交付", td.length, "个任务", `<a class="lk" href="#/done">交付页看全部 ${st.shut} 个</a>`, td.map(shipRow).join("")) : ""}
    ${!flt && !st.open ? `<div class="empty">还没有未关闭的任务。在会话里登记一个任务后，它会自动出现在这里。</div>` : ""}
    ${st.odd.length && !flt ? `<details class="odd" id="odd" data-fold="odd"${oo ? " open" : ""}><summary>账面有 ${st.odd.length} 处要主会话整理（不算你的待办）</summary><ul>${st.odd.map(({ task, text }) => `<li><a class="lk" href="${taskHref(task)}">${esc(labelOf(T(task)) || task)}</a>　${esc(text)}</li>`).join("")}</ul></details>` : ""}
    ${flt ? "" : `<div class="foot"><section><h2>最近你答的<small>${ans.length}</small></h2>${ans.slice(0, fo ? 30 : 4).map(a => `<div class="fr"${T(a.line) ? ` data-go="${enc(a.line)}" data-totab="asks" tabindex="0"` : ""}><span class="w">${hm(a.closed)}</span><span><b>#${a.n} ${esc(a.text)}</b><em>→ ${esc(a.outcome)}　·　${esc(labelOf(T(a.line)) || a.line)}</em></span></div>`).join("") || `<p class="quiet">还没有。</p>`}</section>
      <section><h2>最近远端写入<small>${actions.length}</small></h2>${actions.slice(0, fo ? 30 : 4).map(x => `<div class="fr"${x.line && T(x.line) ? ` data-go="${enc(x.line)}" tabindex="0"` : ""}><span class="w">${hm(x.ts)}</span><span><b>${esc(evText(x))}</b><em>${esc(x.line ? (labelOf(T(x.line)) || x.line) : "主会话")}</em></span></div>`).join("") || `<p class="quiet">还没有。</p>`}</section></div>
      ${Math.max(ans.length, actions.length) > 4 ? `<button class="foldb" data-fold="foot" aria-expanded="${fo}">${fo ? "只看最近 4 条" : "展开全部"}</button>` : ""}`}</div></div>`;
}

// ---------- 进度图：时间线、谁排在谁后面、卡在谁手里 ----------
let hold = null, nextHold = null, mapShut = false, mapDone = false;
const nodeItem = (t, ref) => { const slash = ref.lastIndexOf("/"); const [a, b] = slash < 0 ? [t.name, ref] : [ref.slice(0, slash), ref.slice(slash + 1)]; const tt = T(a), i = tt?.items.find(x => x.id === b); return i ? { t: tt, i } : null; };
const predsI = (t, i) => (i.after ?? []).map(r => nodeItem(t, r)).filter(Boolean);
const predsT = t => (t.after ?? []).map(T).filter(Boolean);
const topo = (list, preds) => { const out = [], left = [...list]; while (left.length) { const k = left.findIndex(x => preds(x).every(p => !left.includes(p))); out.push(...left.splice(Math.max(k, 0), 1)); } return out; };
const askOn = (t, i) => t.askLog.find(a => a.state === "open" && a.item === i.id);
function holdChips(go) {
  const st = data.stats, h = st.holds, at = go ? "data-holdgo" : "data-hold";
  const chip = (key, cls, html) => `<button class="hd ${cls}${!go && hold === key ? " on" : ""}" ${at}="${esc(key)}" title="${go ? "到进度图，只亮出这些线" : "只亮出这些线；再点一次恢复"}">${html}</button>`;
  const tail = o => (o?.v ? `<i>压着 ${o.v} 条</i>` : "");
  const list = [st.you.n ? chip("你", "w", `你<b>${st.you.n}</b>件${tail(h.you)}`) : "", ...h.others.map(o => chip(o.name, o.name === "卡住" ? "r" : "", `${esc(o.name)}<b>${o.d}</b>项${tail(o)}`)), h.idle ? chip("-", "", `没人挡也没人推<b>${h.idle}</b>条`) : ""].filter(Boolean);
  return `<div class="holds"><span>卡在谁手里</span>${list.join("") || `<span class="dim">暂无外部卡点</span>`}${go ? `<a class="lk" href="#/map" style="margin-left:auto">进度图 →</a>` : ""}</div>`;
}
function mapRows(o = {}) {
  let ts = o.only ? [T(o.only)].filter(Boolean) : data.tasks.filter(t => t.live || (t.closed && !t.daily && (mapDone || t.mine.n)));
  const rank = t => (t.closed ? 9 : BALLS.indexOf(t.ball));
  ts.sort((a, b) => rank(a) - rank(b) || (b.closedAt ?? b.updated).localeCompare(a.closedAt ?? a.updated));
  ts = topo(ts, predsT);
  const rows = [];
  for (const t of ts) {
    rows.push({ type: "t", t, key: t.name });
    let is = t.items.filter(i => o.shut || mapShut || isOpen(i)).sort((a, b) => a.segs[0][0].localeCompare(b.segs[0][0]));
    is = topo(is, i => predsI(t, i).map(p => p.i));
    for (const i of is) rows.push({ type: "i", t, i, key: `${t.name}/${i.id}` });
    for (const a of pick(t.mine.asks, t.askLog, "n").filter(a => !a.item)) rows.push({ type: "a", t, a, key: `${t.name}/#${a.n}` });
  }
  return rows;
}
const rowHeld = (r, name) => r.type === "a" ? name === "你" : r.type === "t" ? r.t.hold.includes(name) : r.i.hold.d.includes(name) || r.i.hold.v.includes(name);
const rowIdle = r => r.type === "t" ? r.t.idle : r.type === "i" && r.i.idle;
// 每行右边那句话：现在停在哪、卡在谁手里
function rowNote(r) {
  const t = r.t;
  if (r.type === "a") return [`等你拍板 · ${ago(r.a.opened)}`, "warm"];
  if (r.type === "t") {
    if (t.closed) return [`${t.status} · ${hm(t.closedAt ?? t.updated)}`, ""];
    const m = t.mine, b = t.ball;
    if (!t.items.length && !m.n) { const w = predsT(t).filter(p => !p.closed); const hs = t.hold; return w.length ? [`排在 ${w.map(p => p.name).join("、")} 之后${hs.length ? `，卡在 ${hs.join("、")}` : ""}`, ""] : t.idle ? ["没开工 · 前面没有挡着的", "hi"] : ["没开工", ""]; }
    const hs = t.hold.filter(x => x !== "你");
    return b === "you" ? [`等你 ${m.n} 件`, "warm"] : b === "them" && hs.length ? [`等 ${hs.join("、")}`, ""] : [BALL[b], ""];
  }
  const i = r.i, h = i.hold, a = askOn(t, i);
  if (!isOpen(i)) return [`${L[i.kind]} · ${hm(i.segs.at(-1)[0])}`, ""];
  if (h.d.includes("你")) return [a ? `等你拍板 #${a.n}` : "等你动手", "warm"];
  if (i.kind === "you") return ["你已答，等负责 agent 改状态", ""];
  if (i.kind === "waiting") return [`等 ${h.d.join("、")}${i.chase ? ` · ${due(i) ? "催办日已到" : `${i.chase.slice(5)} 催`}` : ""}`, due(i) ? "hi" : ""];
  if (i.kind === "blocked") return ["卡住", "red"];
  if (i.kind === "active") return ["进行中", ""];
  const ps = predsI(t, i), w = ps.filter(p => isOpen(p.i));
  if (w.length) return [`搁置 · 排在 ${w.map(p => (p.t === t ? p.i.id : `${p.t.name} ${p.i.id}`)).join("、")} 之后${h.v.length ? `，卡在 ${h.v.join("、")}` : ""}`, ""];
  return i.idle && ps.length ? ["搁置 · 前面的都完成了，可以接着做", "hi"] : ["搁置", ""];
}
function mapSvg(rows, W, taskOnly) {
  const now = +asOf(), LW = 276, GW = 40, SW = 296, GAPW = 54, DAYW = 46, TOP = 48, X0 = LW + GW;
  const dn = s => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 864e5, d0 = dn(data.today);
  const nDays = Math.min(8, Math.max(3, ...rows.filter(r => r.type === "i" && isOpen(r.i) && r.i.chase).map(r => dn(r.i.chase) - d0 + 1)));
  const fit = (s, px, fs = 12.5) => { let w = 0, k = 0; const cs = [...String(s ?? "")]; for (const ch of cs) { w += ch.charCodeAt(0) > 255 ? fs : fs * .58; if (w > px) return cs.slice(0, k).join("") + "…"; k++; } return cs.join(""); };
  const hhmm = v => new Date(v).toLocaleString("sv-SE").slice(11, 16), mdhm = v => new Date(v).toLocaleString("sv-SE").slice(5, 16);
  // 时间轴：只画有活动的时段，中间没活动的压成一条斜纹；「现在」右边按天画到最晚的催办日
  const pts = [now];
  for (const r of rows) { if (r.type === "t") pts.push(+new Date(r.t.born), +new Date(r.t.closedAt ?? r.t.born)); else if (r.type === "i") r.i.segs.forEach(s => pts.push(+new Date(s[0]))); else pts.push(+new Date(r.a.opened)); }
  const cl = [];
  for (const x of pts.filter(x => x <= now).sort((a, b) => a - b)) { const c = cl.at(-1); if (c && x - c.b <= 3 * 36e5) c.b = x; else cl.push({ a: x, b: x }); }
  cl.forEach((c, k) => { c.a -= 3 * 6e4; if (k < cl.length - 1) c.b += 3 * 6e4; });
  const PW = W - X0 - nDays * DAYW - SW - GAPW * (cl.length - 1), MINW = 96, dur = cl.reduce((s, c) => s + (c.b - c.a), 0), free = Math.max(0, PW - MINW * cl.length);
  let x = X0; for (const c of cl) { c.x = x; c.w = MINW + free * (c.b - c.a) / dur; x += c.w + GAPW; }
  const NX = x - GAPW, SX = NX + nDays * DAYW + 12;
  const X = ts => { const v = Math.min(+new Date(ts), now), c = cl.find(c => v <= c.b) ?? cl.at(-1); return v <= c.a ? c.x : c.x + (v - c.a) / (c.b - c.a) * c.w; };
  const dayX = d => NX + (Math.min(nDays - 1, Math.max(0, dn(d) - d0)) + .5) * DAYW;
  let y = TOP; for (const r of rows) { r.y = y; r.h = r.type === "t" ? 32 : 24; y += r.h; r.dim = !taskOnly && !!hold && !(hold === "-" ? rowIdle(r) : rowHeld(r, hold)); }
  const width = Math.max(W, SX + SW), H = y + 6, out = [`<defs><pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" stroke="rgba(148,178,216,.22)" stroke-width="2"/></pattern></defs>`];
  cl.forEach((c, k) => {
    const last = k === cl.length - 1;
    out.push(`<rect x="${c.x}" y="${TOP - 8}" width="${c.w}" height="${H - TOP + 8}" class="clb"/>`);
    if (!last || c.w > 200) out.push(`<text x="${c.x + 2}" y="14" class="ax">${mdhm(c.a)}${last ? " 起" : c.w > 130 ? `–${hhmm(c.b)}` : ""}</text>`);
    const hrs = (c.b - c.a) / 36e5, step = 36e5 * Math.max(1, Math.ceil(50 / (c.w / hrs)));
    for (let h = Math.ceil(c.a / step) * step; h < c.b; h += step) { const hx = X(h); if (hx - c.x < 20 || c.x + c.w - hx < 26) continue; out.push(`<line x1="${hx}" x2="${hx}" y1="${TOP - 8}" y2="${H}" class="tick"/><text x="${hx}" y="32" class="ax" text-anchor="middle">${hhmm(h)}</text>`); }
    if (!last) { const g = cl[k + 1].a - c.b; out.push(`<rect x="${c.x + c.w}" y="${TOP - 8}" width="${GAPW}" height="${H - TOP + 8}" class="gapr"/><text x="${c.x + c.w + GAPW / 2}" y="32" class="ax" text-anchor="middle">隔 ${g >= 48 * 36e5 ? `${Math.round(g / 864e5)} 天` : `${Math.round(g / 36e5)} 小时`}</text>`); }
  });
  for (let k = 0; k < nDays; k++) { const dx = NX + k * DAYW; if (k) out.push(`<line x1="${dx}" x2="${dx}" y1="${TOP - 8}" y2="${H}" class="tick"/>`); out.push(`<text x="${dx + 5}" y="14" class="ax">${k ? new Date((d0 + k) * 864e5).toISOString().slice(5, 10) : "今天"}</text>`); }
  out.push(`<line x1="${NX}" x2="${NX}" y1="20" y2="${H}" class="nowl"/><text x="${NX - 6}" y="14" class="ax hi" text-anchor="end">现在 ${hhmm(now)}</text>`);
  // 谁排在谁后面：画在名字和时间轴之间
  const at = new Map(rows.map(r => [r.key, r])), deps = [];
  for (const r of rows) {
    const ps = r.type === "i" ? predsI(r.t, r.i).map(p => [`${p.t.name}/${p.i.id}`, !isOpen(p.i)]) : r.type === "t" ? predsT(r.t).map(p => [p.name, p.closed]) : [];
    for (const [k, ok] of ps) { const f = at.get(k); if (f) deps.push({ f, r, ok, a: Math.min(f.y, r.y), b: Math.max(f.y, r.y) }); }
  }
  deps.sort((p, q) => (p.b - p.a) - (q.b - q.a));
  const lanes = [];
  for (const d of deps) { let k = lanes.findIndex(l => l.every(o => o.b < d.a || o.a > d.b)); if (k < 0) k = lanes.push([]) - 1; lanes[k].push(d); d.x = X0 - 11 - k * 8; }
  for (const r of rows) {
    const t = r.t, cy = r.y + r.h / 2, [note, ncls] = rowNote(r);
    const attr = r.type === "i" ? `data-item="${enc(t.name)}/${enc(r.i.id)}"` : `data-go="${enc(t.name)}"`;
    let s = `<g class="mrow${r.dim ? " dimrow" : ""}${r.type === "i" && sel === keyOf(t.name, r.i.id) ? " selrow" : ""}" ${attr} tabindex="0"><rect class="hit" x="0" y="${r.y}" width="${width}" height="${r.h}"/>`;
    if (r.type === "t") {
      const x1 = X(t.born), x2 = t.closed ? X(t.closedAt ?? t.updated) : NX;
      s += `<line x1="0" x2="${width}" y1="${r.y + .5}" y2="${r.y + .5}" class="msep"/><text x="8" y="${cy + 5}" class="tn">${esc(fit(labelOf(t), LW - 14, 13.5))}<title>${esc(codeOf(t) ? `${t.name} · ${t.title}` : t.name)}</title></text>`;
      s += t.items.length ? `<rect x="${x1}" y="${cy - 1.5}" width="${Math.max(3, x2 - x1)}" height="3" class="tbar"/>` : `<rect x="${x1}" y="${cy - 4}" width="${Math.max(3, x2 - x1)}" height="8" rx="2" class="tbar none"/>`;
    } else if (r.type === "i") {
      const i = r.i;
      s += `<text x="22" y="${cy + 4.5}" class="il"><tspan class="k-${i.kind}">${G[i.kind]}</tspan> ${esc(i.id)} ${esc(fit(i.title, LW - 62))}<title>${esc(i.title)}</title></text>`;
      i.segs.forEach(([ts, k], n) => { const x1 = X(ts), nx = i.segs[n + 1], x2 = nx ? X(nx[0]) : isOpen(i) ? NX : x1; s += isOpen({ kind: k }) || nx ? `<rect x="${x1}" y="${cy - 4}" width="${Math.max(nx ? 1.5 : 3, x2 - x1)}" height="8" class="k-${k}"><title>${L[k]}　${mdhm(ts)}${nx ? ` → ${mdhm(nx[0])}` : " 起"}</title></rect>` : `<text x="${x1 + 3}" y="${cy + 4.5}" class="k-${k}">${G[k]}</text>`; });
      if (isOpen(i) && i.chase) { const cx = dayX(i.chase); s += `<line x1="${NX + 2}" x2="${cx - 6}" y1="${cy}" y2="${cy}" class="chl"/><polygon points="${cx},${cy - 5.5} ${cx + 5.5},${cy} ${cx},${cy + 5.5} ${cx - 5.5},${cy}" class="chd${due(i) ? " due" : ""}"><title>催办日 ${esc(i.chase)}</title></polygon>`; }
    } else s += `<text x="22" y="${cy + 4.5}" class="il"><tspan class="k-you">${G.you}</tspan> #${r.a.n} ${esc(fit(r.a.text, LW - 62))}<title>${esc(r.a.text)}</title></text><rect x="${X(r.a.opened)}" y="${cy - 4}" width="${Math.max(3, NX - X(r.a.opened))}" height="8" class="k-you"/>`;
    out.push(`${s}<text x="${SX}" y="${cy + 4.5}" class="nt ${ncls}">${esc(fit(note, SW - 16))}<title>${esc(note)}</title></text></g>`);
  }
  for (const d of deps) {
    const fy = d.f.y + d.f.h / 2, ty = d.r.y + d.r.h / 2, c = `${d.ok ? " ok" : ""}${d.f.dim && d.r.dim ? " dimrow" : ""}`;
    out.push(`<path d="M${X0 - 3} ${fy}H${d.x}V${ty}H${X0 - 9}" class="dep${c}"/><circle cx="${X0 - 3}" cy="${fy}" r="2.2" class="deph${c}"/><polygon points="${X0 - 2},${ty} ${X0 - 9},${ty - 3.8} ${X0 - 9},${ty + 3.8}" class="deph${c}"/>`);
  }
  return `<svg width="${width}" height="${H}" viewBox="0 0 ${width} ${H}" role="group" aria-label="进度图">${out.join("")}</svg>`;
}
function mapBlock(o = {}) {
  const rows = mapRows(o);
  const opt = (k, on, label) => `<button class="chip${on ? " on" : ""}" data-mapopt="${k}">${label}</button>`, sw = (k, label) => `<span><i class="s-${k}"></i>${label}</span>`;
  const opts = o.only ? "" : `${holdChips(false)}<div class="chips" style="margin-top:10px">${opt("shut", mapShut, "画出已关的事项")}${opt("done", mapDone, "画出已交付的任务")}</div>`;
  if (!rows.length) return `${opts}<p class="quiet" style="margin-top:14px">没有没关的任务。</p>`;
  return `${opts}<div class="map">${mapSvg(rows, Math.max(940, $("#main").clientWidth - 70), o.only)}</div>
    <div class="map-hint">左右滑动查看完整时间线</div>
    <div class="mleg">${sw("you", "等你")}${sw("blocked", "卡住")}${sw("active", "进行中")}${sw("waiting", "等别人")}${sw("parked", "搁置")}${sw("shut", "已关")}<span>◇ 催办日（实心是已到）</span><span>●→ 排在它之后（虚线是前面的已经完成）</span><span>虚线框：还没开工</span><span>斜纹：中间没有活动，压缩了，不按比例</span></div>`;
}
function pageMap() {
  const st = data.stats, h = st.holds;
  const parts = [st.you.n && `<em>你 ${st.you.n} 件</em>`, ...h.others.slice(0, 3).map(o => `${esc(o.name)} ${o.d} 项`)].filter(Boolean);
  return `<div class="eye">${esc(data.today)} · 进度图 · 数据截至 ${hm(data.generated)}</div><div class="phead"><div><h1>${parts.length ? `卡在谁手里：${parts.join("，")}` : "现在没有卡在谁手里的事"}</h1><p class="lede">每条事项经过谁、等了多久、排在谁后面，都在一条线上。点一条线可以打开事项详情。</p></div></div>
    ${mapBlock()}`;
}

// ---------- 交付 ----------
function pageDone() {
  const all = closedAll();
  const done = all.filter(t => endKind(t) === "done");
  const other = all.filter(t => endKind(t) !== "done");
  const miss = done.filter(t => t.lacksOutput);
  const td = todayDelivered();
  const list = shelf === "miss" ? miss : shelf === "today" ? td : shelf === "done" ? done : shelf === "other" ? other : all;
  const total = all.length;
  const groups = new Map();
  for (const t of list) { const d = day(t.closedAt ?? t.updated); (groups.get(d) ?? groups.set(d, []).get(d)).push(t); }
  const chip = (k, label, num) => `<button class="chip${shelf === k ? " on" : ""}" data-filter="${k}">${label}<small>${num}</small></button>`;
  return `<div class="eye">${esc(data.today)} · 交付与关闭</div><div class="phead"><div><h1>已关闭 ${total} 个任务${td.length ? `，今天交付 ${td.length} 个` : ""}</h1><p class="lede">全部关闭都保留并标清状态：只有明确“完成”的 ${done.length} 个计入交付；取消、不归我们和仅关闭共 ${other.length} 个，不算交付。</p></div></div>
    <div class="chips">${chip("all", "全部关闭", total)}${chip("done", "已完成 · 交付", done.length)}${chip("today", "今天交付", td.length)}${chip("miss", "缺正式产出", miss.length)}${chip("other", "其他关闭", other.length)}</div>
    ${[...groups].map(([d, l]) => `<section class="band"><div class="gut"><b class="mono" style="font-size:13px;letter-spacing:0">${d.slice(5)}</b><span class="n">${l.length}<span class="u">个</span></span><small>关闭于 ${d}</small></div><div>${l.map(shipRow).join("")}</div></section>`).join("") || `<p class="quiet" style="margin-top:20px">${shelf === "today" ? "今天还没有任务记完成交付。" : shelf === "miss" ? "没有缺正式产出的已完成任务。" : shelf === "done" ? "还没有已完成的交付。" : shelf === "other" ? "没有取消、不归我们或仅关闭的任务。" : "还没有已关闭的任务。"}</p>`}`;
}

// ---------- 任务页 ----------
function gate(t) {
  const { asks, items, outputs } = t.gate;
  const c = (ok, yes, no) => `<span class="gi ${ok ? "ok" : "no"}">${ok ? g("done", "满足") : `<i class="g" title="还差">○</i>`}${ok ? yes : no}</span>`;
  return `<div class="gatebar"><span class="gl">完成条件</span>
    ${c(!asks.length, "提问已关", `${asks.length} 个提问未关`)}
    ${c(!items.length, "事项已关", `${items.length} 个事项未关`)}
    ${c(outputs, `正式产出 ${outputs} 份`, "缺正式产出")}</div>`;
}

const askLine = (a, t) => `<div data-scroll-ask="${a.n}" class="ask${a.state === "open" ? " open" : ""}"><b>${esc(a.text)}</b><span class="m">#${a.n}${a.item ? ` · ${esc(a.item)}` : ""} · ${a.state === "open" ? ago(a.opened) : hm(a.closed)}</span>${a.outcome ? `<div class="a">→ ${esc(a.outcome)}</div>` : ""}${a.state === "open" ? copyBtn(a, t) : ""}</div>`;

function pageTask(name, tab) {
  const t = T(name);
  if (!t) return `<h1>没有这个任务</h1><p class="lede"><a class="lk" href="#/">回到总览</a></p>`;
  const m = mineOf(t), b = t.ball;
  const irow = i => {
    const ic = itemCostOf(t.name, i.id);
    const icStr = ic?.calls ? `${ic.topModel ? `${esc(shortModel(ic.topModel))} ` : ""}${fmtUsd(ic.usd)}` : "";
    return `<div class="irow${isOpen(i) ? "" : " shut"}${sel === keyOf(t.name, i.id) ? " sel" : ""}" data-item="${enc(t.name)}/${enc(i.id)}" tabindex="0">${g(i.kind)}<span class="id">${esc(i.id)}</span><span class="it">${esc(i.title)}${i.next && isOpen(i) ? `<span class="nx">${esc(i.next)}</span>` : ""}</span>
    <span class="s">${statusTag(i)}${i.chase && isOpen(i) ? `<span class="tag ${due(i) ? "k-you" : "k-waiting"}">${due(i) ? "催办已到" : i.chase.slice(5) + " 催"}</span>` : ""}${i.pr ? `<span class="tag plain">PR</span>` : ""}${icStr ? `<span class="dim">${icStr}</span>` : ""}</span></div>`;
  };
  const tabs = [["items", "事项", t.items.length], ["map", "进度图", ""], ["asks", "提问", t.askLog.length], ["proc", "过程产物", t.proc.length], ["watch", "外部输入", t.watch.length], ["cost", "开销", ""], ["info", "背景与审查", ""], ["log", "时间线", t.timeline.length]];
  let body;
  if (tab === "items") {
    const openI = SEG.flatMap(k => t.items.filter(i => i.kind === k));
    const shutI = t.items.filter(i => !isOpen(i)).sort((a, c) => c.updated.localeCompare(a.updated));
    const so = folds.get("shutI") ?? t.closed;
    body = (openI.length ? openI.map(irow).join("") : `<p class="quiet" style="margin-top:12px">${t.items.length ? "没有未关闭的事项。" : "这个任务还没有事项。"}</p>`)
      + (shutI.length ? `<button class="foldb" data-fold="shutI" aria-expanded="${so}">${so ? "▾" : "▸"} 已关闭 ${shutI.length} 项</button>${so ? shutI.map(irow).join("") : ""}` : "");
  } else if (tab === "asks") {
    const grp = (title, l, f) => (l.length ? `<h2>${title}<small>${l.length}</small></h2>${l.map(f).join("")}` : "");
    const ask = a => askLine(a, t);
    body = grp("等你定", t.askLog.filter(a => a.state === "open"), ask) + grp("你答的", t.askLog.filter(a => a.state !== "open" && a.by === "operator"), ask) + grp("主会话关的（撤回，或代你记下答复）", t.askLog.filter(a => a.state !== "open" && a.by !== "operator"), ask)
      || `<p class="quiet" style="margin-top:12px">这个任务没有提过问题。</p>`;
  } else if (tab === "proc") {
    const by = new Map();
    for (const f of t.proc) (by.get(f.kind) ?? by.set(f.kind, []).get(f.kind)).push(f);
    const order = ["文档与其他", "草稿", "冷读答卷", "图", "备份与补丁"].filter(k => by.has(k));
    body = t.proc.length ? order.map(k => {
      const l = by.get(k), o = folds.get(`p:${k}`) ?? (k === "文档与其他" || k === "草稿" || l.length <= 6);
      return `<div class="pg"><h4><button data-fold="p:${k}" aria-expanded="${o}">${o ? "▾" : "▸"} ${k} · ${l.length}</button></h4>${o ? l.map(f => `<div class="prow"><span>${fileLink(f)}</span><span class="on">${f.items.length ? `挂在 ${f.items.join("、")}` : "没挂事项"}</span></div>`).join("") : ""}</div>`;
    }).join("") : `<p class="quiet" style="margin-top:12px">没有过程产物。</p>`;
  } else if (tab === "watch") {
    body = watchTab(t);
  } else if (tab === "cost") {
    body = taskCostTab(t);
  } else if (tab === "info") {
    body = `<div class="box"><h3>目标</h3><div>${esc(t.goal || "（无）")}</div><h3 style="margin-top:10px">完成判据</h3><div>${esc(t.doneWhen || "（无）")}</div></div>
      <div class="box"><h3>已定<small>${t.decisions.length}</small></h3><ul class="tl" style="margin:0">${t.decisions.map(d => `<li><span class="w">${esc(d.date)}</span><span>${esc(d.text)}</span></li>`).join("") || "<li><span></span><span class='dim'>（无）</span></li>"}</ul></div>`;
  } else if (tab === "log") body = `<ul class="tl">${t.timeline.map(e => `<li><span class="w">${hm(e.ts)}</span><span>${esc(evText(e))}</span></li>`).join("") || "<li><span></span><span class='dim'>（无）</span></li>"}</ul>`;
  else body = mapBlock({ only: t.name, shut: true });
  const tc = taskCostOf(t.name);
  const costRow = tc?.total.calls ? `<div class="task-cost-line">${costChip({ model: tc.byModel?.[0]?.model, tokens: tc.total.tokens, usd: tc.total.usd, genSec: tc.total.genSec, href: taskHref(t.name, "cost") })}</div>` : "";
  const owner = { you: `你${m.n ? `（${m.n} 件）` : ""}`, us: "我们", them: "别人", none: "没人" }[b] ?? "没人";
  const statusLine = t.closed
    ? `<span class="status-pill">${g("done")} ${esc(t.status)}于 ${hm(t.closedAt ?? t.updated)}</span>${t.reopens ? `<span>重开过 ${t.reopens} 次</span>` : ""}`
    : `<span class="status-pill ${b}">${b === "you" ? ic("clock", 13) : g(b === "us" ? "active" : b === "them" ? "waiting" : "parked")} 现在轮到：${owner}</span><span>负责 <span class="mono">${esc(t.agent || "—")}</span></span><span>最后更新 ${ago(t.updated)}</span>`;
  const step = !t.closed && b !== "you" ? stepOf(t, b) : "";
  const pendingCount = m.n;
  return `<div class="eye"><a href="#/${t.closed ? "done" : ""}">${t.closed ? "交付" : "总览"}</a> / ${esc(t.name)}</div>
    <div class="phead"><div><h1>${esc(t.title || t.name)}</h1><div class="task-status-line">${statusLine}</div>${costRow}</div><div class="r"><a class="btn" href="#/s/${enc(t.name)}">一屏摘要</a><button class="btn" data-share="${esc(t.name)}">${ic("copy", 13)} 复制给同事</button></div></div>
    ${tstat(t)}
    ${step ? `<div class="task-current"><span class="tc-label">当前焦点</span>${step}</div>` : ""}
    ${t.daily ? ""
      : `${t.outputs.length || t.closed ? `<div class="box task-outputs"><h3>正式产出<small>${t.outputs.length || ""}</small></h3>${t.outputs.length ? t.outputs.map(o => `<div class="big"><span class="k">${esc(o.kind)}</span>${outLink(o)}</div>`).join("") : `<div class="miss">${noOutput(t, true)}。</div>`}</div>` : ""}${t.closed ? "" : gate(t)}`}
    ${pendingCount ? `<section class="task-needs"><div class="gh"><h2>需要你处理</h2><span class="ct">${pendingCount}</span></div>${m.asks.map(a => askTicket(t, a)).join("")}${m.items.map(i => itemTicket(t, i)).join("")}</section>` : ""}
    <div class="tabs">${tabs.map(([k, n, c]) => `<a href="${taskHref(t.name, k)}" class="${tab === k ? "cur" : ""}"${tab === k ? ' aria-current="page"' : ""}>${n}<small>${c}</small></a>`).join("")}</div>${body}`;
}

// ---------- 搜索 ----------
function pageSearch() {
  const s = q.toLowerCase(), hit = x => String(x ?? "").toLowerCase().includes(s);
  const R = { 任务: [], 正式产出: [], 事项: [], 提问: [], 过程产物: [] };
  for (const t of data.tasks) {
    if (hit(t.name) || hit(t.title)) R.任务.push(`<div class="rr" data-go="${enc(t.name)}" tabindex="0"><span><b>${esc(t.name)}</b>　${esc(t.title)}</span><small>${t.closed ? esc(t.status) : BALL[t.ball]}</small></div>`);
    for (const o of t.outputs) if (hit(o.title)) R.正式产出.push(`<div class="rr"><span>${esc(o.kind)}　${outLink(o)}</span><small>${esc(t.name)}</small></div>`);
    for (const i of t.items) if (hit(i.id) || hit(i.title) || hit(i.next)) R.事项.push(`<div class="rr" data-item="${enc(t.name)}/${enc(i.id)}" tabindex="0"><span>${g(i.kind)} ${esc(i.id)} ${esc(i.title)}</span><small>${esc(t.name)}</small></div>`);
    for (const a of t.askLog) if (hit(a.text) || hit(a.outcome)) R.提问.push(`<div class="rr" data-go="${enc(t.name)}" data-totab="asks" tabindex="0"><span>#${a.n} ${esc(a.text)}</span><small>${a.state === "open" ? "等你定" : a.by === "operator" ? "你答的" : "主会话关的"} · ${esc(t.name)}</small></div>`);
    for (const f of t.proc) if (hit(f.name)) R.过程产物.push(`<div class="rr"><span>${fileLink(f)}</span><small>${esc(t.name)}</small></div>`);
  }
  const total = Object.values(R).reduce((n, l) => n + l.length, 0);
  return `<div class="eye">搜索</div><h1>「${esc(q)}」${total} 条</h1><p class="lede">任务在最前，然后是正式产出、事项、提问、过程产物；已完成的也搜。<kbd>Esc</kbd> 清空。</p>
    <div class="res">${Object.entries(R).filter(([, l]) => l.length).map(([k, l]) => { const o = folds.get(`s:${k}`); return `<h2>${k}<small>${l.length}</small></h2>${(o ? l : l.slice(0, 6)).join("")}${l.length > 6 ? `<button class="foldb" data-fold="s:${k}" aria-expanded="${!!o}">${o ? "只看前 6 条" : `展开其余 ${l.length - 6} 条`}</button>` : ""}`; }).join("") || `<p class="quiet" style="margin-top:16px">没有匹配。</p>`}</div>`;
}

// ---------- 抽屉、浮层 ----------
const sameFile = (a, b) => (a.path && a.path === b.path) || (a.url && a.url === b.url);
function focusEl(el) { if (el && el.focus) el.focus({ preventScroll: true }); }
function setBackgroundInert(on) {
  for (const s of ["#sidebar", ".workspace", "#mobile-nav", "#tray", "#tray-panel", "#side-backdrop"]) { const el = $(s); if (el) el.inert = !!on; }
}
function trapTab(e, root) {
  const items = $$("button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])", root).filter(el => el.getClientRects && el.getClientRects().length > 0);
  if (!items.length) { e.preventDefault(); return; }
  const first = items[0], last = items[items.length - 1], active = document.activeElement;
  if (e.shiftKey) { if (active === first || !root.contains(active)) { e.preventDefault(); focusEl(last); } }
  else if (active === last || !root.contains(active)) { e.preventDefault(); focusEl(first); }
}
function drawer() {
  const el = $("#drawer");
  const y = sel === drawerSelection ? el.scrollTop : 0;
  drawerSelection = sel;
  const [tn, id] = (sel ?? "").split("/").map(dec);
  const t = sel ? T(tn) : undefined, i = t?.items.find(x => x.id === id);
  const wasOpen = !el.hidden;
  el.hidden = !i;
  const bd = $("#drawer-backdrop");
  if (bd) bd.hidden = !i;
  if (document.body) document.body.classList.toggle("drawer-open", !!i);
  setBackgroundInert(!!i);
  if (!i) {
    setMarkup(el, "");
    if (wasOpen) {
      const active = typeof document.activeElement !== "undefined" ? document.activeElement : null;
      if (!active || active === document.body || el.contains?.(active)) focusEl($("#main"));
    }
    return;
  }
  const asks = t.askLog.filter(a => a.item === i.id);
  const hist = t.history[i.id] ?? [];
  const kv = [["任务", `<a class="lk" href="#/t/${enc(t.name)}">${esc(labelOf(t))}</a>${t.closed ? " · 已完成" : ""}`], i.waitingOn && ["等谁", esc(i.waitingOn)], i.chase && ["催办", `${esc(i.chase)}${due(i) ? " · 已到" : ""}`], i.pr && ["PR", link(i.pr)], ["更新", `${hm(i.updated)}${i.by ? ` · ${esc(i.by)}` : ""}`]].filter(Boolean);
  const ic = itemCostOf(t.name, i.id);
  if (ic?.calls) {
    kv.push(["开销", `${costChip({ model: ic.topModel, tokens: ic.tokens, usd: ic.usd, genSec: ic.genSec, href: taskHref(t.name, "cost") })}`]);
  }
  if (i.source) kv.splice(-1, 0, ["来源", pathLinks(i.source)]);
  const tidy = t.tidy.find(x => x.id === i.id);
  if (tidy) kv.push(["需要整理", `${esc(tidy.tidyLabel)}：${esc(tidy.reasons.join("；"))}<br>${esc(tidy.fix)}`]);
  const pre = predsI(t, i), hh = i.hold;
  if (pre.length) kv.splice(1, 0, ["排在", `${pre.map(p => `${esc(p.t === t ? p.i.id : `${p.t.name} ${p.i.id}`)}（${L[p.i.kind]}）`).join("、")} 之后`]);
  if (hh.d.length || hh.v.length) kv.splice(1, 0, ["卡在", `${esc([...hh.d, ...hh.v].join("、"))}${hh.v.length ? " 手里（间接：前面的事项在等）" : " 手里"}`]);
  const html = `<div class="dh"><span>${esc(t.name)} / ${esc(i.id)} · ${g(i.kind)} ${esc(i.status)}</span><button class="ghost" data-act="close" title="关闭 (Esc)" aria-label="关闭事项详情">×</button></div><div class="db"><h3 id="drawer-title">${esc(i.title)}</h3>
    <dl class="kv">${kv.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>
    ${i.next ? `<h4>下一步 / 现状</h4><div>${pathLinks(i.next)}</div>` : ""}
    <h4>挂在这个事项上的文件 · ${i.artifacts.length}</h4>${i.artifacts.map(a => { const f = t.proc.find(p => sameFile(a, p)); const also = (a.output ? t.items.filter(other => other.artifacts.some(x => sameFile(a, x))).map(x => x.id) : f?.items ?? []).filter(x => x !== i.id); return `<div class="prow"><span>${fileLink(a)}</span><span class="on">${[a.output && "正式产出", also.length && `也挂在 ${esc(also.join("、"))}`].filter(Boolean).join(" · ")}</span></div>`; }).join("") || `<div class="dim">（无）</div>`}
    ${asks.length ? `<h4>关于这个事项的提问 · ${asks.length}</h4>${asks.map(a => askLine(a, t)).join("")}` : ""}
    <h4>修改历史 · ${hist.length}</h4><ul class="tl" style="margin:0">${hist.map(h => `<li><span class="w">${hm(h.ts)}</span><span>${esc(evText(h))}</span></li>`).join("")}</ul></div>`;
  if (setMarkup(el, html)) el.scrollTop = y;
}

// ---------- 接收与分拣 ----------
// 接收程序的健康：state 由服务端按 health.ts 判（late = 超过 2.5 倍间隔，down = 输入框上方也会报的故障）
const HSTATE = { ok: ["正常", "done"], partial: ["有报错", "chase"], late: ["迟了", "you"], down: ["故障", "blocked"] };
const every = s => (s < 120 ? `${s} 秒` : s < 7200 ? `${Math.round(s / 60)} 分钟` : `${Math.round(s / 3600)} 小时`);
const sick = d => d.monitors.health.filter(h => h.state === "late" || h.state === "down");
const ext = (href, text) => (href ? `<a class="u" href="${esc(href)}" target="_blank" rel="noreferrer">${esc(text)}</a>` : esc(text));

function healthRow(h, late) {
  const [label, k] = HSTATE[h.state];
  const gone = h.ok_at ? (Date.now() - new Date(h.ok_at)) / 1000 : Infinity;
  const pct = Math.min(100, (gone / (h.every_s * late)) * 100);
  return `<div class="hrow k-${k} s-${h.state}">
    <span class="hl"><i class="dot"></i><b>${esc(h.label)}</b></span>
    <span class="fuse" title="距上次成功 / ${late} 倍预期间隔；刻度是 1 倍"><i style="width:${pct}%"></i><em style="left:${100 / late}%"></em></span>
    <span class="ha mono" title="${esc(h.ok_at ?? "")}">${h.ok_at ? ago(h.ok_at) : "从没有"}</span>
    <span class="he mono">每 ${every(h.every_s)}</span>
    <span class="hs">${h.state === "ok" ? `<span class="muted">${label}</span>` : tag(`k-${k}`, label)}</span>
    ${h.error ? `<div class="herr">最近的错${h.error_since ? `（从 ${when(h.error_since)} 起）` : ""}：${esc(h.error)}</div>` : ""}</div>`;
}

// 分拣类别：拦下的只记在分拣记录里；其余三类照样送达，理由作为 note 带进主会话
const TCAT = [["drop", "丢掉", "parked"], ["task", "记进任务 · 没叫醒", "active"], ["wake", "叫醒主会话", "you"], ["irrelevant", "拦下", "parked"], ["unsure", "存疑 · 已送", "you"], ["relevant", "相关 · 已送", "waiting"], ["unsorted", "未分拣 · 已送", "blocked"]];
const TCAT_OF = Object.fromEntries(TCAT.map(([c, n, k]) => [c, { n, k }]));
let tcat = "all";
let triageMore = { rows: [], more: true, loading: false, head: "" };
let triageReset = false; // 首屏有了新记录：翻过的旧页已作废（偏移变了会漏行），提示重新往前翻
const triageKey = r => `${r.at}|${r.who}|${r.href ?? r.summary}`;
const triageHay = r => `${r.who} ${r.where} ${r.summary} ${r.reason} ${r.task ?? ""} ${r.link ?? ""}`.toLowerCase();

function triageRow(r) {
  const c = TCAT_OF[r.category];
  const known = r.task && T(r.task);
  const task = r.task ? (known ? `<a class="task-ref mono" href="#/t/${enc(r.task)}">→ ${esc(r.task)}</a>` : `<span class="task-ref mono">→ ${esc(r.task)}</span>`) : "";
  return `<div class="trg k-${c.k} c-${r.category}" data-scroll-triage="${esc(triageKey(r))}">
    <span class="when mono">${when(r.at)}</span>
    <span class="tc">${tag(`k-${c.k}`, c.n)}${task}</span>
    <div class="tb"><div class="t1"><b>${esc(r.who)}</b><span class="muted">${esc(r.where)}</span>${r.href ? ext(r.href, "原消息 ↗") : ""}</div>
    <div class="ts">${esc(r.summary)}</div><div class="tr">${esc(r.reason)}</div></div></div>`;
}

function gapsBlock(d) {
  const live = d.tasks.filter(t => t.live);
  const list = live.flatMap(t => (d.monitors.tasks[t.name]?.watch ?? []).filter(w => w.why).map(w => ({ ...w, task: t.name })));
  const all = live.reduce((n, t) => n + (d.monitors.tasks[t.name]?.watch.length ?? 0), 0);
  const pend = list.filter(w => w.observed).length;
  const open = folds.has("gaps") ? folds.get("gaps") : pend > 0;
  const hint = `${live.length} 个任务登记了 ${all} 项，${all - list.length} 项有程序在盯${pend ? `，<b class="due">${pend} 项还没下发给接收程序</b>` : ""}`;
  if (!list.length) return `<section class="grp sec"><div class="gh"><h2>没人盯的外部输入</h2><span class="ct">0</span><span class="hn">${hint}</span></div></section>`;
  return `<details class="grp sec" data-g="gaps"${open ? " open" : ""}><summary><div class="gh"><h2>没人盯的外部输入</h2><span class="ct">${list.length}</span><span class="hn">${hint}</span></div></summary>
    <div class="panel" style="padding:4px 8px"><table class="t"><tr><th>任务</th><th>类型</th><th>登记的</th><th>为什么没程序盯</th></tr>${list.map(w => `<tr><td class="mono"><a href="${taskHref(w.task, "watch")}">${esc(w.task)}</a></td><td class="mono muted">${esc(w.kind)}</td><td>${ext(w.href, w.text)}</td><td class="${w.observed ? "due" : "muted"}">${esc(w.why)}</td></tr>`).join("")}</table></div></details>`;
}

function homeFeeds(d) {
  const m = d.monitors, src = m.sources;
  const has = (on, name, off = "未配置") => `<span class="${on ? "" : "muted"}">${name} ${on ? "✓" : off}</span>`;
  const health = m.health.length ? m.health.map(h => healthRow(h, m.late)).join("") : `<p class="empty">state/health/ 下还没有任何接收程序报到。常驻服务没起，或者还没装。</p>`;
  const rows = [...m.triage.rows, ...triageMore.rows];
  const seen = new Set(), uniq = rows.filter(r => { const k = triageKey(r); return !seen.has(k) && seen.add(k); });
  const hitQ = uniq.filter(r => !q || triageHay(r).includes(q.toLowerCase()));
  const shown = hitQ.filter(r => tcat === "all" || r.category === tcat);
  const chips = `<div class="feed-bar">${[["all", "全部", hitQ.length], ...TCAT.map(([c, n]) => [c, n, hitQ.filter(r => r.category === c).length])].map(([c, n, k]) => `<button class="f${tcat === c ? " on" : ""}" data-tcat="${c}">${n}<small>${k}</small></button>`).join("")}${q ? `<button class="f clear" data-act="clearq">搜索「${esc(q)}」× </button>` : ""}<span class="muted" style="margin-left:auto;font-size:12px">按 <kbd>/</kbd> 搜人名、频道、摘要</span></div>`;
  const more = triageMore.more && (m.triage.more || triageMore.rows.length) ? `<button class="btn toggle" data-act="tmore"${triageMore.loading ? " disabled" : ""}>${triageMore.loading ? "载入中…" : `再往前看 100 条（已看 ${uniq.length} 条）`}</button>` : `<p class="muted" style="font-size:12px">到头了：更早的记录已轮转出 state/triage.jsonl</p>`;
  return `<section class="grp"><div class="gh"><h2>接收程序</h2><span class="ct">${m.health.length}</span><span class="hn">本机接收：${has(src.slack, "Slack")} · ${has(src.feishu, "飞书")} · ${has(!!src.ado, src.ado ? `ADO ${esc(src.ado)}` : "ADO")} · GitHub PR 轮询 · 超过 ${m.late} 倍间隔没成功算迟了</span></div>
    <div class="panel hpanel">${health}</div></section>
    ${gapsBlock(d)}
    <section class="grp"><div class="gh"><h2>分拣记录</h2><span class="ct">${uniq.length}</span><span class="hn">拦下的只记在这里，不进收件箱；其余照样送达，理由作为 note 带给主会话</span></div>
    ${triageReset ? `<p class="muted" style="margin:0 0 8px">有新的分拣记录，已回到最新；需要旧的请再往前看。</p>` : ""}${chips}<div class="trgs">${shown.map(triageRow).join("") || `<p class="empty">${q ? `最近 ${uniq.length} 条里没有匹配「${esc(q)}」的，可以再往前看` : "这一类没有记录"}</p>`}</div>${more}</section>`;
}

async function loadMoreTriage() {
  triageMore.loading = true;
  paint(true);
  try {
    const res = await fetch(`triage.json?skip=${data.monitors.triage.rows.length + triageMore.rows.length}`, { cache: "no-store" });
    const page = await res.json();
    triageMore = { rows: [...triageMore.rows, ...page.rows], more: page.more, loading: false, head: triageMore.head };
    triageReset = false;
  } catch { triageMore.loading = false; }
  paint(true);
}

// 任务页「外部输入」：登记的每一项、有没有程序盯、最近一条消息；下面是送到这个任务的消息和分拣器认为可能归它的
const receivedLi = r => `<li><span class="when">${when(r.at)}</span><span><b>${esc(r.who)}</b> <span class="muted">${esc(r.where)}</span>${r.href ? ` ${ext(r.href, "↗")}` : ""}${r.text ? `<span class="rx">${esc(r.text)}</span>` : ""}</span></li>`;
function watchTab(t) {
  const m = data.monitors.tasks[t.name];
  if (!m) return t.watch.length ? `<div class="panel"><p class="muted">任务已关闭，接收程序不再盯这些：</p><ul>${t.watch.map(w => `<li>${link(w)}</li>`).join("")}</ul></div>` : `<p class="empty">这个任务没有登记外部输入</p>`;
  const on = m.watch.filter(w => w.observed && !w.why).length;
  const rows = m.watch.map(w => {
    const st = !w.observed ? ["off", "靠负责 agent", "plain"] : w.why ? ["pend", "还没下发", "k-you"] : ["on", "程序在盯", "k-done"];
    const last = w.last ? `<span class="mono muted">${ago(w.last.at)}</span> <b>${esc(w.last.who)}</b>${w.last.text ? `：${esc(w.last.text)}` : ""}` : `<span class="muted">${w.observed ? "最近没收到过" : "—"}</span>`;
    return `<div class="wrow w-${st[0]}"><span class="wk mono">${esc(w.kind)}</span>
      <div class="wm">${ext(w.href, w.text)}${w.thread ? `<div class="why mono">thread 始于 ${when(new Date(Number(w.thread) * 1000).toISOString())}</div>` : ""}${w.why ? `<div class="why">${esc(w.why)}</div>` : ""}</div>
      <div class="wl">${last}</div><span class="ws">${st[0] === "on" ? `<span class="ok-dot">${st[1]}</span>` : tag(st[2], st[1])}</span></div>`;
  }).join("");
  return `<p class="sub" style="margin:0 0 12px">登记 <b>${m.watch.length}</b> 项 · 程序在盯 <b>${on}</b> 项${m.watch.length - on ? ` · 其余 <b>${m.watch.length - on}</b> 项要负责 agent 自己去看，或等清单下发` : ""}</p>
    ${rows ? `<div class="panel wpanel">${rows}</div>` : `<p class="empty">这个任务没有登记外部输入。主会话用 tasktable_task 的 watch_add 登记链接，接收程序就会去读。</p>`}
    <div class="two"><div class="panel"><h3>最近送到这个任务的消息 <small class="muted mono">${m.inbox.length}</small></h3><ul class="tl">${m.inbox.map(receivedLi).join("") || "<li>（无）</li>"}</ul></div>
    <div class="panel"><h3>分拣器认为可能归它的 <small class="muted mono">${m.triage.length}</small></h3><div class="trgs">${m.triage.map(triageRow).join("") || '<p class="muted">（最近 600 条分拣记录里没有）</p>'}</div></div></div>`;
}

const tag = (cls, text, extra = "") => `<span class="tag ${cls}" ${extra}>${esc(text)}</span>`;
const statusTag = i => tag(`k-${i.kind}`, i.waitingOn && i.kind === "waiting" ? `等 ${i.waitingOn}` : L[i.kind], `title="${esc(i.status)}"`);
const fileUrl = (p, dl) => DispatchPreview.file(p, dl ? "download" : "");
// 事项文字里的数据目录路径变成链接（服务端已认出的才变）
function pathLinks(s) {
  const known = new Map();
  for (const t of data.tasks) for (const f of t.files) known.set(f.path, f);
  return esc(s).replace(/(?:~\/|\/|(?<![\w./-])lines\/)[^\s"'`，,；;。、）)」<>|&]+/g, m => {
    const ref = m.replace(/[.:]+$/, "");
    const hit = [...known.keys()].find(p => ref === p || ref.endsWith(`/${p}`));
    return hit ? `<a class="lk" href="#/f/${enc(hit)}">${ref}</a>${m.slice(ref.length)}` : m;
  }).replace(/https?:\/\/[^\s<]+/g, u => `<a class="u" href="${u}" target="_blank" rel="noreferrer">${u}</a>`);
}
function fileHeader(p) {
  const owner = data.tasks.find(t => t.files.some(f => f.path === p));
  const from = owner ? owner.items.filter(i => i.artifacts.some(a => a.path === p)) : [];
  return `<div class="file-top"><div class="eyebrow"><a href="#/">总览</a>${owner ? ` / <a href="#/t/${enc(owner.name)}/proc">${esc(owner.name)} · 过程产物</a>` : ""}${from.map(i => ` / <button class="lk" data-item="${keyOf(owner.name, i.id)}">${esc(i.id)} ${esc(cut(i.title, 24))}</button>`).join("")}</div>
    <div class="phead"><div><h1 class="mono" style="font-size:20px">${esc(p.split("/").pop())}</h1><p class="sub mono">${esc(p)}</p></div>
    <div class="pact"><a class="btn" href="${DispatchPreview.page(p)}" target="_blank" rel="noopener">新标签打开</a><a class="btn" href="${fileUrl(p, true)}">下载</a></div></div></div>`;
}

function evText(e) {
  switch (e.kind) {
    case "item": return `事项 ${e.id}${e.title ? ` ${e.title}` : ""}${e.state || e.status ? ` → ${e.status || e.state}` : ""}${e.waiting_on ? `（等 ${e.waiting_on}）` : ""}${e.next ? `；下一步：${e.next}` : ""}${e.by ? ` · ${e.by}` : ""}`;
    case "inbox": return `外部消息：${e.who ?? ""} @ ${e.where ?? ""}`;
    case "unrecorded": return `⚠ ${e.agent ?? ""} 交回「${e.handback ?? ""}」时没更新任务表`;
    case "task": return `任务${e.status ? ` → ${e.status}` : " 登记/更新"}${e.agent ? `（负责 ${e.agent}）` : ""}`;
    case "decision": return `决定：${e.text}`;
    case "ask": return `提问 #${e.n}：${e.text}`;
    case "ask_move": return `提问 #${e.n} 改挂${e.item ? `到事项 ${e.item}` : ""}`;
    case "ask_close": return `提问 #${e.n} 关闭${e.outcome ? `：${e.outcome}` : ""}`;
    case "action": return `远端写入：${e.type ? `${e.type} ${e.target ?? ""}` : e.summary}`;
    case "correction": return `纠正 #${e.n}：${e.text}`;
    default: return e.kind;
  }
}

// ---------- 一屏摘要（截图用） ----------
function shareText(t, today) {
  const open = t.items.filter(isOpen);
  const n = kn.bind(null, t);
  const lines = [`*${t.title || t.name}*（${t.name}）`, `进度：事项 ${t.progress.closed}/${t.items.length} 已关闭；进行中 ${n("active")}，等别人 ${n("waiting")}，卡住 ${n("blocked")}`];
  const waits = open.filter(i => i.kind === "waiting");
  if (waits.length) lines.push("在等：", ...waits.map(i => `• ${i.title}：等 ${i.waitingOn || "（未写）"}${i.chase ? `，${i.chase} 再跟进` : ""}`));
  const doing = open.filter(i => i.kind === "active" || i.kind === "blocked" || i.kind === "you");
  if (doing.length) lines.push("下一步：", ...doing.map(i => `• ${i.title}${i.kind === "blocked" ? "（卡住）" : ""}${i.next ? `：${i.next}` : ""}`));
  const prs = [...new Set(t.items.map(i => i.pr).filter(Boolean))];
  if (prs.length) lines.push(`PR：${prs.join(" ")}`);
  lines.push(`（${today} 任务表）`);
  return lines.join("\n");
}
function summary(d) {
  const t = T(rt.task);
  if (!t) return `<div class="shotpage"><p class="err">没有这个任务「${esc(rt.task)}」。</p><p><a href="#/">回总览</a></p></div>`;
  const open = t.items.filter(isOpen);
  return `<div class="shotpage"><div class="shot">
    <div class="eyebrow">${esc(t.name)} · 任务摘要</div><h1>${esc(t.title || t.name)}</h1>
    <div class="prog">${bar(t)}<b>${t.progress.closed}/${t.items.length}</b><span class="muted">已关闭 · 未关闭 ${t.progress.total - t.progress.closed}</span></div>
    <div style="margin-top:8px">${legend(t)}</div>
    <table class="t">${open.map(i => `<tr><td>${esc(i.title)}</td><td>${statusTag(i)}</td><td>${esc(i.next)}</td><td class="mono">${i.chase ? (due(i) ? `<span class="due">${esc(i.chase)}</span>` : esc(i.chase)) : ""}</td></tr>`).join("")}</table>
    ${t.decisions.length ? `<h3>最近定下的</h3><ul class="tl">${t.decisions.slice(-3).reverse().map(x => `<li><span class="when">${esc(x.date)}</span><span>${esc(x.text)}</span></li>`).join("")}</ul>` : ""}
    <p class="muted mono" style="text-align:right;margin:12px 0 0">数据 ${esc(d.today)} · 生成 ${when(d.generated)}</p></div>
    <p><button class="btn" data-share="${esc(t.name)}">复制给同事</button> <a class="btn" href="#/t/${enc(t.name)}">详情 →</a></p>
    <pre id="share">${esc(shareText(t, d.today))}</pre></div>`;
}
const legend = t => `<div class="legend">${ORDER.filter(k => kn(t, k) || k === "done").map(k => `<span>${g(k)}${L[k]} <small>${kn(t, k)}</small></span>`).join("")}</div>`;

// ---------- 开销 ----------
const fmtUsd = n => `$${(n ?? 0).toFixed(n >= 100 ? 1 : 2)}`;
const fmtTok = n => !n ? "0" : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : fmtCalls(n);
const fmtDur = s => !s ? "0s" : s < 60 ? `${Math.round(s)}s` : s < 3600 ? `${Math.round(s / 60)}m` : `${(s / 3600).toFixed(1)}h`;
const fmtPct = (part, total) => (total > 0 ? `${Math.round((part / total) * 100)}%` : "0%");

async function loadCost(force = false) {
  if (costLoading || (costData && !force)) return;
  costLoading = true;
  if (force) costError = "";
  try {
    const res = await fetch("cost.json", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    costData = await res.json();
    costError = "";
    costFetchedAt = Date.now();
  } catch (e) {
    costError = e?.message || "请求失败";
    costFetchedAt = Date.now();
  } finally {
    costLoading = false;
    paint(true);
  }
}

const fmtCalls = n => Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 });
function modelTable(models, totalUsd) {
  if (!models?.length) return `<p class="quiet">暂无模型调用记录。</p>`;
  return `<div class="panel" style="padding:4px 12px;overflow-x:auto"><table class="t cost-t"><thead><tr><th>模型</th><th class="num">调用</th><th class="num">429</th><th class="num">输出</th><th class="num">输入</th><th class="num">缓存写</th><th class="num">缓存读</th><th class="num">生成耗时</th><th class="num">折算美元</th></tr></thead><tbody>
    ${models.map(m => `<tr><td class="mono">${esc(m.model)}</td><td class="num mono">${fmtCalls(m.calls)}</td><td class="num mono">${fmtCalls(m.failed429)}</td><td class="num mono">${fmtTok(m.tokens.output)}</td><td class="num mono">${fmtTok(m.tokens.input)}</td><td class="num mono">${fmtTok(m.tokens.cacheWrite)}</td><td class="num mono dim">${fmtTok(m.tokens.cacheRead)}</td><td class="num mono">${fmtDur(m.genSec)}</td><td class="num mono"><b>${fmtUsd(m.usd)}</b> <small class="dim">${fmtPct(m.usd, totalUsd)}</small></td></tr>`).join("")}
  </tbody></table></div>`;
}

function pageCost() {
  if (!costData) {
    if (costError) return `<div class="eye">${esc(data.today)} · 开销</div><h1>读不到开销数据</h1><p class="err">${esc(costError)}（若刚升级，请重启常驻服务）</p><button class="btn" data-act="retrycost" style="margin-top:8px">重试</button>`;
    return `<div class="eye">${esc(data.today)} · 开销</div><h1>正在加载开销统计…</h1>`;
  }
  if (!costData.available) {
    return `<div class="eye">${esc(data.today)} · 开销</div><h1>暂无本机 omp 开销数据</h1><p class="quiet">未找到本机 stats.db 或调度会话记录。</p>`;
  }
  const c = costData, tot = c.total;
  const kpi = (lb, val, sub, cls = "") => `<div class="ckpi ${cls}"><span class="lb">${lb}</span><b>${val}</b><small>${sub}</small></div>`;
  const taskRows = c.tasks.filter(t => t.total.calls > 0).map(t => {
    const r = t.byRole;
    const roleStr = `负责 ${fmtUsd(r.owner.usd)}${r.helpers.calls ? ` · 帮手 ${fmtUsd(r.helpers.usd)}` : ""}${r.reviewers.calls ? ` · 审 ${fmtUsd(r.reviewers.usd)}` : ""}${r.mainShare.calls ? ` · 调度 ${fmtUsd(r.mainShare.usd)}（估）` : ""}`;
    const topM = t.byModel.slice(0, 2).map(m => m.model.replace(/^claude-/, "")).join(" / ");
    return `<tr class="crow" data-go="${enc(t.task)}" data-totab="cost" tabindex="0"><td><span class="nm">${esc(t.title)}</span>${t.title !== t.task ? `<span class="ti mono">${esc(t.task)}</span>` : ""}</td><td class="mono dim">${esc(topM || "—")}</td><td class="mono dim">${roleStr}</td><td class="num mono">${fmtTok(t.total.tokens.output)}</td><td class="num mono">${fmtTok(t.total.tokens.input + t.total.tokens.cacheWrite)}</td><td class="num mono">${fmtCalls(t.total.calls)}${t.total.failed429 ? ` <span class="due">(${fmtCalls(t.total.failed429)})</span>` : ""}</td><td class="num mono">${fmtDur(t.timing.modelSec + t.timing.toolSec)} <small class="dim">· 墙钟 ${fmtDur(t.wallSec)}</small></td><td class="num mono"><b>${fmtUsd(t.total.usd)}</b></td></tr>`;
  }).join("");
  const extraRows = [
    c.main.calls ? `<tr class="dim"><td>未归属调度</td><td class="mono">—</td><td class="mono">未识别任务</td><td class="num mono">${fmtTok(c.main.tokens.output)}</td><td class="num mono">${fmtTok(c.main.tokens.input + c.main.tokens.cacheWrite)}</td><td class="num mono">${c.main.calls}</td><td class="num mono">—</td><td class="num mono"><b>${fmtUsd(c.main.usd)}</b></td></tr>` : "",
    c.unassigned.calls ? `<tr class="dim"><td>未归属子代理</td><td class="mono">—</td><td class="mono">历史未登记 agent</td><td class="num mono">${fmtTok(c.unassigned.tokens.output)}</td><td class="num mono">${fmtTok(c.unassigned.tokens.input + c.unassigned.tokens.cacheWrite)}</td><td class="num mono">${c.unassigned.calls}${c.unassigned.failed429 ? ` <span class="due">(${c.unassigned.failed429})</span>` : ""}</td><td class="num mono">${fmtDur(c.unassigned.genSec)}</td><td class="num mono"><b>${fmtUsd(c.unassigned.usd)}</b></td></tr>` : "",
  ].join("");
  return `<div class="eye">${esc(data.today)} · 开销 · ${c.sessions} 个调度会话 · 扫描 ${c.scanMs}ms</div>
    <h1>总折算 ${fmtUsd(tot.usd)}</h1>
    <div class="ckpis">
      ${kpi("折算总费用（按 omp 价目）", fmtUsd(tot.usd), `含附带调用 ${fmtUsd(tot.sideUsd)}（${tot.sideCalls} 次）`)}
      ${kpi("总调用", `${tot.calls.toLocaleString()} 次`, tot.failed429 ? `429 限流 ${tot.failed429} 次 · 错误 ${tot.errors} 次` : "无 429 限流", tot.failed429 ? "red" : "")}
      ${kpi("未归属调度", fmtUsd(c.main.usd), "其余主会话开销已按回合估算分摊")}
      ${kpi("模型生成总耗时", fmtDur(tot.genSec), `最长单次请求 ${fmtDur(tot.maxReqSec)}`)}
    </div>
    <h2>按模型拆分<small>${c.byModel.length}</small></h2>
    ${modelTable(c.byModel, tot.usd)}
    <h2>按任务排行<small>${c.tasks.filter(t => t.total.calls > 0).length}</small></h2>
    <div class="panel" style="padding:4px 12px;overflow-x:auto"><table class="t cost-t"><thead><tr><th>任务</th><th>主要模型</th><th>角色拆分</th><th class="num">输出</th><th class="num">输入+缓存写</th><th class="num">调用 (429)</th><th class="num">运行 · 墙钟</th><th class="num">折算美元</th></tr></thead><tbody>${taskRows}${extraRows}</tbody></table></div>
    ${c.unrecognized ? `<p class="note">注：帮手会话文件中有 ${c.unrecognized} 条缺少 usage 的调用记录未计入。</p>` : ""}`;
}

function taskCostTab(t) {
  if (!costData) {
    if (costError) return `<p class="err" style="margin-top:14px">读不到开销数据：${esc(costError)}　<button class="btn" data-act="retrycost">重试</button></p>`;
    return `<p class="quiet" style="margin-top:14px">正在加载开销统计…</p>`;
  }
  if (!costData.available) return `<p class="quiet" style="margin-top:14px">未找到本机 omp 开销数据。</p>`;
  const tc = costData.tasks.find(x => x.task === t.name);
  if (!tc || !tc.total.calls) return `<p class="quiet" style="margin-top:14px">这个任务还没有记录到模型调用开销。</p>`;
  const tot = tc.total, r = tc.byRole, tk = tot.tokens, tm = tc.timing;
  const totalTok = tk.input + tk.output + tk.cacheRead + tk.cacheWrite;
  const kpi = (lb, val, sub, cls = "") => `<div class="ckpi ${cls}"><span class="lb">${lb}</span><b>${val}</b><small>${sub}</small></div>`;
  const roleCard = (lb, b, extra) => `<div class="ckpi"><span class="lb">${lb}</span><b>${fmtUsd(b.usd)}</b><small>${fmtCalls(b.calls)} 次${b.failed429 ? ` · 429 ${fmtCalls(b.failed429)}` : ""} · 生成 ${fmtDur(b.genSec)}${extra ? ` · ${extra}` : ""}</small></div>`;
  return `<div class="ckpis" style="margin-top:14px">
      ${kpi("任务折算总费用", fmtUsd(tot.usd), `含附带 ${fmtUsd(tot.sideUsd)}（${fmtCalls(tot.sideCalls)} 次）`)}
      ${kpi("调用次数", `${fmtCalls(tot.calls)} 次`, tot.failed429 ? `429 限流 ${fmtCalls(tot.failed429)} 次` : "无 429 限流", tot.failed429 ? "red" : "")}
      ${kpi("墙钟", fmtDur(tc.wallSec), "立项至关闭；未关闭算至当前")}
      ${kpi("运行投入（估）", fmtDur(tm.modelSec + tm.toolSec), `模型请求 ${fmtDur(tm.modelSec)} · 工具 ${fmtDur(tm.toolSec)}`)}
      ${kpi("Token 合计", fmtTok(totalTok), `输出 ${fmtTok(tk.output)} · 输入 ${fmtTok(tk.input)} · 写 ${fmtTok(tk.cacheWrite)} · 读 ${fmtTok(tk.cacheRead)}`)}
    </div>
    <div class="box"><h3>等待（可观测区间）</h3><p>等你 ${fmtDur(tm.userSec)} · 等别人 ${fmtDur(tm.othersSec)} · 等帮手或事件 ${fmtDur(tm.helperSec)} · 429 后空档（估）${fmtDur(tm.quotaSec)} · 异常首字延迟 ${fmtDur(tm.firstTokenSec)}</p><p class="dim">不同代理或等待原因可能并行，不能与运行投入相加推回墙钟。首字延迟的原因未知。</p></div>
    <h2>按角色拆分</h2>
    <div class="ckpis ckpis-3">
      ${roleCard("负责 agent", r.owner, tc.agent)}
      ${roleCard("帮手", r.helpers, tc.helperFiles ? `${tc.helperFiles} 个帮手` : "无")}
      ${roleCard("审查者", r.reviewers, tc.reviewerFiles ? `${tc.reviewerFiles} 轮审查` : "无")}
      ${r.mainShare.calls ? kpi("主会话分摊（估）", fmtUsd(r.mainShare.usd), `按回合均摊 · 折合 ${fmtCalls(r.mainShare.calls)} 次调用`) : ""}
    </div>
    <h2>按模型拆分<small>${tc.byModel.length}</small></h2>
    ${modelTable(tc.byModel, tot.usd)}`;
}

// ---------- 渲染 ----------
const taskTabs = ["items", "map", "asks", "proc", "watch", "cost", "info", "log"];
function parseRoute() {
  const p = location.hash.replace(/^#\/?/, "").split("/");
  if (p[0] === "s") return { page: "s", task: dec(p[1] ?? "") };
  if (p[0] === "f") return { page: "f", path: dec(p.slice(1).join("/")) };
  if (p[0] === "t") return { page: "t", task: dec(p[1] ?? ""), tab: p[2] === "artifacts" ? "proc" : taskTabs.includes(p[2]) ? p[2] : "items" };
  return { page: ["map", "done", "cost", "feeds"].includes(p[0]) ? p[0] : "now" };
}

// 比较渲染模板，和上次相同时保留节点（包括焦点、折叠和滚动）。
const markup = new WeakMap();
function setMarkup(el, html) {
  if (markup.get(el) === html) return false;
  el.innerHTML = html;
  markup.set(el, html);
  return true;
}
// 提问和事项各自有稳定编号。同一事项可能出现在多张提问卡里，不能按卡内的跳转按钮定位。
const scrollItems = "[data-go][tabindex], [data-item][tabindex], [data-open], [data-scroll-item], [data-scroll-ask], [data-scroll-triage]";
const scrollKey = el => {
  const d = el.dataset;
  if (d.scrollAsk !== undefined) return `ask:${d.scrollAsk}`;
  if (d.scrollTriage !== undefined) return `triage:${d.scrollTriage}`;
  if (d.scrollItem || d.item || d.open) return `item:${d.scrollItem ?? d.item ?? d.open}`;
  return `task:${d.go}/${d.totab ?? ""}`;
};
function captureScroll(body) {
  const y = body?.scrollTop ?? 0;
  if (!y) return next => { next.scrollTop = y; };
  const top = body.getBoundingClientRect().top;
  const items = $$(scrollItems, body);
  const anchor = items.find(el => {
    const rect = el.getBoundingClientRect();
    return rect.height > 0 && rect.bottom > top && rect.top < top + body.clientHeight;
  });
  const same = el => scrollKey(el) === scrollKey(anchor) && el.getBoundingClientRect().height > 0;
  if (!anchor || items.filter(same).length !== 1) return next => { next.scrollTop = y; };
  const offset = anchor.getBoundingClientRect().top - top;
  return next => {
    const matches = $$(scrollItems, next).filter(same);
    next.scrollTop = matches.length === 1
      ? next.scrollTop + matches[0].getBoundingClientRect().top - next.getBoundingClientRect().top - offset
      : y;
  };
}

// 模板有变化才替换节点；若替换，按稳定的链接或操作恢复焦点。
function captureFocus() {
  const el = document.activeElement, root = el?.closest("#nav,#side,#main,#drawer");
  if (!root || el === root) return () => {};
  const attr = el.getAttributeNames().filter(a => a === "href" || a.startsWith("data-"));
  const selector = attr.length ? el.localName + attr.map(a => `[${a}="${CSS.escape(el.getAttribute(a))}"]`).join("") : el.localName;
  const peers = $$(selector, root);
  const scope = el.closest(scrollItems), key = scope && scrollKey(scope);
  const at = peers.indexOf(el);
  return () => {
    if (el.isConnected) return;
    const matches = $$(selector, root);
    const match = key ? matches.find(e => { const s = e.closest(scrollItems); return s && scrollKey(s) === key; }) : matches[at];
    match?.focus({ preventScroll: true });
  };
}
let preview, drawerSelection;
function paint(keep) {
  if (!data) return;
  const main = $("#main"), sideEl = $("#side"), sy = sideEl.scrollTop;
  const restoreFocus = keep ? captureFocus() : undefined;
  document.body.classList.toggle("shotmode", rt.page === "s");
  document.body.classList.remove("wide");
  $("#stale").hidden = !data.stale;
  if (!data.stats) {
    preview = undefined;
    document.title = "调度台";
    setMarkup($("#nav"), "");
    setMarkup($("#mobile-nav"), "");
    setMarkup(sideEl, "");
    setMarkup($("#drawer"), "");
    $("#drawer").hidden = true;
    const dback = $("#drawer-backdrop");
    if (dback) dback.hidden = true;
    setMarkup(main, `<div class="body"><p class="err">${STALE}</p></div>`);
    focusOpen = false; trayOpen = false; renderFocus(); renderTray();
    return;
  }
  chrome(rt);
  if (setMarkup(sideEl, rt.page === "s" ? "" : side(rt))) sideEl.scrollTop = sy;
  if (rt.page === "f" && !q) {
    if (preview?.path !== rt.path) {
      markup.delete(main); // 同一套标签也可能是另一份文件，需要新阅读节点
      setMarkup(main, `<div id="file-header"></div><div class="body"><div class="fileview" id="fv">${DispatchPreview.shell}</div></div>`);
      preview = { path: rt.path, reader: DispatchPreview.mount($("#fv"), rt.path) };
    }
    setMarkup($("#file-header"), fileHeader(rt.path));
  } else {
    preview = undefined;
    const body = $(".body", main), restore = captureScroll(keep ? body : null), mx = keep ? $(".map", body ?? main)?.scrollLeft : 0;
    const page = rt.page === "feeds" ? pageFeeds() : q ? pageSearch() : rt.page === "s" ? summary(data) : rt.page === "t" ? pageTask(rt.task, rt.tab) : rt.page === "map" ? pageMap() : rt.page === "done" ? pageDone() : rt.page === "cost" ? pageCost() : pageNow();
    const changed = setMarkup(main, `<div class="body">${page}</div>`);
    if (changed || !keep) restore($(".body", main));
    const map = $(".map", main);
    if (map && mx) map.scrollLeft = mx;
  }
  drawer();
  renderTray();
  renderFocus();
  restoreFocus?.();
}

function pageFeeds() {
  return `<div class="eye">${esc(data.today)} · 接收与分拣</div><div class="phead"><div><h1>接收与分拣</h1><p class="lede">哪些接收程序还活着、哪些外部输入无人盯、分拣器拦下或送来了什么，都在这里核对。</p></div></div><div class="feeds">${homeFeeds(data)}</div>`;
}

let loadSequence = 0;
async function load(keep) {
  const seq = ++loadSequence;
  try {
    const res = await fetch("data.json", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const latest = await res.json();
    if (seq !== loadSequence) return false;
    data = latest;
    if (!data.stats) { paint(keep); return true; }
    // 分拣记录按「离文件尾多少条」翻页：首屏变了（来了新记录），旧页的偏移就对不上，清掉让用户重新翻，不留漏行
    const rows0 = data.monitors.triage.rows, head = `${rows0.length}|${rows0[0] ? triageKey(rows0[0]) : ""}`;
    if (triageMore.head && triageMore.head !== head && triageMore.rows.length) { triageMore = { rows: [], more: true, loading: false, head }; triageReset = true; }
    else triageMore.head = head;
  } catch (e) {
    if (seq !== loadSequence) return false;
    if (data) return false;
    setMarkup($("#main"), `<div class="body"><p class="err">读不到任务表数据：${esc(e.message)}</p></div>`);
    return false;
  }
  tasks = new Map(data.tasks.map(t => [t.name, t]));
  reconcileTray();
  if (!recapSeen) { initRecap(); recapSeen = true; } else refreshRecap();
  if (sel) {
    const [name, id] = sel.split("/").map(dec);
    if (!T(name)?.items.some(i => i.id === id)) { sel = null; drawerOpener = null; }
  }
  paint(keep);
  void loadCost(keep && (rt.page === "cost" || (rt.page === "t" && rt.tab === "cost")));
  return true;
}


// ---------- 交互 ----------
async function copy(text, el) {
  let ok = false;
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") { await navigator.clipboard.writeText(text); ok = true; }
  } catch {}
  if (!ok) {
    const ta = document.createElement("textarea");
    ta.value = text; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.left = "-9999px"; ta.style.top = "0";
    document.body.append(ta);
    try { ta.focus(); ta.select(); ok = document.execCommand("copy") === true; } catch { ok = false; }
    ta.remove();
  }
  if (!ok) {
    showManualCopy(text);
    toast("复制失败：请手动复制");
    return false;
  }
  if (el) {
    el.classList.add("copied");
    clearTimeout(el._copied);
    el._copied = setTimeout(() => el.classList.remove("copied"), 1600);
  }
  toast(`已复制：${cut(text, 28)}`);
  return true;
}
function pop(html) {
  const p = $("#pop");
  const wasOpen = !p.hidden;
  if (html && !wasOpen) popReturnFocus = typeof document.activeElement !== "undefined" ? document.activeElement : null;
  p.hidden = !html; p.innerHTML = html ? `<div class="in">${html}</div>` : "";
  if (!html) {
    const back = popReturnFocus; popReturnFocus = null;
    if (back && back !== document.body && back.isConnected !== false) focusEl(back);
    else if (focusOpen) focusEl($("#focus"));
    else if (sel) focusEl($("#drawer [data-act='close']"));
  }
}
function showManualCopy(text) {
  pop(`<h3>复制没有成功</h3><p class="note" style="margin:0 0 10px">浏览器拒绝了自动复制。请按 <kbd>Ctrl/⌘ + C</kbd> 复制下面这段回复，或长按选择：</p><textarea id="manual-copy-text" class="manual-copy" readonly rows="3" spellcheck="false">${esc(text)}</textarea><div class="manual-copy-actions"><button class="btn primary" data-act="manual-select">全选</button><button class="btn" data-act="manual-close">关闭</button></div>`);
  const ta = $("#manual-copy-text");
  if (ta && ta.focus) { ta.focus(); if (ta.select) ta.select(); if (ta.setSelectionRange) ta.setSelectionRange(0, ta.value.length); }
}
const help = () => `<h3>快捷键与说明</h3><dl><dt><kbd>/</kbd> 或 <kbd>⌘K</kbd></dt><dd>搜索任务、正式产出、事项、提问、过程产物</dd><dt><kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd> <kbd>4</kbd></dt><dd>总览 / 进度图 / 交付 / 开销</dd><dt><kbd>j</kbd> <kbd>k</kbd></dt><dd>在行之间下移 / 上移</dd><dt><kbd>Enter</kbd></dt><dd>打开选中的行</dd><dt>专注队列</dt><dd>在有「进入专注队列」按钮时打开：数字键复制对应选项并自动进入下一件，<kbd>Enter</kbd> 复制推荐，<kbd>←</kbd> <kbd>→</kbd> 切换，<kbd>Esc</kbd> 退出</dd><dt><kbd>Esc</kbd></dt><dd>关浮层 / 抽屉 / 侧栏，或清搜索、筛选</dd><dt><kbd>?</kbd></dt><dd>这个帮助</dd></dl><p class="note" style="margin-top:12px">看板只读：点击提问票上的任意选项或「复制回复」，到会话粘贴发出即可。复制过的回复会暂存在「待发送」托盘里，答复落账后自动消失。看板自动刷新，不需要手动重载。记完成四条件：提问已关、事项已关（含搁置）、至少一份正式产出、挂着的 PR 已合并或关闭。审查结论只显示，不是条件。</p>`;

function clearSearch() { q = ""; $("#q").value = ""; }
function go(hash) {
  clearSearch();
  if ((location.hash || "#/") === hash) paint(false);
  else location.hash = hash;
}
function setSel(key, opener) {
  const wasOpen = !!sel && !$("#drawer").hidden;
  if (key && !wasOpen) {
    const active = typeof document.activeElement !== "undefined" ? document.activeElement : null;
    drawerOpener = opener !== undefined ? opener : (active && active !== document.body ? active : null);
  }
  sel = key;
  for (const el of $$(".irow[data-item],.mrow[data-item]")) el.classList.toggle(el.classList.contains("mrow") ? "selrow" : "sel", el.dataset.item === sel);
  drawer();
  if (key && !wasOpen) focusEl($("#drawer [data-act='close']") || $("#drawer"));
  else if (!key && wasOpen) {
    const back = drawerOpener; drawerOpener = null;
    if (back && back !== document.body && back.isConnected !== false) focusEl(back);
    else focusEl($("#main"));
  }
}
function activate(el) {
  const d = el.dataset;
  if (d.item) {
    if (q && rt.page !== "feeds") { sel = d.item; go(`#/t/${d.item.split("/")[0]}`); }
    else setSel(d.item);
  } else if (d.go) go(`#/t/${d.go}${d.totab ? `/${d.totab}` : ""}`);
}

window.addEventListener("hashchange", () => {
  setSide(false);
  if (focusOpen) closeFocus();
  const was = rt;
  rt = parseRoute();
  if (was?.page !== rt.page || was?.task !== rt.task) {
    flt = nextFlt;
    hold = nextHold;
  }
  nextFlt = nextHold = null;
  clearSearch();
  paint(false);
  if (data?.stats && rt.page === "t" && rt.tab === "proc") void load(true);
});
document.addEventListener("toggle", e => {
  const k = e.target.dataset?.fold ?? e.target.dataset?.g;
  if (k && e.target.tagName === "DETAILS" && e.target.isConnected) folds.set(k, e.target.open);
  if (e.target.classList?.contains("recap")) { const t = e.target.querySelector?.(".recap-toggle-text"); if (t) t.textContent = e.target.open ? "收起明细" : "展开明细"; }
}, true);
document.addEventListener("click", async e => {
  if (e.target.id === "pop") return pop("");
  if (e.target.closest("[data-act='manual-select']")) { const ta = $("#manual-copy-text"); if (ta && ta.focus) { ta.focus(); if (ta.select) ta.select(); if (ta.setSelectionRange) ta.setSelectionRange(0, ta.value.length); } return; }
  if (e.target.closest("[data-act='manual-close']")) return pop("");
  if (!$("#pop").hidden) return;
  if (trayOpen && !e.target.closest("#tray-panel,[data-act='tray-toggle']")) { trayOpen = false; renderTray(); }
  const a = e.target.closest("a[href]");
  if (a) {
    if (a.closest("#sidebar, #mobile-nav")) setSide(false);
    if (a.closest("#focus") && (a.getAttribute("href") || "").startsWith("#")) closeFocus();
    if (a.getAttribute("href") === (location.hash || "#/") && (q || flt || hold)) {
      clearSearch();
      flt = hold = null;
      paint(false);
    }
    return;
  }
  const x = e.target.closest("[data-item],[data-copy],[data-share],[data-act],[data-filter],[data-flt],[data-fltgo],[data-jump],[data-hold],[data-holdgo],[data-mapopt],button[data-fold],[data-go],[data-tcat],[data-focus-copy],[data-focus-next],[data-focus-prev],[data-focus-open],[data-tray-remove]");
  if (!x) return;
  const d = x.dataset;
  if (d.act === "help") return pop(help());
  if (d.act === "theme") return setTheme(theme() === "light" ? "dark" : "light");
  if (d.act === "side-open") return setSide(true);
  if (d.act === "side-close") return setSide(false);
  if (d.act === "focus-close") return closeFocus();
  if (d.act === "tray-toggle") { trayOpen = replyTray.length ? !trayOpen : false; renderTray(); return; }
  if (d.act === "tray-close") { trayOpen = false; renderTray(); return; }
  if (!data?.stats) return;
  if (d.act === "close") return setSel(null);
  if (d.act === "focus-open") return openFocus();
  if (d.act === "focus-reset") { focusDone = false; const list = pendingTickets(); focusKey = list[0]?.key ?? null; focusLast = 0; renderFocus(); return; }
  if (d.act === "recap-ok") { acknowledgeRecap(); return paint(true); }
  if (d.trayRemove !== undefined) return removeReply(d.trayRemove);
  if (d.focusCopy !== undefined) return handleFocusCopy(d.focusCopy, x, d.focusAdvance === "1");
  if (d.focusNext !== undefined) return moveFocus(1);
  if (d.focusPrev !== undefined) return moveFocus(-1);
  if (d.focusOpen) { const target = d.focusOpen; const back = $("#main [data-act='focus-open']") || $("#main"); closeFocus(); return setSel(target, back); }
  if (d.act === "clearq") { clearSearch(); return paint(true); }
  if (d.act === "tmore") return loadMoreTriage();
  if (d.act === "retrycost") return loadCost(true);
  if (d.tcat) { tcat = d.tcat; return paint(true); }
  if (d.jump) {
    if (flt) { flt = null; paint(true); }
    const el = document.getElementById(d.jump);
    if (el) { if (el.tagName === "DETAILS") el.open = true; el.scrollIntoView({ block: "start" }); }
    return;
  }
  if (d.flt !== undefined) { flt = !d.flt || flt === d.flt ? null : d.flt; return paint(true); }
  if (d.hold !== undefined) { hold = hold === d.hold ? null : d.hold; return paint(true); }
  if (d.holdgo !== undefined) { nextHold = d.holdgo; return go("#/map"); }
  if (d.mapopt) { if (d.mapopt === "shut") mapShut = !mapShut; else mapDone = !mapDone; return paint(true); }
  if (d.fltgo) {
    if (rt.page === "now") { flt = d.fltgo; return go("#/"); }
    nextFlt = d.fltgo;
    return go("#/");
  }
  if (d.copy !== undefined) {
    const ok = await copy(d.copy, x);
    if (ok && d.trayKey) addReply(d.trayKey, d.trayTask, d.trayName, d.trayNo, d.trayTitle, d.copy);
    return ok;
  }
  if (d.share !== undefined) return copy(shareText(T(d.share), data.today), x);
  if (d.filter) { shelf = d.filter; return paint(true); }
  if (d.fold) { folds.set(d.fold, !(folds.get(d.fold) ?? x.getAttribute("aria-expanded") === "true")); return paint(true); }
  activate(x);
});
$("#q").addEventListener("input", e => { q = e.target.value.trim(); paint(false); });
document.addEventListener("keydown", e => {
  // 浮层优先：手动复制 / 帮助打开时，Esc、Tab 与所有底层快捷键都只作用在 #pop 上。
  const popEl = $("#pop");
  if (popEl && !popEl.hidden) {
    if (e.key === "Escape") { e.preventDefault(); pop(""); return; }
    if (e.key === "Tab") { trapTab(e, popEl); return; }
    return;
  }
  // 事项抽屉也是模态：Tab 留在抽屉内，底层页面快捷键不生效；Esc 关闭并还原焦点。
  const drawerEl = $("#drawer");
  if (sel && drawerEl && !drawerEl.hidden) {
    if (e.key === "Escape") { e.preventDefault(); setSel(null); return; }
    if (e.key === "Tab") { trapTab(e, drawerEl); return; }
    return;
  }
  if (focusOpen) {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
    if (e.key === "Escape") {
      e.preventDefault();
      if (trayOpen) { trayOpen = false; renderTray(); return; }
      return closeFocus();
    }
    if (typing) return;
    if (e.key === "ArrowRight") { e.preventDefault(); return moveFocus(1); }
    if (e.key === "ArrowLeft") { e.preventDefault(); return moveFocus(-1); }
    if (e.key === "Enter" && !(e.target.closest && e.target.closest("button, a, input, select, textarea"))) {
      e.preventDefault();
      const cur = focusModel().cur;
      if (cur?.type === "ask") void handleFocusCopy(reply(cur.a), null, true);
      else if (cur?.type === "item") { const target = keyOf(cur.t.name, cur.i.id); const back = $("#main [data-act='focus-open']") || $("#main"); closeFocus(); setSel(target, back); }
      return;
    }
    if (/^[1-9]$/.test(e.key)) {
      const cur = focusModel().cur, opt = cur?.type === "ask" ? cur.a.options?.[Number(e.key) - 1] : null;
      if (opt) { e.preventDefault(); void handleFocusCopy(`${cur.a.n} ${opt.option}`.trim(), null, true); }
      return;
    }
    if (e.key === "Tab" || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "/" || e.key === "?" || ["j", "k"].includes(e.key)) e.preventDefault();
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); $("#q").focus(); $("#q").select(); return; }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
  if (e.key === "Escape") {
    if (!$("#pop").hidden) return pop("");
    if (trayOpen) { trayOpen = false; renderTray(); return; }
    if (document.body.classList.contains("side-open")) return setSide(false);
    if (q) { clearSearch(); $("#q").blur(); return paint(false); }
    if (typing) { e.target.blur(); return; }
    if (sel) return setSel(null);
    flt = hold = null;
    return paint(true);
  }
  if (typing) return;
  if (e.key === "?") return pop($("#pop").hidden ? help() : "");
  if (!$("#pop").hidden) return;
  if (e.key === "/") { e.preventDefault(); $("#q").focus(); }
  else if (e.key === "1") go("#/");
  else if (e.key === "2") go("#/map");
  else if (e.key === "3") go("#/done");
  else if (e.key === "4") go("#/cost");
  else if (e.key === "j" || e.key === "k") {
    const rows = $$("#main [tabindex='0']"), at = rows.indexOf(document.activeElement);
    const next = at < 0 ? (e.key === "j" ? 0 : rows.length - 1) : at + (e.key === "j" ? 1 : -1);
    if (rows.length) { e.preventDefault(); rows[Math.max(0, Math.min(rows.length - 1, next))].focus(); }
  } else if (e.key === "Enter" && document.activeElement?.matches("#main [tabindex='0']")) {
    e.preventDefault();
    activate(document.activeElement);
  }
});

// 进度图宽度跟着主区域走；旋转屏幕或改窗口大小时重画，不丢滚动位置。
let resizeTimer;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (data?.stats && (rt.page === "map" || (rt.page === "t" && rt.tab === "map"))) paint(true);
  }, 160);
});

// 任务数据和正在读的产物分别检查：任务更新不拆阅读页，产物更新由读者点开。
const currentVersion = async () => {
  const res = await fetch("version", { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
};
let version = currentVersion().catch(() => undefined), polling = false;
async function checkVersion() {
  if (polling) return;
  polling = true;
  void preview?.reader.check();
  try {
    const v = await currentVersion();
    const changed = !data || v !== await version;
    if (changed && !await load(true)) return;
    version = v;
    // 无新任务事件时也定期刷新开销（30 秒节奏），不影响产物阅读页
    if (data?.stats && rt.page !== "f" && Date.now() - costFetchedAt >= 30_000) void loadCost(true);
  } catch {} finally { polling = false; }
}
setInterval(() => void checkVersion(), 5000);
window.addEventListener("pagehide", () => saveSeen());
window.addEventListener("focus", () => void checkVersion());
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") saveSeen();
  else void checkVersion();
});
loadTray();
rt = parseRoute();
load(false);
