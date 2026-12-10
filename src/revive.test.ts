import { expect, test } from "bun:test";
import { drift, parseModel, spawnedModel } from "./revive";

test("叫醒时换回派出时的模型：取最后一条 session_init 的 resolvedModel，带思考档", () => {
	// 12-10 ReservedTimeout 的真实形状：派出时 opus:medium，叫醒后 omp 按 task 角色选成 sonnet
	const entries = [{ type: "session", resolvedModel: undefined }, { type: "session_init", resolvedModel: "anthropic/claude-opus-5-5:medium" }, { type: "message" }];
	const want = spawnedModel(entries)!;
	expect(want).toEqual({ provider: "anthropic", id: "claude-opus-5-5", level: "medium" });
	expect(drift(want, { provider: "anthropic", id: "claude-sonnet-5-5" }, "medium")).toEqual({ model: true, level: false });
	expect(drift(want, { provider: "anthropic", id: "claude-opus-5-5" }, "high")).toEqual({ model: false, level: true });
	expect(drift(want, { provider: "anthropic", id: "claude-opus-5-5" }, "medium")).toEqual({ model: false, level: false });
});

test("没有 session_init 或写法不认识：不动模型", () => {
	expect(spawnedModel([{ type: "message" }])).toBeUndefined();
	expect(parseModel("not a model")).toBeUndefined();
	expect(parseModel("anthropic/claude-opus-5-5")).toEqual({ provider: "anthropic", id: "claude-opus-5-5" });
});
