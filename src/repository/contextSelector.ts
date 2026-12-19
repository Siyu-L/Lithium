import * as fs from "node:fs/promises";
import { SecretFinding } from "../domain/models";
import { resolveWithinRoot, truncateWithMarker } from "../util/fsUtils";
import { SecretScanner } from "./secretScanner";
import { isBinaryFile, WorkspaceInspector } from "./workspaceInspector";

export interface ContextBudget {
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
  excludeGlobs?: string[];
}

export interface SelectedContextFile {
  relativePath: string;
  content: string;
  byteSize: number;
  truncated: boolean;
  secretFindings: SecretFinding[];
}

export interface OmittedContextFile {
  relativePath: string;
  reason: string;
}

export interface ContextBundle {
  files: SelectedContextFile[];
  omitted: OmittedContextFile[];
  totalBytes: number;
  allSecretFindings: SecretFinding[];
}

export class ContextSelector {
  constructor(
    private readonly inspector: WorkspaceInspector,
    private readonly secretScanner: SecretScanner
  ) {}

  async selectFiles(
    workspaceRoot: string,
    candidatePaths: string[],
    budget: ContextBudget
  ): Promise<ContextBundle> {
    const matcher = await this.inspector.buildIgnoreMatcher(workspaceRoot, budget.excludeGlobs ?? []);
    const uniquePaths = Array.from(new Set(candidatePaths));

    const files: SelectedContextFile[] = [];
    const omitted: OmittedContextFile[] = [];
    const allSecretFindings: SecretFinding[] = [];
    let totalBytes = 0;

    for (const rel of uniquePaths) {
      if (files.length >= budget.maxFiles) {
        omitted.push({ relativePath: rel, reason: `Reached maxFiles budget (${budget.maxFiles})` });
        continue;
      }

      if (matcher.isIgnored(rel)) {
        omitted.push({ relativePath: rel, reason: "Excluded by .gitignore or exclusion glob" });
        continue;
      }

      if (this.secretScanner.isSensitivePath(rel)) {
        omitted.push({ relativePath: rel, reason: "Excluded sensitive credential/secret file path" });
        continue;
      }

      let fullPath: string;
      try {
        fullPath = resolveWithinRoot(workspaceRoot, rel);
      } catch {
        omitted.push({ relativePath: rel, reason: "Path outside workspace root" });
        continue;
      }

      const stat = await fs.stat(fullPath).catch(() => null);
      if (!stat || !stat.isFile()) {
        omitted.push({ relativePath: rel, reason: "File not found or not a regular file" });
        continue;
      }

      if (await isBinaryFile(fullPath)) {
        omitted.push({ relativePath: rel, reason: "Excluded binary file" });
        continue;
      }

      const raw = await fs.readFile(fullPath, "utf8").catch(() => null);
      if (raw === null) {
        omitted.push({ relativePath: rel, reason: "Unable to read UTF-8 file" });
        continue;
      }

      const remainingTotal = budget.maxTotalBytes - totalBytes;
      if (remainingTotal <= 256) {
        omitted.push({ relativePath: rel, reason: `Reached maxTotalBytes budget (${budget.maxTotalBytes})` });
        continue;
      }

      const allowedBytes = Math.min(budget.maxFileBytes, remainingTotal);
      const truncatedResult = truncateWithMarker(raw, allowedBytes, rel);
      const scanned = this.secretScanner.scanText(rel, truncatedResult.text);
      const finalBytes = Buffer.byteLength(scanned.redactedContent, "utf8");

      files.push({
        relativePath: rel,
        content: scanned.redactedContent,
        byteSize: finalBytes,
        truncated: truncatedResult.truncated,
        secretFindings: scanned.findings,
      });

      totalBytes += finalBytes;
      allSecretFindings.push(...scanned.findings);
    }

    return {
      files,
      omitted,
      totalBytes,
      allSecretFindings,
    };
  }
}
