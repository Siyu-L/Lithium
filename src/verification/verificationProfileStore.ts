import * as crypto from "node:crypto";
import { VerificationProfile } from "../domain/models";
import { computeCommandHash } from "../security/approvalService";

export function createUserVerificationProfile(params: {
  label: string;
  command: string;
  cwd?: string;
  timeoutMs?: number;
  requiredForAcceptance?: boolean;
  approved?: boolean;
}): VerificationProfile {
  const approved = params.approved ?? false;
  return {
    id: `profile-${crypto.randomUUID().slice(0, 8)}`,
    label: params.label.trim(),
    command: params.command.trim(),
    cwd: params.cwd?.trim() || undefined,
    timeoutMs: params.timeoutMs ?? 60_000,
    approved,
    approvedCommandHash: approved ? computeCommandHash(params.command.trim(), params.cwd?.trim() || undefined) : undefined,
    requiredForAcceptance: params.requiredForAcceptance ?? false,
    source: "user",
  };
}

export function mergeDiscoveredProfiles(
  existing: VerificationProfile[],
  discovered: VerificationProfile[]
): VerificationProfile[] {
  const existingCommands = new Set(existing.map((p) => `${p.cwd ?? ""}\0${p.command}`));
  const merged = [...existing];
  for (const candidate of discovered) {
    const key = `${candidate.cwd ?? ""}\0${candidate.command}`;
    if (!existingCommands.has(key)) {
      merged.push({
        ...candidate,
        approved: false,
        approvedCommandHash: undefined,
      });
      existingCommands.add(key);
    }
  }
  return merged;
}

export function updateVerificationProfile(
  profiles: VerificationProfile[],
  profileId: string,
  updates: Partial<Pick<VerificationProfile, "label" | "command" | "cwd" | "timeoutMs" | "requiredForAcceptance">>
): VerificationProfile[] {
  return profiles.map((p) => {
    if (p.id !== profileId) {
      return p;
    }
    const nextCommand = updates.command !== undefined ? updates.command.trim() : p.command;
    const nextCwd = updates.cwd !== undefined ? (updates.cwd.trim() || undefined) : p.cwd;
    const commandChanged = nextCommand !== p.command || nextCwd !== p.cwd;
    return {
      ...p,
      ...updates,
      command: nextCommand,
      cwd: nextCwd,
      // Any change to command or cwd invalidates prior user approval
      approved: commandChanged ? false : p.approved,
      approvedCommandHash: commandChanged ? undefined : p.approvedCommandHash,
    };
  });
}
