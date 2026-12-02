/* 任务看板：只渲染 /data.json（scripts/board.ts 每次请求从任务表现算）。
 * 路由：#/ 待办（总览）  #/map 全局进度图  #/tidy 需要整理  #/feeds 接收与分拣  #/log 动态
 *       #/t/<任务> 看板  #/t/<任务>/map 进度图  #/t/<任务>/info 背景与审查  #/t/<任务>/watch 外部输入  #/t/<任务>/log 时间线  #/t/<任务>/artifacts 产物  #/f/<数据目录里的路径> 读文件
 *       #/s/<任务> 一屏摘要（截图用）
 * 点事项在右侧抽屉看详情，不跳页。键盘：? 看全部快捷键。 */
"use strict";

const KINDS = [
  ["you", "等你"], ["blocked", "卡住"], ["waiting", "等别人"], ["review", "待审查"],
  ["active", "进行中"], ["parked", "搁置"], ["done", "完成"], ["cancelled", "取消"], ["notours", "不归我们"],
];
const LABEL = Object.fromEntries(KINDS);
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const enc = encodeURIComponent;
const dec = decodeURIComponent;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const when = ts => (ts ? new Date(ts).toLocaleString("sv-SE").slice(5, 16) : "");
const isOpen = i => i.kind !== "done" && i.kind !== "cancelled" && i.kind !== "notours";
const cssv = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const link = s => (/^https?:\/\//.test(s ?? "") ? `<a class="u" href="${esc(s)}" target="_blank" rel="noreferrer">${esc(s.replace(/^https?:\/\/(www\.)?/, ""))}</a>` : esc(s));
const keyOf = (task, id) => `${enc(task)}/${enc(id)}`;

let data, idx, rt;                  // 数据、事项索引、当前路由
let view = "all", q = "", sel = null, showClosed = false;
const gopen = new Map();            // 折叠分组：键 → 是否展开（刷新后保持）

// ---------- 数据派生 ----------
function index(d) {
  const m = new Map();
  for (const t of [...d.tasks, ...d.archive]) for (const i of t.items) m.set(keyOf(t.name, i.id), { i: { ...i, task: t.name }, t });
  return m;
}
const everyTask = d => [...d.tasks, ...d.archive];
const itemsOf = ts => ts.flatMap(t => t.items.map(i => ({ ...i, task: t.name })));
const allItems = d => itemsOf(d.tasks); // 待办和计数只看未关闭的任务：取消的任务里还标着「等你」的事项不算
const everyItem = d => itemsOf(everyTask(d)); // 搜索和「已完成」回看读全量
const closedTasks = d => d.archive.filter(t => !t.daily); // 「日常」不是项目，关了最后一项也不算已关闭任务
const due = i => !!i.chase && i.chase <= data.today && isOpen(i);
const days = (a, b) => Math.round((new Date(a) - new Date(b)) / 864e5);
const dueText = i => {
  const n = days(data.today, i.chase);
  return n > 0 ? `催办已过 ${n} 天` : n === 0 ? "今天该催" : `${i.chase.slice(5)} 催`;
};
const byUrgency = (a, b) => (a.chase ?? "9999").localeCompare(b.chase ?? "9999") || b.updated.localeCompare(a.updated);
const hay = i => `${i.task} ${i.id} ${i.title} ${i.next ?? ""} ${i.status} ${i.waitingOn} ${i.pr ?? ""} ${(i.artifacts ?? []).map(a => a.name).join(" ")}`.toLowerCase();
const hit = i => !q || hay(i).includes(q.toLowerCase());
const heat = t => t.asks.length * 100 + (t.counts.blocked ?? 0) * 50 + (t.counts.you ?? 0) * 10 + t.chaseDue * 5;

// ---------- 小部件 ----------
const tag = (cls, text, extra = "") => `<span class="tag ${cls}" ${extra}>${esc(text)}</span>`;
const statusTag = i => tag(`k-${i.kind}`, i.waitingOn && i.kind === "waiting" ? `等 ${i.waitingOn}` : LABEL[i.kind], `title="${esc(i.status)}"`);
const dueTag = i => (due(i) ? tag("due", dueText(i)) : i.chase && isOpen(i) ? tag("plain", dueText(i)) : "");
const artCount = t => new Set([...t.files.map(f => f.path), ...t.links.map(l => l.ref), ...t.items.flatMap(i => i.artifacts.map(a => a.path ?? a.ref))]).size;
const artTag = i => (i.artifacts?.length ? tag("plain mono", `产物 ${i.artifacts.length}`, 'title="这个事项挂了产物，点开看"') : "");
const prTag = i => (i.pr ? tag("plain mono", `PR${/pull\/(\d+)/.exec(i.pr)?.[1] ? " #" + /pull\/(\d+)/.exec(i.pr)[1] : ""}`) : "");

function row(i, o = {}) {
  const key = keyOf(i.task, i.id);
  const cls = o.k ?? i.kind;
  return `<div class="row k-${cls}${o.pri ? " pri" : ""}${isOpen(i) ? "" : " dim"}${sel === key ? " sel" : ""}" data-open="${key}" tabindex="0">
    <span class="id">${esc(i.id)}</span>
    <span><span class="tt">${esc(i.title)}</span>${i.next ? `<span class="nx">${esc(i.next)}</span>` : ""}</span>
    <span class="tg">${o.task === false ? "" : `<span class="tk" title="${esc(i.task)}">${esc(i.task)}</span>`}${o.status === false ? "" : statusTag(i)}${dueTag(i)}${prTag(i)}${artTag(i)}</span></div>`;
}

function mini(t) {
  const total = t.items.length || 1;
  return `<div class="mini">${KINDS.filter(([k]) => t.counts[k]).map(([k]) => `<i class="k-${k}" style="width:${(t.counts[k] / total) * 100}%;background:var(--c)"></i>`).join("")}</div>`;
}
const bigBar = t => {
  const total = t.items.length || 1;
  return `<div class="big">${KINDS.filter(([k]) => t.counts[k]).map(([k, n]) => `<i class="k-${k}" style="width:${(t.counts[k] / total) * 100}%;background:var(--c)" title="${n} ${t.counts[k]}"></i>`).join("")}</div>`;
};
const legend = (t, withDue) => `<div class="legend">${KINDS.filter(([k]) => !t || t.counts[k] || k === "done").map(([k, n]) => `<span class="k-${k}"><i class="i"></i>${n}${t ? ` <small>${t.counts[k] ?? 0}</small>` : ""}</span>`).join("")}${withDue ? `<span><i class="i" style="background:transparent;box-shadow:inset 0 0 0 2px var(--blocked)"></i>红边 = 催办已到期</span>` : ""}</div>`;

function group(key, kcls, title, hint, list, o = {}) {
  if (!list.length && !o.keep) return "";
  const body = list.map(i => row(i, { pri: o.pri, k: o.rowK, status: o.status, task: o.task })).join("") || `<p class="muted" style="padding:6px 14px">（无）</p>`;
  const head = `<div class="gh"><h2>${esc(title)}</h2><span class="ct">${list.length}</span>${hint ? `<span class="hn">${esc(hint)}</span>` : ""}</div>`;
  if (o.pri) return `<section class="grp pri k-${kcls}">${head}${body}</section>`;
  const open = gopen.has(key) ? gopen.get(key) : !!o.open;
  return `<details class="grp sec k-${kcls}" data-g="${key}"${open ? " open" : ""}><summary>${head}</summary>${body}</details>`;
}

// ---------- 白话说明（markdown 子集，保持原有写法） ----------
function md(src, task) {
  const inline = s => esc(s).replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(/\[([^\]]+)\]\(doc:([^)]+)\)/g, (_, t, f) => `<a href="#/f/${enc(`lines/${task}/${f}`)}">${t}</a>`);
  const out = [];
  let list = null;
  const flush = () => { if (list) out.push(`<${list.tag}>${list.li.join("")}</${list.tag}>`); list = null; };
  for (const line of src.split("\n")) {
    const ul = /^- (.*)/.exec(line), ol = /^\d+\. (.*)/.exec(line), h = /^#{1,3} (.*)/.exec(line);
    if (ul || ol) {
      const tg = ul ? "ul" : "ol";
      if (list?.tag !== tg) { flush(); list = { tag: tg, li: [] }; }
      list.li.push(`<li>${inline((ul || ol)[1])}</li>`);
      continue;
    }
    flush();
    if (h) out.push(`<h4>${inline(h[1])}</h4>`);
    else if (line.trim()) out.push(`<p>${inline(line)}</p>`);
  }
  flush();
  return out.join("");
}

