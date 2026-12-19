import * as crypto from "node:crypto";
import {
  CodeReview,
  CodeSubmission,
  ProjectState,
  RegressionEvent,
  SubmittedFile,
} from "../domain/models";
import { evaluateAcceptance } from "../domain/services/acceptancePolicy";
import { setTaskReviewStatus } from "../domain/services/taskStateMachine";
import { PROMPT_VERSIONS } from "../ai/promptBuilder";
import { parseCodeReviewResponse } from "../ai/schemas/codeReview.schema";
import { SubmissionPreview } from "../sourceControl/diffCollector";
import { AppError } from "../util/errors";
import { AppContext } from "./appContext";
import { acceptTask } from "./acceptTask";

export async function prepareTaskSubmissionPreview(
  ctx: AppContext,
  taskId: string,
  fallbackSelectedPaths?: string[]
): Promise<SubmissionPreview> {
  const workspaceRoot = ctx.requireWorkspaceRoot();
  const state = ctx.requireState();
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) {
    throw new AppError("NOT_FOUND", `Task '${taskId}' not found.`);
  }

  const startingCheckpoint = task.startingCheckpointId
    ? state.checkpoints.find((c) => c.id === task.startingCheckpointId)
    : undefined;

  return ctx.diffCollector.collectPreview({
    workspaceRoot,
    startingCheckpoint,
    budget: ctx.config.getContextBudget(),
    fallbackSelectedPaths,
  });
}

