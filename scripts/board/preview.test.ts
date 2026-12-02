// 用真实预览脚本跑共享控制器。只替换文件请求和少量 DOM 接口，验证同版本轮询与重试。
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const script = readFileSync(new URL("./preview.js", import.meta.url), "utf8");
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

function fixture() {
	let version = "v1";
	let body = () => new Response("旧内容");
	let reload = async () => {};
	const document = {
		querySelector: () => null,
		createElement: (tag: string) => ({ matches: (selector: string) => tag === selector }),
		scrollingElement: { scrollTop: 145 },
	};
	const content = {
		child: { textContent: "" },
		replaceChildren(next: { textContent: string }) { this.child = next; },
	};
	const button = {
		hidden: true,
		disabled: false,
		textContent: "",
		addEventListener(_event: string, listener: typeof reload) { reload = listener; },
	};
	const root = {
		isConnected: true, closest: () => null,
		querySelector: (s: string) => s === ".preview-content" ? content : button,
	};
	const scope = {
		document, URL, TextDecoder, Uint8Array, encodeURIComponent,
		fetch: async (url: string) => url.endsWith("&meta") ? Response.json({ version, size: 24 }) : body(),
	};
	runInNewContext(script, scope);
	const { DispatchPreview } = scope as typeof scope & { DispatchPreview: { mount: (root: unknown, path: string) => { check(): Promise<void> } } };
	return { document, content, button, start: () => DispatchPreview.mount(root, "lines/P/artifact.somo"),
		setVersion: (v: string) => { version = v; }, setBody: (next: typeof body) => { body = next; }, reload: () => reload() };
}

test("初次内容请求失败，同版本轮询保留重试入口；重试后恢复预览", async () => {
	const f = fixture();
	f.setBody(() => new Response("暂时不可用", { status: 503 }));
	const reader = f.start();
	await settle();
	expect(f.content.child.textContent).toContain("HTTP 503");
	expect(f.button.hidden).toBe(false);
	await reader.check();
	expect(f.button.textContent).toContain("点击重试");
	expect(f.button.disabled).toBe(false);
	f.setBody(() => new Response("已恢复"));
	await f.reload();
	expect(f.content.child.textContent).toBe("已恢复");
	expect(f.button.hidden).toBe(true);
});

test("更新文件载入失败保留正文和滚动；重试成功后才替换", async () => {
	const f = fixture();
	const reader = f.start();
	await settle();
	const original = f.content.child;
	f.setVersion("v2");
	f.setBody(() => new Response("暂时不可用", { status: 503 }));
	await reader.check();
	expect(f.button.textContent).toContain("点击载入");
	await f.reload();
	await reader.check();
	expect(f.content.child).toBe(original);
	expect(f.document.scrollingElement.scrollTop).toBe(145);
	expect(f.button.textContent).toContain("点击重试");
	f.setBody(() => new Response("新内容"));
	await f.reload();
	expect(f.content.child.textContent).toBe("新内容");
	expect(f.document.scrollingElement.scrollTop).toBe(145);
});

test("未知后缀识别带 BOM 的 Windows UTF-16 文本，二进制仍提示手动下载", async () => {
	const f = fixture();
	f.setBody(() => new Response(new Uint8Array([0xff, 0xfe, 0x41, 0, 0x0a, 0])));
	const reader = f.start();
	await settle();
	expect(f.content.child.textContent).toBe("A\n");
	f.setVersion("v2");
	f.setBody(() => new Response(new Uint8Array([1, 0, 2])));
	await reader.check();
	await f.reload();
	await reader.check();
	expect(f.content.child.textContent).toBe("A\n");
	expect(f.button.textContent).toContain("二进制");
	expect(f.button.disabled).toBe(true);
});
