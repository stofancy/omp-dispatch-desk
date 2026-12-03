import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const script = readFileSync(new URL("./app.js", import.meta.url), "utf8");
const loadApp = (entry: string) => runInNewContext(`${script}\n;${entry}`, {
	document: { addEventListener() {}, querySelector: () => ({ addEventListener() {} }) },
	window: { addEventListener() {} },
	location: { hash: "#/" },
	setInterval() {},
	fetch: () => new Promise(() => {}),
});
const captureScroll = loadApp("captureScroll");

test("总览分布按任务数画色带，不把同一任务的多个提问算成多个任务", () => {
	const render = loadApp(`(snapshot, filter) => {
		data = snapshot;
		tasks = new Map(snapshot.tasks.map(t => [t.name, t]));
		flt = filter;
		return pageNow();
	}`);
	const task = (name: string, ball: string) => ({
		name, ball, updated: "", items: [], outputs: [], counts: {}, progress: { closed: 0 },
		mine: { n: 0, asks: [], items: [] },
	});
	const snapshot = {
		today: "2026-12-03", generated: "2026-12-03T00:00:00Z", answered: [], actions: [],
		monitors: { tasks: {} },
		tasks: [
			{
				...task("A", "you"), mine: { n: 2, asks: [1, 2], items: [] },
				askLog: [{ n: 1, text: "先核对材料？" }, { n: 2, text: "今天发布？" }],
			},
			task("B", "none"), task("C", "none"),
		],
		stats: {
			open: 3, shut: 0, today: [], blocked: [], chase: [], review: [], odd: [],
			balls: { you: ["A"], us: [], them: [], none: ["B", "C"] },
			you: { n: 2, asks: 2, items: 0, tasks: [{ task: "A", asks: [1, 2], items: [] }] },
			holds: { you: { d: 2, v: 1 }, others: [], idle: 0 },
		},
	};
	const all = render(snapshot, null);
	expect(all).toContain('没关的任务 <b class="tot">3</b> 个');
	expect(all).toContain('data-flt="you" aria-pressed="false">有事等你<b>1</b>个');
	expect(all).toContain('data-flt="them" aria-pressed="false">等别人<b>0</b>个');
	expect(all.match(/class="s-\w+" style="flex:\d+"/g)).toEqual(['class="s-you" style="flex:1"', 'class="s-none" style="flex:2"']);
	expect(all).toContain('data-holdgo="你"');
	const filtered = render(snapshot, "none");
	expect(filtered).toContain('data-flt="none" aria-pressed="true">没人推<b>2</b>个');
	expect(filtered).toContain('class="band b-none"');
	expect(filtered).not.toContain('class="band b-you"');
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
