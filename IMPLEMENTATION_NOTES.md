# Implementation Notes & Architecture Decisions

This document supplements [DESIGN.md](./DESIGN.md) (kept unmodified as the baseline specification) with concrete implementation decisions, assumptions, and module details.

## Technology & Dependency Choices

- **Language & Compiler:** TypeScript (`strict: true`) targeting Node.js 20+ / VS Code Extension Host (`engines.vscode: ^1.85.0`), compiled with `tsc` to `out/`.
- **Zero Runtime Dependencies:** The extension uses Node.js built-ins (`node:fs/promises`, `node:path`, `node:crypto`, `node:child_process`, native `fetch`) and the `vscode` host API. This avoids bundler complexity, minimizes attack surface, and keeps packaging lightweight.
- **Testing:** Uses Node's built-in `node:test` runner (`node --test`) and `node:assert/strict` against compiled `out/` modules:
  - `test/unit/`: Pure domain, validation, secret-scanning, diff-normalization, regression-detection, and storage tests.
  - `test/integration/`: Real temporary Git & non-Git workspace tests (workspace inspection, diff collection, checkpoints, verification execution, regression across commits/checkpoints).
  - `test/extension/`: Extension-layer tests using a lightweight VS Code API harness to verify command registration, TreeView state, Webview message validation/disposal, and persistence lifecycle.

## Assumptions & Trade-offs

1. **AI Provider & Authentication Architecture (Section 12.2, 19 #5, Appendix A):**
   - Supports four explicit providers via `ProviderRegistry` / `ProviderManager`: native `openai`, native `anthropic`, native `gemini`, and configurable `openai-compatible` endpoints.
   - No model or API key is silently assumed. Users explicitly choose a provider, authentication method (`api-key`, billed by provider), model ID, optional base URL (for `openai-compatible` only), and store API keys in VS Code `SecretStorage` (`learningAssistant.provider.<providerId>.apiKey`).
   - `learningAssistant.ai.*` settings use `"scope": "application"` and `openai-compatible` credentials are bound to their configured endpoint origin (`boundOrigin`) so changing the host prevents forwarding the previous host's key.
   - Consumer-subscription OAuth and external CLI integrations are intentionally left unimplemented until provider-approved public third-party integration flows and terms are verified (per Appendix A.2 and A.12).
   - An injected `AiProvider` and `CredentialSource` contract keep all AI orchestration, testing, and domain logic decoupled from vendor HTTP APIs.
2. **Persistence & Artifacts (Section 10):**
   - Default storage uses VS Code's `context.storageUri` (`workspace-storage` mode), with an optional `repository-local` mode (`.learning-assistant/`) configurable in settings.
   - State is written atomically via temp-file + `rename` within the same directory.
   - Corrupt or future-version `project-state.json` files are backed up with a timestamped `.bak` file and surfaced as a recoverable error instead of silently resetting user history.
3. **Git & Change Attribution (Section 7 & 12.3):**
   - Uses `child_process.execFile("git", ...)` without shell interpolation, enforcing path containment, timeouts, output caps, and cancellation.
   - Never runs automatic `commit`, `reset`, `checkout`, `stash`, `clean`, or `bisect`.
   - Task baseline checkpoints capture `gitHeadSha` (if available) plus a working-tree fingerprint and changed-path snapshot so pre-existing dirty files can be distinguished from new task changes during submission preview.
   - Non-Git workspaces fall back to user-selected workspace files with explicit attribution caveats.
4. **Verification & Security (Section 8 & 13):**
   - Workspace trust (`vscode.workspace.isTrusted`) is checked before running any verification command.
   - Auto-discovered verification commands are saved with `approved: false` and require explicit user approval before execution. Editing a command invalidates prior approval.
   - Secret scanning runs on outgoing diffs/contexts and produces visible, reversible redactions before submission.
5. **Webview UI & Protocol (Section 4.1):**
   - Native VS Code TreeView + Status Bar handle navigation and at-a-glance status; Webview panels handle rich Project/Task Details, Submission Preview, Review Results, Regression Investigation, and Scoped AI Help Chat.
   - Webviews use strict Content-Security-Policy with per-render nonces, typed message validation (`messageProtocol.ts`), and never receive API keys or secrets.
