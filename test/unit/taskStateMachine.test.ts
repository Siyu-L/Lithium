import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  blockTaskTransition,
  completeTaskTransition,
  reopenTaskTransition,
  setTaskReviewStatus,
  startTaskTransition,
} from "../../src/domain/services/taskStateMachine";
import { Task } from "../../src/domain/models";
import { AppError } from "../../src/util/errors";

function makeTask(id: string, prerequisites: string[] = [], status: Task["status"] = "ready"): Task {
  const now = "2026-01-01T00:00:00.000Z";
  return {
    id,
    milestoneId: "m1",
    title: `Task ${id}`,
    description: "Desc",
    rationale: "Why",
    learningObjectives: [],
    prerequisites,
    acceptanceCriteria: [{ id: "ac1", description: "Done", required: true }],
    suggestedVerification: [],
    relevantFiles: [],
    status,
    createdAt: now,
    updatedAt: now,
  };
}

describe("taskStateMachine", () => {
  it("enforces single active task at a time", () => {
    const t1 = makeTask("t1", [], "in_progress");
    const t2 = makeTask("t2", [], "ready");
    assert.throws(
      () => startTaskTransition([t1, t2], "t2", "t1"),
      (err: unknown) => err instanceof AppError && err.code === "CONFLICT"
    );
  });

  it("blocks starting task with unmet prerequisites unless overridden", () => {
    const t1 = makeTask("t1", [], "ready");
    const t2 = makeTask("t2", ["t1"], "pending");

    assert.throws(
      () => startTaskTransition([t1, t2], "t2", undefined),
      (err: unknown) => err instanceof AppError && err.code === "CONFLICT"
    );

    const res = startTaskTransition([t1, t2], "t2", undefined, {
      overridePrerequisites: true,
      startingCheckpointId: "cp-1",
    });
    assert.equal(res.startedTask.status, "in_progress");
    assert.equal(res.startedTask.dependencyOverridden, true);
    assert.equal(res.startedTask.startingCheckpointId, "cp-1");
  });

  it("supports block, review, complete, downstream unlock, and reopen", () => {
    const t1 = makeTask("t1", [], "ready");
    const t2 = makeTask("t2", ["t1"], "pending");

    let state = startTaskTransition([t1, t2], "t1", undefined).tasks;
    state = blockTaskTransition(state, "t1", "Waiting on clarification").tasks;
    assert.equal(state[0].status, "blocked");
    assert.equal(state[0].blockedReason, "Waiting on clarification");

    state = startTaskTransition(state, "t1", undefined).tasks;
    state = setTaskReviewStatus(state, "t1", "under_review").tasks;
    state = completeTaskTransition(state, "t1", "cp-acc-1").tasks;

    assert.equal(state[0].status, "completed");
    assert.equal(state[0].acceptedCheckpointId, "cp-acc-1");
    assert.equal(state[1].status, "ready");

    state = reopenTaskTransition(state, "t1").tasks;
    assert.equal(state[0].status, "in_progress");
    assert.equal(state[0].completedAt, undefined);
    // Downstream pending task becomes pending again if not yet started
    assert.equal(state[1].status, "pending");
  });
});