// ---------- 任务的相关文件 ----------
// 文件由 /file?path=<相对数据目录的路径> 给出（服务端只认 lines/<任务>/ 下的任务材料）；#/f/<路径> 是看板里的阅读页
const fileUrl = (p, dl) => `file?path=${enc(p)}${dl ? "&download" : ""}`;
const extOf = p => (/\.([^./]+)$/.exec(p)?.[1] ?? "").toLowerCase();
const TEXT = new Set(["txt", "json", "jsonl", "log", "csv", "tsv", "yaml", "yml", "sh", "sql", "py", "ts", "js", "jq", "xml", "diff", "patch"]);
const IMG = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg"]);
const viewable = p => { const x = extOf(p); return x === "md" || x === "html" || x === "htm" || x === "pdf" || TEXT.has(x) || IMG.has(x); };
const size = n => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
// 产物：事项挂的（artifacts 字段，旧事项来源里写过的文件也并在里面）+ 任务目录里其他文件。事项抽屉和任务的「产物」页用同一套行
const kindIcon = p => (extOf(p) || "file").slice(0, 4).toUpperCase();
function artRow(a, meta = "") {
  const main = a.url ? `<a class="u" href="${esc(a.url)}" target="_blank" rel="noreferrer">${esc(a.name)}</a>`
    : a.path ? (viewable(a.path) ? `<a class="u" href="#/f/${enc(a.path)}">${esc(a.name)}</a>` : `<a class="u" href="${fileUrl(a.path, true)}">${esc(a.name)}</a>`)
    : `<span class="muted" title="文件不在任务材料里或已被删除">${esc(a.ref)}</span>`;
  const dl = a.path ? `<a class="dl" href="${fileUrl(a.path, true)}" title="下载">↓</a>` : "";
  return `<li><span class="ic">${a.url ? "↗" : kindIcon(a.name)}</span>${main}${meta}${dl}</li>`;
}
const fileMeta = f => `<span class="muted mono">${size(f.size)} · ${when(f.mtime)}</span>`;
const fileByPath = (t, p) => t.files.find(f => f.path === p);
function artList(t, i) {
  return `<ul class="files">${i.artifacts.map(a => artRow(a, a.path && fileByPath(t, a.path) ? fileMeta(fileByPath(t, a.path)) : "")).join("")}</ul>`;
}
function filesTab(t) {
  const withArt = t.items.filter(i => i.artifacts.length);
  const mine = new Set(t.items.flatMap(i => i.artifacts.map(a => a.path)).filter(Boolean));
  const rest = t.files.filter(f => !mine.has(f.path));
  if (!withArt.length && !rest.length) return `<p class="empty">这个任务还没有产物。负责 agent 用 tasktable_update 的 artifacts_add 把交付物挂在事项上，就会出现在这里。</p>`;
  return withArt.map(i => `<div class="panel"><h3><button class="lk" data-open="${keyOf(t.name, i.id)}">${esc(i.id)} ${esc(i.title)}</button> ${statusTag(i)} <small class="muted mono">${i.artifacts.length}</small></h3>${artList(t, i)}</div>`).join("")
    + (rest.length ? `<div class="panel"><h3>任务目录里的其他文件 <small class="muted mono">${rest.length}</small> <span class="muted" style="font-weight:400;font-size:12px">没挂在事项上，新的在前</span></h3><ul class="files">${rest.map(f => artRow({ name: f.name, path: f.path }, fileMeta(f))).join("")}</ul></div>` : "");
}
// 事项文字里的数据目录路径变成链接（服务端已认出的才变）
function pathLinks(s) {
  const known = new Map();
  for (const t of everyTask(data)) for (const f of t.files) known.set(f.path, f);
  return esc(s).replace(/(?:~\/|\/|(?<![\w./-])lines\/)[^\s"'`，,；;。、）)」<>|&]+/g, m => {
    const ref = m.replace(/[.:]+$/, "");
    const hit = [...known.keys()].find(p => ref === p || ref.endsWith(`/${p}`));
    return hit ? `<a class="u" href="#/f/${enc(hit)}">${ref}</a>${m.slice(ref.length)}` : m;
  }).replace(/https?:\/\/[^\s<]+/g, u => `<a class="u" href="${u}" target="_blank" rel="noreferrer">${u}</a>`);
}
function fileView(p) {
  const owner = everyTask(data).find(t => t.files.some(f => f.path === p));
  const from = owner ? owner.items.filter(i => i.artifacts.some(a => a.path === p)) : [];
  return `<div class="top"><div class="eyebrow"><a href="#/">总览</a>${owner ? ` / <a href="#/t/${enc(owner.name)}/artifacts">${esc(owner.name)} · 产物</a>` : ""}${from.map(i => ` / <button class="lk" data-open="${keyOf(owner.name, i.id)}">${esc(i.id)} ${esc(cut(i.title, 24))}</button>`).join("")}</div>
    <div class="phead"><div><h1 class="mono" style="font-size:20px">${esc(p.split("/").pop())}</h1><p class="sub mono">${esc(p)}</p></div>
    <div class="pact"><a class="btn" href="${fileUrl(p)}" target="_blank">新标签打开</a><a class="btn" href="${fileUrl(p, true)}">下载</a></div></div></div>
    <div class="body"><div class="fileview" id="fv"><p class="muted">载入中…</p></div></div>`;
}
async function loadFile(p) {
  const el = $("#fv"), x = extOf(p);
  if (IMG.has(x)) { el.innerHTML = `<img src="${fileUrl(p)}" alt="${esc(p)}">`; return; }
  if (x === "html" || x === "htm" || x === "pdf") { el.innerHTML = `<iframe src="${fileUrl(p)}" sandbox title="${esc(p)}"></iframe>`; return; }
  if (!viewable(p)) { el.innerHTML = `<p>这种文件不在看板里显示，<a class="u" href="${fileUrl(p, true)}">下载</a>后用本机程序打开。</p>`; return; }
  const res = await fetch(fileUrl(p), { cache: "no-store" });
  if (!res.ok) { el.innerHTML = `<p class="err">打不开：${res.status === 404 ? "文件不在数据目录里，或已经被删了" : `HTTP ${res.status}`}</p>`; return; }
  const text = await res.text();
  if ($("#fv") !== el) return;
  el.innerHTML = x === "md" ? `<div class="doc">${mdDoc(text)}</div>` : `<pre class="raw">${esc(text)}</pre>`;
}
// 文档用的 markdown：标题、列表、表格、代码块、链接
function mdDoc(src) {
  const inline = s => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a class="u" href="$2" target="_blank" rel="noreferrer">$1</a>')
    .replace(/(^|[\s(（])(https?:\/\/[^\s<)）]+)/g, '$1<a class="u" href="$2" target="_blank" rel="noreferrer">$2</a>');
  const out = [], lines = src.split("\n");
  let list = null;
  const flush = () => { if (list) out.push(`<${list.tag}>${list.li.join("")}</${list.tag}>`); list = null; };
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n];
    if (/^```/.test(line)) {
      flush();
      const code = [];
      while (++n < lines.length && !/^```/.test(lines[n])) code.push(lines[n]);
      out.push(`<pre class="raw">${esc(code.join("\n"))}</pre>`);
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[n + 1] ?? "")) {
      flush();
      const cells = l => l.trim().replace(/^\||\|$/g, "").split("|").map(c => inline(c.trim()));
      const head = cells(line);
      const rows = [];
      n++;
      while (n + 1 < lines.length && /^\s*\|.*\|\s*$/.test(lines[n + 1])) rows.push(cells(lines[++n]));
      out.push(`<table class="t"><tr>${head.map(c => `<th>${c}</th>`).join("")}</tr>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join("")}</tr>`).join("")}</table>`);
      continue;
    }
    const ul = /^\s*[-*] (.*)/.exec(line), ol = /^\s*\d+\. (.*)/.exec(line), h = /^(#{1,4}) (.*)/.exec(line);
    if (ul || ol) {
      const tg = ul ? "ul" : "ol";
      if (list?.tag !== tg) { flush(); list = { tag: tg, li: [] }; }
      list.li.push(`<li>${inline((ul || ol)[1])}</li>`);
      continue;
    }
    flush();
    if (h) out.push(`<h${h[1].length + 1}>${inline(h[2])}</h${h[1].length + 1}>`);
    else if (/^>\s?/.test(line)) out.push(`<blockquote>${inline(line.replace(/^>\s?/, ""))}</blockquote>`);
    else if (line.trim()) out.push(`<p>${inline(line)}</p>`);
  }
  flush();
  return out.join("");
}
const askFor = a => (a.item && a.itemTitle ? `<button class="lk" data-open="${keyOf(a.line, a.item)}" title="在抽屉里看这个事项">对应事项：${esc(a.item)} ${esc(cut(a.itemTitle, 40))}</button>` : `<a href="#/t/${enc(a.line)}">${esc(a.line)}</a>`);
const byWho = a => (a.by === "operator" ? "你答复" : a.by ? `${esc(a.by)} 关闭` : "已关闭");
function askCard(a) {
  const closed = a.state === "closed";
  const ans = closed ? `<div class="ans"><span class="by">${byWho(a)} · ${when(a.closed)}</span>${a.outcome ? esc(a.outcome) : '<span class="muted">（没写答复）</span>'}</div>` : "";
  const meta = `<span class="am"><span>#${a.n}${closed ? "" : " · 回复时用这个编号"}</span><span>提出于 ${when(a.opened)}</span>${askFor(a)}${a.item && a.itemTitle ? `<a href="#/t/${enc(a.line)}">${esc(a.line)}</a>` : ""}${a.detail ? '<span class="go"></span>' : ""}</span>`;
  const opts = (a.options ?? []).map(o => `<li${o.option === a.recommend ? ' class="rec"' : ""}><b>${esc(o.option)}</b> → ${esc(o.consequence)}${o.option === a.recommend ? " <span class=\"tag\">推荐</span>" : ""}</li>`).join("");
  const fields = (a.background ? `<span class="abg">背景：${esc(a.background)}</span>` : "") + (opts ? `<ul class="aop">${opts}</ul>` : "") + (a.recommend ? `<span class="arec">推荐：${esc(a.recommend)}${a.why ? `（${esc(a.why)}）` : ""}</span>` : "");
  const head = `<span class="aq">${esc(a.text)}</span>${fields}${meta}`;
  const cls = closed ? "ask closed" : "ask";
  if (!a.detail) return `<div class="${cls}"><div class="ah">${head}</div>${ans}</div>`;
  const open = gopen.has(`ask${a.n}`) ? gopen.get(`ask${a.n}`) : !closed;
  return `<details class="${cls}" data-g="ask${a.n}"${open ? " open" : ""}><summary>${head}</summary>${ans}<div class="ask-body">${md(a.detail, a.line)}</div></details>`;
}
// 待定栏：和 omp 输入框上方的卡片同源，按任务合并
const pendingBlock = groups => {
  const n = groups.reduce((s, g) => s + g.asks.length, 0);
  if (!n) return "";
  return `<section class="grp pri k-ask pending"><div class="gh"><h2>待定</h2><span class="ct">${n}</span><span class="hn">回复「编号 选项」即可；和 omp 输入框上方的卡片同一份</span></div>${groups.map(g => `<div class="pg"><h3><a href="#/t/${enc(g.task)}">${esc(g.task)}</a>${g.title ? ` <span class="muted">${esc(g.title)}</span>` : ""}<span class="ct">${g.asks.length}</span></h3><div class="asks">${g.asks.map(askCard).join("")}</div></div>`).join("")}</section>`;
};
const answeredBlock = list => {
  if (!list.length) return "";
  const open = gopen.has("answered") ? gopen.get("answered") : true;
  return `<details class="grp sec" data-g="answered"${open ? " open" : ""}><summary><div class="gh"><h2>最近已答</h2><span class="ct">${list.length}</span><span class="hn">找不到的问题在这里；任务页「提问」标签有全部</span></div></summary><div class="asks">${list.map(askCard).join("")}</div></details>`;
};

