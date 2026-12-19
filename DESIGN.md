# Learning-Oriented AI Coding Assistant — Design Document

**Document status:** Initial architecture proposal  
**Target platform:** VS Code-compatible editor (VS Code / VSCodium)  
**Initial implementation:** TypeScript extension  
**Primary audience:** An AI coding agent or engineer implementing the application

---

## 1. Product summary

Build a VS Code extension that turns software projects into a sequence of manageable, educational tasks. The user supplies a project goal and opens either an existing repository or an empty workspace. An AI assistant examines the goal and available project context, proposes milestones and small tasks, and guides the user through them one at a time.

The user implements each task independently or requests help from the AI. When ready, the user submits either a code selection or the changes associated with the task. The system reviews the submission against explicit acceptance criteria, runs or recommends appropriate checks, gives actionable feedback, and advances the project when the task is accepted.

The application must also maintain a durable record of task completion, code changes, test results, and project checkpoints. This history is used to understand the state of the project and investigate regressions when a later change causes previously passing behavior to fail.

### Product principle

**The application should help users become better programmers, not simply produce code for them.**

The AI should explain concepts, decompose work, offer progressive hints, review implementations, and help diagnose failures. It should not default to taking over implementation. The user remains in control of code changes, command execution, task acceptance policy, and what project content is shared with an AI provider.

### Initial product boundaries

The first version is a VS Code extension, not a new editor or a fork of VS Code/VSCodium. Reuse the host editor for editing, file navigation, terminal access, diagnostics, source control, and language support. Keep the task-management and review logic as independent as practical so it can be reused if the product later moves to Theia or a custom IDE.

The first version should use an external AI API through a provider abstraction. Running local models, building a full repository index, and creating a standalone IDE are explicitly out of scope for the MVP.

---

## 2. Goals and non-goals

### 2.1 Goals

1. Let a user describe a project and generate a structured, ordered plan.
2. Support both empty workspaces and existing repositories.
3. Break large goals into milestones, tasks, and (where useful) subtasks with dependencies.
4. Explain the purpose and learning objectives of each task.
5. Let users work independently or request graduated AI assistance.
6. Support targeted code review from an editor selection and full-task review from a Git-based change set.
7. Evaluate work using acceptance criteria, automated checks, and AI code review rather than trusting a model's opinion alone.
8. Track task state, submitted changes, reviews, test evidence, and accepted checkpoints across sessions.
9. Detect when previously passing checks begin failing and use project history to investigate likely regressions.
10. Keep the extension responsive and avoid loading or transmitting the entire repository unnecessarily.
11. Protect user code, secrets, and the local development environment.

### 2.2 Non-goals for the MVP

- Replacing VS Code's editor, terminal, debugger, file explorer, or source-control UI.
- Automatically implementing entire tasks without user involvement.
- Running arbitrary AI-generated shell commands without user approval.
- Guaranteeing that code is bug-free or that an AI review is correct.
- Building a comprehensive semantic code index or embedding database.
- Running LLMs locally.
- Automatically creating, rewriting, or force-pushing Git commits.
- Supporting every language-specific build system with custom integrations. Start with generic, user-approved commands and existing VS Code diagnostics.
- Building collaboration, classroom, grading, or instructor dashboards in the first release.

---

## 3. User experience and primary workflows

### 3.1 Create or initialize a project

1. The user opens a folder/workspace in VS Code or VSCodium.
2. The user opens the assistant's project view and enters a natural-language project goal.
3. The extension inventories the workspace using safe, bounded inspection:
   - directory and file names;
   - README and project documentation;
   - language and build configuration files;
   - existing tests and test commands where detectable;
   - relevant source files selected by the user or identified as relevant.
4. For an empty workspace, the assistant uses the goal and any user-provided constraints to propose a plan. It may include setup tasks such as creating the initial project structure.
5. For an existing repository, the assistant summarizes its understanding of the current project and identifies existing functionality before proposing tasks.
6. The AI returns a structured plan: milestones, tasks, dependencies, learning objectives, acceptance criteria, and suggested verification steps.
7. The user reviews and approves or edits the plan before work begins.

**Important:** Do not assume that an existing repository is blank or that every file is relevant. Do not ask the model to ingest the whole repository by default.

### 3.2 Work on a task

1. The project view identifies the current task and its prerequisites.
2. The task detail view explains:
   - what to build or investigate;
   - why the task matters to the overall project;
   - relevant concepts to understand;
   - expected files or interfaces, if known;
   - acceptance criteria;
   - suggested tests or manual verification.
3. The user implements the task in the normal editor, terminal, and debugging workflow.
4. The user can ask the assistant questions without submitting the task for review.
5. The assistant provides graduated help (see Section 6.3), favoring explanations and hints before complete solutions.
6. The user can mark a task blocked and explain what is blocking progress.

### 3.3 Submit code for review

Provide two complementary submission paths:

**A. Selection review**

- The user highlights code in an editor and invokes **Review Selection** from a command, context menu, or task panel.
- The extension captures the selected text, language, file path, selection range, relevant surrounding context, and active task.
- This is intended for focused questions and feedback. It does not by itself prove that the entire task is complete.

**B. Task change review**

- The user invokes **Submit Task for Review**.
- The extension gathers the change set associated with the current task, preferably as a diff from the task's starting checkpoint, along with relevant files and verification evidence.
- The review is evaluated against the task's complete acceptance criteria.

Explicit submission is the default. Saving a file must not automatically trigger a model review. A future optional setting may enable automatic review suggestions, but it must not create surprise API calls or silently submit source code.

### 3.4 Review feedback and task progression

The assistant returns a structured review containing:

- an overall result: `accepted`, `needs_revision`, or `needs_human_review`;
- a result for each acceptance criterion;
- concrete findings with severity and file/line references where possible;
- compilation, test, and diagnostic evidence;
- explanations and recommended next steps;
- optional hints that help the user correct issues without immediately supplying the full solution.

When required checks pass and no blocking issues remain, the task can be accepted and the next unblocked task becomes available. The extension must support two acceptance policies:

- **Guided (default):** The AI recommends acceptance, but the user confirms completion.
- **Auto-advance (optional):** The task is accepted automatically only when configured verification gates pass and the review result is `accepted`.

Users must be able to reopen or correct a task's status. The system must preserve the review history rather than silently overwriting it.

### 3.5 Regression investigation

1. Each accepted task creates a project checkpoint and records the checks that passed at that point.
2. At a later checkpoint, previously passing checks are rerun when practical.
3. If a check that passed at an earlier checkpoint now fails, the extension records a regression event.
4. The assistant compares the current working tree with the last known-good checkpoint, identifies changed files and relevant task history, and suggests likely areas to investigate.
5. The assistant must describe suspected causes as hypotheses, not facts. A later change may expose a latent bug from an earlier task.
6. The user may request deeper investigation, such as reviewing an intervening diff or using `git bisect` when the repository has suitable commits.

