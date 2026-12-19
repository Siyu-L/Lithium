import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as crypto from "node:crypto";

export async function ensureDir(dirPath: string): Promise<void> {
  await fs.mkdir(dirPath, { recursive: true });
}

export async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Atomically writes UTF-8 text by creating a temporary file in the same directory
 * and renaming it over the target path.
 */
export async function atomicWriteFile(targetPath: string, content: string): Promise<void> {
  const dir = path.dirname(targetPath);
  await ensureDir(dir);
  const tmpPath = path.join(dir, `.${path.basename(targetPath)}.tmp.${crypto.randomUUID()}`);
  try {
    const handle = await fs.open(tmpPath, "w", 0o600);
    try {
      await handle.writeFile(content, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(tmpPath, targetPath);
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

/**
 * Ensures a relative or candidate path resolves strictly within rootDir.
 */
export function resolveWithinRoot(rootDir: string, candidatePath: string): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(resolvedRoot, candidatePath);
  const relative = path.relative(resolvedRoot, resolvedCandidate);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Path escapes workspace root: ${candidatePath}`);
  }
  return resolvedCandidate;
}

export function toPosixPath(filePath: string): string {
  return filePath.split(path.sep).join("/");
}

export function sha256(content: string | Buffer): string {
  return crypto.createHash("sha256").update(content).digest("hex");
}

export function truncateWithMarker(
  text: string,
  maxBytes: number,
  label = "CONTENT"
): { text: string; truncated: boolean; originalBytes: number } {
  const buf = Buffer.from(text, "utf8");
  if (buf.byteLength <= maxBytes) {
    return { text, truncated: false, originalBytes: buf.byteLength };
  }
  const marker = `\n[TRUNCATED ${label}: showed ${maxBytes} of ${buf.byteLength} bytes]`;
  const sliced = buf.subarray(0, Math.max(0, maxBytes)).toString("utf8");
  return {
    text: `${sliced}${marker}`,
    truncated: true,
    originalBytes: buf.byteLength,
  };
}
