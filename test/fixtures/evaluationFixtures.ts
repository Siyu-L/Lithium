export interface PlanEvalFixture {
  name: string;
  goal: string;
  rawPlanResponse: unknown;
  expectedMinTasks: number;
  expectedCriteriaRequired: boolean;
}

export interface ReviewEvalFixture {
  name: string;
  rawReviewResponse: unknown;
  expectedDecision: "accepted" | "needs_revision" | "needs_human_review";
  requiresFindings: boolean;
}

export const PLAN_EVAL_FIXTURES: PlanEvalFixture[] = [
  {
    name: "Empty workspace TypeScript CLI",
    goal: "Build a CLI markdown link checker in TypeScript with unit tests",
    expectedMinTasks: 3,
    expectedCriteriaRequired: true,
    rawPlanResponse: {
      schemaVersion: "project-plan-v1",
      projectSummary: "Incremental CLI markdown link checker with pure parser and CLI entrypoint.",
      milestones: [
        { id: "m1", title: "Parsing & Core Logic", description: "Extract links cleanly", taskIds: ["t1", "t2"] },
        { id: "m2", title: "CLI & Verification", description: "Wire CLI and tests", taskIds: ["t3"] },
      ],
      tasks: [
        {
          id: "t1",
          milestoneId: "m1",
          title: "Extract markdown links into structured records",
          description: "Write a pure function that parses markdown text and returns link URLs with line numbers.",
          rationale: "Separating parsing from network I/O makes testing fast and deterministic.",
          learningObjectives: ["Pure functions", "Regular expression edge cases"],
          prerequisites: [],
          relevantFiles: ["src/parser.ts"],
          acceptanceCriteria: [
            { id: "t1-ac1", description: "Extracts [text](url) links with 1-based line numbers.", required: true },
            { id: "t1-ac2", description: "Ignores links inside fenced code blocks.", required: true },
          ],
          suggestedVerification: [{ label: "Unit test parser", command: "npm test" }],
        },
        {
          id: "t2",
          milestoneId: "m1",
          title: "Validate relative file links against workspace",
          description: "Check local markdown link targets on disk without escaping the root directory.",
          rationale: "Local file checks exercise path normalization and boundary validation.",
          learningObjectives: ["Path traversal safety", "Async filesystem checks"],
          prerequisites: ["t1"],
          relevantFiles: ["src/checker.ts"],
          acceptanceCriteria: [
            { id: "t2-ac1", description: "Reports missing local targets clearly.", required: true },
          ],
          suggestedVerification: [{ label: "Run checker tests", command: "npm test" }],
        },
        {
          id: "t3",
          milestoneId: "m2",
          title: "Build CLI entrypoint and exit codes",
          description: "Accept target files via argv, print findings, and exit non-zero on broken links.",
          rationale: "Proper exit codes let CI pipelines use the tool.",
          learningObjectives: ["Process exit codes", "CLI argument handling"],
          prerequisites: ["t2"],
          relevantFiles: ["src/cli.ts"],
          acceptanceCriteria: [
            { id: "t3-ac1", description: "Exits 0 when all links are valid and 1 when broken.", required: true },
          ],
          suggestedVerification: [{ label: "Smoke test CLI", command: "npm test" }],
        },
      ],
    },
  },
];

export const REVIEW_EVAL_FIXTURES: ReviewEvalFixture[] = [
  {
    name: "Missing test evidence triggers needs_human_review",
    expectedDecision: "needs_human_review",
    requiresFindings: true,
    rawReviewResponse: {
      schemaVersion: "code-review-v1",
      decision: "needs_human_review",
      summary: "Implementation looks plausible, but no test execution output was provided to verify edge cases.",
      criteria: [
        {
          criterionId: "t1-ac1",
          description: "Extracts links with line numbers",
          status: "pass",
          explanation: "Code iterates lines and records lineIndex + 1.",
        },
        {
          criterionId: "t1-ac2",
          description: "Ignores fenced code blocks",
          status: "uncertain",
          explanation: "No test output provided to confirm triple-backtick handling.",
        },
      ],
      findings: [
        {
          severity: "warning",
          filePath: "src/parser.ts",
          startLine: 14,
          explanation: "Fence toggle assumes ``` at start of line; indented fences may behave unexpectedly.",
          suggestedNextStep: "Add a unit test with indented code fences and run verification.",
        },
      ],
      verification: "No verification run attached.",
      learning_feedback: ["Good separation of pure parsing logic from CLI I/O."],
      next_actions: ["Add parser unit tests and attach a passing verification run."],
      confidenceNotes: "Cannot verify runtime behavior without test execution output.",
    },
  },
];