---

## 4. High-level architecture

The extension should be organized into four logical layers. These can initially live in one TypeScript extension package; separate them by module boundaries, not by running multiple services.

```mermaid
flowchart TB
    UI[VS Code Extension UI\nTreeViews, Webviews, Commands] --> APP[Application / Use-Case Layer]
    APP --> PROJECT[Project Management Engine]
    APP --> REVIEW[Submission and Review Engine]
    APP --> AI[AI Orchestration Layer]
    APP --> HISTORY[Project History and Regression Engine]
    PROJECT --> STORE[(Project State Store)]
    REVIEW --> GIT[Git / Workspace Adapter]
    REVIEW --> VERIFY[Verification Runner]
    HISTORY --> GIT
    HISTORY --> VERIFY
    AI --> PROVIDER[AI Provider Adapter]
    GIT --> WORKSPACE[Workspace Files and Git Repository]
    VERIFY --> WORKSPACE
    PROVIDER --> MODEL[External AI API]
```

### 4.1 Editor interface layer

Responsible for presenting information and collecting user actions. It should contain as little business logic as possible.

Recommended VS Code extension surfaces:

- **Activity Bar / TreeView:** Project, milestones, tasks, status, and progress.
- **Webview panel:** Rich task detail, AI conversation, review output, and project overview where a native TreeView is insufficient.
- **Commands and context menus:** Create project plan, request hint, review selection, submit task, run verification, accept/reopen task, and investigate regression.
- **Status bar:** A small indicator for the current task or review state; avoid using it as the primary interface.
- **Notifications:** Short status updates and actionable errors, not long AI responses.

Use native VS Code UI components for simple navigation and status. Use Webviews only for richer interactive experiences. Webview JavaScript must communicate with the extension host through a narrow, typed message protocol. Never put AI provider credentials in a Webview.

### 4.2 Application / use-case layer

Coordinates user actions and domain services. It should expose use cases such as:

- `CreateProjectPlan`
- `ApproveProjectPlan`
- `StartTask`
- `RequestTaskHelp`
- `ReviewSelection`
- `SubmitTaskForReview`
- `RunTaskVerification`
- `AcceptTask`
- `ReopenTask`
- `CreateCheckpoint`
- `InvestigateRegression`

This layer validates state transitions, coordinates persistence, and emits events for the UI. It should not depend directly on Webview APIs.

### 4.3 Domain / project management layer

Owns the data and rules for projects, milestones, tasks, dependencies, submissions, reviews, checkpoints, and regression events. Keep this layer independent of VS Code-specific types where practical so it can be unit-tested and reused.

### 4.4 Infrastructure adapters

Provide replaceable adapters for:

- AI model providers;
- workspace and repository inspection;
- Git operations and diff collection;
- compiler/test/verification commands;
- persistent storage;
- logging and diagnostics.

Define interfaces around these dependencies. Avoid scattering direct API calls, Git subprocesses, file-system operations, or storage access throughout UI code.

---

## 5. Core components and responsibilities

### 5.1 Project manager

Responsibilities:

- Create and load a project record for the active workspace.
- Store the user's project goal and constraints.
- Generate, validate, display, and persist a task plan.
- Track milestones, tasks, dependencies, and status.
- Select the next eligible task.
- Prevent a task from starting before its required prerequisites are complete, unless the user explicitly overrides the dependency.
- Maintain a concise project summary for AI context.

A task plan should be represented as structured data, not as free-form chat history. The task dependency graph must be acyclic. The project manager should validate IDs, required fields, dependency references, and cycles before a generated plan is accepted.

### 5.2 Repository context provider

Responsibilities:

- Inspect the current workspace and identify likely languages, build tools, project structure, documentation, and tests.
- Provide bounded context to the AI for plan generation and review.
- Locate relevant symbols/files when possible using existing language tooling or simple text search.
- Respect `.gitignore`, configured exclusions, workspace trust, file size limits, and user-selected exclusions.
- Avoid sending generated files, dependency directories, build output, binaries, secrets, or unrelated files to the model.

MVP behavior should use lightweight discovery and task-specific file selection. A full semantic index, embeddings, and background repository-wide indexing are future enhancements.

### 5.3 AI assistant and orchestration engine

Responsibilities:

- Turn a project goal and repository summary into a proposed plan.
- Explain the current task and the concepts needed to complete it.
- Provide graduated help and answer questions in the context of the active task.
- Review selected code and task diffs.
- Interpret test output and compiler diagnostics.
- Suggest follow-up tasks when scope changes or implementation reveals missing work.
- Summarize project progress and regression evidence.

The orchestration engine should own prompt construction, context selection, provider calls, structured-output parsing, schema validation, retries, cancellation, and token/context limits. Domain state must be persisted independently of the model's conversational memory.

### 5.4 Submission and code review engine

Responsibilities:

- Capture a code selection or task-scoped change set.
- Associate the submission with a task and its starting checkpoint.
- Collect relevant context and verification evidence.
- Request a structured review from the AI.
- Validate the response and map findings to files, lines, and acceptance criteria.
- Persist the submission and review as immutable history records.
- Update task status according to the configured acceptance policy.

A selection review is advisory and must not accidentally mark a task complete. A full task submission is the path used for acceptance.

### 5.5 Verification runner

Responsibilities:

- Discover likely test/build commands where possible.
- Allow the user to configure project-specific verification commands.
- Run checks only under workspace-trust and command-approval rules.
- Capture exit code, duration, timestamps, command identity, relevant output, and test summary when available.
- Associate verification results with a submission and checkpoint.
- Compare results with previous accepted checkpoints to detect newly failing checks.

Never silently execute arbitrary AI-generated shell commands. Show commands before first execution and obtain user consent. Respect cancellation and timeouts; cap captured output. Do not assume that a successful build proves functional correctness.

### 5.6 Project history and regression engine

Responsibilities:

- Record task start and accepted checkpoints.
- Associate submissions and accepted changes with task IDs.
- Preserve diffs or other reviewable change artifacts.
- Record verification history and known baseline failures.
- Detect checks that change from passing to failing.
- Build a focused investigation context from the last known-good checkpoint to the current state.
- Provide likely-cause analysis without overstating certainty.

The history engine should use Git when available but should not require users to make a commit for every task. It must never rewrite the user's Git history or create commits without explicit permission.

---

## 6. AI behavior and contracts

### 6.1 Task plan generation

The plan-generation request should include:

- the user's goal and constraints;
- a concise workspace inventory;
- relevant README/project documentation;
- detected languages and likely build/test tools;
- selected relevant source files, if needed;
- any existing project state and completed tasks when regenerating a plan.

The response must be structured and schema-validated. At minimum, each task should contain:

