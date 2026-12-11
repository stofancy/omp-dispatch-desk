import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindTask, boundTask, directSessionOf, unbindTask } from "./binding";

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

test("按任务反查直连会话；任务已被另一个会话绑定时拒绝，原绑定不动", () => {
	expect(directSessionOf("A", dir)).toBeUndefined(); // 绑定目录还不存在
	expect(bindTask("s1", "A", dir)).toBeUndefined();
	expect(directSessionOf("A", dir)).toBe("s1");
	expect(bindTask("s1", "A", dir)).toBeUndefined(); // 同一个会话重绑同一个任务
	expect(bindTask("s2", "A", dir)).toBe("s1");
	expect(boundTask("s2", dir)).toBeUndefined();
	expect(readdirSync(dir)).toEqual(["s1.txt"]);
	// 别的任务不受影响；任务名只按整名比
	expect(bindTask("s2", "A 的子任务", dir)).toBeUndefined();
	expect([directSessionOf("A", dir), directSessionOf("A 的子任务", dir), directSessionOf("B", dir)]).toEqual(["s1", "s2", undefined]);
	// 改绑让出原任务，解绑后别的会话可以接手
	expect(bindTask("s2", "B", dir)).toBeUndefined();
	expect(directSessionOf("A 的子任务", dir)).toBeUndefined();
	expect(bindTask("s2", "A", dir)).toBe("s1");
	expect(boundTask("s2", dir)).toBe("B");
	unbindTask("s1", dir);
	expect(directSessionOf("A", dir)).toBeUndefined();
	expect(bindTask("s2", "A", dir)).toBeUndefined();
	expect(directSessionOf("A", dir)).toBe("s2");
});

test("反查认得含路径分隔符的会话 ID，跳过不是绑定文件的东西", () => {
	bindTask("../s1", "A", dir);
	writeFileSync(join(dir, "%zz.txt"), "A\n"); // 解不出会话 ID 的文件名
	writeFileSync(join(dir, "notes.md"), "A\n");
	expect(directSessionOf("A", dir)).toBe("../s1");
	expect(bindTask("s2", "A", dir)).toBe("../s1");
});
