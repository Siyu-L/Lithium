import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { AiOrchestrator } from "../../src/ai/aiOrchestrator";
import { AiProvider, AiRequest, AiResponse } from "../../src/ai/aiProvider";
import { PromptBuilder } from "../../src/ai/promptBuilder";
import { AppContext, RuntimeConfig } from "../../src/application/appContext";
import { AcceptancePolicyMode } from "../../src/domain/models";
import { ContextSelector } from "../../src/repository/contextSelector";
import { SecretScanner } from "../../src/repository/secretScanner";
import { WorkspaceInspector } from "../../src/repository/workspaceInspector";
import { ApprovalService } from "../../src/security/approvalService";
import { CheckpointManager } from "../../src/sourceControl/checkpointManager";
import { DiffCollector } from "../../src/sourceControl/diffCollector";
import { CliGitAdapter } from "../../src/sourceControl/gitAdapter";
import { ArtifactStore } from "../../src/storage/artifactStore";
import { JsonProjectStore } from "../../src/storage/jsonProjectStore";
import { OperationCancellationManager } from "../../src/util/cancellation";
import { Logger } from "../../src/util/logging";
import { RegressionDetector } from "../../src/verification/regressionDetector";
import { VerificationRunner } from "../../src/verification/verificationRunner";

export interface TestHarness {
  workspaceRoot: string;
  storageDir: string;
  ctx: AppContext;
  setAiResponder(fn: (req: AiRequest) => string | Promise<string>): void;
  setTrusted(trusted: boolean): void;
  setConsent(consent: boolean): void;
  setCommandApproval(approve: boolean): void;
  setPolicy(policy: AcceptancePolicyMode): void;
  cleanup(): Promise<void>;
}

export async function createTestHarness(): Promise<TestHarness> {
  const rootTmp = await fs.mkdtemp(path.join(os.tmpdir(), "la-integ-"));
  const workspaceRoot = path.join(rootTmp, "workspace");
  const storageDir = path.join(rootTmp, "storage");
  await fs.mkdir(workspaceRoot, { recursive: true });
  await fs.mkdir(storageDir, { recursive: true });

  let trusted = true;
  let consent = true;
  let approveCmd = true;
  let policy: AcceptancePolicyMode = "guided";
  let responder: (req: AiRequest) => string | Promise<string> = () => "{}";

  const provider: AiProvider = {
    id: "test-mock",
    name: "Test Mock Provider",
    getMetadata: () => ({
      providerId: "test-mock",
      providerName: "Test Mock Provider",
      modelId: "mock-model-v1",
    }),
    generate: async (req: AiRequest): Promise<AiResponse> => {
      const text = await responder(req);
      return { text, modelId: "mock-model-v1" };
    },
    streamChat: async (req: AiRequest, onChunk: (d: string) => void): Promise<AiResponse> => {
      const text = await responder(req);
      onChunk(text);
      return { text, modelId: "mock-model-v1" };
    },
  };

  const config: RuntimeConfig = {
    getWorkspaceRoot: () => workspaceRoot,
    getWorkspaceName: () => "test-workspace",
    getContextBudget: () => ({
      maxFiles: 25,
      maxFileBytes: 65536,
      maxTotalBytes: 262144,
      excludeGlobs: [],
    }),
    getDefaultTimeoutMs: () => 10_000,
    getAcceptancePolicy: () => policy,
  };

  const logger = new Logger();
  const projectStore = new JsonProjectStore(storageDir, "test-storage");
  const artifactStore = new ArtifactStore(storageDir);
  const inspector = new WorkspaceInspector();
  const secretScanner = new SecretScanner();
  const contextSelector = new ContextSelector(inspector, secretScanner);
  const gitAdapter = new CliGitAdapter();
  const diffCollector = new DiffCollector(gitAdapter, inspector, secretScanner, contextSelector);
  const checkpointManager = new CheckpointManager(gitAdapter, inspector, artifactStore);
  const approvalService = new ApprovalService(
    { isTrusted: () => trusted },
    {
      confirmDataSharing: async () => consent,
      confirmVerificationCommand: async () => approveCmd,
    }
  );
  const verificationRunner = new VerificationRunner(approvalService, artifactStore, logger);
  const regressionDetector = new RegressionDetector();
  const aiOrchestrator = new AiOrchestrator(() => provider, logger);
  const promptBuilder = new PromptBuilder();
  const cancellation = new OperationCancellationManager();

  const ctx = new AppContext(
    config,
    projectStore,
    artifactStore,
    inspector,
    secretScanner,
    contextSelector,
    gitAdapter,
    diffCollector,
    checkpointManager,
    approvalService,
    verificationRunner,
    regressionDetector,
    aiOrchestrator,
    promptBuilder,
    cancellation,
    logger
  );

  return {
    workspaceRoot,
    storageDir,
    ctx,
    setAiResponder: (fn) => {
      responder = fn;
    },
    setTrusted: (t) => {
      trusted = t;
    },
    setConsent: (c) => {
      consent = c;
    },
    setCommandApproval: (a) => {
      approveCmd = a;
    },
    setPolicy: (p) => {
      policy = p;
    },
    cleanup: async () => {
      await fs.rm(rootTmp, { recursive: true, force: true });
    },
  };
}