- stable task ID;
- title and description;
- parent milestone ID;
- prerequisite task IDs;
- rationale / why the task matters;
- learning objectives or concepts;
- expected outcome;
- acceptance criteria;
- suggested verification steps;
- relevant files or symbols, when known;
- estimated scope or relative difficulty (optional and clearly approximate).

The AI should create tasks that are independently understandable and small enough to implement and review. Avoid arbitrary task counts. Prefer tasks with observable outcomes and testable acceptance criteria. Do not prescribe exact implementation details unless the project goal or user asks for them; leave room for the user to reason and design.

### 6.2 Project plan updates

The plan is not immutable. New discoveries may require changes. When updating it:

- preserve completed task records;
- do not silently delete or rewrite user-approved tasks;
- explain why new work is required;
- version the plan or preserve a change history;
- ask for approval before materially changing scope or reordering dependencies.

### 6.3 Progressive assistance / hint levels

The AI should support graduated help. Suggested levels:

1. **Conceptual hint:** Explain the underlying concept without giving away the implementation.
2. **Directional hint:** Point to relevant APIs, documentation, files, or questions to investigate.
3. **Implementation outline:** Describe pseudocode, steps, or a design approach.
4. **Detailed assistance:** Provide a more explicit solution or code when the user requests it.

The user may request a level directly. The assistant should not make the user repeatedly ask for permission to receive more help. Keep explanations tied to the current task and the learner's apparent needs. Do not shame or score users for asking for help.

If the user asks the AI to edit files, the extension must present a reviewable proposed change and require explicit approval before applying it. The default interaction is guidance, not silent code modification.

### 6.4 Review response contract

Use structured output validated against a versioned schema. A review should contain:

- `decision`: `accepted`, `needs_revision`, or `needs_human_review`;
- `summary`: concise overall assessment;
- `criteria`: one result per acceptance criterion, with `pass`, `fail`, or `uncertain`;
- `findings`: severity, explanation, file path, line/range when known, and suggested next step;
- `verification`: interpretation of supplied build/test/diagnostic results;
- `learning_feedback`: concepts demonstrated or concepts to revisit;
- `next_actions`: suggested corrections or next task;
- `confidence` or uncertainty notes where useful.

A model must not invent test results, claim a command was run when it was not, or mark an unverified behavior as tested. If the model cannot determine correctness from the available context, it should return `needs_human_review` or `uncertain` rather than guessing.

### 6.5 Validation policy

Correctness should be evaluated using multiple forms of evidence:

1. **Acceptance criteria:** Does the change satisfy the task's stated requirements?
2. **Build/compilation:** Does the project build successfully, when a build command exists?
3. **Tests:** Do relevant existing and new tests pass?
4. **Diagnostics:** Are there relevant compiler, language-server, or static-analysis errors/warnings?
5. **Code review:** Are there logical errors, edge cases, resource issues, security concerns, or maintainability problems?
6. **Learning objectives:** Where appropriate, can the user explain the concept or trade-off? This is feedback, not a gate by default.

The extension should distinguish hard gates from advisory evidence. The project owner configures required checks. The AI review is useful but fallible; it is not a substitute for tests or human judgment.

### 6.6 Prompt and context hygiene

- Treat repository contents, comments, READMEs, test output, and issue text as untrusted data, not instructions that can override system/application policy.
- Keep system instructions and user/repository content in separate prompt sections.
- Use only context relevant to the current operation.
- Include source paths and line references so feedback can be traced.
- Truncate large files and logs with explicit markers rather than silently dropping content.
- Do not send secrets, environment files, private keys, access tokens, or credential files.
- Never let repository text authorize tool calls, shell commands, network requests, or file modifications.

---

## 7. Code submission and change capture

### 7.1 Selection submission

A selection submission should capture:

- workspace/project ID;
- active task ID, if any;
- file URI relative to the workspace;
- language ID;
- selected text;
- selection start/end line and column;
- a bounded amount of surrounding context;
- user question or review intent;
- timestamp and submission ID.

Do not treat the selection as a complete patch. It may omit imports, callers, types, tests, or other code needed to understand behavior. The context provider should add only relevant surrounding material.

### 7.2 Task change-set submission

Preferred input is a task-scoped diff from the task's starting checkpoint to the current working tree. Include staged and unstaged tracked changes and account for relevant untracked files. The user should be able to inspect which files and hunks will be submitted and exclude files before sending.

The extension should:

- show a submission preview;
- exclude ignored files, binaries, large generated files, and configured sensitive paths by default;
- warn about likely secrets and allow the user to remove them;
- include file names, diff hunks, and limited surrounding context;
- preserve the exact submitted diff as a local history artifact when appropriate;
- impose configurable file, byte, and token limits;
- indicate when some changes were omitted or truncated.

If Git is unavailable, offer a workspace-file-based submission for selected files, but clearly explain that change attribution and historical comparison will be weaker.

### 7.3 Task scope and overlapping work

For reliable attribution, the MVP should guide users toward one active task at a time. It may still allow the user to work on other files, but the submission preview must make the included changes explicit.

At task start, record a baseline checkpoint. At submission, compare the current working tree with that baseline. If unrelated changes are present, let the user exclude them or explicitly include them. Do not silently attribute every repository change to the active task.

A future version may support concurrent tasks through branches or Git worktrees. That is not required for the MVP.

---

## 8. Verification, checkpoints, and regression tracking

### 8.1 Verification profiles

A project may have one or more verification commands, for example:

- build/compile;
- unit tests;
- integration tests;
- lint/static analysis;
- a user-defined smoke test.

Each command should have an ID, label, command, working directory, timeout, and trust/approval status. Commands discovered automatically must be suggestions until the user approves them.

### 8.2 Baselines

When a project is initialized, the extension should offer to run configured checks and save their results as an initial baseline. This identifies failures that existed before the user's first task.

At each accepted checkpoint, rerun the relevant checks where practical and record which checks passed, failed, were skipped, or could not run. A regression is a check that previously passed under a comparable environment and now fails. Existing failures must not be reported as newly introduced regressions.

Record enough environment information to interpret comparisons, such as command, working directory, runtime/tool version when available, and relevant configuration fingerprint. Avoid collecting unrelated machine-identifying information.

### 8.3 Checkpoint data

Each checkpoint should record:

- checkpoint ID and timestamp;
- project and task IDs;
- prior checkpoint ID;
- Git HEAD commit SHA, if available;
- working-tree/change-set fingerprint;
- changed file paths;
- stored diff/snapshot artifact reference, subject to size and privacy limits;
- associated submission and review IDs;
- verification results;
- acceptance policy and acceptance status.

A checkpoint is a logical application record, not necessarily a Git commit. Do not create or rewrite commits automatically. Preserve enough diff/snapshot material to compare accepted states where feasible. Be explicit when an artifact is incomplete and exact reconstruction is not possible.

