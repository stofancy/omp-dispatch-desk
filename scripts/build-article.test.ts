import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { buildArticle, FLOW_OPTIONS, FLOW_SOURCE, FLOW_TARGET, SOURCE, TARGET } from "./build-article";

// 改了文章却忘了重新生成网页版，线上就会和 GitHub 上的 Markdown 对不上
test("docs/article.html 和文章的 Markdown 同步（不一致就跑 bun scripts/build-article.ts）", () => {
	expect(readFileSync(TARGET, "utf8")).toBe(buildArticle(readFileSync(SOURCE, "utf8")));
	expect(readFileSync(FLOW_TARGET, "utf8")).toBe(buildArticle(readFileSync(FLOW_SOURCE, "utf8"), FLOW_OPTIONS));
});

test("docs/information-flow.html 的相对 Markdown 链接均已改写为站点或 GitHub 地址", () => {
	const html = readFileSync(FLOW_TARGET, "utf8");
	expect(html).toContain('href="./article.html"');
	const unresolved = [...html.matchAll(/href="([^"]+\.md(?:#[^"]*)?)"/gi)]
		.map((m) => m[1])
		.filter((href) => !/^https?:\/\//i.test(href));
	expect(unresolved).toEqual([]);
});
