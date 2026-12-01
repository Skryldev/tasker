import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { History, Lock, MessageSquare } from "lucide-react";
import type { Activity, Comment, Task } from "@/api/client";
import { avatarUrl } from "@/lib/avatar-version";
import { activeIntlLocale, cn, formatNumber } from "@/lib/utils";
import { Avatar, Separator } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/badge";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { CommentComposer } from "@/components/app/Mentions";
import { buildThreads, CommentThread } from "@/components/app/CommentThread";
import { Timestamp } from "@/components/app/Timestamp";

const EVENT_KEYS: Record<string, string> = {
  task_created: "detail.activity.task_created",
  task_updated: "detail.activity.task_updated",
  task_status_changed: "detail.activity.task_status_changed",
  task_priority_changed: "detail.activity.task_priority_changed",
  task_assignee_changed: "detail.activity.task_assignee_changed",
  task_due_date_changed: "detail.activity.task_due_date_changed",
  comment_added: "detail.activity.comment_added",
  comment_edited: "detail.activity.comment_edited",
  comment_deleted: "detail.activity.comment_deleted",
};

const ACTIVITY_COLLAPSE_AT = 10;

function eventDetail(
  field: string | null | undefined,
  oldValue: string | null | undefined,
  newValue: string | null | undefined,
  noneLabel: string,
): string {
  if (!field) return newValue ?? "";
  const fmt = (v: string | null | undefined) => v ?? noneLabel;
  return `${field.replaceAll("_", " ")}: ${fmt(oldValue)} → ${fmt(newValue)}`;
}

function formatDayHeading(epochMs: number): string {
  const locale = activeIntlLocale();
  const calendar = locale === "fa-IR" ? "persian" : undefined;
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: "medium", calendar }).format(
      new Date(epochMs),
    );
  } catch {
    return new Date(epochMs).toDateString();
  }
}

type CollaborationFilter = "all" | "comments" | "activity";

/**
 * Unified Collaboration & Activity workspace.
 * - Full-page (`variant="page"`): structured card with `All | Comments | Activity`
 *   filter pills defaulting to `All` (so comments and composer are always visible
 *   without extra clicks, while letting users focus on discussion or history).
 * - Compact (`variant="compact"`): stacked Comments + Activity for Quick Preview.
 * Resets draft and edit states automatically when switching tasks.
 */
