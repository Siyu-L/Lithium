import { execFile } from "node:child_process";
import * as path from "node:path";
import { AppError } from "../util/errors";
import { resolveWithinRoot, truncateWithMarker } from "../util/fsUtils";

export interface GitStatusEntry {
  path: string;
  indexStatus: string;
  workTreeStatus: string;
  untracked: boolean;
}

export interface GitCommitSummary {
  sha: string;
  subject: string;
}

export interface GitAdapter {
  isGitRepo(workspaceRoot: string, signal?: AbortSignal): Promise<boolean>;
  getHeadSha(workspaceRoot: string, signal?: AbortSignal): Promise<string | undefined>;
  getStatus(workspaceRoot: string, signal?: AbortSignal): Promise<GitStatusEntry[]>;
  getDiffSinceCommit(
    workspaceRoot: string,
    baseSha?: string,
    paths?: string[],
    signal?: AbortSignal
  ): Promise<{ diff: string; truncated: boolean }>;
  getDiffBetweenCommits(
    workspaceRoot: string,
    fromSha: string,
    toSha: string,
    signal?: AbortSignal
  ): Promise<{ diff: string; truncated: boolean }>;
  getRecentCommits(
    workspaceRoot: string,
    sinceSha?: string,
    limit?: number,
    signal?: AbortSignal
  ): Promise<GitCommitSummary[]>;
}

export interface CliGitOptions {
  timeoutMs?: number;
  maxOutputBytes?: number;
}

export class CliGitAdapter implements GitAdapter {
  private readonly timeoutMs: number;
  private readonly maxOutputBytes: number;

  constructor(options: CliGitOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.maxOutputBytes = options.maxOutputBytes ?? 1024 * 1024;
  }

