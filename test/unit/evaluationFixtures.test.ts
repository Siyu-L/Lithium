import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { materializePlanDto, parseGeneratedPlan } from "../../src/ai/schemas/projectPlan.schema";
import { parseCodeReviewResponse } from "../../src/ai/schemas/codeReview.schema";
import { PLAN_EVAL_FIXTURES, REVIEW_EVAL_FIXTURES } from "../fixtures/evaluationFixtures";

describe("AI evaluation fixtures", () => {
  it("validates representative project plan fixtures", () => {
    for (const fixture of PLAN_EVAL_FIXTURES) {
      const dto = parseGeneratedPlan(fixture.rawPlanResponse);
      const { plan, tasks } = materializePlanDto({
        dto,
        planId: "eval-plan",
        projectId: "eval-proj",
        version: 1,
      });
      assert.ok(tasks.length >= fixture.expectedMinTasks, fixture.name);
      assert.ok(plan.milestones.length >= 1);
      if (fixture.expectedCriteriaRequired) {
        assert.ok(tasks.every((t) => t.acceptanceCriteria.length > 0));
      }
    }
  });

  it("validates representative code review fixtures", () => {
    for (const fixture of REVIEW_EVAL_FIXTURES) {
      const review = parseCodeReviewResponse(fixture.rawReviewResponse);
      assert.equal(review.decision, fixture.expectedDecision, fixture.name);
      if (fixture.requiresFindings) {
        assert.ok(review.findings.length > 0);
      }
    }
  });
});