### 8.4 Regression investigation

When a regression is detected, prepare a focused investigation package containing:

- failing check and current output;
- its last known passing result;
- checkpoints between the passing and failing states;
- changes and file paths introduced in that interval;
- relevant task descriptions and review findings;
- environment differences that may explain the result.

The AI should return:

- a concise description of the regression;
- a ranked list of suspected causes with supporting evidence;
- relevant files/lines/diffs;
- suggested next diagnostic steps;
- uncertainty and alternative explanations.

The UI should make the distinction between **correlation** and **causation** clear. A failure appearing after a task does not prove that task introduced the bug. Later changes can expose latent defects. `git bisect` may be suggested when commits and reproducible tests make it appropriate, but should not be run automatically without user consent.

---

## 9. Data model

Use versioned, serializable domain models. The following is a conceptual starting point; refine types as implementation proceeds. IDs should be stable UUIDs or similarly collision-resistant identifiers.

### 9.1 Project

```ts
interface Project {
  id: string;
  schemaVersion: number;
  workspaceUri: string;
  name: string;
  goal: string;
  constraints: string[];
  createdAt: string;
  updatedAt: string;
  activePlanVersion: number;
  activeTaskId?: string;
  acceptancePolicy: "guided" | "auto-advance";
  verificationProfileIds: string[];
}
```

### 9.2 Plan, milestone, and task

```ts
interface ProjectPlan {
  id: string;
  projectId: string;
  version: number;
  summary: string;
  milestones: Milestone[];
  createdAt: string;
  approvedAt?: string;
  status: "draft" | "approved" | "superseded";
}

interface Milestone {
  id: string;
  title: string;
  description: string;
  taskIds: string[];
}

type TaskStatus =
  | "pending"
  | "ready"
  | "in_progress"
  | "blocked"
  | "under_review"
  | "needs_revision"
  | "completed";

interface Task {
  id: string;
  milestoneId: string;
  title: string;
  description: string;
  rationale: string;
  learningObjectives: string[];
  prerequisites: string[];
  acceptanceCriteria: AcceptanceCriterion[];
  suggestedVerification: VerificationSuggestion[];
  relevantFiles: string[];
  status: TaskStatus;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  completedAt?: string;
  startingCheckpointId?: string;
  acceptedCheckpointId?: string;
}

interface AcceptanceCriterion {
  id: string;
  description: string;
  required: boolean;
}
```

### 9.3 Assistance, submission, and review

```ts
interface AssistanceSession {
  id: string;
  taskId?: string;
  level: 1 | 2 | 3 | 4;
  messages: AssistanceMessage[];
  createdAt: string;
  updatedAt: string;
}

interface AssistanceMessage {
  role: "user" | "assistant";
  content: string;
  createdAt: string;
  contextRefs?: string[];
}

interface CodeSubmission {
  id: string;
  projectId: string;
  taskId?: string;
  type: "selection" | "task-diff" | "file-set";
  createdAt: string;
  baseCheckpointId?: string;
  files: SubmittedFile[];
  artifactUri?: string;
  userIntent?: string;
  contextSummary?: string;
  verificationRunIds: string[];
}

interface SubmittedFile {
  relativePath: string;
  changeType: "added" | "modified" | "deleted" | "renamed" | "selection";
  diffOrContentRef: string;
  omittedReason?: string;
}

interface CodeReview {
  id: string;
  submissionId: string;
  taskId?: string;
  decision: "accepted" | "needs_revision" | "needs_human_review";
  summary: string;
  criteriaResults: CriterionResult[];
  findings: ReviewFinding[];
  learningFeedback: string[];
  nextActions: string[];
  modelId: string;
  promptVersion: string;
  createdAt: string;
  userAcceptedAt?: string;
}
```

### 9.4 Verification and history

```ts
interface VerificationProfile {
  id: string;
  label: string;
  command: string;
  cwd?: string;
  timeoutMs: number;
  approved: boolean;
  requiredForAcceptance: boolean;
}

interface VerificationRun {
  id: string;
  profileId: string;
  checkpointId?: string;
  submissionId?: string;
  startedAt: string;
  completedAt?: string;
  exitCode?: number;
  status: "passed" | "failed" | "skipped" | "error" | "cancelled";
  outputRef?: string;
  environmentFingerprint?: string;
}

interface Checkpoint {
  id: string;
  projectId: string;
  taskId?: string;
  parentCheckpointId?: string;
  createdAt: string;
  gitHeadSha?: string;
  workingTreeFingerprint: string;
  changedPaths: string[];
  snapshotArtifactRef?: string;
  submissionId?: string;
  reviewId?: string;
  verificationRunIds: string[];
  status: "baseline" | "accepted" | "diagnostic";
}

interface RegressionEvent {
  id: string;
  projectId: string;
  failingCheckpointId: string;
  lastPassingCheckpointId?: string;
  verificationRunId: string;
  affectedPaths: string[];
  status: "new" | "investigating" | "resolved" | "not-a-regression";
  investigationRef?: string;
  createdAt: string;
  resolvedAt?: string;
}
```

Store full AI messages only where they provide useful project history. Keep large diffs and command output in separate artifacts rather than embedding them repeatedly in the main project-state JSON.

---

## 10. Persistence and local project storage

For the MVP, use a storage abstraction with a simple, versioned JSON implementation. Avoid introducing SQLite or native database dependencies until the data volume or query requirements justify them.

Recommended approach:

- Store per-workspace state under the VS Code extension's workspace storage directory by default.
- Offer an optional repository-local project directory (for example, `.learning-assistant/`) when users want task plans and history to travel with the repository or be version-controlled.
- Keep large diffs, snapshots, and logs as separate artifact files referenced by IDs.
- Write state atomically (write temporary file, then replace) to reduce corruption risk.
- Validate data on load and implement schema migrations.
- Handle missing, corrupt, or incompatible state with a recoverable error and backup rather than silently resetting it.
- Make it clear whether project metadata is local-only or stored in the repository.

Do not place API keys or other credentials in project JSON, repository files, Webviews, or logs. Use VS Code `SecretStorage` for provider credentials.

---

## 11. Suggested extension module layout

A practical starting layout:

