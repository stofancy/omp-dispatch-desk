import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const script = readFileSync(new URL("./app.js", import.meta.url), "utf8");
const captureScroll = runInNewContext(script + "\n;captureScroll", {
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
