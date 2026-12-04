import { expect, test } from "bun:test";
import { pollTakesOver } from "./handoff";

const NOW = 1_800_000_000;
test("pollTakesOver: 频道有游标且 thread 在回看范围内才交给轮询；没游标、父帖太老、读不到游标都由推送直送", () => {
	const cursors = { C1: "1" };
	expect([
		pollTakesOver(cursors, "C1", undefined, NOW),
		pollTakesOver(cursors, "C1", String(NOW - 86400), NOW),
		pollTakesOver(cursors, "C1", String(NOW - 8 * 86400), NOW),
		pollTakesOver(cursors, "C2", undefined, NOW),
		pollTakesOver(undefined, "C1", undefined, NOW),
	]).toEqual([true, true, false, false, false]);
});