export async function submitTaskForReview(
  ctx: AppContext,
  params: {
    taskId: string;
    preview: SubmissionPreview;
    includedPaths?: string[];
    unmaskedFindingIds?: string[];
    userIntent?: string;
    verificationRunIds?: string[];
  }
): Promise<{
  state: ProjectState;
  submission: CodeSubmission;
  review: CodeReview;
  autoAccepted: boolean;
  newRegressions: RegressionEvent[];
}> {
  const workspaceRoot = ctx.requireWorkspaceRoot();
  let state = ctx.requireState();
  const task = state.tasks.find((t) => t.id === params.taskId);
  if (!task) {
    throw new AppError("NOT_FOUND", `Task '${params.taskId}' not found.`);
  }

  const meta = ctx.aiOrchestrator.getCurrentProviderMetadata();
  const consented = await ctx.approvalService.ensureDataSharingConsent(
    state.project,
    meta.providerName,
    meta.modelId || "(configured model)"
  );
  if (!consented) {
    throw new AppError("SECURITY_BLOCKED", "Project context sharing was declined by the user.");
  }

  const includedSet = params.includedPaths ? new Set(params.includedPaths) : undefined;
  const unmaskedSet = new Set(params.unmaskedFindingIds ?? []);

  const selectedItems = params.preview.files.filter((f) =>
    includedSet ? includedSet.has(f.relativePath) : f.included
  );

  if (selectedItems.length === 0) {
    throw new AppError(
      "INVALID_STATE_TRANSITION",
      "At least one file must be included in the task submission."
    );
  }

  const submissionId = crypto.randomUUID();
  const now = new Date().toISOString();
  const resolvedFilesForPrompt: Array<{ relativePath: string; changeType: string; content: string }> = [];
  const submittedFiles: SubmittedFile[] = [];
  const combinedDiffChunks: string[] = [];

  for (const item of selectedItems) {
    const updatedFindings = item.secretFindings.map((sf) => ({
      ...sf,
      masked: !unmaskedSet.has(sf.id),
    }));
    const finalText = item.scanned
      ? ctx.secretScanner.resolveTextWithOverrides(item.scanned, updatedFindings)
      : item.contentOrDiff;

    const perFileArtifact = await ctx.artifactStore.writeTextArtifact(
      "submissions",
      `${submissionId}_${item.relativePath.replace(/[\\/]/g, "_")}`,
      finalText
    );

    submittedFiles.push({
      relativePath: item.relativePath,
      changeType: item.changeType,
      diffOrContentRef: perFileArtifact.ref,
      byteSize: Buffer.byteLength(finalText, "utf8"),
      truncated: item.truncated,
    });

    resolvedFilesForPrompt.push({
      relativePath: item.relativePath,
      changeType: item.changeType,
      content: finalText,
    });

    combinedDiffChunks.push(`=== ${item.relativePath} (${item.changeType}) ===\n${finalText}`);
  }

  // Record explicitly excluded files as omitted metadata
  for (const item of params.preview.files) {
    if (!selectedItems.includes(item)) {
      submittedFiles.push({
        relativePath: item.relativePath,
        changeType: item.changeType,
        diffOrContentRef: "",
        byteSize: 0,
        omittedReason: "Excluded by user in submission preview",
      });
    }
  }

  const bundleArtifact = await ctx.artifactStore.writeTextArtifact(
    "submissions",
    submissionId,
    combinedDiffChunks.join("\n\n")
  );

  const attachedRunIds =
    params.verificationRunIds ??
    state.verificationRuns
      .filter((r) => (task.startedAt ? r.startedAt >= task.startedAt : r.taskId === task.id))
      .map((r) => r.id);

  const attachedRuns = state.verificationRuns.filter((r) => attachedRunIds.includes(r.id));
  const verificationOutputs = new Map<string, string>();
  for (const run of attachedRuns) {
    if (run.outputRef) {
      const content = await ctx.artifactStore.readTextArtifact(run.outputRef);
      if (content) {
        verificationOutputs.set(run.id, content);
      }
    }
  }

  const submission: CodeSubmission = {
    id: submissionId,
    projectId: state.project.id,
    taskId: task.id,
    type: params.preview.gitAvailable ? "task-diff" : "file-set",
    createdAt: now,
    baseCheckpointId: params.preview.baseCheckpointId,
    files: submittedFiles,
    artifactUri: bundleArtifact.ref,
    userIntent: params.userIntent,
    verificationRunIds: attachedRuns.map((r) => r.id),
    secretFindings: selectedItems.flatMap((f) => f.secretFindings),
    gitAvailable: params.preview.gitAvailable,
  };

  // Transition task to under_review before calling AI
  const { tasks: underReviewTasks } = setTaskReviewStatus(state.tasks, task.id, "under_review", now);
  state = await ctx.saveState({
    ...state,
    project: { ...state.project, dataSharingConsented: true, updatedAt: now },
    tasks: underReviewTasks,
    submissions: [...state.submissions, submission],
  });

  const controller = ctx.cancellation.start(`review-task:${task.id}`);
  try {
    const messages = ctx.promptBuilder.buildReviewPrompt({
      project: state.project,
      task,
      submission,
      fileContents: resolvedFilesForPrompt,
      verificationRuns: attachedRuns,
      verificationOutputs,
    });

    const { result: dto, modelId } = await ctx.aiOrchestrator.generateStructured(
      {
        operationName: `submitTaskForReview:${PROMPT_VERSIONS.review}`,
        messages,
        signal: controller.signal,
      },
      parseCodeReviewResponse
    );

    const reviewNow = new Date().toISOString();
    const review: CodeReview = {
      id: crypto.randomUUID(),
      submissionId: submission.id,
      taskId: task.id,
      submissionType: submission.type,
      decision: dto.decision,
      summary: dto.summary,
      criteriaResults: dto.criteria,
      findings: dto.findings,
      verificationSummary: dto.verification,
      learningFeedback: dto.learning_feedback,
      nextActions: dto.next_actions,
      confidenceNotes: dto.confidenceNotes,
      modelId,
      promptVersion: PROMPT_VERSIONS.review,
      createdAt: reviewNow,
    };

    const nextStatus = dto.decision === "needs_revision" ? "needs_revision" : "under_review";
    const { tasks: reviewedTasks } = setTaskReviewStatus(state.tasks, task.id, nextStatus, reviewNow);

    state = await ctx.saveState({
      ...state,
      project: { ...state.project, updatedAt: reviewNow },
      tasks: reviewedTasks,
      reviews: [...state.reviews, review],
    });

    let autoAccepted = false;
    let newRegressions: RegressionEvent[] = [];

    if (state.project.acceptancePolicy === "auto-advance") {
      const updatedTask = state.tasks.find((t) => t.id === task.id)!;
      const evalResult = evaluateAcceptance({
        task: updatedTask,
        policy: "auto-advance",
        latestTaskReview: review,
        verificationProfiles: state.verificationProfiles,
        recentRuns: attachedRuns,
      });

      if (evalResult.eligibleForAutoAdvance) {
        const acceptRes = await acceptTask(ctx, {
          taskId: task.id,
          reviewId: review.id,
          rerunApprovedChecks: false,
        });
        state = acceptRes.state;
        newRegressions = acceptRes.newRegressions;
        autoAccepted = true;
      }
    }

    // Ensure git availability check in workspaceRoot doesn't leave unused param warnings
    void workspaceRoot;

    return {
      state,
      submission,
      review,
      autoAccepted,
      newRegressions,
    };
  } catch (err) {
    // Preserve submission & restore task from under_review back to in_progress on AI failure/cancellation
    const current = ctx.getState();
    if (current) {
      const t = current.tasks.find((item) => item.id === task.id);
      if (t && t.status === "under_review") {
        const { tasks: restored } = setTaskReviewStatus(current.tasks, task.id, "in_progress");
        await ctx.saveState({ ...current, tasks: restored }).catch(() => undefined);
      }
    }
    throw err;
  } finally {
    ctx.cancellation.complete(`review-task:${task.id}`, controller);
  }
}
