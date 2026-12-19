import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { createSampleProjectState } from "../../src/domain/services/samplePlan";
import { JsonProjectStore } from "../../src/storage/jsonProjectStore";
import { ArtifactStore } from "../../src/storage/artifactStore";
import { AppError } from "../../src/util/errors";

describe("JsonProjectStore and ArtifactStore", () => {
  it("saves and reloads project state atomically", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "la-store-"));
    try {
      const store = new JsonProjectStore(tmpDir, "workspace-storage");
      assert.equal(await store.exists(), false);
      assert.equal(await store.load(), null);

      const sample = createSampleProjectState(tmpDir, "demo");
      await store.save(sample);
      assert.equal(await store.exists(), true);

      const loaded = await store.load();
      assert.ok(loaded);
      assert.equal(loaded.project.id, sample.project.id);
      assert.equal(loaded.tasks.length, 3);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("backs up corrupt JSON and rejects incompatible newer schemaVersion", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "la-corrupt-"));
    try {
      const store = new JsonProjectStore(tmpDir);
      await fs.writeFile(path.join(tmpDir, "project-state.json"), "{ invalid json", "utf8");

      await assert.rejects(
        () => store.load(),
        (err: unknown) => err instanceof AppError && err.code === "STORAGE_CORRUPT"
      );

      const files = await fs.readdir(tmpDir);
      assert.ok(files.some((f) => f.includes(".corrupt.") && f.endsWith(".bak")));

      await fs.writeFile(
        path.join(tmpDir, "project-state.json"),
        JSON.stringify({ schemaVersion: 999, project: { id: "1", goal: "x" } }),
        "utf8"
      );
      await assert.rejects(
        () => store.load(),
        (err: unknown) => err instanceof AppError && err.code === "STORAGE_INCOMPATIBLE_VERSION"
      );
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("stores, truncates, and guards artifact paths", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "la-art-"));
    try {
      const artifacts = new ArtifactStore(tmpDir);
      const res = await artifacts.writeTextArtifact("verification", "run-1", "a".repeat(500), 100);
      assert.equal(res.truncated, true);
      const loaded = await artifacts.readTextArtifact(res.ref);
      assert.ok(loaded?.includes("[TRUNCATED ARTIFACT:verification"));

      assert.throws(() => artifacts.getArtifactPath("../../etc/passwd"));
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
