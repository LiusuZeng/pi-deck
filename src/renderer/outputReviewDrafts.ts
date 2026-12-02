export interface OutputReviewDraft {
  value: string;
  version: number;
}

export type OutputReviewDraftKey = `${string}\u0000${string}\u0000${string}`;

const drafts = new Map<OutputReviewDraftKey, OutputReviewDraft>();

export function outputReviewDraftKey(
  workspaceId: string,
  outputId: string,
  revisionId: string,
): OutputReviewDraftKey {
  return `${workspaceId}\u0000${outputId}\u0000${revisionId}`;
}

export function getOutputReviewDraft(
  key: OutputReviewDraftKey,
): OutputReviewDraft | undefined {
  return drafts.get(key);
}

export function setOutputReviewDraft(
  key: OutputReviewDraftKey,
  value: string,
): OutputReviewDraft {
  const draft = { value, version: (drafts.get(key)?.version ?? 0) + 1 };
  drafts.set(key, draft);
  return draft;
}

/** Clears only the exact draft version that was submitted. */
export function clearSubmittedOutputReviewDraft(
  key: OutputReviewDraftKey,
  submittedVersion: number,
): boolean {
  if (drafts.get(key)?.version !== submittedVersion) return false;
  drafts.delete(key);
  return true;
}

/** Test-only reset for the renderer-lifetime draft store. */
export function resetOutputReviewDraftsForTesting(): void {
  drafts.clear();
}
