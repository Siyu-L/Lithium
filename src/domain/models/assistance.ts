export type HelpLevel = 1 | 2 | 3 | 4;

export interface ProposedEdit {
  id: string;
  relativePath: string;
  description: string;
  originalSnippet?: string;
  proposedContent: string;
  status: "pending" | "approved" | "rejected" | "applied";
}

export interface AssistanceMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  level?: HelpLevel;
  createdAt: string;
  contextRefs?: string[];
  concepts?: string[];
  hints?: string[];
  proposedEdits?: ProposedEdit[];
}

export interface AssistanceSession {
  id: string;
  taskId?: string;
  level: HelpLevel;
  messages: AssistanceMessage[];
  createdAt: string;
  updatedAt: string;
}
