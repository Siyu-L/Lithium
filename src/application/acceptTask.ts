import { ProjectState, RegressionEvent, VerificationRun } from "../domain/models";
import { evaluateAcceptance } from "../domain/services/acceptancePolicy";
import { completeTaskTransition } from "../domain/services/taskStateMachine";
import { AppError } from "../util/errors";
import { AppContext } from "./appContext";

export async function acceptTask(
  ctx: AppContext,
  params: {
    taskId: string;
    reviewId?: string;
    allowManualAcceptWithoutReview?: boolean;
    rerunApprovedChecks?: boolean;
  }
): Promise<{
  state: ProjectState;
  acceptedCheckpointId: string;
  newRegressions: RegressionEvent[];
}> {
  const workspaceRoot = ctx.requireWorkspaceRoot();
  let state = ctx.requireState();
  const task = state.tasks.find((t) => t.id === params.taskId);
  if (!task) {
    throw new AppError("NOT_FOUND", `Task '${params.taskId}' not found.`);
  }

  const extraRuns: VerificationRun[] = [];
  if (params.rerunApprovedChecks) {
    const approvedProfiles = state.verificationProfiles.filter((p) =>
      ctx.approvalService.isProfileApproved(p)
    );
    for (const profile of approvedProfiles) {
      const { run } = await ctx.verificationRunner.runProfile({
        profile,
        workspaceRoot,
        taskId: task.id,
      });
      extraRuns.push(run);
    }
  }

  const allRuns = [...state.verificationRuns, ...extraRuns];
  const taskReviews = state.reviews
    .filter((r) => r.taskId === task.id && r.submissionType !== "selection")
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const targetReview = params.reviewId
    ? state.reviews.find((r) => r.id === params.reviewId)
    : taskReviews[0];

  // Collect verification runs since task started (or latest run per profile)
  const taskRuns = task.startedAt
    ? allRuns.filter((r) => r.startedAt >= task.startedAt!)
    : allRuns;

  const evalResult = evaluateAcceptance({
    task,
    policy: state.project.acceptancePolicy,
    latestTaskReview: targetReview,
    verificationProfiles: state.verificationProfiles,
    recentRuns: taskRuns,
    allowManualAcceptWithoutReview: params.allowManualAcceptWithoutReview ?? false,
  });

  if (!evalResult.canUserConfirmAccept) {
    throw new AppError(
      "VERIFICATION_FAILED",
      `Cannot accept task '${task.title}': ${evalResult.reasons.join(" ")}`,
      { details: { reasons: evalResult.reasons } }
    );
  }

  const now = new Date().toISOString();
  const latestCheckpoint = [...state.checkpoints].sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt)
  )[0];

  const acceptedCheckpoint = await ctx.checkpointManager.createCheckpoint({
    projectId: state.project.id,
    workspaceRoot,
    status: "accepted",
    taskId: task.id,
    parentCheckpointId: task.startingCheckpointId ?? latestCheckpoint?.id,
    submissionId: targetReview?.submissionId,
    reviewId: targetReview?.id,
    verificationRunIds: extraRuns.map((r) => r.id),
    acceptancePolicy: state.project.acceptancePolicy,
    excludeGlobs: ctx.config.getContextBudget().excludeGlobs,
  });

  for (const r of extraRuns) {
    r.checkpointId = acceptedCheckpoint.id;
  }

  const stateBeforeDetect: ProjectState = {
    ...state,
    verificationRuns: allRuns,
    checkpoints: [...state.checkpoints, acceptedCheckpoint],
  };

  const newRegressions =
    extraRuns.length > 0
      ? ctx.regressionDetector.detectRegressions({
          state: stateBeforeDetect,
          checkpoint: acceptedCheckpoint,
          newRuns: extraRuns,
          nowIso: now,
        })
      : [];

  const { tasks } = completeTaskTransition(state.tasks, task.id, acceptedCheckpoint.id, now);
  const updatedReviews = targetReview
    ? state.reviews.map((r) =>
        r.id === targetReview.id ? { ...r, userAcceptedAt: r.userAcceptedAt ?? now } : r
      )
    : state.reviews;

  state = await ctx.saveState({
    ...stateBeforeDetect,
    project: {
      ...state.project,
      activeTaskId: state.project.activeTaskId === task.id ? undefined : state.project.activeTaskId,
      updatedAt: now,
    },
    tasks,
    reviews: updatedReviews,
    regressionEvents: [...state.regressionEvents, ...newRegressions],
  });

  return {
    state,
    acceptedCheckpointId: acceptedCheckpoint.id,
    newRegressions,
  };
}
