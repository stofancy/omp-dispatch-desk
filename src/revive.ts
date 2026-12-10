// 负责 agent 叫醒后的模型：派出时插件在 before_subagent_spawn 里定了模型（主会话的或 owner_model），omp 把它记在会话的
// session_init.resolvedModel，但不记成「按次指定的模型」。omp 重启后叫醒它时按 agent 的角色（task）重新选模型，
// 就从派出时的 opus 掉到 task 角色配的 sonnet。这里在叫醒那一刻（before_agent_start，reason=revive）把模型和思考档换回派出时那个。
export interface ModelRef { provider: string; id: string; level?: string }

// "anthropic/claude-opus-5-5:medium" → { provider, id, level }
export function parseModel(s: unknown): ModelRef | undefined {
	if (typeof s !== "string") return undefined;
	const m = /^([^/\s]+)\/([^:\s]+)(?::([a-z]+))?$/.exec(s.trim());
	return m ? { provider: m[1], id: m[2], ...(m[3] ? { level: m[3] } : {}) } : undefined;
}

// 派出时定下的模型：会话里最后一条 session_init 的 resolvedModel
export function spawnedModel(entries: ReadonlyArray<{ type?: string; resolvedModel?: unknown }>): ModelRef | undefined {
	for (let i = entries.length - 1; i >= 0; i--) if (entries[i].type === "session_init") return parseModel(entries[i].resolvedModel);
	return undefined;
}

// 要不要换回：模型不同，或思考档不同
export function drift(want: ModelRef, now: { provider?: string; id?: string } | undefined, level: unknown): { model: boolean; level: boolean } {
	return { model: now?.provider !== want.provider || now?.id !== want.id, level: !!want.level && level !== want.level };
}


// 与 OMP 19.4.9 的 getSessionLocalModelChange 一致，只看当前分支最后一次模型切换。
export function hasLocalModelChange(branch: readonly { type?: string; role?: unknown }[]): boolean {
	const last = branch.findLast(e => e.type === "model_change");
	return last?.role === "temporary" || last?.role === "prewalk";
}
