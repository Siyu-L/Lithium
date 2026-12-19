import * as fs from "node:fs/promises";
import { Checkpoint, FileChangeType, SecretFinding } from "../domain/models";
import { resolveWithinRoot, truncateWithMarker } from "../util/fsUtils";
import { ScannedFileContent, SecretScanner } from "../repository/secretScanner";
import { ContextBudget, ContextSelector } from "../repository/contextSelector";
import { isBinaryFile, WorkspaceInspector } from "../repository/workspaceInspector";
import { GitAdapter, GitStatusEntry } from "./gitAdapter";

export interface PreviewFileItem {
  relativePath: string;
  changeType: FileChangeType;
  included: boolean;
  preExistingDirty: boolean;
  contentOrDiff: string;
  byteSize: number;
  truncated: boolean;
  omittedReason?: string;
  secretFindings: SecretFinding[];
  scanned?: ScannedFileContent;
}

export interface SubmissionPreview {
  gitAvailable: boolean;
  baseCheckpointId?: string;
  files: PreviewFileItem[];
  omitted: Array<{ relativePath: string; reason: string }>;
  totalBytes: number;
  warnings: string[];
}

export class DiffCollector {
  constructor(
    private readonly gitAdapter: GitAdapter,
    private readonly inspector: WorkspaceInspector,
    private readonly secretScanner: SecretScanner,
    private readonly contextSelector: ContextSelector
  ) {}

  async collectPreview(params: {
    workspaceRoot: string;
    startingCheckpoint?: Checkpoint;
    budget: ContextBudget;
    fallbackSelectedPaths?: string[];
    signal?: AbortSignal;
  }): Promise<SubmissionPreview> {
    const { workspaceRoot, startingCheckpoint, budget, fallbackSelectedPaths, signal } = params;
    const isGit = await this.gitAdapter.isGitRepo(workspaceRoot, signal);

    if (!isGit) {
      return this.collectNonGitPreview(workspaceRoot, startingCheckpoint, budget, fallbackSelectedPaths ?? []);
    }

    const matcher = await this.inspector.buildIgnoreMatcher(workspaceRoot, budget.excludeGlobs ?? []);
    const statusEntries = await this.gitAdapter.getStatus(workspaceRoot, signal);
    const baseDirtyPaths = new Set(startingCheckpoint?.changedPaths ?? []);
    const baseHead = startingCheckpoint?.gitHeadSha;
    const currentHead = await this.gitAdapter.getHeadSha(workspaceRoot, signal);

    // Collect paths changed since baseHead or currently dirty/untracked
    const candidateMap = new Map<string, GitStatusEntry>();
    for (const entry of statusEntries) {
      candidateMap.set(entry.path, entry);
    }

    // Also include files committed since baseHead if HEAD advanced
    const committedDiffPaths: string[] = [];
    if (baseHead && currentHead && baseHead !== currentHead) {
      const fullRange = await this.gitAdapter.getDiffSinceCommit(workspaceRoot, baseHead, undefined, signal);
      for (const line of fullRange.diff.split("\n")) {
        const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
        if (match && match[2]) {
          committedDiffPaths.push(match[2]);
        }
      }
    }

    const allCandidatePaths = Array.from(new Set([...candidateMap.keys(), ...committedDiffPaths])).sort();

    const files: PreviewFileItem[] = [];
    const omitted: Array<{ relativePath: string; reason: string }> = [];
    const warnings: string[] = [];
    let totalBytes = 0;

    if (allCandidatePaths.some((p) => baseDirtyPaths.has(p))) {
      warnings.push(
        "Some modified files were already dirty when this task started. Review and uncheck any unrelated changes before submitting."
      );
    }

    for (const rel of allCandidatePaths) {
      if (files.length >= budget.maxFiles) {
        omitted.push({ relativePath: rel, reason: `Reached maxFiles limit (${budget.maxFiles})` });
        continue;
      }
      if (matcher.isIgnored(rel)) {
        omitted.push({ relativePath: rel, reason: "Excluded by ignore rules" });
        continue;
      }
      if (this.secretScanner.isSensitivePath(rel)) {
        omitted.push({ relativePath: rel, reason: "Excluded sensitive file path" });
        continue;
      }

      const entry = candidateMap.get(rel);
      const changeType = resolveChangeType(entry);
      const preExistingDirty = baseDirtyPaths.has(rel);

      let rawContent = "";
      if (entry?.untracked) {
        const fullPath = resolveWithinRoot(workspaceRoot, rel);
        if (await isBinaryFile(fullPath)) {
          omitted.push({ relativePath: rel, reason: "Excluded binary untracked file" });
          continue;
        }
        const text = await fs.readFile(fullPath, "utf8").catch(() => null);
        if (text === null) {
          omitted.push({ relativePath: rel, reason: "Unable to read untracked file" });
          continue;
        }
        rawContent = `--- /dev/null\n+++ b/${rel}\n${text}`;
      } else {
        const diffRes = await this.gitAdapter.getDiffSinceCommit(workspaceRoot, baseHead, [rel], signal);
        rawContent = diffRes.diff;
        if (!rawContent.trim()) {
          continue;
        }
      }

      const remaining = budget.maxTotalBytes - totalBytes;
      if (remaining <= 256) {
        omitted.push({ relativePath: rel, reason: `Reached maxTotalBytes limit (${budget.maxTotalBytes})` });
        continue;
      }

      const allowed = Math.min(budget.maxFileBytes, remaining);
      const bounded = truncateWithMarker(rawContent, allowed, rel);
      const scanned = this.secretScanner.scanText(rel, bounded.text);
      const byteSize = Buffer.byteLength(scanned.redactedContent, "utf8");
      totalBytes += byteSize;

      files.push({
        relativePath: rel,
        changeType,
        included: true,
        preExistingDirty,
        contentOrDiff: scanned.redactedContent,
        byteSize,
        truncated: bounded.truncated,
        secretFindings: scanned.findings,
        scanned,
      });
    }

    if (files.some((f) => f.secretFindings.length > 0)) {
      warnings.push("Likely secrets were detected and masked in the preview. Inspect before submitting.");
    }

    return {
      gitAvailable: true,
      baseCheckpointId: startingCheckpoint?.id,
      files,
      omitted,
      totalBytes,
      warnings,
    };
  }

