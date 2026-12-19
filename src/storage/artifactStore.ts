import * as fs from "node:fs/promises";
import * as path from "node:path";
import { atomicWriteFile, ensureDir, fileExists, resolveWithinRoot, truncateWithMarker } from "../util/fsUtils";

export type ArtifactCategory = "submissions" | "verification" | "checkpoints" | "investigations";

export class ArtifactStore {
  private readonly artifactsRoot: string;

  constructor(baseDir: string) {
    this.artifactsRoot = path.join(baseDir, "artifacts");
  }

  async writeTextArtifact(
    category: ArtifactCategory,
    artifactId: string,
    content: string,
    maxBytes = 512 * 1024
  ): Promise<{ ref: string; truncated: boolean; byteSize: number }> {
    const safeId = artifactId.replace(/[^a-zA-Z0-9._-]/g, "_");
    const relRef = path.posix.join(category, `${safeId}.txt`);
    const targetPath = resolveWithinRoot(this.artifactsRoot, relRef);
    await ensureDir(path.dirname(targetPath));

    const { text, truncated } = truncateWithMarker(content, maxBytes, `ARTIFACT:${category}`);
    await atomicWriteFile(targetPath, text);
    return {
      ref: relRef,
      truncated,
      byteSize: Buffer.byteLength(text, "utf8"),
    };
  }

  async readTextArtifact(relRef: string): Promise<string | null> {
    const targetPath = resolveWithinRoot(this.artifactsRoot, relRef);
    if (!(await fileExists(targetPath))) {
      return null;
    }
    return fs.readFile(targetPath, "utf8");
  }

  getArtifactPath(relRef: string): string {
    return resolveWithinRoot(this.artifactsRoot, relRef);
  }
}