// ---------- 总览 ----------
const doneCount = d => everyItem(d).filter(i => !isOpen(i)).length;
const VIEWS = [["all", "全部"], ["ask", "待决定"], ["you", "等你"], ["blocked", "卡住"], ["chase", "今天该催"], ["waiting", "等别人"], ["review", "待审查"], ["active", "进行中"], ["done", "已完成"]];
function viewCount(v, items) {
  return v === "done" ? doneCount(data) : v === "all" ? items.length : v === "ask" ? data.asks.length : v === "chase" ? items.filter(due).length : items.filter(i => i.kind === v).length;
}

function homeTop(d) {
  const s = d.summary, items = allItems(d).filter(isOpen);
  // 卡片：主数字是事项数（要你动手的量），上一行小字写它们分属几个任务；「x 个任务的 x 个事项」
  const tile = (v, c, label, desc, k, unit = "事项") => `<button class="tile k-${k}${c.items ? " hot" : ""}${view === v ? " on" : ""}${v === "ask" ? " ask" : ""}" data-view="${v}"><span class="lb">${label}</span><span class="of">${c.tasks} 个任务的</span><span class="n"><b>${c.items}</b><i>个${unit}</i></span><span class="ds">${desc}</span></button>`;
  const need = [s.asks && `${s.asks} 个待决定`, s.you && `${s.you} 项等你`, s.blocked && `${s.blocked} 项卡住`, s.chaseDue && `${s.chaseDue} 项该催`].filter(Boolean);
  const bad = sick(d);
  const tabs = [["todo", "待办", ""], ["map", "进度图", ""], ["tidy", "需要整理", d.tidy.length], ["feeds", "接收与分拣", bad.length || ""], ["log", "动态与已关闭", ""]];
  return `<div class="top">
    <div class="eyebrow">${esc(d.today)} · 总览</div>
    <h1>${need.length ? `现在要你动手：${need.join("、")}` : "现在没有要你动手的事"}</h1>
    <p class="sub">${s.tasks} 个任务在跑，${s.items} 项未关闭；等别人 <b>${s.waiting}</b>，待审查 <b>${s.review}</b>，进行中 <b>${items.filter(i => i.kind === "active").length}</b></p>
    ${bad.length ? `<p class="warn">⚠ 接收程序${bad.map(h => `「${esc(h.label)}」上次成功 ${ago(h.ok_at)}（预期每 ${every(h.every_s)}）`).join("，")}：这段时间的外部消息可能没进来。<a class="u" href="#/feeds">看接收与分拣 →</a></p>` : ""}
    <div class="focus">
      ${tile("ask", s.cards.ask, "待我决定", "问题等你拍板", "ask", "提问")}
      ${tile("you", s.cards.you, "等我", "事项在等你", "you")}
      ${tile("blocked", s.cards.blocked, "卡住", "没人能往下走", "blocked")}
      ${tile("chase", s.cards.chase, "今天该催", "催办日已到", "chase")}
      ${tile("done", s.cards.done, "已完成", `${closedTasks(d).length} 个任务已关闭 · 点开回看`, "done")}
    </div>
    <nav class="tabs">${tabs.map(([k, n, c]) => `<a href="#/${k === "todo" ? "" : k}" class="${rt.tab === k ? "cur" : ""}${k === "feeds" && c ? " al" : ""}">${n}${c !== "" ? `<small>${c}</small>` : ""}</a>`).join("")}</nav></div>`;
}

// 已完成：关闭的任务（点进去是只读存档）和所有已完成、已取消的事项，新的在前，按任务分组
function homeDone(d) {
  const closedItems = everyItem(d).filter(i => !isOpen(i)).sort((a, b) => b.updated.localeCompare(a.updated));
  const tasks = closedTasks(d).map(t => `<a class="dtask" href="#/t/${enc(t.name)}"><span class="nm">${esc(t.name)}</span><span class="ti">${esc(t.title || "")}</span><span class="muted mono">${esc(t.status)} · ${when(t.updated)} · ${t.items.length} 项${artCount(t) ? ` · 产物 ${artCount(t)}` : ""}</span></a>`).join("");
  const by = new Map();
  for (const i of closedItems) (by.get(i.task) ?? by.set(i.task, []).get(i.task)).push(i);
  return `<section class="grp"><div class="gh"><h2>已关闭的任务</h2><span class="ct">${closedTasks(d).length}</span><span class="hn">完成或取消；进去看事项、产物和时间线</span></div>${tasks || '<p class="empty">还没有关闭的任务</p>'}</section>`
    + `<section class="grp"><div class="gh"><h2>已完成和取消的事项</h2><span class="ct">${closedItems.length}</span><span class="hn">点一行看详情和产物</span></div>${[...by].map(([n, l]) => `<details class="tg-grp" ${gopen.get(`d:${n}`) ?? l.length <= 6 ? "open" : ""} data-g="d:${esc(n)}"><summary><a href="#/t/${enc(n)}">${esc(n)}</a> <small class="muted">${l.length}</small></summary>${l.map(i => row(i, { task: false })).join("")}</details>`).join("") || '<p class="empty">还没有关闭的事项</p>'}</section>`;
}

