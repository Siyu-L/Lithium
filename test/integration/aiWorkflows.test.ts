import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createProjectPlan } from "../../src/application/createProjectPlan";
import { approveProjectPlan } from "../../src/application/approveProjectPlan";
import { reopenTask, startTask } from "../../src/application/startTask";
import { applyProposedEdit, requestTaskHelp } from "../../src/application/requestTaskHelp";
import { reviewSelection } from "../../src/application/reviewSelection";
import { prepareTaskSubmissionPreview, submitTaskForReview } from "../../src/application/submitTaskForReview";
import { acceptTask } from "../../src/application/acceptTask";
import { addVerificationProfile, runTaskVerification } from "../../src/application/runTaskVerification";
import { AppError } from "../../src/util/errors";
import { createTestHarness } from "../helpers/testAppFactory";

describe("Integration: AI workflows, help edits, selection review, auto-advance, and timeouts", () => {
  it("runs plan -> approve -> start -> help + approved edit -> selection review -> submit -> accept -> reopen", async () => {
    const h = await createTestHarness();
    try {
      // Refusing data sharing blocks AI call
      h.setConsent(false);
      await assert.rejects(
        () => createProjectPlan(h.ctx, { goal: "Build calculator" }),
        (err: unknown) => err instanceof AppError && err.code === "SECURITY_BLOCKED"
      );
      h.setConsent(true);

      // 1. Generate plan
      h.setAiResponder(() =>
        JSON.stringify({
          projectSummary: "Small calculator module",
          milestones: [{ id: "m1", title: "Core", description: "Basic ops", taskIds: ["t1", "t2"] }],
          tasks: [
            {
              id: "t1",
              milestoneId: "m1",
              title: "Implement add",
              description: "Create calc.ts with add()",
              rationale: "Foundation",
              learningObjectives: ["Exports"],
              prerequisites: [],
              relevantFiles: ["calc.ts"],
              acceptanceCriteria: [{ id: "ac1", description: "add(1,2) returns 3", required: true }],
            },
            {
              id: "t2",
              milestoneId: "m1",
              title: "Implement subtract",
              description: "Add sub()",
              rationale: "Second op",
              learningObjectives: ["Testing"],
              prerequisites: ["t1"],
              acceptanceCriteria: [{ id: "ac2", description: "sub(3,1) returns 2", required: true }],
            },
          ],
        })
      );

      let state = await createProjectPlan(h.ctx, { goal: "Build calculator" });
      assert.equal(state.plans[0].status, "draft");

      state = await approveProjectPlan(h.ctx);
      assert.equal(state.plans[0].status, "approved");

      state = await startTask(h.ctx, "t1");
      assert.equal(state.project.activeTaskId, "t1");

      // 2. Request graduated help with proposed edit
      h.setAiResponder(() =>
        JSON.stringify({
          explanation: "Export an add function with typed parameters.",
          concepts: ["TypeScript modules"],
          hints: ["Use export function add(a: number, b: number): number"],
          proposedEdits: [
            {
              id: "edit-1",
              relativePath: "calc.ts",
              description: "Create calc.ts starter",
              proposedContent: "export function add(a: number, b: number): number {\n  return a + b;\n}\n",
            },
          ],
        })
      );

      const helpRes = await requestTaskHelp(h.ctx, {
        taskId: "t1",
        level: 4,
        question: "How should calc.ts look?",
      });
      assert.equal(helpRes.reply.proposedEdits?.length, 1);

      // Cannot apply without explicit approval
      await assert.rejects(
        () =>
          applyProposedEdit(h.ctx, {
            sessionId: helpRes.session.id,
            messageId: helpRes.reply.id,
            editId: "edit-1",
            approvedByUser: false,
          }),
        (err: unknown) => err instanceof AppError && err.code === "SECURITY_BLOCKED"
      );

      await applyProposedEdit(h.ctx, {
        sessionId: helpRes.session.id,
        messageId: helpRes.reply.id,
        editId: "edit-1",
        approvedByUser: true,
      });
      const written = await fs.readFile(path.join(h.workspaceRoot, "calc.ts"), "utf8");
      assert.ok(written.includes("return a + b;"));

      // 3. Selection review is advisory and must NOT complete task
      h.setAiResponder(() =>
        JSON.stringify({
          decision: "accepted",
          summary: "Looks clean",
          criteria: [{ criterionId: "ac1", status: "pass", explanation: "Matches signature" }],
          findings: [],
          verification: "No command run",
          learning_feedback: ["Good types"],
          next_actions: ["Submit full task"],
        })
      );
      const selRes = await reviewSelection(h.ctx, {
        relativePath: "calc.ts",
        languageId: "typescript",
        selectedText: "export function add(a: number, b: number): number { return a + b; }",
        startLine: 1,
        startColumn: 1,
        endLine: 3,
        endColumn: 2,
      });
      assert.equal(selRes.review.submissionType, "selection");
      assert.equal(selRes.state.tasks.find((t) => t.id === "t1")?.status, "in_progress");

      // 4. Full task submission under auto-advance policy
      h.setPolicy("auto-advance");
      state = await h.ctx.saveState({
        ...selRes.state,
        project: { ...selRes.state.project, acceptancePolicy: "auto-advance" },
      });

      const preview = await prepareTaskSubmissionPreview(h.ctx, "t1", ["calc.ts"]);
      const subRes = await submitTaskForReview(h.ctx, {
        taskId: "t1",
        preview,
        includedPaths: ["calc.ts"],
        userIntent: "Ready for review",
      });
      assert.equal(subRes.autoAccepted, true);
      assert.equal(subRes.state.tasks.find((t) => t.id === "t1")?.status, "completed");
      assert.equal(subRes.state.tasks.find((t) => t.id === "t2")?.status, "ready");

      // 5. Reopen t1 preserves review history
      const reopened = await reopenTask(h.ctx, "t1");
      assert.equal(reopened.tasks.find((t) => t.id === "t1")?.status, "in_progress");
      assert.equal(reopened.reviews.length, 2);

      // Re-accept manually
      await acceptTask(h.ctx, { taskId: "t1", rerunApprovedChecks: false });
      assert.equal(h.ctx.getState()?.tasks.find((t) => t.id === "t1")?.status, "completed");
    } finally {
      await h.cleanup();
    }
  });

  it("handles verification command timeouts cleanly", async () => {
    const h = await createTestHarness();
    try {
      await h.ctx.saveState({
        ...(await import("../../src/domain/services/samplePlan")).createSampleProjectState(
          h.workspaceRoot,
          "timeout-test"
        ),
      });

      const { state: s1, profile } = await addVerificationProfile(h.ctx, {
        label: "Slow Command",
        command: `${process.execPath} -e "setTimeout(() => {}, 5000)"`,
        requiredForAcceptance: false,
      });

      // Set tiny timeout on profile
      await h.ctx.saveState({
        ...s1,
        verificationProfiles: s1.verificationProfiles.map((p) =>
          p.id === profile.id ? { ...p, timeoutMs: 150 } : p
        ),
      });

      const res = await runTaskVerification(h.ctx, { profileIds: [profile.id] });
      assert.equal(res.runs[0].status, "error");
    } finally {
      await h.cleanup();
    }
  });
});
