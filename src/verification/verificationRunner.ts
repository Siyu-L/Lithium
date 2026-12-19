import * as crypto from "node:crypto";
import { spawn } from "node:child_process";
import { VerificationProfile, VerificationRun, VerificationRunStatus } from "../domain/models";
import { ApprovalService } from "../security/approvalService";
import { ArtifactStore } from "../storage/artifactStore";
import { resolveWithinRoot, sha256, truncateWithMarker } from "../util/fsUtils";
import { Logger } from "../util/logging";

export interface VerificationRunnerOptions {
  maxOutputBytes?: number;
}

export class VerificationRunner {
  private readonly maxOutputBytes: number;

  constructor(
    private readonly approvalService: ApprovalService,
    private readonly artifactStore: ArtifactStore,
    private readonly logger: Logger,
    options: VerificationRunnerOptions = {}
  ) {
    this.maxOutputBytes = options.maxOutputBytes ?? 256 * 1024;
  }

  async runProfile(params: {
    profile: VerificationProfile;
    workspaceRoot: string;
    taskId?: string;
    submissionId?: string;
    checkpointId?: string;
    signal?: AbortSignal;
  }): Promise<{ run: VerificationRun; updatedProfile: VerificationProfile }> {
    const approvedProfile = await this.approvalService.ensureProfileApproved(params.profile);
    const effectiveCwd = approvedProfile.cwd
      ? resolveWithinRoot(params.workspaceRoot, approvedProfile.cwd)
      : params.workspaceRoot;

    const runId = crypto.randomUUID();
    const startedAt = new Date().toISOString();
    const startMs = Date.now();

    const envFingerprint = sha256(
      JSON.stringify({
        command: approvedProfile.command,
        cwd: approvedProfile.cwd ?? ".",
        node: process.version,
        platform: process.platform,
        arch: process.arch,
      })
    ).slice(0, 16);

    this.logger.info("Starting verification run", {
      runId,
      profileId: approvedProfile.id,
      timeoutMs: approvedProfile.timeoutMs,
    });

    const execResult = await this.executeCommand(
      approvedProfile.command,
      effectiveCwd,
      approvedProfile.timeoutMs,
      params.signal
    );

    const completedAt = new Date().toISOString();
    const durationMs = Date.now() - startMs;

    const combinedOutput = [
      `$ ${approvedProfile.command} (cwd: ${approvedProfile.cwd ?? "."})`,
      `exitCode=${execResult.exitCode ?? "null"} timedOut=${execResult.timedOut} cancelled=${execResult.cancelled}`,
      "--- STDOUT ---",
      execResult.stdout,
      "--- STDERR ---",
      execResult.stderr,
    ].join("\n");

    const artifact = await this.artifactStore.writeTextArtifact(
      "verification",
      runId,
      combinedOutput,
      this.maxOutputBytes
    );

    const summaryTail = truncateWithMarker(
      (execResult.stderr || execResult.stdout || "").trim(),
      1500,
      "VERIFICATION_SUMMARY"
    ).text;

    const run: VerificationRun = {
      id: runId,
      profileId: approvedProfile.id,
      profileLabel: approvedProfile.label,
      command: approvedProfile.command,
      checkpointId: params.checkpointId,
      submissionId: params.submissionId,
      taskId: params.taskId,
      startedAt,
      completedAt,
      durationMs,
      exitCode: execResult.exitCode ?? undefined,
      status: execResult.status,
      outputRef: artifact.ref,
      outputSummary: summaryTail,
      environmentFingerprint: envFingerprint,
    };

    this.logger.info("Completed verification run", {
      runId,
      status: run.status,
      durationMs,
      exitCode: run.exitCode,
    });

    return { run, updatedProfile: approvedProfile };
  }

  private executeCommand(
    command: string,
    cwd: string,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<{
    stdout: string;
    stderr: string;
    exitCode: number | null;
    timedOut: boolean;
    cancelled: boolean;
    status: VerificationRunStatus;
  }> {
    return new Promise((resolve) => {
      if (signal?.aborted) {
        resolve({
          stdout: "",
          stderr: "Cancelled before execution.",
          exitCode: null,
          timedOut: false,
          cancelled: true,
          status: "cancelled",
        });
        return;
      }

      const useProcessGroup = process.platform !== "win32";
      const child = spawn(command, {
        cwd,
        shell: true,
        detached: useProcessGroup,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let totalCaptured = 0;
      let timedOut = false;
      let cancelled = false;
      let settled = false;

      const appendChunk = (target: Buffer[], chunk: Buffer) => {
        if (totalCaptured >= this.maxOutputBytes) {
          return;
        }
        const remaining = this.maxOutputBytes - totalCaptured;
        const slice = chunk.byteLength > remaining ? chunk.subarray(0, remaining) : chunk;
        target.push(slice);
        totalCaptured += slice.byteLength;
      };

      child.stdout?.on("data", (chunk: Buffer) => appendChunk(stdoutChunks, chunk));
      child.stderr?.on("data", (chunk: Buffer) => appendChunk(stderrChunks, chunk));

      const killChild = () => {
        try {
          if (useProcessGroup && child.pid) {
            process.kill(-child.pid, "SIGTERM");
          } else {
            child.kill("SIGTERM");
          }
          setTimeout(() => {
            try {
              if (useProcessGroup && child.pid) {
                process.kill(-child.pid, "SIGKILL");
              } else if (!child.killed) {
                child.kill("SIGKILL");
              }
            } catch {
              // Ignore already-exited process group
            }
          }, 250).unref();
        } catch {
          // Ignore already-exited process
        }
      };

      const timer = setTimeout(() => {
        timedOut = true;
        killChild();
      }, timeoutMs);
      timer.unref();

      const onAbort = () => {
        cancelled = true;
        killChild();
      };
      signal?.addEventListener("abort", onAbort, { once: true });

      const finish = (exitCode: number | null, errored = false) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);

        const stdout = Buffer.concat(stdoutChunks).toString("utf8");
        const stderr = Buffer.concat(stderrChunks).toString("utf8");
        let status: VerificationRunStatus;
        if (cancelled) {
          status = "cancelled";
        } else if (timedOut || errored) {
          status = "error";
        } else if (exitCode === 0) {
          status = "passed";
        } else {
          status = "failed";
        }

        resolve({ stdout, stderr, exitCode, timedOut, cancelled, status });
      };

      child.on("error", (err) => {
        stderrChunks.push(Buffer.from(`\nProcess error: ${err.message}`, "utf8"));
        finish(null, true);
      });

      child.on("close", (code) => {
        finish(code, false);
      });
    });
  }
}