function homeTodo(d) {
  const items = q ? everyItem(d) : allItems(d);
  const open = allItems(d).filter(isOpen);
  const chips = `<div class="bar">${VIEWS.map(([v, n]) => `<button class="f${view === v ? " on" : ""}" data-view="${v}">${n}<small>${viewCount(v, open)}</small></button>`).join("")}${q ? `<button class="f clear" data-act="clearq">搜索「${esc(q)}」× </button>` : ""}</div>`;
  if (q) {
    const r = items.filter(hit).sort((a, b) => Number(isOpen(b)) - Number(isOpen(a)) || byUrgency(a, b));
    return chips + (r.length ? `<section class="grp"><div class="gh"><h2>搜索结果</h2><span class="ct">${r.length}</span><span class="hn">含已关闭事项</span></div>${r.map(i => row(i)).join("")}</section>` : `<p class="empty">没有匹配「${esc(q)}」的事项</p>`);
  }
  if (view === "done") return chips + homeDone(d);
  if (view === "ask") return chips + (d.asks.length ? pendingBlock(d.pending) : `<p class="empty">没有待决定的问题</p>`) + answeredBlock(d.answered);
  if (view !== "all") {
    const list = view === "chase" ? open.filter(due).sort(byUrgency) : open.filter(i => i.kind === view).sort(byUrgency);
    return chips + (list.length ? `<section class="grp">${list.map(i => row(i)).join("")}</section>` : `<p class="empty">这一类现在没有事项<button class="f" data-view="all">看全部</button></p>`) + answeredBlock(d.answered);
  }
  const used = new Set();
  const take = p => open.filter(i => !used.has(i) && p(i)).map(i => (used.add(i), i));
  const blocked = take(i => i.kind === "blocked"), you = take(i => i.kind === "you"), chase = take(due).sort(byUrgency);
  const review = take(i => i.kind === "review"), waiting = take(i => i.kind === "waiting").sort(byUrgency), parked = take(i => i.kind === "parked"), active = take(() => true);
  return chips + pendingBlock(d.pending) + answeredBlock(d.answered)
    + group("blocked", "blocked", "卡住", "不动就一直卡着", blocked, { pri: true })
    + group("you", "you", "等我", "只有你能往下推", you.sort(byUrgency), { pri: true, status: false })
    + group("chase", "chase", "今天该催", "催办日已到，等别人的事", chase, { pri: true, rowK: "chase" })
    + group("review", "review", "待审查", "", review, { open: true })
    + group("waiting", "waiting", "等别人", "催办日未到", waiting, { status: true })
    + group("active", "active", "进行中", "", active, { status: false })
    + group("parked", "parked", "搁置", "有意放着，不在等谁", parked, { status: true })
    + (!blocked.length && !you.length && !chase.length && !d.asks.length ? `<p class="empty">没有要你动手的事，其余事项都在自己的节奏里。</p>` : "");
}

// 需要整理：按子类分组，每条写明该怎么处理。等你、催办已过不在这里（在「等我」「今天该催」）
const TIDY_ORDER = [["badState", "旧写法认不出状态，看板只能按字面猜"], ["waitingGap", "没写清等谁、哪天再看，到期也没人催"], ["idle", "3 天以上没更新"]];
function homeTidy(d) {
  if (!d.tidy.length) return `<p class="empty">没有需要整理的事项</p>`;
  return `<p class="sub" style="margin:0 0 12px">要负责 agent 补写的事项，按问题分组；「怎么处理」一栏就是要它做的。点一行看详情。</p>`
    + TIDY_ORDER.map(([k, hint]) => {
      const l = d.tidy.filter(i => i.tidyKind === k);
      if (!l.length) return "";
      return `<section class="grp"><div class="gh"><h2>${esc(l[0].tidyLabel)}</h2><span class="ct">${l.length}</span><span class="hn">${esc(hint)}</span></div>
        <div class="panel" style="padding:4px 8px"><table class="t"><tr><th>任务</th><th>#</th><th>事项</th><th>现在写的</th><th>问题</th><th>怎么处理</th><th>最后更新</th></tr>${l.map(i => `<tr data-open="${keyOf(i.task, i.id)}"><td class="mono">${esc(i.task)}</td><td class="mono">${esc(i.id)}</td><td>${esc(i.title)}</td><td>${esc(i.status)}</td><td>${i.reasons.map(r => tag("k-chase", r)).join(" ")}</td><td>${esc(i.fix)}</td><td class="mono muted">${when(i.updated)}${i.by ? ` · ${esc(i.by)}` : ""}</td></tr>`).join("")}</table></div></section>`;
    }).join("");
}

function homeLog(d) {
  return `<div class="two"><div class="panel"><h3>最近远端写入 <small class="muted mono">最多 30 条</small></h3><ul class="tl">${d.actions.map(a => `<li><span class="when">${when(a.ts)}</span><span><span class="muted">${esc(a.line ?? "—")}</span> ${esc(a.type ? `${a.type} ${a.target ?? ""}` : a.summary)}</span></li>`).join("") || "<li>（无）</li>"}</ul></div>
    <div class="panel"><h3>已关闭任务 <small class="muted mono">${d.closed.length}</small></h3><ul class="tl">${d.closed.map(t => `<li><span class="when">${when(t.updated)}</span><span>${esc(t.name)} <span class="muted">${esc(t.title)} · ${esc(t.status)}</span></span></li>`).join("") || "<li>（无）</li>"}</ul></div></div>`;
}