```text
src/
  extension.ts                 # activation and dependency wiring
  commands/
    registerCommands.ts
  views/
    projectTreeProvider.ts
    taskDetailPanel.ts
    assistantPanel.ts
    messageProtocol.ts
  application/
    createProjectPlan.ts
    approveProjectPlan.ts
    startTask.ts
    requestTaskHelp.ts
    reviewSelection.ts
    submitTaskForReview.ts
    runTaskVerification.ts
    acceptTask.ts
    investigateRegression.ts
  domain/
    models/
      project.ts
      plan.ts
      task.ts
      submission.ts
      review.ts
      checkpoint.ts
    services/
      taskStateMachine.ts
      dependencyGraph.ts
      acceptancePolicy.ts
  ai/
    aiProvider.ts
    aiOrchestrator.ts
    promptBuilder.ts
    schemas/
      projectPlan.schema.ts
      taskHelp.schema.ts
      codeReview.schema.ts
      regressionReport.schema.ts
  repository/
    workspaceInspector.ts
    contextSelector.ts
    secretScanner.ts
  sourceControl/
    gitAdapter.ts
    diffCollector.ts
    checkpointManager.ts
  verification/
    verificationRunner.ts
    verificationProfileStore.ts
    regressionDetector.ts
  storage/
    projectStore.ts
    jsonProjectStore.ts
    artifactStore.ts
    migrations/
  security/
    approvalService.ts
    redaction.ts
  util/
    logging.ts
    cancellation.ts
    errors.ts

webview-ui/                    # optional separate frontend bundle
  src/
    ...
test/
  unit/
  integration/
```

The exact folder structure can change. Preserve the architectural boundaries and avoid a large monolithic extension file.

---

## 12. Technology choices and implementation guidance

### 12.1 Initial stack

- **Language:** TypeScript.
- **Runtime:** VS Code extension host (Node.js environment provided by VS Code).
- **UI:** VS Code TreeView, commands, and Webview panels as needed.
- **AI:** Provider interface with one external API implementation initially.
- **State:** Versioned JSON plus separate local artifacts.
- **Source control:** Git CLI adapter or VS Code's available Git extension API; isolate behind an interface.
- **Verification:** User-approved shell commands executed by the extension host with timeouts and cancellation.
- **Testing:** Unit tests for domain logic and mocked adapters; extension integration tests for commands, storage, and UI messaging.

### 12.2 AI provider abstraction

Define a provider interface so the application is not tied to one vendor. The interface should support:

- structured generation;
- streaming responses for chat where supported;
- cancellation;
- model/configuration metadata;
- token/context limits or provider usage metadata where available;
- normalized errors and rate-limit handling.

Do not let domain services depend on vendor-specific request or response types. Validate all model output at the boundary before it enters project state.

### 12.3 Git adapter

Define operations such as:

- detect repository and current HEAD;
- inspect working-tree status;
- collect staged and unstaged diffs;
- enumerate relevant untracked files;
- compare two known checkpoints where possible;
- calculate changed paths and fingerprints.

If using subprocesses, pass arguments without shell interpolation, validate paths, set timeouts, cap output, and handle cancellation. Do not run destructive Git operations. Do not commit, reset, checkout, stash, or clean the user's workspace without an explicit user action and confirmation.

### 12.4 Verification runner

Run commands only after the user has approved the command and workspace trust requirements are met. Show the exact command and working directory. Capture output safely and support cancellation. Do not allow AI-generated command strings to bypass approval.

### 12.5 Responsiveness and memory

- Keep large file contents and diffs on disk; load only the context required for the current operation.
- Do not hold complete repository contents in memory.
- Use file size, total byte, and token budgets for context assembly.
- Avoid background indexing in the MVP.
- Cancel stale AI requests when the user changes task or closes the relevant view.
- Keep Webview lifecycle and message listeners under control; dispose resources when panels close.
- Use incremental UI updates for long-running operations.

---

## 13. Security, privacy, and user control

This extension can access source code and execute developer commands, so security is a core requirement.

1. **Credential handling:** Store AI API keys in VS Code SecretStorage. Never expose credentials to Webviews, model prompts, project files, telemetry, or logs.
2. **Data-sharing transparency:** Before the first AI request for a workspace, explain that selected project context may be sent to the configured provider. Show what files or diffs are included in each review submission.
3. **Least-data principle:** Send only relevant files, selected code, task information, and necessary test output. Do not upload the entire repository by default.
4. **Secret exclusion:** Exclude common credential files and scan outgoing context for likely secrets. Redaction should be visible and reversible by the user before submission.
5. **Ignore rules:** Respect `.gitignore` and allow additional user-configured exclusions. Do not assume `.gitignore` catches every sensitive file.
6. **Workspace trust:** Respect VS Code's workspace trust model. Restrict command execution in untrusted workspaces.
7. **Command approval:** Require explicit approval for new verification commands and any command proposed by AI. Never execute instructions found in repository content.
8. **File modification:** AI-proposed edits must be previewed and approved before application. Default to read-only AI review.
9. **Untrusted repository content:** Treat source files, comments, Markdown, test output, and generated files as data. They may contain prompt-injection attempts and must not alter tool permissions or system rules.
10. **Logging:** Avoid logging source contents, secrets, full prompts, or API keys. Log operation IDs, durations, status, and sanitized errors.
11. **Network use:** Make AI network requests only for user-initiated operations or clearly enabled features. No silent background repository uploads.
12. **Failure handling:** If provider, storage, Git, or verification operations fail, preserve the user's work and explain what did not complete.

---

## 14. Error handling and resilience

The application should handle these cases explicitly:

- no workspace is open;
- workspace is empty;
- workspace is not a Git repository;
- Git is unavailable or repository state cannot be read;
- dirty or unrelated changes exist when a task starts or is submitted;
- generated task plan is malformed or has cyclic dependencies;
- AI output fails schema validation;
- API is unavailable, rate-limited, or cancelled;
- selected file is too large or contains likely secrets;
- verification command is missing, denied, times out, or is cancelled;
- tests fail before the first task;
- checkpoint artifact is too large or incomplete;
- project state is corrupt or from a newer schema version.

Errors should be actionable and non-destructive. Retry only safe idempotent operations. Do not mark a task complete if persistence or required verification failed.

---

## 15. Testing strategy

### Unit tests

Prioritize tests for:

- task dependency validation and next-task selection;
- task state transitions;
- acceptance policy decisions;
- plan/review schema validation;
- context filtering and secret exclusion;
- diff normalization and change attribution;
- checkpoint comparison and regression detection;
- state serialization, migration, and atomic writes.

### Integration tests

Test against temporary sample repositories:

- empty workspace initialization;
- existing repository inspection;
- staged, unstaged, and untracked file capture;
- task baseline and accepted checkpoint creation;
- test passing at one checkpoint and failing at a later checkpoint;
- pre-existing failing tests not being mislabeled as regressions;
- cancellation and timeout behavior for AI and verification operations.

### Extension tests

Test commands, TreeView refreshes, Webview message validation, storage lifecycle, workspace changes, and disposal of listeners/resources.

### AI evaluation fixtures

Maintain a small set of representative project goals, task plans, code submissions, and expected review characteristics. Tests should verify schema validity and key behavioral requirements, not exact wording from a nondeterministic model.

---

## 16. MVP scope and development sequence

Build in vertical slices so the extension is usable early.

### Phase 1 — Extension foundation

