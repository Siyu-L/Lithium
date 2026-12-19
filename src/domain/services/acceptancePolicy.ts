import {
  AcceptancePolicyMode,
  CodeReview,
  Task,
  VerificationProfile,
  VerificationRun,
} from "../models";

export interface AcceptanceEvaluation {
  eligibleForAutoAdvance: boolean;
  canUserConfirmAccept: boolean;
  reviewSatisfied: boolean;
  requiredChecksPassed: boolean;
  missingRequiredProfiles: VerificationProfile[];
  failingRequiredRuns: VerificationRun[];
  reasons: string[];
  advisoryNotes: string[];
}

export function evaluateAcceptance(params: {
  task: Task;
  policy: AcceptancePolicyMode;
  latestTaskReview?: CodeReview;
  verificationProfiles: VerificationProfile[];
  recentRuns: VerificationRun[];
  allowManualAcceptWithoutReview?: boolean;
}): AcceptanceEvaluation {
  const {
    task,
    latestTaskReview,
    verificationProfiles,
    recentRuns,
    allowManualAcceptWithoutReview = false,
  } = params;

  const reasons: string[] = [];
  const advisoryNotes: string[] = [];

  const requiredProfiles = verificationProfiles.filter((p) => p.requiredForAcceptance);
  const missingRequiredProfiles: VerificationProfile[] = [];
  const failingRequiredRuns: VerificationRun[] = [];

  for (const profile of requiredProfiles) {
    const runsForProfile = recentRuns
      .filter((r) => r.profileId === profile.id)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    const latestRun = runsForProfile[0];

    if (!latestRun) {
      missingRequiredProfiles.push(profile);
      reasons.push(`Required verification '${profile.label}' has not been run yet.`);
    } else if (latestRun.status !== "passed") {
      failingRequiredRuns.push(latestRun);
      reasons.push(`Required verification '${profile.label}' did not pass (status: ${latestRun.status}).`);
    }
  }

  const requiredChecksPassed = missingRequiredProfiles.length === 0 && failingRequiredRuns.length === 0;

  let reviewSatisfied = false;
  if (!latestTaskReview) {
    reasons.push("No full-task AI code review has been recorded for this task yet.");
  } else if (latestTaskReview.submissionType === "selection") {
    reasons.push("Only a selection review exists; a full task change-set review is required.");
  } else if (latestTaskReview.decision === "accepted") {
    reviewSatisfied = true;
  } else if (latestTaskReview.decision === "needs_human_review") {
    reasons.push("AI review returned 'needs_human_review'; manual inspection is required before accepting.");
    advisoryNotes.push("In guided mode, you may confirm acceptance after verifying the uncertain criteria manually.");
  } else {
    reasons.push("Latest AI review returned 'needs_revision'.");
  }

  if (latestTaskReview && latestTaskReview.learningFeedback.length > 0) {
    advisoryNotes.push(...latestTaskReview.learningFeedback);
  }

  if (task.status === "blocked") {
    reasons.push("Task is currently marked blocked.");
  }

  const eligibleForAutoAdvance =
    task.status !== "blocked" &&
    requiredChecksPassed &&
    reviewSatisfied;

  // Guided mode allows user confirmation once hard verification gates pass
  // (or warns clearly if review is needs_human_review / absent when explicitly allowed).
  const canUserConfirmAccept =
    task.status !== "blocked" &&
    requiredChecksPassed &&
    (reviewSatisfied || latestTaskReview?.decision === "needs_human_review" || allowManualAcceptWithoutReview);

  return {
    eligibleForAutoAdvance,
    canUserConfirmAccept,
    reviewSatisfied,
    requiredChecksPassed,
    missingRequiredProfiles,
    failingRequiredRuns,
    reasons,
    advisoryNotes,
  };
}