// ---------- 接收与分拣 ----------
// 接收程序的健康：state 由服务端按 health.ts 判（late = 超过 2.5 倍间隔，down = 输入框上方也会报的故障）
const HSTATE = { ok: ["正常", "done"], partial: ["有报错", "chase"], late: ["迟了", "you"], down: ["故障", "blocked"] };
const ago = ts => {
  if (!ts) return "从没有";
  const m = Math.max(0, Math.round((Date.now() - new Date(ts)) / 6e4));
  return m < 1 ? "刚刚" : m < 90 ? `${m} 分钟前` : m < 2880 ? `${Math.round(m / 60)} 小时前` : `${Math.round(m / 1440)} 天前`;
};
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
    <span class="ha mono" title="${esc(h.ok_at ?? "")}">${ago(h.ok_at)}</span>
    <span class="he mono">每 ${every(h.every_s)}</span>
    <span class="hs">${h.state === "ok" ? `<span class="muted">${label}</span>` : tag(`k-${k}`, label)}</span>
    ${h.error ? `<div class="herr">最近的错${h.error_since ? `（从 ${when(h.error_since)} 起）` : ""}：${esc(h.error)}</div>` : ""}</div>`;
}

// 分拣类别：拦下的只记在分拣记录里；其余三类照样送达，理由作为 note 带进主会话
const TCAT = [["irrelevant", "拦下", "parked"], ["unsure", "存疑 · 已送", "you"], ["task", "可能归任务 · 已送", "active"], ["relevant", "相关 · 已送", "waiting"], ["unsorted", "未分拣 · 已送", "blocked"]];
const TCAT_OF = Object.fromEntries(TCAT.map(([c, n, k]) => [c, { n, k }]));
let tcat = "all";
let triageMore = { rows: [], more: true, loading: false, head: "" };
let triageReset = false; // 首屏有了新记录：翻过的旧页已作废（偏移变了会漏行），提示重新往前翻
const triageKey = r => `${r.at}|${r.who}|${r.href ?? r.summary}`;
const triageHay = r => `${r.who} ${r.where} ${r.summary} ${r.reason} ${r.task ?? ""} ${r.link ?? ""}`.toLowerCase();

function triageRow(r) {
  const c = TCAT_OF[r.category];
  const known = r.task && everyTask(data).some(t => t.name === r.task);
  const task = r.task ? (known ? `<a class="tk mono" href="#/t/${enc(r.task)}">→ ${esc(r.task)}</a>` : `<span class="tk mono">→ ${esc(r.task)}</span>`) : "";
  return `<div class="trg k-${c.k} c-${r.category}">
    <span class="when mono">${when(r.at)}</span>
    <span class="tc">${tag(`k-${c.k}`, c.n)}${task}</span>
    <div class="tb"><div class="t1"><b>${esc(r.who)}</b><span class="muted">${esc(r.where)}</span>${r.href ? ext(r.href, "原消息 ↗") : ""}</div>
    <div class="ts">${esc(r.summary)}</div><div class="tr">${esc(r.reason)}</div></div></div>`;
}

function gapsBlock(d) {
  const list = d.tasks.flatMap(t => (d.monitors.tasks[t.name]?.watch ?? []).filter(w => w.why).map(w => ({ ...w, task: t.name })));
  const all = d.tasks.reduce((n, t) => n + (d.monitors.tasks[t.name]?.watch.length ?? 0), 0);
  const pend = list.filter(w => w.observed).length;
  const open = gopen.has("gaps") ? gopen.get("gaps") : pend > 0;
  const hint = `${d.tasks.length} 个任务登记了 ${all} 项，${all - list.length} 项有程序在盯${pend ? `，<b class="due">${pend} 项还没下发给接收程序</b>` : ""}`;
  if (!list.length) return `<section class="grp sec"><div class="gh"><h2>没人盯的外部输入</h2><span class="ct">0</span><span class="hn">${hint}</span></div></section>`;
  return `<details class="grp sec" data-g="gaps"${open ? " open" : ""}><summary><div class="gh"><h2>没人盯的外部输入</h2><span class="ct">${list.length}</span><span class="hn">${hint}</span></div></summary>
    <div class="panel" style="padding:4px 8px"><table class="t"><tr><th>任务</th><th>类型</th><th>登记的</th><th>为什么没程序盯</th></tr>${list.map(w => `<tr><td class="mono"><a href="#/t/${enc(w.task)}/watch">${esc(w.task)}</a></td><td class="mono muted">${esc(w.kind)}</td><td>${ext(w.href, w.text)}</td><td class="${w.observed ? "due" : "muted"}">${esc(w.why)}</td></tr>`).join("")}</table></div></details>`;
}

function homeFeeds(d) {
  const m = d.monitors, src = m.sources;
  const has = (on, name, off = "未配置") => `<span class="${on ? "" : "muted"}">${name} ${on ? "✓" : off}</span>`;
  const health = m.health.length ? m.health.map(h => healthRow(h, m.late)).join("") : `<p class="empty">state/health/ 下还没有任何接收程序报到。常驻服务没起，或者还没装。</p>`;
  const rows = [...m.triage.rows, ...triageMore.rows];
  const seen = new Set(), uniq = rows.filter(r => { const k = triageKey(r); return !seen.has(k) && seen.add(k); });
  const hitQ = uniq.filter(r => !q || triageHay(r).includes(q.toLowerCase()));
  const shown = hitQ.filter(r => tcat === "all" || r.category === tcat);
  const chips = `<div class="bar">${[["all", "全部", hitQ.length], ...TCAT.map(([c, n]) => [c, n, hitQ.filter(r => r.category === c).length])].map(([c, n, k]) => `<button class="f${tcat === c ? " on" : ""}" data-tcat="${c}">${n}<small>${k}</small></button>`).join("")}${q ? `<button class="f clear" data-act="clearq">搜索「${esc(q)}」× </button>` : ""}<span class="muted" style="margin-left:auto;font-size:12px">按 <kbd>/</kbd> 搜人名、频道、摘要</span></div>`;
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

const mmBox = (id, title, sub, t) => `<div class="mmwrap"><div class="cap"><h2>${title}</h2><span>${sub}</span></div><div class="mm" data-mm="${esc(id)}"><div class="mm-load">图表载入中…</div></div>${legend(t, true)}</div>`;

function home(d) {
  const body = rt.tab === "map" ? mmBox("global", "全局进度：任务 → 事项状态", "线越粗事项越多；点任务名进入该任务", null) : rt.tab === "tidy" ? homeTidy(d) : rt.tab === "log" ? homeLog(d) : rt.tab === "feeds" ? homeFeeds(d) : homeTodo(d);
  return homeTop(d) + `<div class="body">${body}</div>`;
}

// ---------- 任务页 ----------
const reviewHtml = (title, r) => `<div class="panel"><h3>${esc(title)} <span class="verdict ${r.verdict}">${r.verdict === "pass" ? "通过" : "不通过"}</span> <small class="muted mono">${esc(r.by)} ${when(r.at)}</small></h3><details ${r.verdict === "pass" ? "" : "open"}><summary class="muted" style="cursor:pointer">核对过的${r.findings ? " · 有发现" : ""}</summary><pre class="ev">${esc(r.evidence || "（没写）")}</pre>${r.findings ? `<h3 style="margin-top:10px">发现</h3><pre class="ev">${esc(r.findings)}</pre>` : ""}</details></div>`;

function card(i, t) {
  const key = keyOf(t.name, i.id);
  const it = { ...i, task: t.name };
  return `<div class="card k-${i.kind}${sel === key ? " sel" : ""}" data-open="${key}" tabindex="0"><div class="c1"><span class="id">${esc(i.id)}</span><span class="tt">${esc(i.title)}</span></div>${i.next ? `<div class="nx">${esc(i.next)}</div>` : ""}${dueTag(it) || i.pr || (i.waitingOn && i.kind === "waiting") ? `<div class="ft">${dueTag(it)}${i.kind === "waiting" && i.waitingOn ? tag("k-waiting", `等 ${i.waitingOn}`) : ""}${prTag(it)}</div>` : ""}</div>`;
}

function boardTab(t) {
  const items = t.items.filter(hit);
  const cols = [["blocked", true], ["you", true], ["waiting"], ["review"], ["active"]].map(([k, hot]) => {
    const l = items.filter(i => i.kind === k).sort(byUrgency);
    return l.length ? `<section class="col k-${k}${hot ? " hotc" : ""}"><h3><i class="i"></i>${LABEL[k]}<small>${l.length}</small></h3>${l.map(i => card(i, t)).join("")}</section>` : "";
  }).join("");
  const closed = items.filter(i => !isOpen(i)).sort((a, b) => b.updated.localeCompare(a.updated));
  const closedCol = closed.length ? (showClosed ? `<section class="col k-done"><h3><i class="i"></i>已关闭<small>${closed.length}</small></h3>${closed.map(i => card(i, t)).join("")}<button class="btn toggle" data-act="closed">收起 ▴</button></section>` : `<section class="col fold"><button class="btn toggle" data-act="closed">已关闭 ${closed.length} 项 ▸</button></section>`) : "";
  return cols || closedCol ? `<div class="kan">${cols}${closedCol}</div>` : `<p class="empty">${q ? `没有匹配「${esc(q)}」的事项` : "这个任务还没有事项"}</p>`;
}

function infoTab(t) {
  const reviews = [t.review && reviewHtml("整个任务", t.review), ...t.items.filter(i => i.review).map(i => reviewHtml(`${i.id} ${i.title}`, i.review))].filter(Boolean).join("");
  return `<div class="two"><div>
    <div class="panel"><h3>目标</h3><p>${esc(t.goal || "（无）")}</p><h3>完成判据</h3><p>${esc(t.doneWhen || "（无）")}</p></div>
    <div class="panel"><h3>已定 <small class="muted mono">${t.decisions.length}</small></h3><ul class="tl">${t.decisions.map(x => `<li><span class="when">${esc(x.date)}</span><span>${esc(x.text)}</span></li>`).join("") || "<li>（无）</li>"}</ul></div></div>
    <div>${reviews || `<div class="panel"><h3>审查记录</h3><p class="muted">（无）</p></div>`}</div></div>`;
}
const logTab = t => `<div class="panel"><ul class="tl">${t.timeline.map(e => `<li><span class="when">${when(e.ts)}</span><span>${esc(evText(e))}</span></li>`).join("") || "<li>（无）</li>"}</ul></div>`;

function evText(e) {
  switch (e.kind) {
    case "item": return `事项 ${e.id}${e.title ? ` ${e.title}` : ""}${e.state || e.status ? ` → ${e.status || e.state}` : ""}${e.waiting_on ? `（等 ${e.waiting_on}）` : ""}${e.next ? `；下一步：${e.next}` : ""}${e.by ? ` · ${e.by}` : ""}`;
    case "inbox": return `外部消息：${e.who ?? ""} @ ${e.where ?? ""}`;
    case "unrecorded": return `⚠ ${e.agent ?? ""} 交回「${e.handback ?? ""}」时没更新任务表`;
    case "task": return `任务${e.status ? ` → ${e.status}` : " 登记/更新"}${e.agent ? `（负责 ${e.agent}）` : ""}`;
    case "decision": return `决定：${e.text}`;
    case "review": return `审查${e.item ? ` ${e.item}` : "整个任务"}：${e.verdict === "pass" ? "通过" : "不通过"}（${e.by}）`;
    case "ask": return `提问 #${e.n}：${e.text}`;
    case "ask_close": return `提问 #${e.n} 关闭${e.outcome ? `：${e.outcome}` : ""}`;
    case "action": return `远端写入：${e.type ? `${e.type} ${e.target ?? ""}` : e.summary}`;
    case "correction": return `纠正 #${e.n}：${e.text}`;
    default: return e.kind;
  }
}

