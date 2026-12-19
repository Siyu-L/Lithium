import * as crypto from "node:crypto";
import {
  Checkpoint,
  CodeReview,
  ProjectState,
  RegressionEvent,
  Task,
  VerificationRun,
} from "../domain/models";
import { ArtifactStore } from "../storage/artifactStore";

export interface RegressionInvestigationPackage {
  event: RegressionEvent;
  failingRun: VerificationRun;
  failingOutput: string;
  lastPassingRun?: VerificationRun;
  lastPassingOutput?: string;
  failingCheckpoint?: Checkpoint;
  lastPassingCheckpoint?: Checkpoint;
  interveningCheckpoints: Checkpoint[];
  interveningTasks: Task[];
  interveningReviews: CodeReview[];
  environmentDifferences: string[];
  changedPaths: string[];
}

export class RegressionDetector {
  /**
   * Compares newly completed verification runs against historical runs/checkpoints.
   * Only flags a regression when a check previously passed and now fails/errors.
   */
  detectRegressions(params: {
    state: ProjectState;
    checkpoint: Checkpoint;
    newRuns: VerificationRun[];
    nowIso?: string;
  }): RegressionEvent[] {
    const { state, checkpoint, newRuns } = params;
    const nowIso = params.nowIso ?? new Date().toISOString();
    const events: RegressionEvent[] = [];

    for (const run of newRuns) {
      if (run.status !== "failed" && run.status !== "error") {
        continue;
      }

      // Find the most recent prior run for this profile that passed
      const priorRuns = state.verificationRuns
        .filter((r) => r.profileId === run.profileId && r.id !== run.id && r.startedAt < run.startedAt)
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt));

      const lastPassingRun = priorRuns.find((r) => r.status === "passed");
      if (!lastPassingRun) {
        // Pre-existing failure (never passed before): do not flag as a regression
        continue;
      }

      // Avoid duplicating an open regression event for the exact same run
      const alreadyRecorded = state.regressionEvents.some(
        (e) => e.verificationRunId === run.id
      );
      if (alreadyRecorded) {
        continue;
      }

      const lastPassingCheckpoint = lastPassingRun.checkpointId
        ? state.checkpoints.find((c) => c.id === lastPassingRun.checkpointId)
        : state.checkpoints
            .filter((c) => c.createdAt <= lastPassingRun.startedAt)
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];

      const intervalCheckpoints = collectIntervalCheckpoints(
        state.checkpoints,
        lastPassingCheckpoint,
        checkpoint
      );

      const affectedPaths = Array.from(
        new Set([
          ...checkpoint.changedPaths,
          ...intervalCheckpoints.flatMap((c) => c.changedPaths),
        ])
      ).sort();

      const interveningTaskIds = Array.from(
        new Set(
          [...intervalCheckpoints, checkpoint]
            .map((c) => c.taskId)
            .filter((id): id is string => Boolean(id))
        )
      );

      events.push({
        id: crypto.randomUUID(),
        projectId: state.project.id,
        profileId: run.profileId,
        profileLabel: run.profileLabel,
        failingCheckpointId: checkpoint.id,
        lastPassingCheckpointId: lastPassingCheckpoint?.id,
        verificationRunId: run.id,
        affectedPaths,
        interveningTaskIds,
        status: "new",
        createdAt: nowIso,
      });
    }

    return events;
  }

  async buildInvestigationPackage(
    state: ProjectState,
    event: RegressionEvent,
    artifactStore: ArtifactStore
  ): Promise<RegressionInvestigationPackage> {
    const failingRun = state.verificationRuns.find((r) => r.id === event.verificationRunId);
    if (!failingRun) {
      throw new Error(`Verification run '${event.verificationRunId}' not found for regression '${event.id}'.`);
    }

    const failingCheckpoint = state.checkpoints.find((c) => c.id === event.failingCheckpointId);
    const lastPassingCheckpoint = event.lastPassingCheckpointId
      ? state.checkpoints.find((c) => c.id === event.lastPassingCheckpointId)
      : undefined;

    const lastPassingRun = state.verificationRuns
      .filter((r) => r.profileId === event.profileId && r.status === "passed" && r.startedAt < failingRun.startedAt)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];

    const failingOutput =
      (failingRun.outputRef ? await artifactStore.readTextArtifact(failingRun.outputRef) : null) ??
      failingRun.outputSummary ??
      "(No captured output)";

    const lastPassingOutput = lastPassingRun?.outputRef
      ? (await artifactStore.readTextArtifact(lastPassingRun.outputRef)) ?? lastPassingRun.outputSummary
      : lastPassingRun?.outputSummary;

    const interveningCheckpoints = collectIntervalCheckpoints(
      state.checkpoints,
      lastPassingCheckpoint,
      failingCheckpoint
    );

    const taskIds = new Set(event.interveningTaskIds);
    const interveningTasks = state.tasks.filter((t) => taskIds.has(t.id));
    const interveningReviews = state.reviews.filter((r) => r.taskId && taskIds.has(r.taskId));

    const environmentDifferences: string[] = [];
    if (
      lastPassingRun?.environmentFingerprint &&
      failingRun.environmentFingerprint &&
      lastPassingRun.environmentFingerprint !== failingRun.environmentFingerprint
    ) {
      environmentDifferences.push(
        `Environment fingerprint changed from ${lastPassingRun.environmentFingerprint} to ${failingRun.environmentFingerprint}.`
      );
    }

    return {
      event,
      failingRun,
      failingOutput,
      lastPassingRun,
      lastPassingOutput,
      failingCheckpoint,
      lastPassingCheckpoint,
      interveningCheckpoints,
      interveningTasks,
      interveningReviews,
      environmentDifferences,
      changedPaths: event.affectedPaths,
    };
  }
}

function collectIntervalCheckpoints(
  allCheckpoints: Checkpoint[],
  fromCheckpoint: Checkpoint | undefined,
  toCheckpoint: Checkpoint | undefined
): Checkpoint[] {
  const fromTime = fromCheckpoint?.createdAt ?? "";
  const toTime = toCheckpoint?.createdAt ?? new Date().toISOString();
  return allCheckpoints
    .filter((c) => c.createdAt > fromTime && c.createdAt <= toTime)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
