import { ProjectState, RegressionEvent, VerificationProfile, VerificationRun } from "../domain/models";
import { AppError } from "../util/errors";
import { createUserVerificationProfile } from "../verification/verificationProfileStore";
import { AppContext } from "./appContext";

export async function addVerificationProfile(
  ctx: AppContext,
  params: {
    label: string;
    command: string;
    cwd?: string;
    requiredForAcceptance?: boolean;
  }
): Promise<{ state: ProjectState; profile: VerificationProfile }> {
  const state = ctx.requireState();
  const profile = createUserVerificationProfile({
    label: params.label,
    command: params.command,
    cwd: params.cwd,
    timeoutMs: ctx.config.getDefaultTimeoutMs(),
    requiredForAcceptance: params.requiredForAcceptance,
    approved: false,
  });

  const now = new Date().toISOString();
  const nextState = await ctx.saveState({
    ...state,
    project: {
      ...state.project,
      verificationProfileIds: [...state.project.verificationProfileIds, profile.id],
      updatedAt: now,
    },
    verificationProfiles: [...state.verificationProfiles, profile],
  });

  return { state: nextState, profile };
}

export async function runTaskVerification(
  ctx: AppContext,
  params: {
    profileIds?: string[];
    taskId?: string;
    submissionId?: string;
    recordCheckpoint?: boolean;
  } = {}
): Promise<{
  state: ProjectState;
  runs: VerificationRun[];
  newRegressions: RegressionEvent[];
}> {
  const workspaceRoot = ctx.requireWorkspaceRoot();
  let state = ctx.requireState();

  const targetProfiles =
    params.profileIds && params.profileIds.length > 0
      ? state.verificationProfiles.filter((p) => params.profileIds!.includes(p.id))
      : state.verificationProfiles;

  if (targetProfiles.length === 0) {
    throw new AppError(
      "NOT_FOUND",
      "No verification profiles configured. Add or select a verification command first."
    );
  }

  const controller = ctx.cancellation.start("verification");
  const runs: VerificationRun[] = [];
  const updatedProfiles = new Map<string, VerificationProfile>();

  try {
    for (const profile of targetProfiles) {
      const { run, updatedProfile } = await ctx.verificationRunner.runProfile({
        profile,
        workspaceRoot,
        taskId: params.taskId ?? state.project.activeTaskId,
        submissionId: params.submissionId,
        signal: controller.signal,
      });
      runs.push(run);
      updatedProfiles.set(updatedProfile.id, updatedProfile);
    }

    const now = new Date().toISOString();
    const latestCheckpoint = [...state.checkpoints].sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt)
    )[0];

    let checkpointToCheck = latestCheckpoint;
    const nextCheckpoints = [...state.checkpoints];

    if (params.recordCheckpoint !== false) {
      const diagCheckpoint = await ctx.checkpointManager.createCheckpoint({
        projectId: state.project.id,
        workspaceRoot,
        status: state.checkpoints.length === 0 ? "baseline" : "diagnostic",
        taskId: params.taskId ?? state.project.activeTaskId,
        parentCheckpointId: latestCheckpoint?.id,
        verificationRunIds: runs.map((r) => r.id),
        excludeGlobs: ctx.config.getContextBudget().excludeGlobs,
        signal: controller.signal,
      });
      for (const r of runs) {
        r.checkpointId = diagCheckpoint.id;
      }
      nextCheckpoints.push(diagCheckpoint);
      checkpointToCheck = diagCheckpoint;
    }

    const stateWithRuns: ProjectState = {
      ...state,
      project: { ...state.project, updatedAt: now },
      verificationProfiles: state.verificationProfiles.map(
        (p) => updatedProfiles.get(p.id) ?? p
      ),
      verificationRuns: [...state.verificationRuns, ...runs],
      checkpoints: nextCheckpoints,
    };

    const newRegressions = checkpointToCheck
      ? ctx.regressionDetector.detectRegressions({
          state: stateWithRuns,
          checkpoint: checkpointToCheck,
          newRuns: runs,
          nowIso: now,
        })
      : [];

    state = await ctx.saveState({
      ...stateWithRuns,
      regressionEvents: [...stateWithRuns.regressionEvents, ...newRegressions],
    });

    return { state, runs, newRegressions };
  } finally {
    ctx.cancellation.complete("verification", controller);
  }
}