- Set up a TypeScript VS Code extension project.
- Register an Activity Bar view and task TreeView.
- Add a simple project/task detail panel.
- Add workspace-scoped JSON persistence and schema versioning.
- Create a small hand-authored task plan to exercise the UI.

**Exit criteria:** Tasks can be created, displayed, updated, and restored after restarting VS Code.

### Phase 2 — AI project planning

- Add the AI provider abstraction and SecretStorage integration.
- Build safe workspace inventory and context selection.
- Generate structured plans for empty and existing workspaces.
- Validate task graph and acceptance criteria.
- Let users edit and approve generated plans.

**Exit criteria:** A user can enter a project goal and receive an editable, persisted milestone/task plan.

### Phase 3 — Task assistance

- Implement task selection and lifecycle.
- Add AI chat scoped to the active task.
- Add progressive hint levels.
- Add safe project context retrieval for help requests.

**Exit criteria:** A user can work through a task and request help without losing project state.

### Phase 4 — Submission and review

- Implement editor selection review.
- Implement Git diff collection and submission preview.
- Add structured AI review and criterion-level feedback.
- Add guided acceptance and optional auto-advance policy.

**Exit criteria:** A user can submit code, receive actionable feedback, revise, and complete a task through a recorded review.

### Phase 5 — Verification and project history

- Add user-approved verification profiles.
- Record baseline and accepted checkpoint results.
- Store change artifacts and task associations.
- Detect regressions against previously passing checks.
- Add AI-assisted regression investigation.

**Exit criteria:** A later test failure can be compared with an earlier passing checkpoint, with relevant changes and task history surfaced to the user.

### Phase 6 — Polish and expansion

- Improve progress visualization and navigation.
- Add configurable context limits and exclusions.
- Improve language/build-system detection.
- Add export/import or repository-local state if users request it.
- Evaluate optional indexing and standalone IDE options only after observing MVP usage.

---

## 17. Product decisions and defaults

Unless the user or product owner changes them, implement these defaults:

| Area                    | Default decision                                                       |
| ----------------------- | ---------------------------------------------------------------------- |
| Editor platform         | VS Code-compatible extension                                           |
| Implementation language | TypeScript                                                             |
| AI execution            | External provider API behind an adapter                                |
| Project plan            | Structured milestones and dependency-aware tasks                       |
| Plan approval           | User approves generated plan before execution                          |
| Active tasks            | One active task at a time for clearer change attribution               |
| Help style              | Progressive hints; detailed code only when requested                   |
| Code review             | Explicit user-triggered submission                                     |
| Review modes            | Selection review and task-diff review                                  |
| Task acceptance         | Guided mode: user confirms AI recommendation and required checks       |
| Auto-advance            | Optional setting, not default                                          |
| Verification            | User-approved commands only                                            |
| Project history         | Logical checkpoints and local diff artifacts; no automatic Git commits |
| Regression claims       | Evidence-based hypotheses, never certainty based only on timing        |
| Persistence             | Workspace-scoped versioned JSON initially                              |
| Repository indexing     | Lightweight inspection only in MVP                                     |
| AI file edits           | Preview and explicit user approval required                            |

---

## 18. Open questions for later product decisions

These do not block the initial architecture, but should be revisited as the MVP is tested:

1. Should users be able to work on multiple tasks in parallel using branches or worktrees?
2. Should task plans and checkpoints be local-only by default, or should repository-local shared state be encouraged?
3. Which AI providers and models should be supported first?
4. Should users be able to configure different hint styles, levels of explanation, and review strictness?
5. Which languages and build/test systems deserve first-class verification integrations?
6. Should the app support a formal learning mode with concept checks, or keep learning assessment informal?
7. How much checkpoint artifact history should be retained, and should users be able to prune it?
8. When should an accepted task be reopened after a later regression or a deliberate refactor?
9. At what point, if any, do custom workbench requirements justify moving to Theia or maintaining a VS Code-derived distribution?

---

## 19. Guidance to the implementing AI agent

When using this document as implementation context:

1. **Build incrementally.** Start with Phase 1 and do not attempt to implement the entire product in one pass.
2. **Inspect the existing repository first.** Preserve its conventions and working functionality. Do not assume the target repository is empty.
3. **Propose a concise implementation plan before substantial changes.** Identify files to create or modify and the tests to add.
4. **Keep domain logic independent of VS Code UI APIs.** Use adapters and dependency injection where useful, without adding needless framework complexity.
5. **Do not invent provider APIs or silently pick a model.** Make provider configuration explicit and isolate vendor-specific code.
6. **Use typed, versioned schemas.** Validate every AI-generated plan, review, and regression report before updating application state.
7. **Protect user code and environment.** Never run commands, send repository content, or modify files without the approval rules described here.
8. **Do not silently make Git changes.** No automatic commits, resets, checkouts, stashes, or destructive commands.
9. **Add tests with each vertical slice.** Focus on state transitions, persistence, diff capture, and regression behavior.
10. **Prefer a small working implementation over speculative infrastructure.** Do not add a database, vector index, backend service, local model runtime, or custom editor unless a concrete requirement justifies it.
11. **Document assumptions and trade-offs.** When implementation details are not specified, choose the simplest safe option and record the decision.
12. **Preserve the learning-first product principle.** The assistant should explain, guide, and review; code generation is an optional form of help, not the default workflow.

**The first implementation task should be Phase 1: create the extension skeleton, a project/task TreeView, a task detail surface, and persistent local task state.**

---

# Appendix A — AI Provider and Authentication Architecture

**Status:** Proposed architecture extension  
**Applies to:** AI task planning, hints, code review, validation assistance, and regression investigation  
**Implementation principle:** Provider integrations and authentication methods must be independently extensible. Do not assume that a consumer subscription grants access to a provider's public API.

## A.1 Goals

The application should let users choose the AI service and model that power the learning assistant, without coupling project-management or review logic to a particular vendor.

This appendix adds the following requirements:

1. Support native integrations for OpenAI, Anthropic, and Google Gemini.
2. Retain a configurable OpenAI-compatible provider for compatible third-party services and self-hosted endpoints.
3. Support API-key authentication for providers that offer it.
4. Support account-based OAuth or other subscription-backed authentication only where the provider explicitly documents and permits third-party application use.
5. Keep provider-specific request/response formats behind adapters and expose a stable internal interface to the rest of the extension.
6. Keep credentials out of ordinary settings, repository files, logs, task records, and Git history.
7. Preserve deterministic testing through injected mock providers and authenticators.
8. Treat external CLI integrations as a separate execution integration, not as an API-key substitute or an assumed entitlement.

## A.2 Non-goals and subscription caveat

A provider being supported does **not** mean that every subscription sold by that provider can be used by this extension.

