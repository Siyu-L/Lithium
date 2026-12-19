import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import { AcceptancePolicyMode, Checkpoint, CheckpointStatus } from "../domain/models";
import { ArtifactStore } from "../storage/artifactStore";
import { resolveWithinRoot, sha256 } from "../util/fsUtils";
import { WorkspaceInspector } from "../repository/workspaceInspector";
import { GitAdapter } from "./gitAdapter";

export class CheckpointManager {
  constructor(
    private readonly gitAdapter: GitAdapter,
    private readonly inspector: WorkspaceInspector,
    private readonly artifactStore: ArtifactStore
  ) {}

  async createCheckpoint(params: {
    projectId: string;
    workspaceRoot: string;
    status: CheckpointStatus;
    taskId?: string;
    parentCheckpointId?: string;
    submissionId?: string;
    reviewId?: string;
    verificationRunIds?: string[];
    acceptancePolicy?: AcceptancePolicyMode;
    excludeGlobs?: string[];
    signal?: AbortSignal;
  }): Promise<Checkpoint> {
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const isGit = await this.gitAdapter.isGitRepo(params.workspaceRoot, params.signal);

    let gitHeadSha: string | undefined;
    let changedPaths: string[] = [];
    let snapshotText = "";
    let incompleteArtifactReason: string | undefined;

    if (isGit) {
      gitHeadSha = await this.gitAdapter.getHeadSha(params.workspaceRoot, params.signal);
      const statusEntries = await this.gitAdapter.getStatus(params.workspaceRoot, params.signal);
      changedPaths = statusEntries.map((e) => e.path).sort();
      const diffRes = await this.gitAdapter
        .getDiffSinceCommit(params.workspaceRoot, gitHeadSha, undefined, params.signal)
        .catch(() => ({ diff: "", truncated: true }));
      snapshotText = [
        `gitHeadSha=${gitHeadSha ?? "(unborn)"}`,
        `changedPaths=${changedPaths.join(",")}`,
        diffRes.diff,
      ].join("\n");
      if (diffRes.truncated) {
        incompleteArtifactReason = "Git diff snapshot exceeded size cap and was truncated.";
      }
    } else {
      const inv = await this.inspector.inspect(params.workspaceRoot, {
        excludeGlobs: params.excludeGlobs,
      });
      const fileFingerprints: string[] = [];
      for (const rel of inv.files) {
        const full = resolveWithinRoot(params.workspaceRoot, rel);
        const stat = await fs.stat(full).catch(() => null);
        if (stat) {
          fileFingerprints.push(`${rel}:${stat.size}:${Math.floor(stat.mtimeMs)}`);
        }
      }
      changedPaths = inv.files;
      snapshotText = `non-git\n${fileFingerprints.join("\n")}`;
      incompleteArtifactReason = "Git is not initialized; checkpoint stores file metadata fingerprint rather than full content snapshot.";
    }

    const workingTreeFingerprint = sha256(snapshotText);
    const artifact = await this.artifactStore.writeTextArtifact("checkpoints", id, snapshotText);
    if (artifact.truncated && !incompleteArtifactReason) {
      incompleteArtifactReason = "Checkpoint snapshot artifact was truncated at storage byte limit.";
    }

    return {
      id,
      projectId: params.projectId,
      taskId: params.taskId,
      parentCheckpointId: params.parentCheckpointId,
      createdAt,
      gitHeadSha,
      workingTreeFingerprint,
      changedPaths,
      snapshotArtifactRef: artifact.ref,
      incompleteArtifactReason,
      submissionId: params.submissionId,
      reviewId: params.reviewId,
      verificationRunIds: params.verificationRunIds ?? [],
      acceptancePolicy: params.acceptancePolicy,
      status: params.status,
    };
  }
}