  private runGit(
    workspaceRoot: string,
    args: string[],
    signal?: AbortSignal
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new AppError("CANCELLED", "Git operation cancelled."));
        return;
      }

      const child = execFile(
        "git",
        args,
        {
          cwd: workspaceRoot,
          timeout: this.timeoutMs,
          maxBuffer: this.maxOutputBytes * 2,
          windowsHide: true,
        },
        (error, stdout, stderr) => {
          if (signal?.aborted) {
            reject(new AppError("CANCELLED", "Git operation cancelled."));
            return;
          }
          if (error) {
            const errObj = error as NodeJS.ErrnoException & { killed?: boolean; code?: unknown };
            if (errObj.code === "ENOENT") {
              reject(new AppError("GIT_UNAVAILABLE", "Git executable was not found on PATH."));
              return;
            }
            if (errObj.killed) {
              reject(new AppError("TIMEOUT", `Git command timed out after ${this.timeoutMs}ms.`));
              return;
            }
            const exitCode = typeof errObj.code === "number" ? errObj.code : 1;
            resolve({ stdout: stdout ?? "", stderr: stderr ?? "", exitCode });
            return;
          }
          resolve({ stdout: stdout ?? "", stderr: stderr ?? "", exitCode: 0 });
        }
      );

      if (signal) {
        const onAbort = () => {
          child.kill("SIGTERM");
        };
        signal.addEventListener("abort", onAbort, { once: true });
        child.once("exit", () => signal.removeEventListener("abort", onAbort));
      }
    });
  }

  async isGitRepo(workspaceRoot: string, signal?: AbortSignal): Promise<boolean> {
    try {
      const res = await this.runGit(workspaceRoot, ["rev-parse", "--is-inside-work-tree"], signal);
      return res.exitCode === 0 && res.stdout.trim() === "true";
    } catch (err) {
      if (err instanceof AppError && err.code === "GIT_UNAVAILABLE") {
        return false;
      }
      throw err;
    }
  }

  async getHeadSha(workspaceRoot: string, signal?: AbortSignal): Promise<string | undefined> {
    const res = await this.runGit(workspaceRoot, ["rev-parse", "HEAD"], signal);
    if (res.exitCode !== 0) {
      // Unborn HEAD (repository initialized with no commits yet)
      return undefined;
    }
    const sha = res.stdout.trim();
    return sha || undefined;
  }

  async getStatus(workspaceRoot: string, signal?: AbortSignal): Promise<GitStatusEntry[]> {
    const res = await this.runGit(workspaceRoot, ["status", "--porcelain=v1", "-z"], signal);
    if (res.exitCode !== 0) {
      throw new AppError("GIT_ERROR", `git status failed: ${res.stderr.trim()}`);
    }

    const entries: GitStatusEntry[] = [];
    const tokens = res.stdout.split("\0");
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (!token || token.length < 4) {
        continue;
      }
      const x = token[0];
      const y = token[1];
      let filePath = token.slice(3);
      // Rename/copy entries have an extra NUL-separated source path
      if ((x === "R" || x === "C") && i + 1 < tokens.length) {
        i++;
      }
      filePath = filePath.split(path.sep).join("/");
      entries.push({
        path: filePath,
        indexStatus: x,
        workTreeStatus: y,
        untracked: x === "?" && y === "?",
      });
    }
    return entries;
  }

  async getDiffSinceCommit(
    workspaceRoot: string,
    baseSha?: string,
    paths?: string[],
    signal?: AbortSignal
  ): Promise<{ diff: string; truncated: boolean }> {
    const safePaths = (paths ?? []).map((p) => {
      resolveWithinRoot(workspaceRoot, p);
      return p;
    });

    let rawDiff = "";
    if (baseSha) {
      const args = ["diff", "--no-color", baseSha];
      if (safePaths.length > 0) {
        args.push("--", ...safePaths);
      }
      const res = await this.runGit(workspaceRoot, args, signal);
      if (res.exitCode !== 0) {
        throw new AppError("GIT_ERROR", `git diff failed: ${res.stderr.trim()}`);
      }
      rawDiff = res.stdout;
    } else {
      // No commits yet: combine staged + unstaged diffs
      const stagedArgs = ["diff", "--no-color", "--cached"];
      const unstagedArgs = ["diff", "--no-color"];
      if (safePaths.length > 0) {
        stagedArgs.push("--", ...safePaths);
        unstagedArgs.push("--", ...safePaths);
      }
      const [staged, unstaged] = await Promise.all([
        this.runGit(workspaceRoot, stagedArgs, signal),
        this.runGit(workspaceRoot, unstagedArgs, signal),
      ]);
      rawDiff = [staged.stdout, unstaged.stdout].filter(Boolean).join("\n");
    }

    const bounded = truncateWithMarker(rawDiff, this.maxOutputBytes, "GIT_DIFF");
    return { diff: bounded.text, truncated: bounded.truncated };
  }

  async getDiffBetweenCommits(
    workspaceRoot: string,
    fromSha: string,
    toSha: string,
    signal?: AbortSignal
  ): Promise<{ diff: string; truncated: boolean }> {
    const res = await this.runGit(workspaceRoot, ["diff", "--no-color", fromSha, toSha], signal);
    if (res.exitCode !== 0) {
      throw new AppError("GIT_ERROR", `git diff ${fromSha}..${toSha} failed: ${res.stderr.trim()}`);
    }
    const bounded = truncateWithMarker(res.stdout, this.maxOutputBytes, "GIT_DIFF_RANGE");
    return { diff: bounded.text, truncated: bounded.truncated };
  }

  async getRecentCommits(
    workspaceRoot: string,
    sinceSha?: string,
    limit = 20,
    signal?: AbortSignal
  ): Promise<GitCommitSummary[]> {
    const rangeArgs = sinceSha ? [`${sinceSha}..HEAD`] : [];
    const res = await this.runGit(
      workspaceRoot,
      ["log", `-n`, String(limit), "--format=%H%x09%s", ...rangeArgs],
      signal
    );
    if (res.exitCode !== 0) {
      return [];
    }
    return res.stdout
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const [sha, ...rest] = line.split("\t");
        return { sha, subject: rest.join("\t") };
      });
  }
}
