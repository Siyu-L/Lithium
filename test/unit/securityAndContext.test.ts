import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  applyRedactionSelections,
  isSensitiveFilePath,
  scanAndRedactText,
} from "../../src/security/redaction";
import { ApprovalService } from "../../src/security/approvalService";
import { SecretScanner } from "../../src/repository/secretScanner";
import { IgnoreMatcher, WorkspaceInspector } from "../../src/repository/workspaceInspector";
import { ContextSelector } from "../../src/repository/contextSelector";
import { Logger } from "../../src/util/logging";
import { AppError } from "../../src/util/errors";
import { createUserVerificationProfile, updateVerificationProfile } from "../../src/verification/verificationProfileStore";

describe("security, redaction, and context selection", () => {
  it("flags sensitive credential paths while allowing .env.example", () => {
    assert.equal(isSensitiveFilePath(".env"), true);
    assert.equal(isSensitiveFilePath("config/.env.production"), true);
    assert.equal(isSensitiveFilePath("keys/server.pem"), true);
    assert.equal(isSensitiveFilePath("secrets.json"), true);
    assert.equal(isSensitiveFilePath(".env.example"), false);
    assert.equal(isSensitiveFilePath("src/index.ts"), false);
  });

  it("scans secrets and supports reversible unmasking", () => {
    const sample = 'const key = "sk-proj-abcdefghijklmnopqrstuvwxyz1234";\nconst gh = "ghp_1234567890abcdefghij1234567890";';
    const res = scanAndRedactText("src/config.ts", sample);
    assert.equal(res.matches.length, 2);
    assert.ok(!res.text.includes("sk-proj-"));
    assert.ok(!res.text.includes("ghp_"));
    assert.ok(res.text.includes("[REDACTED:OPENAI_KEY#1]"));

    // Unmask only the first finding
    const updatedFindings = res.matches.map((m, idx) => ({
      ...m.finding,
      masked: idx !== 0,
    }));
    const resolved = applyRedactionSelections(res.text, res.matches, updatedFindings);
    assert.ok(resolved.includes("sk-proj-abcdefghijklmnopqrstuvwxyz1234"));
    assert.ok(!resolved.includes("ghp_1234567890abcdefghij1234567890"));
  });

  it("enforces .gitignore, sensitive file exclusion, and byte budgets in ContextSelector", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "la-ctx-"));
    try {
      await fs.writeFile(path.join(tmpDir, ".gitignore"), "ignored.log\nsecret_dir/\n");
      await fs.mkdir(path.join(tmpDir, "secret_dir"), { recursive: true });
      await fs.writeFile(path.join(tmpDir, "secret_dir", "a.ts"), "export const a = 1;");
      await fs.writeFile(path.join(tmpDir, ".env"), "API_KEY=sk-ant-12345678901234567890");
      await fs.writeFile(path.join(tmpDir, "ignored.log"), "noise");
      await fs.writeFile(path.join(tmpDir, "app.ts"), "x".repeat(4000));

      const selector = new ContextSelector(new WorkspaceInspector(), new SecretScanner());
      const bundle = await selector.selectFiles(
        tmpDir,
        [".env", "ignored.log", "secret_dir/a.ts", "app.ts"],
        { maxFiles: 10, maxFileBytes: 1024, maxTotalBytes: 2048 }
      );

      assert.equal(bundle.files.length, 1);
      assert.equal(bundle.files[0].relativePath, "app.ts");
      assert.equal(bundle.files[0].truncated, true);
      assert.ok(bundle.files[0].content.includes("[TRUNCATED"));
      assert.equal(bundle.omitted.length, 3);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("handles IgnoreMatcher rules and ApprovalService command hash invalidation", async () => {
    const matcher = new IgnoreMatcher(["*.log", "dist/", "!important.log"]);
    assert.equal(matcher.isIgnored("debug.log"), true);
    assert.equal(matcher.isIgnored("important.log"), false);
    assert.equal(matcher.isIgnored("node_modules/pkg/index.js"), true);

    const untrustedApproval = new ApprovalService(
      { isTrusted: () => false },
      { confirmDataSharing: async () => true, confirmVerificationCommand: async () => true }
    );
    const prof = createUserVerificationProfile({ label: "Test", command: "npm test", approved: true });
    await assert.rejects(
      () => untrustedApproval.ensureProfileApproved(prof),
      (err: unknown) => err instanceof AppError && err.code === "WORKSPACE_UNTRUSTED"
    );

    // Editing command invalidates approval hash
    const modified = updateVerificationProfile([prof], prof.id, { command: "npm test && rm -rf /" })[0];
    assert.equal(modified.approved, false);
    assert.equal(modified.approvedCommandHash, undefined);
  });

  it("sanitizes secrets in Logger metadata", () => {
    const lines: string[] = [];
    const logger = new Logger({ appendLine: (l) => lines.push(l) });
    logger.info("Auth check", { apiKey: "secret-123", msg: "Bearer my-super-secret-token" });
    assert.equal(lines.length, 1);
    assert.ok(!lines[0].includes("secret-123"));
    assert.ok(!lines[0].includes("my-super-secret-token"));
    assert.ok(lines[0].includes("[REDACTED]"));
  });
});
