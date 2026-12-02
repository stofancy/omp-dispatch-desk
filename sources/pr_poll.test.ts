// GitHub 事件过滤：评论、改动请求照推；approve 不直接推，凑齐可合并才推一次。
import { expect, test } from "bun:test";

function py(code: string): unknown {
	const r = Bun.spawnSync(["python3", "-c", `import json, sys, os, tempfile\nos.environ["DISPATCH_DESK_HOME"] = tempfile.mkdtemp()\nopen(os.environ["DISPATCH_DESK_HOME"] + "/config.json", "w").write("{}")\nsys.path.insert(0, ${JSON.stringify(import.meta.dir)})\nfrom pr_poll import *\n${code}`]);
	if (r.exitCode) throw new Error(r.stderr.toString());
	return JSON.parse(r.stdout.toString());
}

test("wanted_hit: 评论和改动请求推；approve、空正文的 COMMENTED 外壳、DISMISSED 不推", () => {
	expect(py(`print(json.dumps([wanted_hit("comment", "x"), wanted_hit("review comment", "x"), wanted_hit("review CHANGES_REQUESTED", ""), wanted_hit("review COMMENTED", "总体意见"), wanted_hit("review COMMENTED", ""), wanted_hit("review APPROVED", "lgtm"), wanted_hit("review DISMISSED", "")]))`))
		.toEqual([true, true, true, true, false, false, false]);
});

test("ready_to_merge: 要求审查的看 reviewDecision=APPROVED 且无冲突；没要求审查的看 mergeable", () => {
	expect(py(`print(json.dumps([ready_to_merge({"reviewDecision": "APPROVED", "mergeable": "MERGEABLE"}), ready_to_merge({"reviewDecision": "APPROVED", "mergeable": "CONFLICTING"}), ready_to_merge({"reviewDecision": "REVIEW_REQUIRED", "mergeable": "MERGEABLE"}), ready_to_merge({"reviewDecision": "", "mergeable": "MERGEABLE"}), ready_to_merge({"reviewDecision": None, "mergeable": "UNKNOWN"}), ready_to_merge({"reviewDecision": "CHANGES_REQUESTED", "mergeable": "MERGEABLE"})]))`))
		.toEqual([true, false, false, true, false, false]);
});
