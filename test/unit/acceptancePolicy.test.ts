import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { evaluateAcceptance } from "../../src/domain/services/acceptancePolicy";
import { CodeReview, Task, VerificationProfile, VerificationRun } from "../../src/domain/models";

const baseTask: Task = {
  id: "t1",
  milestoneId: "m1",
  title: "Task 1",
  description: "Desc",
  rationale: "Why",
  learningObjectives: [],
  prerequisites: [],
  acceptanceCriteria: [{ id: "ac1", description: "Works", required: true }],
  suggestedVerification: [],
  relevantFiles: [],
  status: "under_review",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const reqProfile: VerificationProfile = {
  id: "vp1",
  label: "Unit tests",
  command: "npm test",
  timeoutMs: 10000,
  approved: true,
  requiredForAcceptance: true,
  source: "user",
};

function makeReview(decision: CodeReview["decision"], submissionType: CodeReview["submissionType"] = "task-diff"): CodeReview {
  return {
    id: "rev-1",
    submissionId: "sub-1",
    taskId: "t1",
    submissionType,
    decision,
    summary: "Summary",
    criteriaResults: [],
    findings: [],
    verificationSummary: "ok",
    learningFeedback: [],
    nextActions: [],
    modelId: "test-model",
    promptVersion: "review-v1",
    createdAt: "2026-01-01T00:01:00.000Z",
  };
}

function makeRun(status: VerificationRun["status"]): VerificationRun {
  return {
    id: "run-1",
    profileId: "vp1",
    profileLabel: "Unit tests",
    command: "npm test",
    startedAt: "2026-01-01T00:00:30.000Z",
    status,
  };
}

describe("acceptancePolicy", () => {
  it("requires both passing required checks and accepted full-task review for auto-advance", () => {
    const ok = evaluateAcceptance({
      task: baseTask,
      policy: "auto-advance",
      latestTaskReview: makeReview("accepted", "task-diff"),
      verificationProfiles: [reqProfile],
      recentRuns: [makeRun("passed")],
    });
    assert.equal(ok.eligibleForAutoAdvance, true);
    assert.equal(ok.canUserConfirmAccept, true);

    const selectionOnly = evaluateAcceptance({
      task: baseTask,
      policy: "auto-advance",
      latestTaskReview: makeReview("accepted", "selection"),
      verificationProfiles: [reqProfile],
      recentRuns: [makeRun("passed")],
    });
    assert.equal(selectionOnly.eligibleForAutoAdvance, false);
    assert.equal(selectionOnly.reviewSatisfied, false);
  });

  it("blocks acceptance when a required verification check fails or is missing", () => {
    const failed = evaluateAcceptance({
      task: baseTask,
      policy: "guided",
      latestTaskReview: makeReview("accepted"),
      verificationProfiles: [reqProfile],
      recentRuns: [makeRun("failed")],
    });
    assert.equal(failed.requiredChecksPassed, false);
    assert.equal(failed.canUserConfirmAccept, false);

    const missing = evaluateAcceptance({
      task: baseTask,
      policy: "guided",
      latestTaskReview: makeReview("accepted"),
      verificationProfiles: [reqProfile],
      recentRuns: [],
    });
    assert.equal(missing.requiredChecksPassed, false);
    assert.equal(missing.canUserConfirmAccept, false);
  });

  it("allows guided confirmation when review is needs_human_review and required checks pass", () => {
    const humanReview = evaluateAcceptance({
      task: baseTask,
      policy: "guided",
      latestTaskReview: makeReview("needs_human_review"),
      verificationProfiles: [reqProfile],
      recentRuns: [makeRun("passed")],
    });
    assert.equal(humanReview.eligibleForAutoAdvance, false);
    assert.equal(humanReview.canUserConfirmAccept, true);
  });
});