export function TaskCollaborationSection({
  task,
  readOnly,
  comments,
  commentsTotal,
  commentsLoading,
  activity,
  activityLoading,
  hoverTitle,
  onCreateComment,
  commentPending,
  onUpdateComment,
  onDeleteComment,
  deletePending,
  variant = "page",
}: {
  task: Task;
  readOnly: boolean;
  comments: Comment[];
  commentsTotal: number;
  commentsLoading: boolean;
  activity: Activity[];
  activityLoading: boolean;
  hoverTitle: (id: string | undefined, name: string) => string | undefined;
  onCreateComment: (input: { body: string; parentId?: string }) => Promise<unknown>;
  commentPending: boolean;
  onUpdateComment: (commentId: string, body: string) => Promise<unknown>;
  onDeleteComment: (commentId: string) => void;
  deletePending: boolean;
  variant?: "page" | "compact";
}) {
  const { t } = useTranslation("tasks");
  const [filter, setFilter] = useState<CollaborationFilter>("all");
  const [commentDraft, setCommentDraft] = useState("");
  const [editingComment, setEditingComment] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [deleteReplies, setDeleteReplies] = useState<{ id: string; count: number } | null>(null);

  useEffect(() => {
    setCommentDraft("");
    setEditingComment(null);
    setEditDraft("");
    setDeleteReplies(null);
  }, [task.id]);

  const submitComment = async () => {
    if (!commentDraft.trim() || commentPending) return;
    await onCreateComment({ body: commentDraft.trim() });
    setCommentDraft("");
  };

  const threads = useMemo(() => buildThreads(comments), [comments]);
  const isPage = variant === "page";
  const showComments = !isPage || filter === "all" || filter === "comments";
  const showActivity = !isPage || filter === "all" || filter === "activity";

  const commentsBlock = (
    <section aria-label={t("detail.comments.aria")} id="task-comments">
      {!isPage ? (
        <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold">
          <MessageSquare className="h-3.5 w-3.5" aria-hidden />
          {t("detail.comments.title", { count: commentsTotal })}
        </h3>
      ) : null}

      {readOnly ? (
        <p
          className="mb-4 flex items-center gap-2 rounded-md border border-border/70 bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
          data-testid="comments-locked"
        >
          <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden />
          {t("detail.comments.locked")}
        </p>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submitComment();
          }}
          className="mb-4"
        >
          <CommentComposer
            teamId={task.team_id}
            value={commentDraft}
            onChange={setCommentDraft}
            onSubmit={() => void submitComment()}
            pending={commentPending}
          />
        </form>
      )}

      <div className="flex flex-col" data-testid="comment-threads">
        {commentsLoading ? (
          <div className="space-y-2" aria-busy="true">
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
          </div>
        ) : threads.length === 0 ? (
          isPage ? (
            <p className="py-2 text-xs text-muted-foreground">
              {t("detail.collaboration.noComments")}
            </p>
          ) : null
        ) : (
          threads.map((thread) => (
            <CommentThread
              key={thread.parent.id}
              thread={thread}
              task={task}
              hoverTitle={hoverTitle}
              onReply={(body) => onCreateComment({ body, parentId: thread.parent.id })}
              replyPending={commentPending}
              onEdit={(commentId, body) =>
                onUpdateComment(commentId, body).then(() => setEditingComment(null))
              }
              editingComment={editingComment}
              setEditingComment={setEditingComment}
              editDraft={editDraft}
              setEditDraft={setEditDraft}
              onDelete={(comment) => {
                const replyCount = comment.id === thread.parent.id ? thread.replies.length : 0;
                if (replyCount > 0) {
                  setDeleteReplies({ id: comment.id, count: replyCount });
                } else {
                  onDeleteComment(comment.id);
                }
              }}
            />
          ))
        )}
      </div>
    </section>
  );

  const activityBlock = (
    <ActivityTimeline
      activity={activity}
      isLoading={activityLoading}
      hoverTitle={hoverTitle}
      showHeading={!isPage || filter === "all"}
    />
  );

  return (
    <>
      {isPage ? (
        <div className="rounded-lg border border-border/80 bg-card/40" data-testid="task-collaboration">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-4 py-2.5 sm:px-5">
            <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <MessageSquare className="h-3.5 w-3.5" aria-hidden />
              {t("detail.collaboration.title")}
            </h2>
            <div
              className="inline-flex items-center gap-0.5 rounded-md border border-border/70 bg-muted/40 p-0.5"
              role="tablist"
              aria-label={t("detail.collaboration.title")}
            >
              {(
                [
                  ["all", t("detail.collaboration.tabAll")],
                  ["comments", `${t("detail.collaboration.tabComments")} (${formatNumber(commentsTotal)})`],
                  ["activity", `${t("detail.collaboration.tabActivity")} (${formatNumber(activity.length)})`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={filter === key}
                  onClick={() => setFilter(key)}
                  data-testid={`collab-tab-${key}`}
                  className={cn(
                    "rounded px-2 py-1 text-2xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    filter === key
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-5 px-4 py-4 sm:px-5">
            {showComments ? commentsBlock : null}
            {showComments && showActivity ? <Separator /> : null}
            {showActivity ? activityBlock : null}
          </div>
        </div>
      ) : (
        <>
          <Separator className="my-5" />
          <div className="mt-1">{commentsBlock}</div>
          <Separator className="my-5" />
          {activityBlock}
        </>
      )}

      <ConfirmDialog
        open={deleteReplies !== null}
        onOpenChange={(v) => {
          if (!v) setDeleteReplies(null);
        }}
        title={t("detail.deleteReplies.title", { count: deleteReplies?.count ?? 0 })}
        description={t("detail.deleteReplies.desc")}
        confirmLabel={t("detail.deleteReplies.confirm")}
        pending={deletePending}
        onConfirm={() => {
          if (deleteReplies) {
            onDeleteComment(deleteReplies.id);
            setDeleteReplies(null);
          }
        }}
      />
    </>
  );
}

function ActivityTimeline({
  activity,
  isLoading,
  hoverTitle,
  showHeading,
}: {
  activity: Activity[];
  isLoading: boolean;
  hoverTitle: (id: string | undefined, name: string) => string | undefined;
  showHeading: boolean;
}) {
  const { t } = useTranslation("tasks");
  const [showAll, setShowAll] = useState(false);

  const visibleEvents =
    !showAll && activity.length > ACTIVITY_COLLAPSE_AT
      ? activity.slice(0, ACTIVITY_COLLAPSE_AT)
      : activity;

  const groups = useMemo(() => {
    const byDay = new Map<string, Activity[]>();
    for (const event of visibleEvents) {
      const day = formatDayHeading(event.created_at);
      const list = byDay.get(day) ?? [];
      list.push(event);
      byDay.set(day, list);
    }
    return [...byDay.entries()];
  }, [visibleEvents]);

  const collapsed = !showAll && activity.length > ACTIVITY_COLLAPSE_AT;

  return (
    <section aria-label={t("detail.activity.aria")} data-testid="task-activity">
      {showHeading ? (
        <h3 className="mb-3 flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <History className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
          {t("detail.activity.title")}
        </h3>
      ) : null}

      {isLoading ? (
        <Skeleton className="h-20 w-full" />
      ) : activity.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("detail.activity.empty")}</p>
      ) : (
        <div className="space-y-3">
          {groups.map(([day, events]) => (
            <div key={day}>
              <p className="mb-2 text-2xs font-medium uppercase tracking-wide text-muted-foreground">
                {day}
              </p>
              <ol className="flex flex-col gap-2.5 border-s border-border/80 ps-3.5">
                {events.map((event) => (
                  <li key={event.id} className="relative flex items-start gap-2.5 text-xs">
                    <span
                      className="absolute -start-[18px] top-2 h-1.5 w-1.5 rounded-full bg-muted-foreground/50"
                      aria-hidden
                    />
                    {event.actor ? (
                      <Avatar
                        name={event.actor.display_name}
                        size="xs"
                        src={avatarUrl(event.actor.id)}
                        title={hoverTitle(event.actor.id, event.actor.display_name)}
                      />
                    ) : (
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-muted text-[9px] text-muted-foreground">
                        ?
                      </span>
                    )}
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <p className="leading-snug">
                        <span className="font-medium text-foreground">
                          {event.actor?.display_name ?? t("detail.activity.someone")}
                        </span>{" "}
                        <span className="text-muted-foreground">
                          {EVENT_KEYS[event.event] ? t(EVENT_KEYS[event.event]!) : event.event}
                        </span>
                      </p>
                      {event.field ? (
                        <p className="text-2xs text-muted-foreground">
                          {eventDetail(
                            event.field,
                            event.old_value,
                            event.new_value,
                            t("detail.activity.none"),
                          )}
                        </p>
                      ) : null}
                      <p className="text-2xs text-muted-foreground">
                        <Timestamp value={event.created_at} />
                      </p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          ))}
          {collapsed ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setShowAll(true)}
              data-testid="activity-show-all"
            >
              {t("detail.activity.showAll", { count: activity.length })}
            </Button>
          ) : null}
        </div>
      )}
    </section>
  );
}
