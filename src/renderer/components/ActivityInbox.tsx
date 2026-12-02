import { useLayoutEffect, useMemo, useRef, type KeyboardEvent } from "react";
import type { WorkspaceUsageTotals } from "../../shared/types.js";
import type {
  ActivityInboxModel,
  ActivityItem,
  ActivityScope,
  ActivityStatus,
} from "../activityInbox.js";
import {
  ACTIVITY_STATUSES,
  filterActivityItems,
  filterActivityItemsBySearchQuery,
  normalizeActivitySearchText,
  normalizeActivityTimestamp,
  tagsForScope,
  tagsForStatus,
} from "../activityInbox.js";
import { Check, CircleAlert, CircleDot, LoaderCircle } from "./ui/icons.js";

export type ActivityInboxFilter = "all" | ActivityStatus;

const ALL_WORK_LABEL = "All Work";

export interface ActivityWorkspace {
  id: string;
  name: string;
}

const ACTIVITY_META: Record<
  ActivityStatus,
  { emptyLabel: string; label: string; Icon: typeof CircleDot }
> = {
  needsAttention: {
    emptyLabel: "Needs attention",
    label: "Needs attention",
    Icon: CircleDot,
  },
  failed: { emptyLabel: "Failed", label: "Failed", Icon: CircleAlert },
  queued: { emptyLabel: "Queued", label: "Queued", Icon: CircleDot },
  inProgress: {
    emptyLabel: "In progress",
    label: "In progress",
    Icon: LoaderCircle,
  },
  completed: { emptyLabel: "Completed", label: "Completed", Icon: Check },
};

function formatRelativeTime(timestamp: number): string {
  const elapsedMinutes = Math.max(
    0,
    Math.round((Date.now() - timestamp) / 60_000),
  );
  if (elapsedMinutes < 1) return "Just now";
  if (elapsedMinutes < 60) return `${elapsedMinutes}m ago`;
  const hours = Math.round(elapsedMinutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function formatTimestamp(timestamp: number): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(timestamp));
}

function activityRowTimestamp(item: ActivityItem): number | undefined {
  const completedAtMs = normalizeActivityTimestamp(item.completedAtMs);
  return item.status === "completed" && completedAtMs !== undefined
    ? completedAtMs
    : normalizeActivityTimestamp(item.updatedAtMs);
}

function activityRowTimestampLabel(
  item: ActivityItem,
): "Completed" | "Updated" {
  return item.status === "completed" &&
    normalizeActivityTimestamp(item.completedAtMs) !== undefined
    ? "Completed"
    : "Updated";
}

function workScopeLabel(
  scope: ActivityScope,
  workspaceName: string | undefined,
): string {
  if (scope.type === "all") {
    return ALL_WORK_LABEL;
  }
  return workspaceName === undefined
    ? "Workspace Work"
    : `${workspaceName} Work`;
}

function activityResultSummary(
  count: number,
  filter: ActivityInboxFilter,
  scopeLabel: string,
  searchQuery: string | undefined,
): string {
  const resultKind =
    filter === "all"
      ? "result"
      : `${ACTIVITY_META[filter].label.toLowerCase()} result`;
  const queryContext =
    searchQuery === undefined ? "" : ` for “${searchQuery.trim()}”`;
  return `${count} ${resultKind}${count === 1 ? "" : "s"}${queryContext} in ${scopeLabel}.`;
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000)
    return `${formatCompactNumber(tokens, 1_000_000)}M tokens`;
  if (tokens >= 1_000) return `${formatCompactNumber(tokens, 1_000)}K tokens`;
  return `${Math.round(tokens).toLocaleString()} tokens`;
}

function formatCompactNumber(value: number, divisor: number): string {
  const scaled = value / divisor;
  return scaled >= 10 ? scaled.toFixed(1) : scaled.toFixed(2);
}

function formatExactTokens(tokens: number): string {
  return Math.round(tokens).toLocaleString();
}