  private async collectNonGitPreview(
    workspaceRoot: string,
    startingCheckpoint: Checkpoint | undefined,
    budget: ContextBudget,
    selectedPaths: string[]
  ): Promise<SubmissionPreview> {
    const warnings = [
      "Git is unavailable in this workspace. Using file-set submission; change attribution and historical comparison will be weaker.",
    ];

    let paths = selectedPaths;
    if (paths.length === 0) {
      const inv = await this.inspector.inspect(workspaceRoot, { excludeGlobs: budget.excludeGlobs });
      paths = inv.files.slice(0, budget.maxFiles);
    }

    const bundle = await this.contextSelector.selectFiles(workspaceRoot, paths, budget);
    const files: PreviewFileItem[] = bundle.files.map((f) => {
      const scanned = this.secretScanner.scanText(f.relativePath, f.content);
      return {
        relativePath: f.relativePath,
        changeType: "modified",
        included: true,
        preExistingDirty: false,
        contentOrDiff: scanned.redactedContent,
        byteSize: f.byteSize,
        truncated: f.truncated,
        secretFindings: f.secretFindings,
        scanned,
      };
    });

    return {
      gitAvailable: false,
      baseCheckpointId: startingCheckpoint?.id,
      files,
      omitted: bundle.omitted,
      totalBytes: bundle.totalBytes,
      warnings,
    };
  }
}

function resolveChangeType(entry?: GitStatusEntry): FileChangeType {
  if (!entry) {
    return "modified";
  }
  if (entry.untracked || entry.indexStatus === "A") {
    return "added";
  }
  if (entry.indexStatus === "D" || entry.workTreeStatus === "D") {
    return "deleted";
  }
  if (entry.indexStatus === "R") {
    return "renamed";
  }
  return "modified";
}
