import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindTask, boundTask, unbindTask } from "./binding";

let root: string;
let dir: string;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "dispatch-binding-"));
	dir = join(root, "state", "bindings");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("每个会话单独存盘，绑定、改绑和解绑互不影响", () => {
	expect(boundTask("s1", dir)).toBeUndefined();
	expect(boundTask(undefined, dir)).toBeUndefined();
	bindTask("s1", "A", dir);
	bindTask("s2", "任务 B", dir);
	expect([boundTask("s1", dir), boundTask("s2", dir)]).toEqual(["A", "任务 B"]);
	expect(readdirSync(dir).sort()).toEqual(["s1.txt", "s2.txt"]);
	expect(readFileSync(join(dir, "s2.txt"), "utf8")).toBe("任务 B\n");
	bindTask("s1", "C", dir);
	expect(boundTask("s1", dir)).toBe("C");
	unbindTask("s1", dir);
	unbindTask("never-bound", dir);
	expect(readdirSync(dir)).toEqual(["s2.txt"]);
	expect([boundTask("s1", dir), boundTask("s2", dir)]).toEqual([undefined, "任务 B"]);
	expect(boundTask("constructor", dir)).toBeUndefined();
	writeFileSync(join(dir, "s2.txt"), "\n");
	expect(boundTask("s2", dir)).toBeUndefined();
});

test("含路径分隔符的会话 ID 各自存进绑定目录", () => {
	bindTask("../s1", "A", dir);
	bindTask(".._s1", "B", dir);
	expect(readdirSync(dir).sort()).toEqual(["..%2Fs1.txt", ".._s1.txt"]);
	expect([boundTask("../s1", dir), boundTask(".._s1", dir)]).toEqual(["A", "B"]);
});
