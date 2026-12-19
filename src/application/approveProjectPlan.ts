import { ProjectState, Task } from "../domain/models";
import { assertValidPlan, reconcileTaskReadiness } from "../domain/services/dependencyGraph";
import { AppError } from "../util/errors";
import { AppContext } from "./appContext";

export async function approveProjectPlan(
  ctx: AppContext,
  planVersion?: number
): Promise<ProjectState> {
  const state = ctx.requireState();
  const targetPlan =
    planVersion !== undefined
      ? state.plans.find((p) => p.version === planVersion)
      : [...state.plans].sort((a, b) => b.version - a.version)[0];

  if (!targetPlan) {
    throw new AppError("NOT_FOUND", "No project plan found to approve.");
  }

  assertValidPlan(targetPlan, state.tasks);

  const now = new Date().toISOString();
  const updatedPlans = state.plans.map((p) => {
    if (p.id === targetPlan.id) {
      return { ...p, status: "approved" as const, approvedAt: p.approvedAt ?? now };
    }
    if (p.status === "approved") {
      return { ...p, status: "superseded" as const };
    }
    return p;
  });

  const reconciledTasks = reconcileTaskReadiness(state.tasks, now);

  return ctx.saveState({
    ...state,
    project: {
      ...state.project,
      activePlanVersion: targetPlan.version,
      updatedAt: now,
    },
    plans: updatedPlans,
    tasks: reconciledTasks,
  });
}

export async function updateTaskInPlan(
  ctx: AppContext,
  taskId: string,
  updates: {
    title?: string;
    description?: string;
    rationale?: string;
    prerequisites?: string[];
    acceptanceCriteria?: Array<{ id: string; description: string; required: boolean }>;
  }
): Promise<ProjectState> {
  const state = ctx.requireState();
  const existing = state.tasks.find((t) => t.id === taskId);
  if (!existing) {
    throw new AppError("NOT_FOUND", `Task '${taskId}' not found.`);
  }

  const now = new Date().toISOString();
  const updatedTask: Task = {
    ...existing,
    title: updates.title !== undefined ? updates.title.trim() : existing.title,
    description: updates.description !== undefined ? updates.description.trim() : existing.description,
    rationale: updates.rationale !== undefined ? updates.rationale.trim() : existing.rationale,
    prerequisites: updates.prerequisites ?? existing.prerequisites,
    acceptanceCriteria: updates.acceptanceCriteria ?? existing.acceptanceCriteria,
    updatedAt: now,
  };

  const nextTasks = reconcileTaskReadiness(
    state.tasks.map((t) => (t.id === taskId ? updatedTask : t)),
    now
  );

  const latestPlan =
    state.plans.find((p) => p.version === state.project.activePlanVersion) ?? state.plans[state.plans.length - 1];
  if (latestPlan) {
    assertValidPlan(latestPlan, nextTasks);
  }

  return ctx.saveState({
    ...state,
    project: { ...state.project, updatedAt: now },
    tasks: nextTasks,
  });
}
