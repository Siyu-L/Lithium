import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  detectDependencyCycle,
  getNextEligibleTasks,
  reconcileTaskReadiness,
  validatePlanStructure,
} from "../../src/domain/services/dependencyGraph";
import { ProjectPlan, Task } from "../../src/domain/models";

function makeTask(id: string, prerequisites: string[] = [], status: Task["status"] = "pending"): Task {
  const now = "2026-01-01T00:00:00.000Z";
  return {
    id,
    milestoneId: "m1",
    title: `Task ${id}`,
    description: "Description",
    rationale: "Rationale",
    learningObjectives: ["Learn something"],
    prerequisites,
    acceptanceCriteria: [{ id: `${id}-ac1`, description: "Passes", required: true }],
    suggestedVerification: [],
    relevantFiles: [],
    status,
    createdAt: now,
    updatedAt: now,
  };
}

function makePlan(taskIds: string[]): ProjectPlan {
  return {
    id: "plan-1",
    projectId: "proj-1",
    version: 1,
    summary: "Test plan",
    milestones: [{ id: "m1", title: "Milestone 1", description: "Desc", taskIds }],
    createdAt: "2026-01-01T00:00:00.000Z",
    status: "draft",
  };
}

describe("dependencyGraph", () => {
  it("validates a clean acyclic plan", () => {
    const t1 = makeTask("t1");
    const t2 = makeTask("t2", ["t1"]);
    const plan = makePlan(["t1", "t2"]);
    const res = validatePlanStructure(plan, [t1, t2]);
    assert.equal(res.valid, true);
    assert.deepEqual(res.errors, []);
  });

  it("detects dependency cycles", () => {
    const t1 = makeTask("t1", ["t2"]);
    const t2 = makeTask("t2", ["t1"]);
    const cycle = detectDependencyCycle([t1, t2]);
    assert.ok(cycle);
    assert.equal(cycle[0], cycle[cycle.length - 1]);

    const res = validatePlanStructure(makePlan(["t1", "t2"]), [t1, t2]);
    assert.equal(res.valid, false);
    assert.ok(res.errors.some((e) => e.includes("Cyclic task dependency")));
  });

  it("rejects dangling prerequisite references and missing acceptance criteria", () => {
    const t1 = makeTask("t1", ["missing-task"]);
    t1.acceptanceCriteria = [];
    const res = validatePlanStructure(makePlan(["t1"]), [t1]);
    assert.equal(res.valid, false);
    assert.ok(res.errors.some((e) => e.includes("missing prerequisite")));
    assert.ok(res.errors.some((e) => e.includes("acceptance criterion")));
  });

  it("reconciles pending/ready status and selects next eligible tasks in plan order", () => {
    const t1 = makeTask("t1", [], "completed");
    const t2 = makeTask("t2", ["t1"], "pending");
    const t3 = makeTask("t3", ["t2"], "pending");
    const plan = makePlan(["t1", "t2", "t3"]);

    const reconciled = reconcileTaskReadiness([t1, t2, t3], "2026-01-02T00:00:00.000Z");
    assert.equal(reconciled.find((t) => t.id === "t2")?.status, "ready");
    assert.equal(reconciled.find((t) => t.id === "t3")?.status, "pending");

    const eligible = getNextEligibleTasks(reconciled, plan);
    assert.deepEqual(eligible.map((t) => t.id), ["t2"]);
  });
});
