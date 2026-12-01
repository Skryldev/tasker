import { lazy, Suspense, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { GitBranch, Stamp } from "lucide-react";
import type { Task } from "@/api/client";
import {
  useActivity,
  useAttachments,
  useChecklist,
  useComments,
  useCreateChecklistItem,
  useCreateComment,
  useDeleteAttachment,
  useDeleteChecklistItem,
  useDeleteComment,
  useTaskProgress,
  useTemplates,
  useUpdateChecklistItem,
  useUpdateComment,
  useUploadAttachment,
  useUserInfo,
} from "@/api/hooks";
import { DependenciesPanel } from "@/components/app/DependenciesPanel";
import { useToast } from "@/components/ui/toast";
import { TaskDescription } from "./TaskDescription";
import { TaskSubtasksSection } from "./TaskSubtasksSection";
import { TaskChecklistSection } from "./TaskChecklistSection";
import { TaskAttachmentsSection } from "./TaskAttachmentsSection";
import { TaskCollaborationSection } from "./TaskCollaborationSection";
import { TaskResolutionBanner } from "./TaskWorkflowBanner";

const LazyDevelopmentPanel = lazy(() =>
  import("@/components/app/DevelopmentPanel").then((m) => ({ default: m.DevelopmentPanel })),
);

/**
 * Shared domain body used by BOTH the full-page Task Workspace (`variant="page"`)
 * and the Quick Preview Rightbar (`variant="compact"`). Keeps all task mutations,
 * query invalidation, hover-card batching, and error feedback in one place so
 * the two surfaces never drift.
 */
export function TaskDetailBody({
  task,
  readOnly,
  onChange,
  onAddSubtask,
  variant = "compact",
}: {
  task: Task;
  readOnly: boolean;
  onChange: (body: Record<string, unknown>, label?: string) => void;
  onAddSubtask?: () => void;
  variant?: "page" | "compact";
}) {
  const { push } = useToast();
  const { t } = useTranslation("tasks");
  const isPage = variant === "page";
  const taskId = task.id;

  const comments = useComments(taskId);
  const activity = useActivity(taskId);
  const checklist = useChecklist(taskId);
  const progress = useTaskProgress(taskId);
  const attachments = useAttachments(taskId);

  const createComment = useCreateComment(taskId);
  const updateComment = useUpdateComment(taskId);
  const deleteComment = useDeleteComment(taskId);
  const createItem = useCreateChecklistItem(taskId);
  const updateItem = useUpdateChecklistItem(taskId);
  const deleteItem = useDeleteChecklistItem(taskId);
  const uploadAttachment = useUploadAttachment(taskId);
  const deleteAttachment = useDeleteAttachment(taskId);

  const hoverIds = useMemo(() => {
    const ids = [
      task.assignee?.id,
      task.reporter?.id,
      task.resolved_by?.id,
      task.created_by?.id,
      ...(comments.data?.items.map((c) => c.author.id) ?? []),
      ...(activity.data?.items.map((a) => a.actor?.id) ?? []),
    ];
    return [...new Set(ids.filter((id): id is string => Boolean(id)))];
  }, [task, comments.data, activity.data]);

  const hoverInfo = useUserInfo(hoverIds);
  const templates = useTemplates(task.project_id);
  const templateName = (id: string) =>
    templates.data?.items.find((tpl) => tpl.id === id)?.name ?? t("detail.templateFallback");

  const hoverTitle = (id: string | undefined, name: string): string | undefined => {
    if (!id) return undefined;
    const info = hoverInfo.data?.items.find((i) => i.id === id);
    if (!info) return undefined;
    return [name, info.username ? `@${info.username}` : null, info.bio ?? null]
      .filter(Boolean)
      .join("\n");
  };

  return (
    <div className={isPage ? "space-y-5" : undefined}>
      {/* Template provenance pill (compact preview only — full page shows it in Properties) */}
      {!isPage && task.from_template_id ? (
        <p
          className="mt-2 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-2xs text-muted-foreground"
          data-testid="from-template-badge"
        >
          <Stamp className="h-3 w-3" aria-hidden />
          {t("detail.fromTemplate", { name: templateName(task.from_template_id) })}
        </p>
      ) : null}

      <TaskDescription
        taskId={taskId}
        value={task.description ?? ""}
        readOnly={readOnly}
        onCommit={(description) => onChange({ description })}
        variant={variant}
      />

      {/* Compact preview renders the resolution banner inline; full page renders it in TaskWorkflowBanner */}
      {!isPage && task.resolution ? (
        <TaskResolutionBanner task={task} className="mt-3" />
      ) : null}

      <TaskSubtasksSection
        task={task}
        readOnly={readOnly}
        onAddSubtask={onAddSubtask}
        variant={variant}
      />

      <TaskChecklistSection
        taskId={taskId}
        readOnly={readOnly}
        items={checklist.data?.items ?? []}
        isLoading={checklist.isLoading}
        progress={progress.data}
        onCreate={(title) =>
          createItem.mutate(title, {
            onError: (error) =>
              push(
                "error",
                t("detail.toast.checklistAddFailed"),
                error instanceof Error ? error.message : undefined,
              ),
          })
        }
        onToggle={(itemId, checked) =>
          updateItem.mutate(
            { itemId, body: { is_checked: checked } },
            {
              onError: (error) =>
                push(
                  "error",
                  t("detail.toast.checklistUpdateFailed"),
                  error instanceof Error ? error.message : undefined,
                ),
            },
          )
        }
        onRename={(itemId, title) =>
          updateItem.mutate(
            { itemId, body: { title } },
            {
              onError: (error) =>
                push(
                  "error",
                  t("detail.toast.checklistUpdateFailed"),
                  error instanceof Error ? error.message : undefined,
                ),
            },
          )
        }
        onDelete={(itemId) =>
          deleteItem.mutate(itemId, {
            onError: (error) =>
              push(
                "error",
                t("detail.toast.checklistDeleteFailed"),
                error instanceof Error ? error.message : undefined,
              ),
          })
        }
        variant={variant}
      />

      <DependenciesPanel task={task} variant={variant} />

      <TaskAttachmentsSection
        readOnly={readOnly}
        items={attachments.data?.items ?? []}
        uploading={uploadAttachment.isPending}
        onUpload={(file) =>
          uploadAttachment.mutate(file, {
            onSuccess: () => push("success", t("detail.toast.fileAttached")),
            onError: (error: unknown) =>
              push(
                "error",
                t("detail.toast.uploadFailed"),
                error instanceof Error ? error.message : undefined,
              ),
          })
        }
        onDelete={(attachmentId) =>
          deleteAttachment.mutate(attachmentId, {
            onError: (error) =>
              push(
                "error",
                t("detail.toast.attachmentDeleteFailed"),
                error instanceof Error ? error.message : undefined,
              ),
          })
        }
        variant={variant}
      />

      {isPage ? (
        <section
          className="rounded-lg border border-border/80 bg-card/40"
          data-testid="task-development"
        >
          <div className="border-b border-border/70 px-4 py-2.5 sm:px-5">
            <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <GitBranch className="h-3.5 w-3.5" aria-hidden />
              {t("development.title", "Development")}
            </h2>
          </div>
          <div className="px-4 py-3.5 sm:px-5">
            <Suspense
              fallback={<div className="h-10 w-full animate-pulse rounded bg-muted" />}
            >
              <LazyDevelopmentPanel taskId={taskId} />
            </Suspense>
          </div>
        </section>
      ) : null}

      <TaskCollaborationSection
        task={task}
        readOnly={readOnly}
        comments={comments.data?.items ?? []}
        commentsTotal={comments.data?.total ?? 0}
        commentsLoading={comments.isLoading}
        activity={activity.data?.items ?? []}
        activityLoading={activity.isLoading}
        hoverTitle={hoverTitle}
        commentPending={createComment.isPending}
        onCreateComment={async ({ body, parentId }) => {
          try {
            await createComment.mutateAsync({ body, parentId });
            if (parentId) push("success", t("detail.toast.replyPosted"));
          } catch (error) {
            push(
              "error",
              parentId ? t("detail.toast.replyFailed") : t("detail.toast.commentAddFailed"),
              error instanceof Error ? error.message : undefined,
            );
            throw error;
          }
        }}
        onUpdateComment={async (commentId, body) => {
          try {
            await updateComment.mutateAsync({ commentId, body });
          } catch (error) {
            push(
              "error",
              t("detail.toast.commentUpdateFailed"),
              error instanceof Error ? error.message : undefined,
            );
            throw error;
          }
        }}
        onDeleteComment={(commentId) =>
          deleteComment.mutate(commentId, {
            onError: (error) =>
              push(
                "error",
                t("detail.toast.commentDeleteFailed"),
                error instanceof Error ? error.message : undefined,
              ),
          })
        }
        deletePending={deleteComment.isPending}
        variant={variant}
      />
    </div>
  );
}
