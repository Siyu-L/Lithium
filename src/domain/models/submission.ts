export type SubmissionType = "selection" | "task-diff" | "file-set";
export type FileChangeType = "added" | "modified" | "deleted" | "renamed" | "selection";

export interface SecretFinding {
  id: string;
  relativePath: string;
  patternName: string;
  line: number;
  placeholder: string;
  masked: boolean;
}

export interface SubmittedFile {
  relativePath: string;
  changeType: FileChangeType;
  diffOrContentRef: string;
  byteSize: number;
  truncated?: boolean;
  omittedReason?: string;
}

export interface SelectionLocation {
  relativePath: string;
  languageId: string;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
}

export interface CodeSubmission {
  id: string;
  projectId: string;
  taskId?: string;
  type: SubmissionType;
  createdAt: string;
  baseCheckpointId?: string;
  files: SubmittedFile[];
  artifactUri?: string;
  selection?: SelectionLocation;
  userIntent?: string;
  contextSummary?: string;
  verificationRunIds: string[];
  secretFindings?: SecretFinding[];
  gitAvailable: boolean;
}
