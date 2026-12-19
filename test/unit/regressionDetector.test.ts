import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { createSampleProjectState } from "../../src/domain/services/samplePlan";
import { Checkpoint, VerificationRun } from "../../src/domain/models";
import { ArtifactStore } from "../../src/storage/artifactStore";
import { RegressionDetector } from "../../src/verification/regressionDetector";

describe("RegressionDetector", () => {
  it("does not flag pre-existing baseline failures as regressions", () => {
    const state = createSampleProjectState("/tmp/w", "w");
    const cp1: Checkpoint = {
      id: "cp-1",
      projectId: state.project.id,
      createdAt: "2026-01-01T00:00:00.000Z",
      workingTreeFingerprint: "fp1",
      changedPaths: [],
      verificationRunIds: ["r1"],
      status: "baseline",
    };
    const r1: VerificationRun = {
      id: "r1",
      profileId: "vp1",
      profileLabel: "npm test",
      command: "npm test",
      checkpointId: "cp-1",
      startedAt: "2026-01-01T00:00:00.000Z",
      status: "failed",
    };
    state.checkpoints.push(cp1);
    state.verificationRuns.push(r1);

    const cp2: Checkpoint = {
      id: "cp-2",
      projectId: state.project.id,
      taskId: "task-1",
      parentCheckpointId: "cp-1",
      createdAt: "2026-01-01T01:00:00.000Z",
      workingTreeFingerprint: "fp2",
      changedPaths: ["src/a.ts"],
      verificationRunIds: ["r2"],
      status: "accepted",
    };
    const r2: VerificationRun = {
      id: "r2",
      profileId: "vp1",
      profileLabel: "npm test",
      command: "npm test",
      checkpointId: "cp-2",
      startedAt: "2026-01-01T01:00:00.000Z",
      status: "failed",
    };

    const detector = new RegressionDetector();
    const events = detector.detectRegressions({ state, checkpoint: cp2, newRuns: [r2] });
    assert.equal(events.length, 0);
  });

  it("detects a regression when a previously passing check fails and builds investigation package", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "la-reg-"));
    try {
      const artifacts = new ArtifactStore(tmpDir);
      const state = createSampleProjectState(tmpDir, "w");

      const passOut = await artifacts.writeTextArtifact("verification", "r-pass", "ALL PASSED");
      const failOut = await artifacts.writeTextArtifact("verification", "r-fail", "AssertionError: expected 2 got 3");

      const cp1: Checkpoint = {
        id: "cp-pass",
        projectId: state.project.id,
        taskId: "task-1",
        createdAt: "2026-01-01T00:00:00.000Z",
        workingTreeFingerprint: "fp1",
        changedPaths: ["src/core.ts"],
        verificationRunIds: ["r-pass"],
        status: "accepted",
      };
      const rPass: VerificationRun = {
        id: "r-pass",
        profileId: "vp1",
        profileLabel: "npm test",
        command: "npm test",
        checkpointId: "cp-pass",
        startedAt: "2026-01-01T00:00:00.000Z",
        status: "passed",
        outputRef: passOut.ref,
        environmentFingerprint: "env-a",
      };

      state.checkpoints.push(cp1);
      state.verificationRuns.push(rPass);

      const cp2: Checkpoint = {
        id: "cp-fail",
        projectId: state.project.id,
        taskId: "task-2",
        parentCheckpointId: "cp-pass",
        createdAt: "2026-01-01T02:00:00.000Z",
        workingTreeFingerprint: "fp2",
        changedPaths: ["src/feature.ts"],
        verificationRunIds: ["r-fail"],
        status: "diagnostic",
      };
      const rFail: VerificationRun = {
        id: "r-fail",
        profileId: "vp1",
        profileLabel: "npm test",
        command: "npm test",
        checkpointId: "cp-fail",
        startedAt: "2026-01-01T02:00:00.000Z",
        status: "failed",
        outputRef: failOut.ref,
        environmentFingerprint: "env-a",
      };

      const stateWithFail = {
        ...state,
        checkpoints: [...state.checkpoints, cp2],
        verificationRuns: [...state.verificationRuns, rFail],
      };

      const detector = new RegressionDetector();
      const events = detector.detectRegressions({
        state: stateWithFail,
        checkpoint: cp2,
        newRuns: [rFail],
      });

      assert.equal(events.length, 1);
      assert.equal(events[0].lastPassingCheckpointId, "cp-pass");
      assert.equal(events[0].failingCheckpointId, "cp-fail");
      assert.deepEqual(events[0].affectedPaths, ["src/feature.ts"]);
      assert.deepEqual(events[0].interveningTaskIds, ["task-2"]);

      const pkg = await detector.buildInvestigationPackage(stateWithFail, events[0], artifacts);
      assert.ok(pkg.failingOutput.includes("AssertionError"));
      assert.equal(pkg.lastPassingCheckpoint?.id, "cp-pass");
      assert.equal(pkg.interveningTasks[0].id, "task-2");
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