function formatUsd(value: number): string {
  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

function costSummary(usage: WorkspaceUsageTotals): string {
  if (usage.contributorsWithCost === 0 && usage.contributorsWithoutCost === 0) {
    return "No reported cost yet";
  }
  if (usage.contributorsWithCost === 0) {
    return `${usage.contributorsWithoutCost.toLocaleString()} executions without cost data`;
  }
  if (usage.contributorsWithoutCost > 0) {
    return `${formatUsd(usage.knownCostUsd)} known cost · ${usage.contributorsWithoutCost.toLocaleString()} executions without cost data`;
  }
  return `${formatUsd(usage.knownCostUsd)} reported cost`;
}

function availableActivityCount(model: ActivityInboxModel): number {
  // The workspace map is intentionally computed before scope/status filters;
  // use it instead of model.items.length when App supplies a scoped model.
  const availableCount = Object.values(model.availableWorkspaceCounts).reduce(
    (total, count) => total + count,
    0,
  );
  return availableCount;
}

export interface ActivityInboxProps {
  model: ActivityInboxModel;
  scope: ActivityScope;
  workspaces: readonly ActivityWorkspace[];
  usage?: WorkspaceUsageTotals | undefined;
  onOpenActivityItem: (item: ActivityItem) => void;
  onScopeChange: (scope: ActivityScope) => void;
  selectedFilter: ActivityInboxFilter;
  onSelectedFilterChange: (filter: ActivityInboxFilter) => void;
  searchQuery?: string;
  onSearchQueryChange?: (query: string) => void;
  /** Optional for compatibility with pre-CTA embedders. */
  onNewSession?: () => void;
  /** Discovery must settle before an empty All Work surface is simplified. */
  discoverySettled?: boolean;
  /** Saved idle sessions remain discoverable outside the activity projection. */
  hasSavedSessions?: boolean;
  openAiCodexAuthRequiredCount?: number;
  onRepairOpenAiCodexAuth?: () => void;
}

/** A scoped, presentational Work overview. Classification and tags remain domain-owned. */
export function ActivityInbox({
  model,
  scope,
  workspaces,
  usage,
  onOpenActivityItem,
  onScopeChange,
  selectedFilter,
  onSelectedFilterChange,
  searchQuery = "",
  onSearchQueryChange = () => undefined,
  onNewSession,
  discoverySettled = true,
  hasSavedSessions = false,
  openAiCodexAuthRequiredCount = 0,
  onRepairOpenAiCodexAuth,
}: ActivityInboxProps) {
  const searchInputRef = useRef<HTMLInputElement>(null);
  const restoreSearchFocusRef = useRef(false);
  useLayoutEffect(() => {
    if (restoreSearchFocusRef.current && searchQuery.length === 0) {
      restoreSearchFocusRef.current = false;
      searchInputRef.current?.focus();
    }
  }, [searchQuery]);
  const clearSearch = () => {
    restoreSearchFocusRef.current = true;
    onSearchQueryChange("");
  };
  const workspaceName =
    scope.type === "workspace"
      ? workspaces.find((workspace) => workspace.id === scope.workspaceId)?.name
      : undefined;
  // Keep this boundary compatible with both global and pre-scoped models:
  // applying the same tag twice is idempotent while App transitions to a
  // single unscoped source model.
  const scopedItems = useMemo(
    () => filterActivityItems(model.items, tagsForScope(scope)),
    [model.items, scope],
  );
  // Search composes after scope and before status counts/filters. It only
  // considers title and workspace name, never transcript or failure detail.
  const searchedItems = useMemo(
    () => filterActivityItemsBySearchQuery(scopedItems, searchQuery),
    [scopedItems, searchQuery],
  );
  const searchActive = normalizeActivitySearchText(searchQuery).length > 0;
  const counts = useMemo(
    () =>
      ACTIVITY_STATUSES.reduce(
        (result, kind) => {
          result[kind] = filterActivityItems(
            searchedItems,
            tagsForStatus(kind),
          ).length;
          return result;
        },
        {} as Record<ActivityStatus, number>,
      ),
    [searchedItems],
  );
  const availableCount = availableActivityCount(model);
  const scopeLabel = workScopeLabel(scope, workspaceName);
  const description =
    scope.type === "all"
      ? "Monitor work across active workspaces and jump to sessions that need you."
      : "Monitor work in this workspace and jump to sessions that need you.";
  // Preserve the status-specific order chosen by the domain model after
  // applying search: triage statuses are newest-first, active queues stable,
  // and Completed remains FIFO.
  const groups = useMemo(
    () =>
      ACTIVITY_STATUSES.reduce(
        (result, kind) => {
          result[kind] = filterActivityItems(
            searchedItems,
            tagsForStatus(kind),
          );
          return result;
        },
        {} as Record<ActivityStatus, ActivityItem[]>,
      ),
    [searchedItems],
  );
  const visibleKinds =
    selectedFilter === "all" ? ACTIVITY_STATUSES : [selectedFilter];
  const visibleItems = visibleKinds.flatMap((kind) => groups[kind]);
  const resultSummary = activityResultSummary(
    visibleItems.length,
    selectedFilter,
    scopeLabel,
    searchActive ? searchQuery : undefined,
  );
  const showWorkspaceControls = workspaces.length > 0;
  const showWorkspaceContext = scope.type === "all" && workspaces.length > 0;
  // Only simplify the first-run All Work surface once discovery has finished
  // and there is no saved idle session whose sidebar entry still matters.
  const showGenuinelyEmptyAllWork =
    discoverySettled &&
    openAiCodexAuthRequiredCount === 0 &&
    !hasSavedSessions &&
    scope.type === "all" &&
    selectedFilter === "all" &&
    !searchActive &&
    availableCount === 0;

  return (
    <main
      aria-describedby="activity-inbox-description"
      aria-labelledby="activity-inbox-title"
      className="activity-inbox"
    >
      <header className="activity-inbox-header">
        <div className="activity-inbox-header-copy">
          <p className="activity-inbox-eyebrow">
            {scope.type === "all" ? ALL_WORK_LABEL : "Workspace Work"}
          </p>
          <h1 id="activity-inbox-title" tabIndex={-1}>
            {scopeLabel}
          </h1>
          <p
            className="activity-inbox-description"
            id="activity-inbox-description"
          >
            {description}
          </p>
          {scope.type === "workspace" && usage !== undefined ? (
            <details className="activity-inbox-usage">
              <summary>
                <span>Usage</span>
                <strong>{formatCompactTokens(usage.totalTokens)}</strong>
                <span>{costSummary(usage)}</span>
              </summary>
              <dl aria-label="Workspace usage breakdown">
                <div>
                  <dt>Total tokens</dt>
                  <dd>{formatExactTokens(usage.totalTokens)}</dd>
                </div>
                <div>
                  <dt>Input</dt>
                  <dd>{formatExactTokens(usage.inputTokens)}</dd>
                </div>
                <div>
                  <dt>Output</dt>
                  <dd>{formatExactTokens(usage.outputTokens)}</dd>
                </div>
                <div>
                  <dt>Cache read</dt>
                  <dd>{formatExactTokens(usage.cacheReadTokens)}</dd>
                </div>
                <div>
                  <dt>Cache write</dt>
                  <dd>{formatExactTokens(usage.cacheWriteTokens)}</dd>
                </div>
                <div>
                  <dt>Reported cost</dt>
                  <dd>{costSummary(usage)}</dd>
                </div>
              </dl>
            </details>
          ) : null}
        </div>
        {scope.type === "workspace" && onNewSession !== undefined ? (
          <button
            aria-describedby="activity-inbox-description"
            className="activity-inbox-header-action"
            data-testid="workspace-work-new-session"
            onClick={onNewSession}
            type="button"
          >
            New session
          </button>
        ) : null}
      </header>

      {openAiCodexAuthRequiredCount > 0 ? (
        <section className="openai-codex-auth-repair" role="alert">
          <div>
            <strong>OpenAI authentication required</strong>
            <p>
              Pi&apos;s OpenAI Codex (ChatGPT subscription) login needs repair.{" "}
              {openAiCodexAuthRequiredCount}{" "}
              {openAiCodexAuthRequiredCount === 1
                ? "session is"
                : "sessions are"}{" "}
              affected.
            </p>
          </div>
          {onRepairOpenAiCodexAuth !== undefined ? (
            <button onClick={onRepairOpenAiCodexAuth} type="button">
              Re-authenticate with Pi
            </button>
          ) : null}
        </section>
      ) : null}

      {showWorkspaceControls ? (
        <label
          className="activity-inbox-workspace-filter"
          htmlFor="activity-inbox-workspace-scope"
        >
          <span id="activity-inbox-workspace-scope-label">
            Current Work scope
          </span>
          <select
            aria-describedby="activity-inbox-scope-status"
            aria-label="Current Work scope"
            id="activity-inbox-workspace-scope"
            onChange={(event) =>
              onScopeChange(
                event.target.value === "all"
                  ? { type: "all" }
                  : { type: "workspace", workspaceId: event.target.value },
              )
            }
            value={scope.type === "workspace" ? scope.workspaceId : "all"}
          >
            <option value="all">
              {ALL_WORK_LABEL} ({availableCount})
            </option>
            {workspaces.map((workspace) => {
              const count = model.availableWorkspaceCounts[workspace.id] ?? 0;
              return (
                <option key={workspace.id} value={workspace.id}>
                  {workspace.name} ({count})
                </option>
              );
            })}
          </select>
        </label>
      ) : null}
      <span
        className="activity-inbox-scope-status sr-only"
        id="activity-inbox-scope-status"
      >
        Current scope: {scopeLabel}.
      </span>

      {!showGenuinelyEmptyAllWork ? (
        <>
          <div className="activity-inbox-search">
            <label htmlFor="activity-inbox-search">Search Work</label>
            <div className="activity-inbox-search-control">
              <input
                aria-controls="activity-inbox-content"
                ref={searchInputRef}
                aria-describedby="activity-inbox-scope-status"
                id="activity-inbox-search"
                onChange={(event) => onSearchQueryChange(event.target.value)}
                placeholder="Search title or workspace"
                type="search"
                value={searchQuery}
              />
              {searchQuery.length > 0 ? (
                <button onClick={clearSearch} type="button">
                  Clear search
                </button>
              ) : null}
            </div>
          </div>

          <div
            aria-controls="activity-inbox-content"
            aria-describedby="activity-inbox-scope-status"
            aria-label="Filter Work by status"
            className="activity-inbox-filters"
            role="group"
          >
            <button
              aria-pressed={selectedFilter === "all"}
              className="activity-inbox-filter"
              onClick={() => onSelectedFilterChange("all")}
              type="button"
            >
              <span>All</span>
              <span className="activity-inbox-filter-count">
                {searchedItems.length}
              </span>
            </button>
            {ACTIVITY_STATUSES.map((kind) => {
              const meta = ACTIVITY_META[kind];
              return (
                <button
                  aria-pressed={selectedFilter === kind}
                  className="activity-inbox-filter"
                  key={kind}
                  onClick={() => onSelectedFilterChange(kind)}
                  type="button"
                >
                  <span>{meta.label}</span>
                  <span className="activity-inbox-filter-count">
                    {counts[kind]}
                  </span>
                </button>
              );
            })}
          </div>
        </>
      ) : null}

      <p
        aria-live="polite"
        className="activity-inbox-result-summary sr-only"
        role="status"
      >
        {discoverySettled ? resultSummary : `Loading Work in ${scopeLabel}.`}
      </p>

      <div className="activity-inbox-content" id="activity-inbox-content">
        {visibleItems.length === 0 && !discoverySettled ? (
          <div className="activity-inbox-empty" aria-busy="true">
            <h2>Loading Work…</h2>
            <p>Discovering saved sessions and activity.</p>
          </div>
        ) : visibleItems.length === 0 ? (
          <EmptyState
            filter={selectedFilter}
            genuinelyEmptyAllWork={showGenuinelyEmptyAllWork}
            {...(onNewSession === undefined ? {} : { onNewSession })}
            {...(searchActive ? { searchQuery } : {})}
            scopeLabel={scopeLabel}
          />
        ) : (
          visibleKinds.map((kind) => {
            const items = groups[kind];
            return items.length > 0 ? (
              <ActivitySection
                items={items}
                showWorkspaceContext={showWorkspaceContext}
                key={kind}
                kind={kind}
                onOpenActivityItem={onOpenActivityItem}
              />
            ) : null;
          })
        )}
      </div>
    </main>
  );
}

function EmptyState({
  filter,
  genuinelyEmptyAllWork,
  onNewSession,
  scopeLabel,
  searchQuery,
}: {
  filter: ActivityInboxFilter;
  genuinelyEmptyAllWork: boolean;
  onNewSession?: () => void;
  scopeLabel: string;
  searchQuery?: string;
}) {
  const searching = searchQuery !== undefined;
  const message = searching
    ? `No ${filter === "all" ? "Work" : ACTIVITY_META[filter].emptyLabel.toLowerCase()} matches “${searchQuery.trim()}” in ${scopeLabel}. Clear search to see all Work.`
    : filter === "all"
      ? `No work in ${scopeLabel}. Start a session to see it here.`
      : `No ${ACTIVITY_META[filter].emptyLabel.toLowerCase()} work in ${scopeLabel}.`;

  return (
    <div
      className={`activity-inbox-empty${genuinelyEmptyAllWork ? " activity-inbox-empty--first-run" : ""}`}
    >
      <h2>
        {searching
          ? "No search matches"
          : filter === "all"
            ? "No work yet"
            : "No matching work"}
      </h2>
      <p>{message}</p>
      {!searching && filter === "all" && onNewSession !== undefined ? (
        <button
          className="activity-inbox-empty-action"
          onClick={onNewSession}
          type="button"
        >
          New session
        </button>
      ) : null}
    </div>
  );
}

function ActivitySection({
  items,
  kind,
  onOpenActivityItem,
  showWorkspaceContext,
}: {
  items: ActivityItem[];
  kind: ActivityStatus;
  onOpenActivityItem: (item: ActivityItem) => void;
  showWorkspaceContext: boolean;
}) {
  const { Icon, label } = ACTIVITY_META[kind];
  const headingId = `activity-inbox-${kind}`;

  return (
    <section className="activity-inbox-section" aria-labelledby={headingId}>
      <h2 id={headingId}>
        <Icon aria-hidden="true" focusable="false" />
        {label}
        <span className="activity-inbox-section-count">{items.length}</span>
      </h2>
      <div className="activity-inbox-list">
        {items.map((item) => (
          <ActivityRow
            item={item}
            showWorkspaceContext={showWorkspaceContext}
            key={item.id}
            onOpenActivityItem={onOpenActivityItem}
          />
        ))}
      </div>
    </section>
  );
}

function ActivityRow({
  item,
  onOpenActivityItem,
  showWorkspaceContext,
}: {
  item: ActivityItem;
  onOpenActivityItem: (item: ActivityItem) => void;
  showWorkspaceContext: boolean;
}) {
  const kind = item.status;
  const { Icon, label } = ACTIVITY_META[kind];
  const timestampMs = activityRowTimestamp(item);
  const timestampLabel = activityRowTimestampLabel(item);
  const relativeTime =
    timestampMs === undefined ? undefined : formatRelativeTime(timestampMs);
  const timestampDescription =
    relativeTime === undefined
      ? "Updated time unavailable"
      : `${timestampLabel} ${relativeTime}`;
  const workspaceContext = showWorkspaceContext
    ? `, ${item.workspaceName}`
    : "";
  const activate = () => onOpenActivityItem(item);
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      activate();
    }
  };

  return (
    <button
      aria-label={`${label}: ${item.title}${workspaceContext}. ${item.detail}. ${timestampDescription}. ${item.actionLabel}.`}
      className={`activity-inbox-row activity-inbox-row--${kind}`}
      data-activity-item-id={item.id}
      onClick={activate}
      onKeyDown={onKeyDown}
      type="button"
    >
      <span className="activity-inbox-status" aria-hidden="true">
        <Icon
          className={
            kind === "inProgress"
              ? "activity-inbox-status-icon--active"
              : undefined
          }
          focusable="false"
        />
        <span>{label}</span>
      </span>
      <span className="activity-inbox-row-copy">
        <span className="activity-inbox-row-title">{item.title}</span>
        {showWorkspaceContext ? (
          <span className="activity-inbox-row-context">
            {item.workspaceName}
          </span>
        ) : null}
        <span className="activity-inbox-row-detail">{item.detail}</span>
      </span>
      <span className="activity-inbox-row-meta">
        {timestampMs === undefined ? (
          <time title={timestampDescription}>{timestampDescription}</time>
        ) : (
          <time
            dateTime={new Date(timestampMs).toISOString()}
            title={formatTimestamp(timestampMs)}
          >
            {relativeTime}
          </time>
        )}
        <span className="activity-inbox-row-action">{item.actionLabel}</span>
      </span>
    </button>
  );
}