function asksTab(t) {
  const l = [...t.askLog].sort((a, b) => Number(a.state === "closed") - Number(b.state === "closed") || b.n - a.n);
  if (!l.length) return `<p class="empty">这个任务还没有提过问题</p>`;
  const o = l.filter(a => a.state === "open");
  return `<div class="asks">${l.map(askCard).join("")}</div>${o.length ? "" : '<p class="muted" style="margin-top:12px">没有待决定的；上面是已答的。</p>'}`;
}

function detail(d) {
  const t = everyTask(d).find(x => x.name === rt.task);
  if (!t) return `<div class="body"><p class="err">没有这个任务「${esc(rt.task)}」。</p><p><a href="#/">回总览</a></p></div>`;
  const base = `#/t/${enc(t.name)}`;
  const tabs = [["board", "看板", ""], ["map", "进度图", ""], ["asks", "提问", t.askLog.length], ["artifacts", "产物", artCount(t)], ["watch", "外部输入", t.watch.length], ["info", "背景与审查", ""], ["log", "时间线", t.timeline.length]];
  const body = rt.tab === "map" ? mmBox(`task:${t.name}`, "事项进度流程", "卡点 → 进行中 → 待审查 → 完成；点事项看详情", t) : rt.tab === "asks" ? asksTab(t) : rt.tab === "artifacts" ? filesTab(t) : rt.tab === "watch" ? watchTab(t) : rt.tab === "info" ? infoTab(t) : rt.tab === "log" ? logTab(t) : boardTab(t);
  const open = t.items.filter(isOpen);
  const rv = t.review ? (t.review.verdict === "pass" ? '<b class="verdict pass">通过</b>' : '<b class="verdict fail">不通过</b>') : "无";
  return `<div class="top">
    <div class="eyebrow"><a href="#/">总览</a> / ${esc(t.name)}</div>
    <div class="phead"><div><h1>${esc(t.title || t.name)}</h1>
      <p class="sub">状态 <b>${esc(t.status)}</b>${t.closed ? " <span class=\"tag plain\">已关闭 · 只读存档</span>" : ""} · 负责 <span class="mono">${esc(t.agent || "（无）")}</span> · 任务审查 ${rv} · 最近更新 ${when(t.updated)}</p></div>
      <div class="pact"><a class="btn" href="#/s/${enc(t.name)}">一屏摘要</a><button class="btn" data-copy="${esc(t.name)}">复制给同事</button></div></div>
    ${t.unrecorded ? `<p class="warn">⚠ ${esc(t.unrecorded.agent)} ${when(t.unrecorded.at)} 交回「${esc(t.unrecorded.handback)}」时没更新任务表；下次它更新事项后这条消失</p>` : ""}
    <div class="prog">${bigBar(t)}<b>${t.progress.closed}/${t.items.length}</b><span class="muted">已关闭 · 未关闭 ${open.length}${t.asks.length ? ` · 待决定 #${t.asks.join(" #")}` : ""}</span></div>
    <div style="margin-top:8px">${legend(t)}</div>
    <nav class="tabs">${tabs.map(([k, n, c]) => `<a href="${base}${k === "board" ? "" : "/" + k}" class="${rt.tab === k ? "cur" : ""}">${n}${c !== "" ? `<small>${c}</small>` : ""}</a>`).join("")}</nav></div>
    <div class="body">${body}</div>`;
}

// ---------- 一屏摘要（截图用） ----------
function shareText(t, today) {
  const open = t.items.filter(isOpen);
  const n = k => open.filter(i => i.kind === k).length;
  const lines = [`*${t.title || t.name}*（${t.name}）`, `进度：事项 ${t.progress.closed}/${t.items.length} 已关闭；进行中 ${n("active")}，等别人 ${n("waiting")}，待审查 ${n("review")}，卡住 ${n("blocked")}`];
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
  const t = everyTask(d).find(x => x.name === rt.task);
  if (!t) return `<div class="shotpage"><p class="err">没有未关闭的任务「${esc(rt.task)}」。</p><p><a href="#/">回总览</a></p></div>`;
  const open = t.items.filter(isOpen);
  return `<div class="shotpage"><div class="shot">
    <div class="eyebrow">${esc(t.name)} · 任务摘要</div><h1>${esc(t.title || t.name)}</h1>
    <div class="prog">${bigBar(t)}<b>${t.progress.closed}/${t.items.length}</b><span class="muted">已关闭 · 未关闭 ${open.length}</span></div>
    <div style="margin-top:8px">${legend(t)}</div>
    <table class="t">${open.map(i => `<tr><td>${esc(i.title)}</td><td>${statusTag(i)}</td><td>${esc(i.next)}</td><td class="mono">${i.chase ? (due(i) ? `<span class="due">${esc(i.chase)}</span>` : esc(i.chase)) : ""}</td></tr>`).join("")}</table>
    ${t.decisions.length ? `<h3>最近定下的</h3><ul class="tl">${t.decisions.slice(-3).reverse().map(x => `<li><span class="when">${esc(x.date)}</span><span>${esc(x.text)}</span></li>`).join("")}</ul>` : ""}
    <p class="muted mono" style="text-align:right;margin:12px 0 0">数据 ${esc(d.today)} · 生成 ${when(d.generated)}</p></div>
    <p><button class="btn" data-copy="${esc(t.name)}">复制给同事</button> <a class="btn" href="#/t/${enc(t.name)}">详情 →</a></p>
    <pre id="share">${esc(shareText(t, d.today))}</pre></div>`;
}

// ---------- 侧栏 ----------
function side(d) {
  const trow = t => {
    const c = t.counts;
    const badges = [t.asks.length && tag("solid k-ask", `决定 ${t.asks.length}`), c.blocked && tag("k-blocked", `卡住 ${c.blocked}`), c.you && tag("k-you", `等你 ${c.you}`), t.chaseDue && tag("k-chase", `催 ${t.chaseDue}`)].filter(Boolean).join("");
    return `<a class="trow${rt.page === "t" && rt.task === t.name ? " cur" : ""}${heat(t) ? "" : " quiet"}" href="#/t/${enc(t.name)}"><div class="l1"><span class="nm">${esc(t.name)}</span><span class="pg">${t.progress.closed}/${t.items.length}</span></div><div class="ti">${esc(t.title || t.agent || "")}</div>${mini(t)}${badges ? `<div class="bd">${badges}</div>` : ""}</a>`;
  };
  const hot = d.tasks.filter(t => heat(t)).sort((a, b) => heat(b) - heat(a)), quiet = d.tasks.filter(t => !heat(t));
  return `<a class="side-all${rt.page === "home" ? " cur" : ""}" href="#/">全部任务<small>${d.summary.tasks} 个 · ${d.summary.items} 项</small></a>
    ${hot.length ? `<div class="side-h">要你动手 · ${hot.length}</div>${hot.map(trow).join("")}` : ""}
    ${quiet.length ? `<div class="side-h">其余 · ${quiet.length}</div>${quiet.map(trow).join("")}` : ""}
    <p class="hint">按 <kbd>?</kbd> 看快捷键</p>`;
}

// ---------- 抽屉 ----------
function drawer() {
  const e = sel && idx.get(sel);
  const el = $("#drawer");
  el.hidden = !e;
  if (!e) { el.innerHTML = ""; return; }
  const { i, t } = e;
  const tidy = t.tidy.find(x => x.id === i.id);
  const hist = t.history[i.id] ?? [];
  const src = (i.source ?? "").split(/\s*[;；]\s*/).filter(Boolean);
  const kv = [
    ["任务", `<a class="u" href="#/t/${enc(t.name)}">${esc(t.name)}</a> <span class="muted">· ${esc(t.agent || "无负责 agent")}</span>`],
    i.waitingOn && ["等谁", esc(i.waitingOn)],
    i.chase && ["催办", `<span class="${due(i) ? "due" : ""}">${esc(i.chase)}${isOpen(i) ? ` · ${dueText(i)}` : ""}</span>`],
    i.pr && ["PR", link(i.pr)],
    src.length && ["来源", src.map(pathLinks).join("<br>")],
    ["更新", `${when(i.updated)}${i.by ? ` · ${esc(i.by)}` : ""}`],
    tidy && ["需要整理", `${tag("k-chase", tidy.tidyLabel)} ${tidy.reasons.map(r => esc(r)).join("；")}<br>${esc(tidy.fix)}`],
  ].filter(Boolean);
  el.innerHTML = `<div class="dr-h"><span class="mono muted">${esc(t.name)} / ${esc(i.id)}</span>${statusTag(i)}<button class="ghost x" data-act="close" title="关闭 (Esc)">×</button></div>
    <div class="dr-b"><h2>${esc(i.title)}</h2>
    <dl class="kv">${kv.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>
    ${i.next ? `<h4>下一步 / 现状</h4><div class="next">${pathLinks(i.next)}</div>` : ""}
    ${i.artifacts.length ? `<h4>产物 · ${i.artifacts.length}</h4>${artList(t, i)}` : ""}
    ${i.review ? `<h4>审查</h4>${reviewHtml(`${i.id}`, i.review)}` : ""}
    ${(t.askLog.filter(a => a.item === i.id)).length ? `<h4>挂在这个事项上的提问</h4><div class="asks">${t.askLog.filter(a => a.item === i.id).map(askCard).join("")}</div>` : ""}
    <h4>修改历史 · ${hist.length}</h4>
    <ul class="tl">${hist.map(h => `<li><span class="when">${when(h.ts)}</span><span>${esc(evText(h))}</span></li>`).join("") || "<li>（无）</li>"}</ul></div>`;
}

// ---------- mermaid ----------
const hex = h => [1, 3, 5].map(n => parseInt(h.slice(n, n + 2), 16));
const mix = (fg, bg, a) => "#" + hex(fg).map((v, n) => Math.round(v * a + hex(bg)[n] * (1 - a)).toString(16).padStart(2, "0")).join("");
const qt = s => String(s ?? "").replace(/[#"<>&]/g, c => ({ "#": "#35;", '"': "#quot;", "<": "#lt;", ">": "#gt;", "&": "#amp;" }[c]));
const cut = (s, n) => (s.length > n ? s.slice(0, n) + "…" : s);

function mmDefs() {
  const panel = cssv("--panel"), ink = cssv("--ink"), red = cssv("--blocked");
  const out = KINDS.map(([k]) => {
    const c = cssv(`--${k}`), f = mix(c, panel, .17);
    return `classDef ${k} fill:${f},stroke:${c},color:${ink},stroke-width:1.5px\nclassDef ${k}D fill:${f},stroke:${red},color:${ink},stroke-width:3px`;
  });
  out.push(`classDef task fill:${cssv("--panel-2")},stroke:${cssv("--ink-2")},color:${ink},stroke-width:1.5px`);
  out.push(`classDef tkHot fill:${cssv("--panel-2")},stroke:${ink},color:${ink},stroke-width:3px`);
  out.push(`classDef none fill:transparent,stroke:${cssv("--line-2")},color:${cssv("--muted")},stroke-dasharray:4 3`);
  return out.join("\n");
}

function taskMap(t) {
  const refs = {}, L = ["flowchart LR", mmDefs()];
  let n = 0;
  const node = (i, cls) => {
    const id = `n${n++}`;
    refs[id] = { key: keyOf(t.name, i.id) };
    const sub = i.waitingOn && i.kind === "waiting" ? `<br/>等 ${cut(i.waitingOn, 12)}` : due(i) ? `<br/>${dueText(i)}` : "";
    L.push(`  ${id}["<b>${qt(i.id)}</b> ${qt(cut(i.title, 17))}${qt(sub).replace(/#lt;br\/#gt;/g, "<br/>")}"]:::${cls}${due(i) && cls !== "done" ? "D" : ""}`);
  };
  const open = t.items.filter(isOpen);
  const grp = (k, title, list) => {
    if (!list.length) return null;
    L.push(`subgraph g_${k}["${title} · ${list.length}"]`);
    L.push("direction TB");
    list.slice(0, 6).forEach(i => node(i, k));
    if (list.length > 6) L.push(`  more_${k}["…另有 ${list.length - 6} 项"]:::none`);
    L.push("end");
    return `g_${k}`;
  };
  const sorted = k => open.filter(i => i.kind === k).sort(byUrgency);
  L.push(`T["<b>${qt(t.name)}</b><br/>${t.progress.closed}/${t.items.length} 已关闭"]:::task`);
  const src = ["blocked", "you", "waiting"].map(k => grp(k, LABEL[k], sorted(k))).filter(Boolean);
  let act = grp("active", "进行中", sorted("active"));
  if (!act) { L.push(`g_active["进行中 · 0"]:::none`); act = "g_active"; }
  let rev = grp("review", "待审查", sorted("review"));
  if (!rev) { L.push(`g_review["待审查 · 0"]:::none`); rev = "g_review"; }
  const closed = t.items.filter(i => !isOpen(i)).sort((a, b) => b.updated.localeCompare(a.updated));
  const dn = closed.filter(i => i.kind === "done");
  const cx = closed.length - dn.length;
  const doneLines = dn.slice(0, 5).map(i => `${qt(i.id)} ${qt(cut(i.title, 16))}`).join("<br/>") + (dn.length > 5 ? `<br/>…另有 ${dn.length - 5} 项` : "") || "（还没有完成的事项）";
  L.push(`g_done["<b>完成 · ${dn.length}</b>${cx ? ` <small>另有 ${cx} 项取消</small>` : ""}<br/>${doneLines}"]:::${dn.length ? "done" : "none"}`);
  const links = [];
  const edge = s => links.push(s);
  (src.length ? src : [act]).forEach(g => edge(`T --> ${g}`));
  if (src.length) src.forEach(g => edge(`${g} -.->|解除后| ${act}`));
  edge(`${act} ==> ${rev}`);
  edge(`${rev} ==> g_done`);
  L.push(...links.map(s => `  ${s}`));
  return { code: L.join("\n"), refs };
}

function globalMap(d) {
  const refs = {}, L = ["flowchart LR", mmDefs()];
  const order = ["blocked", "you", "waiting", "review", "active", "done"];
  [...d.tasks].sort((x, y) => heat(y) - heat(x)).forEach((t, a) => {
    const hot = t.asks.length || t.counts.blocked || t.counts.you || t.chaseDue;
    refs[`h${a}`] = { task: t.name };
    L.push(`  h${a}["<b>${qt(cut(t.name, 24))}</b><br/>${t.progress.closed}/${t.items.length} 已关闭${t.asks.length ? ` · 待决定 ${t.asks.length}` : ""}"]:::${hot ? "tkHot" : "task"}`);
    let prev = `h${a}`;
    order.filter(k => t.counts[k]).forEach(k => {
      const id = `n${a}_${k}`;
      refs[id] = { task: t.name };
      const dueN = k === "waiting" || k === "you" ? t.items.filter(i => i.kind === k && due(i)).length : 0;
      L.push(`  ${id}["<b>${LABEL[k]}</b> ${t.counts[k]}${dueN ? `<br/>其中 ${dueN} 项该催` : ""}"]:::${k}${dueN ? "D" : ""}`, `  ${prev} --> ${id}`);
      prev = id;
    });
  });
  return { code: L.join("\n"), refs };
}

const mmCache = new Map();
let mmLib, mmSeq = 0;
const mmLoad = () => (mmLib ??= new Promise((ok, no) => {
  const s = Object.assign(document.createElement("script"), { src: "vendor/mermaid.min.js", onload: ok, onerror: () => no(new Error("读不到 vendor/mermaid.min.js")) });
  document.head.append(s);
}).then(() => {
  const mm = globalThis.mermaid;
  const g = cssv;
  mm.initialize({
    startOnLoad: false, securityLevel: "strict", theme: "base",
    themeVariables: {
      darkMode: true, background: g("--panel"), fontFamily: g("--sans"), fontSize: "14px",
      primaryColor: g("--panel-2"), primaryTextColor: g("--ink"), primaryBorderColor: g("--line-2"),
      secondaryColor: g("--panel-2"), tertiaryColor: g("--bg-2"), lineColor: g("--muted"),
      textColor: g("--ink-2"), nodeTextColor: g("--ink"), titleColor: g("--ink-2"),
      clusterBkg: g("--bg-2"), clusterBorder: g("--line"), edgeLabelBackground: g("--panel"),
    },
    flowchart: { curve: "basis", htmlLabels: true, nodeSpacing: 16, rankSpacing: 56, padding: 10, useMaxWidth: false },
  });
  return mm;
}));

async function paintMaps() {
  for (const el of $$(".mm[data-mm]")) {
    const id = el.dataset.mm;
    const b = id === "global" ? globalMap(data) : taskMap(everyTask(data).find(t => t.name === id.slice(5)) ?? { name: "", items: [], progress: {}, counts: {} });
    let hit = mmCache.get(b.code);
    if (!hit) {
      try {
        const mm = await mmLoad();
        const rid = `mm${++mmSeq}`;
        const { svg } = await mm.render(rid, b.code);
        hit = { svg, refs: b.refs };
        mmCache.set(b.code, hit);
      } catch (e) {
        $$("[id^=dmm]").forEach(x => x.remove());
        el.innerHTML = `<div class="mm-fail">图表渲染失败：${esc(e.message ?? e)}<details><summary>图表源码</summary><pre>${esc(b.code)}</pre></details></div>`;
        continue;
      }
    }
    if (!el.isConnected) continue;
    el.innerHTML = hit.svg;
    el.dataset.ready = "1";
    el._refs = hit.refs;
  }
}

// ---------- 渲染 ----------
function parseRoute() {
  const p = location.hash.replace(/^#\/?/, "").split("/");
  if (p[0] === "s") return { page: "s", task: dec(p[1] ?? "") };
  if (p[0] === "f") return { page: "f", path: dec(p.slice(1).join("/")) };
  if (p[0] === "t") return { page: "t", task: dec(p[1] ?? ""), tab: p[2] || "board" };
  return { page: "home", tab: ["map", "tidy", "feeds", "log"].includes(p[0]) ? p[0] : "todo" };
}

function paint(keep) {
  const main = $("#main"), body = $(".body", main), y = keep && body ? body.scrollTop : 0;
  const sy = $("#side").scrollTop;
  rt = parseRoute();
  document.body.classList.toggle("shotmode", rt.page === "s");
  $("#side").innerHTML = rt.page === "s" ? "" : side(data);
  main.innerHTML = rt.page === "s" ? summary(data) : rt.page === "f" ? fileView(rt.path) : rt.page === "t" ? detail(data) : home(data);
  if (rt.page === "f") loadFile(rt.path);
  const nb = $(".body", main);
  if (nb) nb.scrollTop = y;
  $("#side").scrollTop = sy;
  drawer();
  paintMaps();
}

async function load(keep) {
  try {
    const res = await fetch("data.json", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = await res.json();
    // 分拣记录按「离文件尾多少条」翻页：首屏变了（来了新记录），旧页的偏移就对不上，清掉让用户重新翻，不留漏行
    const rows0 = data.monitors.triage.rows, head = `${rows0.length}|${rows0[0] ? triageKey(rows0[0]) : ""}`;
    if (triageMore.head && triageMore.head !== head && triageMore.rows.length) { triageMore = { rows: [], more: true, loading: false, head }; triageReset = true; }
    else triageMore.head = head;
  } catch (e) {
    $("#main").innerHTML = `<div class="body"><p class="err">读不到任务表数据：${esc(e.message)}</p></div>`;
    return;
  }
  idx = index(data);
  if (sel && !idx.has(sel)) sel = null;
  // 顶栏状态点：接收程序整体健康，点开是「接收与分拣」
  const bad = sick(data), warn = data.monitors.health.some(h => h.state === "partial");
  const gen = $("#gen");
  const none = !data.monitors.health.length; // 刚启动、健康文件还没写出：不能当正常
  gen.className = `chip${none ? " warn" : bad.some(h => h.state === "down") ? " bad" : bad.length ? " late" : warn ? " warn" : ""}`;
  gen.textContent = `${none ? "等待接收程序报到" : bad.length ? `${bad.map(h => h.label).join("、")} 异常` : warn ? "接收有报错" : "接收正常"} · ${when(data.generated)}`;
  paint(keep);
}

// ---------- 交互 ----------
async function copy(text) {
  try { await navigator.clipboard.writeText(text); } catch {
    const ta = Object.assign(document.createElement("textarea"), { value: text });
    document.body.append(ta); ta.select(); document.execCommand("copy"); ta.remove();
  }
  $("#gen").textContent = "已复制，可以粘进 Slack";
}
function setSel(key, open) {
  sel = key;
  $$("[data-open]").forEach(e => e.classList.toggle("sel", e.dataset.open === key));
  if (open || !$("#drawer").hidden) drawer();
  if (key) $(`[data-open="${CSS.escape(key)}"]`)?.scrollIntoView({ block: "nearest" });
}
function move(dir) {
  const rows = $$("#main .row[data-open], #main .card[data-open], #main tr[data-open]");
  if (!rows.length) return;
  const at = rows.findIndex(e => e.dataset.open === sel);
  setSel(rows[Math.max(0, Math.min(rows.length - 1, at < 0 ? (dir > 0 ? 0 : rows.length - 1) : at + dir))].dataset.open);
}
function setView(v) { view = view === v && v !== "all" ? "all" : v; q = ""; $("#q").value = ""; if (rt.page !== "home" || rt.tab !== "todo") location.hash = "#/"; else paint(false); }
function showHelp(on) {
  const h = $("#help");
  h.hidden = !on;
  if (on) h.innerHTML = `<div class="box"><h2>快捷键</h2><dl>
    <dt><kbd>/</kbd></dt><dd>搜索事项、任务、下一步</dd><dt><kbd>j</kbd> <kbd>k</kbd></dt><dd>在事项列表里下移 / 上移</dd>
    <dt><kbd>Enter</kbd></dt><dd>打开选中事项的详情抽屉</dd><dt><kbd>Esc</kbd></dt><dd>关抽屉 / 清搜索 / 关帮助</dd>
    <dt><kbd>1</kbd>–<kbd>7</kbd></dt><dd>切换当前页的标签</dd><dt><kbd>h</kbd></dt><dd>回总览</dd>
    <dt><kbd>c</kbd></dt><dd>任务页：复制给同事的文字</dd><dt><kbd>?</kbd></dt><dd>这个帮助</dd></dl></div>`;
}

document.addEventListener("click", e => {
  const t = e.target;
  if (t.closest("#help .box")) return;
  if (!$("#help").hidden) return showHelp(false);
  const copyName = t.closest("[data-copy]")?.dataset.copy;
  if (copyName) { const tk = data?.tasks.find(x => x.name === copyName); if (tk) copy(shareText(tk, data.today)); return; }
  const act = t.closest("[data-act]")?.dataset.act;
  if (act === "close") return setSel(null, true);
  if (act === "help") return showHelp(true);
  if (act === "closed") { showClosed = !showClosed; return paint(true); }
  if (act === "clearq") { q = ""; $("#q").value = ""; return paint(true); }
  if (act === "tmore") return loadMoreTriage();
  const tc = t.closest("[data-tcat]")?.dataset.tcat;
  if (tc) { tcat = tc; return paint(true); }
  const v = t.closest("[data-view]")?.dataset.view;
  if (v) return setView(v);
  const mmNode = t.closest(".mm .node");
  if (mmNode) {
    const ref = $(".mm", mmNode.closest(".mmwrap"))._refs?.[/flowchart-(\w+?)-\d+/.exec(mmNode.id)?.[1]];
    if (ref?.task) location.hash = `#/t/${enc(ref.task)}`;
    else if (ref?.key) setSel(ref.key, true);
    return;
  }
  const o = t.closest("[data-open]");
  if (o && !t.closest("a")) setSel(o.dataset.open, true);
});
document.addEventListener("toggle", e => { const g = e.target.dataset?.g; if (g) gopen.set(g, e.target.open); }, true);
// 进文件页或文件页签时重拉一次数据：文件列表以磁盘为准，不用等下一次轮询
window.addEventListener("hashchange", () => (/^#\/(f\/|t\/[^/]+\/artifacts)/.test(location.hash) ? load(false) : paint(false)));
$("#q").addEventListener("input", e => {
  q = e.target.value.trim();
  if (q && (rt.page === "home" ? rt.tab !== "todo" && rt.tab !== "feeds" : true)) { location.hash = "#/"; return; }
  paint(true);
});
document.addEventListener("keydown", e => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
  if (e.key === "Escape") {
    if (!$("#help").hidden) return showHelp(false);
    if (typing) { if (e.target.value) { q = ""; e.target.value = ""; paint(true); } e.target.blur(); return; }
    if (sel) return setSel(null, true);
    return;
  }
  if (typing) return;
  if (e.key === "/") { e.preventDefault(); $("#q").focus(); }
  else if (e.key === "?") showHelp($("#help").hidden);
  else if (e.key === "j") move(1);
  else if (e.key === "k") move(-1);
  else if (e.key === "Enter" && sel && e.target.closest?.("[data-open]") !== null || (e.key === "Enter" && sel && document.activeElement === document.body)) setSel(sel, true);
  else if (e.key === "h") location.hash = "#/";
  else if (e.key === "c" && rt.page === "t") $("[data-copy]")?.click();
  else if (/^[1-7]$/.test(e.key)) $$(".tabs a")[Number(e.key) - 1]?.click();
});

// 任务表或任务材料一变就重画（打开着的文件页也重新载入），保留滚动位置。初始版本在页面加载时先取，头一个轮询周期内的改动也能发现
const currentVersion = async () => (await fetch("version", { cache: "no-store" })).text();
let version = currentVersion().catch(() => undefined);
setInterval(async () => {
  try {
    const v = await currentVersion();
    const old = await version;
    if (old !== undefined && v !== old) load(true);
    version = v;
  } catch {}
}, 5000);
rt = parseRoute();
load(false);
