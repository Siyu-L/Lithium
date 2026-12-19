import { ProjectState } from "../domain/models";
import {
  blockTaskTransition,
  reopenTaskTransition,
  startTaskTransition,
} from "../domain/services/taskStateMachine";
import { AppContext } from "./appContext";

export async function startTask(
  ctx: AppContext,
  taskId: string,
  options: { overridePrerequisites?: boolean } = {}
): Promise<ProjectState> {
  const workspaceRoot = ctx.requireWorkspaceRoot();
  const state = ctx.requireState();
  const now = new Date().toISOString();

  // Capture a baseline checkpoint for this task so later diffs are scoped cleanly
  const latestCheckpoint = [...state.checkpoints].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const startingCheckpoint = await ctx.checkpointManager.createCheckpoint({
    projectId: state.project.id,
    workspaceRoot,
    status: "diagnostic",
    taskId,
    parentCheckpointId: latestCheckpoint?.id,
    excludeGlobs: ctx.config.getContextBudget().excludeGlobs,
  });

  const { tasks } = startTaskTransition(state.tasks, taskId, state.project.activeTaskId, {
    overridePrerequisites: options.overridePrerequisites,
    startingCheckpointId: startingCheckpoint.id,
    nowIso: now,
  });

  return ctx.saveState({
    ...state,
    project: {
      ...state.project,
      activeTaskId: taskId,
      updatedAt: now,
    },
    tasks,
    checkpoints: [...state.checkpoints, startingCheckpoint],
  });
}

export async function blockTask(
  ctx: AppContext,
  taskId: string,
  reason: string
): Promise<ProjectState> {
  const state = ctx.requireState();
  const now = new Date().toISOString();
  const { tasks } = blockTaskTransition(state.tasks, taskId, reason, now);

  return ctx.saveState({
    ...state,
    project: {
      ...state.project,
      activeTaskId: state.project.activeTaskId === taskId ? undefined : state.project.activeTaskId,
      updatedAt: now,
    },
    tasks,
  });
}

export async function reopenTask(ctx: AppContext, taskId: string): Promise<ProjectState> {
  const state = ctx.requireState();
  const now = new Date().toISOString();
  const { tasks } = reopenTaskTransition(state.tasks, taskId, now);

  return ctx.saveState({
    ...state,
    project: {
      ...state.project,
      activeTaskId: taskId,
      updatedAt: now,
    },
    tasks,
  });
}
