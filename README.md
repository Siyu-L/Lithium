# Learning AI Coding Assistant (VS Code Extension)

A learning-first VS Code / VSCodium extension that decomposes software projects into dependency-aware milestones and small tasks, provides graduated hints, reviews editor selections and task diffs against explicit acceptance criteria, runs user-approved verification commands, and investigates regressions across checkpoints.

For the full architectural specification, see [DESIGN.md](./DESIGN.md). For implementation choices and assumptions, see [IMPLEMENTATION_NOTES.md](./IMPLEMENTATION_NOTES.md).

## Features

- **Project & Task Planning:** Generate structured, acyclic milestone/task plans for empty workspaces or existing repositories, or start offline with a sample task plan. Review, edit, and approve plans before starting work.
- **Graduated Task Assistance:** Request help scoped to the active task at four explicit levels (Conceptual Hint, Directional Hint, Implementation Outline, Detailed Assistance). AI-proposed edits require explicit preview & approval before writing to disk.
- **Targeted & Full-Task Code Review:**
  - **Review Selection** (editor context menu) for focused advisory feedback.
  - **Submit Task for Review** with a Git-scoped diff preview (or non-Git file-set fallback), dirty-baseline warnings, file inclusion checkboxes, and reversible secret redactions.
- **Verification & Acceptance Policy:** Discover or define verification commands (requiring explicit user approval and Workspace Trust), enforce required checks, and choose between **Guided** (default) or **Auto-advance** acceptance.
- **Checkpoints & Regression Investigation:** Record baseline, diagnostic, and accepted checkpoints without creating automatic Git commits. Detect when previously passing checks fail and generate hypothesis-based investigation reports.

## Building & Testing

```bash
npm install
npm run compile
npm test
```

## Running in VS Code

1. Open this folder in VS Code.
2. Press `F5` (Extension Development Host) or package with `vsce` after `npm run compile`.
3. Open the **Learning Assistant** icon in the Activity Bar.
4. Run **Learning Assistant: Configure AI Provider** to set your provider (`openai-compatible` or `anthropic`), explicit model ID, and store your API key in VS Code `SecretStorage` — or run **Create Sample Task Plan** to explore offline.
