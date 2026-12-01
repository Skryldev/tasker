import { request } from "./client";
import type { components } from "./schema";

/**
 * Global search & saved views (Phase 16 WS A1). Types come from the
 * generated schema (`schema.d.ts`); this module maps one method per
 * OpenAPI operation.
 */

export type SavedView = components["schemas"]["SavedView"];
export type SavedViewList = components["schemas"]["SavedViewList"];
export type SavedViewCreate = components["schemas"]["SavedViewCreate"];
export type SavedViewUpdate = components["schemas"]["SavedViewUpdate"];
export type FilterTree = components["schemas"]["FilterTree"];
export type GlobalSearchResponse = components["schemas"]["GlobalSearchResponse"];
export type SearchTaskHit = components["schemas"]["SearchTaskHit"];
export type PaginatedTasks = components["schemas"]["PaginatedTasks"];
export type Task = components["schemas"]["Task"];

export const SEARCH_GROUPS = [
  "tasks",
  "projects",
  "users",
  "comments",
  "attachments",
  "artifacts",
] as const;
export type SearchGroup = (typeof SEARCH_GROUPS)[number];

export const api = {
  globalSearch(q: string, types?: SearchGroup[]): Promise<GlobalSearchResponse> {
    return request("GET", "/search", {
      query: { q, types: types?.join(",") },
    }) as Promise<GlobalSearchResponse>;
  },

  searchTasks(params: {
    q?: string;
    team_id?: string;
    page?: number;
    page_size?: number;
  }): Promise<PaginatedTasks> {
    return request("GET", "/search/tasks", { query: params }) as Promise<PaginatedTasks>;
  },

  listViews(teamId: string, includeArchived = false): Promise<SavedViewList> {
    return request("GET", "/views", {
      query: { team_id: teamId, include_archived: includeArchived || undefined },
    }) as Promise<SavedViewList>;
  },

  createView(body: SavedViewCreate): Promise<SavedView> {
    return request("POST", "/views", { body }) as Promise<SavedView>;
  },

  getView(viewId: string): Promise<SavedView> {
    return request("GET", `/views/${viewId}`) as Promise<SavedView>;
  },

  updateView(viewId: string, body: SavedViewUpdate): Promise<SavedView> {
    return request("PATCH", `/views/${viewId}`, { body }) as Promise<SavedView>;
  },

  deleteView(viewId: string): Promise<void> {
    return request("DELETE", `/views/${viewId}`) as Promise<void>;
  },

  duplicateView(viewId: string): Promise<SavedView> {
    return request("POST", `/views/${viewId}/duplicate`) as Promise<SavedView>;
  },

  queryTasks(
    projectId: string,
    body: {
      filter?: FilterTree | null;
      sort?: string;
      order?: string;
      page?: number;
      page_size?: number;
    },
  ): Promise<PaginatedTasks> {
    return request("POST", `/projects/${projectId}/tasks/query`, {
      body,
    }) as Promise<PaginatedTasks>;
  },
};
