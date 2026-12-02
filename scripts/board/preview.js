// 看板内和独立阅读页共用同一套预览；文件原字节只从受限的 /file 路由读取。
"use strict";
globalThis.DispatchPreview = (() => {
  const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const file = (path, option = "") => `/file?path=${encodeURIComponent(path)}${option && `&${option}`}`;
  const page = path => `/preview?path=${encodeURIComponent(path)}`;
  const suffix = path => (/\.([^./]+)$/.exec(path)?.[1] ?? "").toLowerCase();
  const images = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg"]);
  const frames = new Set(["html", "htm", "pdf"]);
  const load = src => new Promise((yes, no) => {
    const script = Object.assign(document.createElement("script"), { src, onload: yes, onerror: () => no(new Error(`无法加载 ${src}`)) });
    document.head.append(script);
  });
  let markedLib, mermaidLib, sequence = 0;
  const marked = () => (markedLib ??= load("/vendor/marked.min.js").then(() => globalThis.marked));
  const mermaid = () => (mermaidLib ??= load("/vendor/mermaid.min.js").then(() => {
    const mm = globalThis.mermaid;
    const g = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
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

  const safePath = (href, path) => {
    const base = new URL("https://artifact.invalid/");
    base.pathname = path.split("/").map(encodeURIComponent).join("/");
    try {
      const link = new URL(href, base);
      if (link.origin !== base.origin) return;
      const target = decodeURIComponent(link.pathname.slice(1));
      if (target.startsWith("lines/")) return { target, hash: link.hash };
    } catch {}
  };
  async function markdown(text, path) {
    const lib = await marked();
    const parser = new lib.Marked({ gfm: true });
    parser.use({ renderer: {
      html({ text }) { return esc(text); },
      link({ href, tokens, title }) {
        const label = this.parser.parseInline(tokens);
        const tip = title ? ` title="${esc(title)}"` : "";
        if (href.startsWith("#")) return `<a href="${esc(href)}" data-preview-anchor${tip}>${label}</a>`;
        const local = safePath(href, path);
        const target = local ? page(local.target) + local.hash : /^(https?:\/\/|mailto:)/i.test(href) ? href : "";
        return target ? `<a href="${esc(target)}" target="_blank" rel="noreferrer"${tip}>${label}</a>` : label;
      },
      image({ href, title, text }) {
        const local = safePath(href, path);
        if (local && images.has(suffix(local.target))) return `<img src="${file(local.target)}" alt="${esc(text)}"${title ? ` title="${esc(title)}"` : ""}>`;
        return /^https?:\/\//i.test(href) ? `<a href="${esc(href)}" target="_blank" rel="noreferrer">${esc(text || "外部图片")} ↗</a>` : esc(text);
      },
    } });
    const doc = Object.assign(document.createElement("article"), { className: "doc", innerHTML: parser.parse(text) });
    const headings = new Map();
    for (const h of doc.querySelectorAll("h1,h2,h3,h4,h5,h6")) {
      const slug = h.textContent.trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M}_ -]/gu, "").replace(/\s+/g, "-");
      if (!slug) continue;
      let id = slug, n = 1;
      while (headings.has(id)) id = `${slug}-${n++}`;
      h.dataset.previewHeading = id;
      headings.set(id, h);
    }
    doc.addEventListener("click", event => {
      const a = event.target.closest("a[data-preview-anchor]");
      if (!a) return;
      event.preventDefault(); // 不改看板用来导航的 hash
      jump(doc, a.hash);
    });
    return doc;
  }
  function jump(doc, hash) {
    try {
      const name = decodeURIComponent(hash.slice(1));
      if (name) [...doc.querySelectorAll("[data-preview-heading]")].find(h => h.dataset.previewHeading === name)?.scrollIntoView();
    } catch {}
  }
  async function diagrams(doc) {
    for (const code of doc.querySelectorAll('pre > code[class~="language-mermaid" i]')) {
      const pre = code.parentElement;
      const id = `artifactDiagram${++sequence}`;
      try {
        // 文档不能改 Mermaid 的站点配置。图作为图片展示，不执行 SVG 内的链接或脚本。
        const source = code.textContent.replace(/^\s*---\r?\n[\s\S]*?\r?\n---\s*\r?\n/, "").replace(/%%\{[\s\S]*?\}%%/g, "");
        const mm = await mermaid();
        if (!pre.isConnected) return;
        const { svg } = await mm.render(id, source);
        if (!pre.isConnected) return;
        const img = Object.assign(document.createElement("img"), { alt: "Mermaid 图表", className: "preview-diagram" });
        const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
        try {
          img.src = url;
          await img.decode();
          pre.replaceWith(img);
        } finally {
          URL.revokeObjectURL(url);
        }
      } catch {
        document.getElementById(`d${id}`)?.remove();
        if (pre.isConnected) pre.before(Object.assign(document.createElement("p"), { className: "muted", textContent: "Mermaid 图表未能渲染，以下保留源码。" }));
      }
    }
  }
  async function revision(path) {
    const res = await fetch(file(path, "meta"), { cache: "no-store" });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }
  class Unpreviewable extends Error {}
  function mount(root, path, hash = "") {
    const content = root.querySelector(".preview-content");
    const button = root.querySelector(".preview-update");
    let shown, unavailable, retry = false, checking = false, reading = false;
    const draw = async () => {
      if (reading || !root.isConnected) return;
      reading = true;
      button.disabled = true;
      let version;
      try {
        const metadata = await revision(path);
        version = metadata?.version ?? null;
        if (version === null) throw new Unpreviewable("文件不在任务材料里，或已被删除");
        const x = suffix(path);
        let next;
        if (images.has(x)) {
          next = Object.assign(document.createElement("img"), { src: file(path, `v=${encodeURIComponent(version)}`), alt: path });
        } else if (frames.has(x)) {
          next = Object.assign(document.createElement("iframe"), { src: file(path, `v=${encodeURIComponent(version)}`), title: path });
          if (x !== "pdf") next.setAttribute("sandbox", "");
        } else {
          if (metadata.size > 10 * 1024 * 1024) throw new Unpreviewable("文本超过 10 MiB，请下载后打开");
          const res = await fetch(file(path), { cache: "no-store" });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const bytes = new Uint8Array(await res.arrayBuffer());
          // Windows 工具可能输出带 BOM 的 UTF-16；其他文本按 UTF-8 读。
          const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le"
            : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
          const text = new TextDecoder(encoding).decode(bytes);
          if (text.includes("\0")) throw new Unpreviewable("此文件是二进制，无法用纯文本预览；请点「下载」");
          next = x === "md" || x === "markdown"
            ? await markdown(text, path)
            : Object.assign(document.createElement("pre"), { className: "raw", textContent: text });
        }
        if (!root.isConnected) return;
        const scroll = root.closest(".body") ?? document.scrollingElement;
        const y = scroll.scrollTop;
        content.replaceChildren(next);
        scroll.scrollTop = y;
        if (hash) { jump(next, hash); hash = ""; }
        if (next.matches(".doc")) void diagrams(next);
        shown = version;
        unavailable = undefined;
        retry = false;
        button.hidden = true;
      } catch (err) {
        if (!root.isConnected) return;
        retry = !(err instanceof Unpreviewable);
        unavailable = retry ? undefined : version;
        if (shown === undefined) {
          content.replaceChildren(Object.assign(document.createElement("p"), { className: "err", textContent: `打不开：${err.message}` }));
          if (!retry) shown = version;
        }
        // 临时失败不算已显示这版，也不能让同版本的轮询盖掉重试入口。
        button.hidden = !retry && (shown === version || shown === undefined);
        button.textContent = retry ? `载入失败 · 点击重试（${err.message}）` : err.message;
      } finally {
        reading = false;
        button.disabled = unavailable !== undefined;
      }
    };
    button.addEventListener("click", draw);
    void draw();
    return { async check() {
      if (checking || reading || !root.isConnected) return;
      checking = true;
      try {
        const current = (await revision(path))?.version ?? null;
        if (reading || !root.isConnected) return;
        if ((retry && current !== null) || current === unavailable) return;
        retry = false;
        button.hidden = current === shown;
        button.textContent = current === null ? "文件已移除 · 当前预览保留" : "文件有新版本 · 点击载入";
        button.disabled = current === null;
      } catch {} finally { checking = false; }
    } };
  }
  const shell = '<button class="btn preview-update" type="button" hidden></button><div class="preview-content"><p class="muted">载入中…</p></div>';
  return { file, page, mount, shell, mermaid };
})();

const standalone = document.querySelector("[data-artifact-preview]");
if (standalone) {
  const path = new URL(location.href).searchParams.get("path") ?? "";
  const name = path.split("/").pop() || "产物";
  document.title = `${name} · 产物预览`;
  document.querySelector("#artifact-name").textContent = name;
  document.querySelector("#artifact-path").textContent = path;
  document.querySelector("#artifact-download").href = DispatchPreview.file(path, "download");
  standalone.innerHTML = DispatchPreview.shell;
  const reader = DispatchPreview.mount(standalone, path, location.hash);
  setInterval(() => reader.check(), 5000);
}
