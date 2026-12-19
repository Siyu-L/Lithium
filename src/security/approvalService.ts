import { Project, VerificationProfile } from "../domain/models";
import { AppError } from "../util/errors";
import { sha256 } from "../util/fsUtils";

export interface WorkspaceTrustProvider {
  isTrusted(): boolean;
}

export interface ConsentPrompt {
  confirmDataSharing(providerName: string, modelId: string): Promise<boolean>;
  confirmVerificationCommand(profile: VerificationProfile): Promise<boolean>;
}

export function computeCommandHash(command: string, cwd?: string): string {
  return sha256(`${cwd ?? ""}\0${command}`);
}

export class ApprovalService {
  constructor(
    private readonly trustProvider: WorkspaceTrustProvider,
    private readonly prompt: ConsentPrompt
  ) {}

  assertWorkspaceTrusted(actionDescription: string): void {
    if (!this.trustProvider.isTrusted()) {
      throw new AppError(
        "WORKSPACE_UNTRUSTED",
        `Cannot ${actionDescription} in an untrusted workspace. Trust the workspace in VS Code first.`
      );
    }
  }

  async ensureDataSharingConsent(
    project: Project,
    providerName: string,
    modelId: string
  ): Promise<boolean> {
    if (project.dataSharingConsented) {
      return true;
    }
    return this.prompt.confirmDataSharing(providerName, modelId);
  }

  isProfileApproved(profile: VerificationProfile): boolean {
    if (!profile.approved) {
      return false;
    }
    const expectedHash = computeCommandHash(profile.command, profile.cwd);
    return profile.approvedCommandHash === expectedHash;
  }

  async ensureProfileApproved(profile: VerificationProfile): Promise<VerificationProfile> {
    this.assertWorkspaceTrusted(`run verification command '${profile.label}'`);

    if (this.isProfileApproved(profile)) {
      return profile;
    }

    const confirmed = await this.prompt.confirmVerificationCommand(profile);
    if (!confirmed) {
      throw new AppError(
        "COMMAND_NOT_APPROVED",
        `Verification command '${profile.label}' (${profile.command}) was not approved by the user.`
      );
    }

    return {
      ...profile,
      approved: true,
      approvedCommandHash: computeCommandHash(profile.command, profile.cwd),
    };
  }
}
