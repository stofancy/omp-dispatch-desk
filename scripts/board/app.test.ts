import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const script = readFileSync(new URL("./app.js", import.meta.url), "utf8");
const { captureScroll, renderTaskCost } = runInNewContext(script + `
  ;({ captureScroll, renderTaskCost: tc => {
    costData = { available: true, tasks: [tc] };
    return taskCostTab({ name: tc.task });
  } })`, {
	document: { addEventListener() {}, querySelector: () => ({ addEventListener() {} }) },
	window: { addEventListener() {} },
	location: { hash: "#/" },
	setInterval() {},
	fetch: () => new Promise(() => {}),
});

type Card = { open?: string; scrollAsk?: string; y: number; hidden?: boolean };
function scrollBody(scrollTop: number, cards: Card[]) {
	const body = {
		scrollTop,
		clientHeight: 200,
		getBoundingClientRect: () => ({ top: 100 }),
		querySelectorAll: () => cards.map(({ y, hidden, ...dataset }) => ({
			dataset,
			getBoundingClientRect: () => {
				const top = 100 + y - body.scrollTop;
				return { top, bottom: top + (hidden ? 0 : 80), height: hidden ? 0 : 80 };
			},
		})),
	};
	return body;
}

test("多张提问卡关联同一事项时，刷新保留正在读的提问卡", () => {
	const cards = [{ scrollAsk: "1", y: 20 }, { scrollAsk: "2", y: 260 }, { scrollAsk: "3", y: 450 }]
		.map(card => ({ ...card, open: "P/T1" }));
	const restore = captureScroll(scrollBody(280, cards));
	const sameLayout = scrollBody(0, cards);
	restore(sameLayout);
	expect(sameLayout.scrollTop).toBe(280);
	const insertedAbove = scrollBody(0, cards.map(card => ({ ...card, y: card.y + 60 })));
	restore(insertedAbove);
	expect(insertedAbove.scrollTop).toBe(340);
});

test("唯一事项移位时跟随；消失、折叠或有重复时保留像素位置", () => {
	const row = { open: "P/T1", y: 260 };
	const restore = captureScroll(scrollBody(280, [row]));
	const moved = scrollBody(0, [{ ...row, y: 410 }]);
	restore(moved);
	expect(moved.scrollTop).toBe(430);
	for (const cards of [[], [{ ...row, y: 410, hidden: true }], [row, { ...row, y: 410 }]]) {
		const updated = scrollBody(0, cards);
		restore(updated);
		expect(updated.scrollTop).toBe(280);
	}
});

test("任务开销按页面精度显示分摊后的次数、金额、时长和 Token", () => {
	const tokens = { input: 38.400000000000006, output: 0, cacheRead: 0, cacheWrite: 0 };
	const bucket = { usd: 1.9200000000000002, sideUsd: 0.1, calls: 5.399999999999999, sideCalls: 0.3999999999999999, failed429: 0, genSec: 38.400000000000006, tokens };
	const html = renderTaskCost({
		task: "A", total: bucket, byRole: { owner: bucket, helpers: bucket, reviewers: bucket, mainShare: bucket },
		wallSec: 120, byModel: [], timing: { modelSec: bucket.genSec, toolSec: 0, userSec: 0 },
	});
	expect(html).toContain("含附带 $0.10（0.4 次）");
	expect(html).toContain("5.4 次 · 生成 38s");
	expect(html).toContain("输入 38.4");
	expect(html).toContain("$1.92");
	expect(html).not.toContain("5.399999999999999");
	expect(html).not.toContain("38.400000000000006");
});
