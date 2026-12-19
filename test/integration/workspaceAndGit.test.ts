import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { promisify } from "node:util";
import { createSampleProject } from "../../src/application/createProjectPlan";
import { startTask } from "../../src/application/startTask";
import { prepareTaskSubmissionPreview } from "../../src/application/submitTaskForReview";
import { addVerificationProfile, runTaskVerification } from "../../src/application/runTaskVerification";
import { acceptTask } from "../../src/application/acceptTask";
import { investigateRegression } from "../../src/application/investigateRegression";
import { AppError } from "../../src/util/errors";
import { createTestHarness } from "../helpers/testAppFactory";

const execFileAsync = promisify(execFile);

async function git(cwd: string, ...args: string[]): Promise<void> {
  await execFileAsync("git", args, { cwd });
}

describe("Integration: workspace inspection, Git diffs, verification, and regression", () => {
  it("initializes an empty non-Git workspace and falls back to file-set submission", async () => {
    const h = await createTestHarness();
    try {
      const inv = await h.ctx.inspector.inspect(h.workspaceRoot);
      assert.equal(inv.isEmpty, true);

      const state = await createSampleProject(h.ctx);
      assert.equal(state.checkpoints.length, 1);
      assert.equal(state.checkpoints[0].status, "baseline");

      await fs.writeFile(path.join(h.workspaceRoot, "main.ts"), "export const v = 1;\n");
      await startTask(h.ctx, "task-1");

      const preview = await prepareTaskSubmissionPreview(h.ctx, "task-1", ["main.ts"]);
      assert.equal(preview.gitAvailable, false);
      assert.equal(preview.files.length, 1);
      assert.ok(preview.warnings.some((w) => w.includes("Git is unavailable")));
    } finally {
      await h.cleanup();
    }
  });

  it("captures staged, unstaged, untracked changes and flags pre-existing dirty files", async () => {
    const h = await createTestHarness();
    try {
      await git(h.workspaceRoot, "init");
      await git(h.workspaceRoot, "config", "user.email", "test@example.com");
      await git(h.workspaceRoot, "config", "user.name", "Test User");

      await fs.writeFile(
        path.join(h.workspaceRoot, "package.json"),
        JSON.stringify({ name: "sample", scripts: { test: "node test.js" } })
      );
      await fs.writeFile(path.join(h.workspaceRoot, "dirty.txt"), "initial\n");
      await fs.writeFile(path.join(h.workspaceRoot, "tracked.ts"), "export const a = 1;\n");
      await git(h.workspaceRoot, "add", ".");
      await git(h.workspaceRoot, "commit", "-m", "initial commit");

      // Pre-existing dirty change before task starts
      await fs.writeFile(path.join(h.workspaceRoot, "dirty.txt"), "preexisting dirty edit\n");

      const inv = await h.ctx.inspector.inspect(h.workspaceRoot);
      assert.equal(inv.isEmpty, false);
      assert.ok(inv.detectedLanguages.includes("TypeScript"));
      assert.ok(inv.suggestedVerificationProfiles.some((p) => p.command === "npm test" && !p.approved));

      await createSampleProject(h.ctx);
      await startTask(h.ctx, "task-1");

      // Make staged, unstaged, and untracked changes during task
      await fs.writeFile(path.join(h.workspaceRoot, "tracked.ts"), "export const a = 2;\n");
      await git(h.workspaceRoot, "add", "tracked.ts");
      await fs.writeFile(path.join(h.workspaceRoot, "newfile.ts"), "export const b = 3;\n");

      const preview = await prepareTaskSubmissionPreview(h.ctx, "task-1");
      assert.equal(preview.gitAvailable, true);
      const dirtyItem = preview.files.find((f) => f.relativePath === "dirty.txt");
      const trackedItem = preview.files.find((f) => f.relativePath === "tracked.ts");
      const untrackedItem = preview.files.find((f) => f.relativePath === "newfile.ts");

      assert.ok(dirtyItem?.preExistingDirty);
      assert.equal(trackedItem?.preExistingDirty, false);
      assert.equal(untrackedItem?.changeType, "added");
    } finally {
      await h.cleanup();
    }
  });

  it("enforces verification approval and detects & investigates a regression across checkpoints", async () => {
    const h = await createTestHarness();
    try {
      await git(h.workspaceRoot, "init");
      await git(h.workspaceRoot, "config", "user.email", "test@example.com");
      await git(h.workspaceRoot, "config", "user.name", "Test User");

      await fs.writeFile(
        path.join(h.workspaceRoot, "math.js"),
        "exports.add = (a, b) => a + b;\n"
      );
      await fs.writeFile(
        path.join(h.workspaceRoot, "check.js"),
        "const { add } = require('./math'); if (add(2, 2) !== 4) process.exit(1);\n"
      );
      await git(h.workspaceRoot, "add", ".");
      await git(h.workspaceRoot, "commit", "-m", "baseline");

      await createSampleProject(h.ctx);
      const { profile } = await addVerificationProfile(h.ctx, {
        label: "Math Check",
        command: "node check.js",
        requiredForAcceptance: true,
      });

      // Denied command approval should throw COMMAND_NOT_APPROVED
      h.setCommandApproval(false);
      await assert.rejects(
        () => runTaskVerification(h.ctx, { profileIds: [profile.id] }),
        (err: unknown) => err instanceof AppError && err.code === "COMMAND_NOT_APPROVED"
      );

      // Approve and run Task 1 passing
      h.setCommandApproval(true);
      await startTask(h.ctx, "task-1");
      const passRes = await runTaskVerification(h.ctx, { profileIds: [profile.id] });
      assert.equal(passRes.runs[0].status, "passed");
      assert.equal(passRes.newRegressions.length, 0);

      await acceptTask(h.ctx, {
        taskId: "task-1",
        allowManualAcceptWithoutReview: true,
        rerunApprovedChecks: true,
      });

      // Start Task 2 and break math.js
      await startTask(h.ctx, "task-2");
      await fs.writeFile(
        path.join(h.workspaceRoot, "math.js"),
        "exports.add = (a, b) => a - b;\n"
      );

      const failRes = await runTaskVerification(h.ctx, { profileIds: [profile.id] });
      assert.equal(failRes.runs[0].status, "failed");
      assert.equal(failRes.newRegressions.length, 1);

      const regEvent = failRes.newRegressions[0];
      assert.ok(regEvent.lastPassingCheckpointId);
      assert.ok(regEvent.affectedPaths.includes("math.js"));

      h.setAiResponder(() =>
        JSON.stringify({
          summary: "Math Check failed after math.js was modified during Task 2.",
          suspectedCauses: [
            {
              hypothesis: "Operator changed from addition to subtraction in math.js",
              confidence: "high",
              evidence: ["Diff in math.js changed a + b to a - b"],
              relatedTaskIds: ["task-2"],
              relatedFiles: ["math.js"],
              alternativeExplanation: "Could be a test fixture change if check.js changed",
            },
          ],
          relevantLocations: [{ filePath: "math.js", lineRange: "1", note: "add implementation" }],
          diagnosticSteps: ["Inspect math.js line 1"],
          gitBisectGuidance: "Compare current working tree against baseline commit.",
          uncertaintyNotes: "Verify locally by running node check.js.",
        })
      );

      const invRes = await investigateRegression(h.ctx, regEvent.id);
      assert.equal(invRes.investigation.suspectedCauses[0].confidence, "high");
      assert.equal(
        invRes.state.regressionEvents.find((e) => e.id === regEvent.id)?.status,
        "investigating"
      );
    } finally {
      await h.cleanup();
    }
  });
});
