import * as crypto from "node:crypto";
import { CURRENT_SCHEMA_VERSION, ProjectState, Task } from "../models";
import { reconcileTaskReadiness } from "./dependencyGraph";

export function createSampleProjectState(workspaceUri: string, workspaceName: string): ProjectState {
  const now = new Date().toISOString();
  const projectId = crypto.randomUUID();
  const planId = crypto.randomUUID();

  const m1Id = "milestone-1";
  const m2Id = "milestone-2";

  const t1Id = "task-1";
  const t2Id = "task-2";
  const t3Id = "task-3";

  const tasks: Task[] = [
    {
      id: t1Id,
      milestoneId: m1Id,
      title: "Explore project structure and define core module",
      description:
        "Inspect the workspace files, establish the entry module, and document the initial interfaces you intend to implement.",
      rationale: "Understanding boundaries before writing logic prevents tightly coupled code.",
      learningObjectives: [
        "Identify clean module boundaries",
        "Define explicit input/output contracts",
      ],
      prerequisites: [],
      acceptanceCriteria: [
        {
          id: "ac-1-1",
          description: "Core module file exists with clear exported types or functions.",
          required: true,
        },
        {
          id: "ac-1-2",
          description: "README or inline docstrings describe how to run the module.",
          required: true,
        },
      ],
      suggestedVerification: [
        {
          label: "Inspect directory and run build/lint if configured",
          manualSteps: "Verify the module compiles without type or syntax errors.",
        },
      ],
      relevantFiles: ["README.md"],
      expectedOutcome: "A clean initial module ready for unit tests.",
      estimatedScope: "small",
      status: "ready",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: t2Id,
      milestoneId: m1Id,
      title: "Implement primary feature logic with error handling",
      description:
        "Implement the core business behavior and handle invalid inputs gracefully with clear error messages.",
      rationale: "Explicit error handling makes failures observable and safe to debug.",
      learningObjectives: [
        "Separate pure logic from side effects",
        "Handle edge cases explicitly",
      ],
      prerequisites: [t1Id],
      acceptanceCriteria: [
        {
          id: "ac-2-1",
          description: "Primary behavior works for valid inputs.",
          required: true,
        },
        {
          id: "ac-2-2",
          description: "Invalid inputs produce clear, non-crashing errors.",
          required: true,
        },
      ],
      suggestedVerification: [
        {
          label: "Manual or automated smoke run",
          manualSteps: "Exercise both happy-path and invalid-input cases.",
        },
      ],
      relevantFiles: [],
      expectedOutcome: "Working core logic with explicit error paths.",
      estimatedScope: "medium",
      status: "pending",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: t3Id,
      milestoneId: m2Id,
      title: "Add automated tests and verify baseline behavior",
      description:
        "Write automated tests covering normal operation and edge cases, then register and run a verification command.",
      rationale: "Automated tests lock in behavior and enable regression detection on future tasks.",
      learningObjectives: [
        "Write deterministic unit tests",
        "Establish a repeatable verification baseline",
      ],
      prerequisites: [t2Id],
      acceptanceCriteria: [
        {
          id: "ac-3-1",
          description: "Tests cover primary cases and at least two edge cases.",
          required: true,
        },
        {
          id: "ac-3-2",
          description: "Verification test command passes cleanly.",
          required: true,
        },
      ],
      suggestedVerification: [
        {
          label: "Run project test suite",
          command: "npm test",
        },
      ],
      relevantFiles: [],
      expectedOutcome: "Passing automated test suite recorded at an accepted checkpoint.",
      estimatedScope: "medium",
      status: "pending",
      createdAt: now,
      updatedAt: now,
    },
  ];

  const reconciled = reconcileTaskReadiness(tasks, now);

  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    project: {
      id: projectId,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      workspaceUri,
      name: workspaceName,
      goal: "Sample learning project: build, handle errors, and verify with tests.",
      constraints: ["Keep modules small and well-tested"],
      createdAt: now,
      updatedAt: now,
      activePlanVersion: 1,
      acceptancePolicy: "guided",
      verificationProfileIds: [],
      dataSharingConsented: false,
      summary: "Hand-authored starter plan for exercising task workflows.",
    },
    plans: [
      {
        id: planId,
        projectId,
        version: 1,
        summary: "Starter 2-milestone plan covering foundation, implementation, and automated verification.",
        milestones: [
          {
            id: m1Id,
            title: "Milestone 1: Foundation & Core Behavior",
            description: "Establish module contracts and implement primary logic.",
            taskIds: [t1Id, t2Id],
          },
          {
            id: m2Id,
            title: "Milestone 2: Verification & Quality",
            description: "Add automated tests and establish a regression baseline.",
            taskIds: [t3Id],
          },
        ],
        createdAt: now,
        approvedAt: now,
        status: "approved",
      },
    ],
    tasks: reconciled,
    assistanceSessions: [],
    submissions: [],
    reviews: [],
    verificationProfiles: [],
    verificationRuns: [],
    checkpoints: [],
    regressionEvents: [],
    regressionInvestigations: [],
  };
}