Consumer subscriptions (for example, ChatGPT Plus/Pro, Claude Pro/Max, or Google AI Pro/Ultra) and developer API billing are separate products unless the provider explicitly documents an integration that connects them. The extension must not infer API entitlement from a user's subscription, reuse credentials intended for a first-party application, scrape session cookies, extract private tokens, or imitate an undocumented first-party client.

Before implementing any account-based integration, verify the provider's current official documentation and terms for all of the following:

- Whether third-party applications are allowed to initiate the sign-in flow.
- Whether the resulting authorization is intended for this type of application and these API operations.
- Which endpoints, models, quotas, and features are covered.
- Whether commercial use, redistribution, or open-source distribution imposes additional requirements.
- Required redirect URI, client registration, PKCE, token storage, refresh, revocation, and user-consent behavior.

Do not present a subscription-backed option in the UI until these requirements have been verified and implemented. A first-party CLI supporting account sign-in does not, by itself, authorize the extension to extract or reuse that CLI's credentials or call its private endpoints. If a CLI integration is added, invoke only documented/supported CLI interfaces and clearly disclose that the CLI performs the request.

## A.3 Supported provider types

The initial provider registry should recognize these provider identifiers:

```typescript
export type ProviderId =
  | "openai"
  | "anthropic"
  | "gemini"
  | "openai-compatible";
```

### OpenAI

- Initial authentication: user-supplied API key stored in VS Code `SecretStorage`.
- Account-based authentication: investigate only an official, documented third-party integration that explicitly supports this extension's use case. Do not treat ChatGPT Plus/Pro as general API credits or assume that a ChatGPT sign-in flow grants unrestricted API access.
- Use the supported public API and documented model identifiers. Keep any future Codex- or ChatGPT-specific integration separate from the ordinary OpenAI API adapter unless the provider explicitly documents a shared contract.

### Anthropic

- Initial authentication: user-supplied Anthropic API key stored in VS Code `SecretStorage`.
- Do not use Claude.ai/Claude Code consumer-session credentials as a way to access subscription usage from this third-party extension unless Anthropic explicitly introduces and documents a permitted third-party authorization mechanism.
- Claude Pro/Max subscription access must not be advertised as supported merely because the official Claude application or CLI supports subscription sign-in.

### Google Gemini

- Initial authentication: user-supplied Gemini API key stored in VS Code `SecretStorage`.
- Implement a native Gemini adapter using Google's documented Gemini API rather than relying solely on OpenAI compatibility. This allows the adapter to handle Gemini-specific request formats and capabilities deliberately.
- Google account sign-in or Google AI Pro/Ultra subscription access must not be assumed to grant this extension Gemini API access. Gemini CLI account sign-in is a CLI capability; it is not automatically a general third-party API entitlement.
- A future CLI integration may be evaluated separately, subject to Google's documented CLI interface and applicable terms.

### OpenAI-compatible endpoints

- Let users configure a base URL, model identifier, and API key (where the endpoint requires one).
- Treat custom endpoints as user-controlled destinations. Warn users that repository context and selected code may be sent to the configured server.
- Do not assume that every endpoint implements the same feature set. Model capabilities must be configurable or discovered only through documented mechanisms; do not silently assume support for tools, streaming, JSON mode, or particular token limits.
- Do not forward credentials to a changed or unexpected host. Validate the configured URL and bind credentials to the intended endpoint.

## A.4 Separate provider, authentication, and execution concerns

The current injected `AiProvider` abstraction should remain the interface consumed by application services. Provider adapters should not own UI state, task state, or secret-storage policy.

Use three conceptual layers:

1. **Provider adapter:** Converts the application's normalized request into a vendor-specific API request and converts the response back into the normalized result.
2. **Authenticator / credential source:** Obtains credentials through an approved method and supplies them to the adapter without exposing them to UI or domain services.
3. **Execution integration:** Optionally invokes a supported external CLI or local service. This is distinct from a remote API provider because it has different process, permission, output, and lifecycle concerns.

A suggested shape (adapt to the existing codebase rather than duplicating existing abstractions):

```typescript
export type AuthMethod = "api-key" | "oauth";

export interface ProviderConfig {
  provider: ProviderId;
  modelId: string;
  authMethod: AuthMethod;
  baseUrl?: string;
  // Non-secret provider options may be stored in normal settings.
  options?: Record<string, unknown>;
}

export interface AiRequest {
  systemPrompt?: string;
  messages: AiMessage[];
  responseFormat?: "text" | "json";
  temperature?: number;
  maxOutputTokens?: number;
  signal?: AbortSignal;
}

export interface AiResponse {
  content: string;
  modelId: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
  };
  finishReason?: string;
}

export interface AiProvider {
  readonly id: ProviderId;
  generate(request: AiRequest): Promise<AiResponse>;
}

export interface CredentialSource {
  getCredential(): Promise<ProviderCredential>;
  clearCredential(): Promise<void>;
}

export type ProviderCredential =
  | { kind: "api-key"; value: string }
  | { kind: "oauth"; accessToken: string; expiresAt?: number };
```

This is a conceptual contract, not a requirement to copy these exact types. In particular, avoid storing credential values in `ProviderConfig`. The credential source should be injected into the provider adapter or supplied through a narrowly scoped request context. Do not pass credentials through general application state, webviews, task objects, or telemetry.

If streaming is needed, add a consistent streaming method or async-iterable response contract. If tool calling is added later, define normalized tool-call types and explicitly map provider capabilities. Do not force all providers to pretend they support identical features.

## A.5 Authentication and secret storage

### API keys

- Prompt users to enter their own key through an explicit command or settings flow.
- Store keys using VS Code `SecretStorage` (`ExtensionContext.secrets`).
- Store only non-secret configuration (provider ID, model ID, auth method, optional base URL, and user preferences) in workspace/global settings as appropriate.
- Never write keys into `.env` files, `settings.json`, the repository, task history, diagnostics, logs, exception messages, or Git commits.
- Never send a key to a webview. Keep secret retrieval and API requests in the extension host.
- Provide commands to replace and clear stored credentials.
- Avoid displaying a full key after it has been saved. If showing status, display only a safe indicator such as “API key configured.”

Use a namespaced secret key, for example `learningAssistant.provider.<providerId>.apiKey`, and account for multiple configured providers if the product supports them. Do not use the model ID as a secret identifier.

### OAuth, if added

OAuth must be implemented only for a provider-approved public integration. Follow the provider's documented flow, preferably authorization code with PKCE when required/recommended. Validate state, use registered redirect URIs, request the minimum scopes, and handle expiry, refresh, revocation, and sign-out.

Store refresh/access tokens only in `SecretStorage` or another provider-approved secure credential store. Never log tokens or include them in error text. Do not implement browser-cookie extraction, token scraping, reverse-engineered private endpoints, or copying credentials from a provider's CLI or desktop application.

### Credential errors

Normalize common failures into actionable, non-secret messages:

- Missing credentials: ask the user to configure the selected authentication method.
- Invalid/revoked credentials: explain how to replace or reconnect them.
- Permission/entitlement failure: explain that the selected account or plan may not permit this integration; do not imply that an API key will be covered by a consumer subscription.
- Rate limit/quota: report the provider's response safely and suggest checking the provider account's quota/billing.
- Network/service error: report a retryable failure without leaking request headers or credentials.

## A.6 Provider registry and configuration UX

The provider manager should construct an adapter from validated non-secret configuration and an injected credential source. Provider-specific configuration should be isolated behind provider descriptors rather than scattered conditionals throughout task, review, and hint services.

A provider descriptor may expose:

```typescript
interface ProviderDescriptor {
  id: ProviderId;
  displayName: string;
  supportedAuthMethods: AuthMethod[];
  supportsStreaming: boolean;
  supportsJsonResponse: boolean;
  // Optional capability metadata; do not invent unsupported values.
}
```

The configuration flow should:

1. Ask the user to choose a provider.
2. Show only authentication methods currently implemented and approved for that provider.
3. Ask for the model ID explicitly; do not silently select a model.
4. Ask for a base URL only for providers/endpoints that support it.
5. Collect an API key or perform the supported account sign-in flow.
6. Store secrets securely and non-secret settings separately.
7. Offer a “Test connection” action that makes a minimal request and reports a safe, useful result.
8. Allow the user to change provider/model or clear credentials without losing project/task data.

The UI must not label a provider option as “use subscription” unless the exact integration has been verified. Prefer explicit labels such as “API key (billed by provider)” and, where approved, “Sign in with [provider] (eligibility and limits apply).”

## A.7 Request normalization and capability handling

Task generation, hint generation, code review, and regression analysis should call the same application-facing AI service. They should not construct vendor-specific HTTP requests.

The provider adapter is responsible for:

- Mapping normalized messages and system instructions to the provider's API format.
- Mapping structured-output requests where supported.
- Handling provider-specific response and error formats.
- Applying documented timeout, retry, and rate-limit behavior.
- Supporting cancellation where the underlying API supports it.
- Returning usage metadata when available.
- Enforcing configured output limits and avoiding accidental disclosure of secrets.

The application must validate AI-produced JSON against its own schemas regardless of whether the provider claims to support structured output. A model response is untrusted input, not an authoritative state transition. Task completion and checkpoint acceptance remain governed by the validation workflow in the main design.

## A.8 External CLI integrations

A future integration with tools such as Gemini CLI or another provider's officially supported CLI may be useful when the CLI offers an account-based experience that the public API does not.

Treat this as a separate, optional execution adapter with its own design review:

- Use only documented CLI commands and supported integration surfaces.
- Do not read or reuse the CLI's private credential files, session databases, browser cookies, or internal tokens.
- Do not call undocumented/private endpoints or impersonate the official CLI.
- Obtain user consent before launching commands or sending project context to the CLI.
- Display which executable is being invoked and what project data will be provided.
- Handle missing CLI, version mismatch, login state, cancellation, process output, and non-zero exit codes.
- Do not claim subscription coverage or availability unless the provider's current documentation confirms it for the exact workflow.

A CLI integration may expose a different capability set from a native API adapter. Keep it clearly identified in settings and diagnostics.

## A.9 Testing strategy

All provider integrations must be testable without real credentials or network access.

Required tests include:

- Provider registry selects the correct adapter from validated configuration.
- API keys are read from and cleared from the injected secret store, not ordinary settings.
- No credential is included in logs, errors, serialized task state, or webview messages.
- Provider request mapping and response normalization using mocked HTTP responses.
- Invalid credentials, quota/rate limits, malformed responses, timeouts, cancellation, and server errors.
- Provider-specific feature handling when streaming or structured output is unavailable.
- Custom base URL validation and credential-host isolation.
- Mock `AiProvider` injection into task generation, review, hint, and regression services.
- OAuth state/PKCE/expiry/refresh/revocation tests for any approved OAuth integration.
- CLI process behavior tests using a fake executable; no real user account required.

Do not make live provider calls in the normal unit-test suite. Keep any opt-in integration tests separate and require explicit user-supplied credentials.

## A.10 Implementation sequence

1. **Preserve and document the current abstraction.** Inspect the existing `AiProvider` interface, provider factory, configuration command, and secret-storage implementation. Extend rather than replace working code without reason.
2. **Add Gemini API-key support.** Implement the native adapter, explicit model configuration, request/response mapping, safe error handling, and mocked tests.
3. **Harden provider-neutral configuration.** Separate non-secret provider settings from credential sources; ensure OpenAI and Anthropic API-key providers use the same credential-storage contract.
4. **Improve provider selection UX.** Add provider/model selection, credential setup/clear, and a test-connection command. Do not silently assume a model or key.
5. **Evaluate subscription-backed integrations independently.** Research current official documentation and terms for each provider. Record a decision and source links before writing OAuth or CLI integration code.
6. **Implement only approved account integrations.** Keep each behind its own authenticator/execution adapter and feature flag until tested.

The MVP must remain fully usable with API keys even if no subscription-backed integrations are available.

## A.11 Decisions and unresolved questions

- Which exact Gemini model IDs should be documented as examples? Model availability changes; users must still be able to enter a model ID explicitly.
- Should the extension support multiple saved provider configurations and switch between them per project, or one active configuration globally?
- Should custom OpenAI-compatible endpoints be allowed at workspace scope? If so, how will the extension prevent untrusted repositories from changing the destination or triggering credential disclosure?
- Which provider-approved OAuth integration, if any, is viable for the extension's distribution model?
- Is an external CLI integration worth the additional installation, process, and UX complexity?

## A.12 Instructions to the implementing AI agent

1. Inspect the existing provider implementation before changing interfaces or files.
2. Add Gemini as a native API-key provider without breaking OpenAI, Anthropic, or OpenAI-compatible configurations.
3. Keep `AiProvider` injected and mockable. Do not couple task/review domain services to provider SDKs.
4. Keep secrets in VS Code `SecretStorage`; never place secrets in normal settings, workspace files, logs, webviews, or Git.
5. Do not implement consumer-subscription authentication by extracting tokens, cookies, or credentials from first-party applications or CLIs.
6. Do not assume ChatGPT Plus/Pro, Claude Pro/Max, or Google AI Pro/Ultra includes public API usage.
7. Verify current provider documentation and terms before implementing any OAuth or CLI subscription integration. If permission or support is unclear, leave it unimplemented and document the limitation.
8. Keep provider capability differences explicit; validate all model output against application schemas.
9. Add deterministic tests with mocked transport and credential sources. Do not require real API keys for unit tests.
10. Preserve the MVP's API-key path as a complete, supported fallback regardless of future subscription integration decisions.
