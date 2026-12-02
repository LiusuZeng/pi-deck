import { afterEach, describe, expect, it } from "vitest";
import {
  clearSubmittedOutputReviewDraft,
  getOutputReviewDraft,
  outputReviewDraftKey,
  resetOutputReviewDraftsForTesting,
  setOutputReviewDraft,
} from "./outputReviewDrafts.js";

afterEach(resetOutputReviewDraftsForTesting);

describe("output review drafts", () => {
  it("keeps workspace, output, and revision drafts independent", () => {
    const revisionOne = outputReviewDraftKey("workspace-a", "output-a", "one");
    const revisionTwo = outputReviewDraftKey("workspace-a", "output-a", "two");
    const otherWorkspace = outputReviewDraftKey(
      "workspace-b",
      "output-a",
      "one",
    );
    setOutputReviewDraft(revisionOne, "one");
    setOutputReviewDraft(revisionTwo, "two");
    setOutputReviewDraft(otherWorkspace, "other workspace");

    expect(getOutputReviewDraft(revisionOne)?.value).toBe("one");
    expect(getOutputReviewDraft(revisionTwo)?.value).toBe("two");
    expect(getOutputReviewDraft(otherWorkspace)?.value).toBe("other workspace");
  });

  it("does not clear a newer edit when an older submission settles", () => {
    const key = outputReviewDraftKey("workspace-a", "output-a", "one");
    const submitted = setOutputReviewDraft(key, "submitted");
    setOutputReviewDraft(key, "newer edit");

    expect(clearSubmittedOutputReviewDraft(key, submitted.version)).toBe(false);
    expect(getOutputReviewDraft(key)?.value).toBe("newer edit");
  });
});
