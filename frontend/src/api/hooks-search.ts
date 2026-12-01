import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type FilterTree, type SavedViewCreate, type SavedViewUpdate, type SearchGroup } from "./search";

/** Query keys for the search/views surface (WS A1). */
export const searchKeys = {
  globalSearch: (q: string, types?: SearchGroup[]) => ["search", q, types ?? null] as const,
  savedViews: (teamId: string) => ["views", teamId] as const,
  view: (id: string) => ["view", id] as const,
};

/** Live global search for the palette. Disabled on short queries. */
export function useGlobalSearch(q: string, types?: SearchGroup[], minLength = 2) {
  const usable = q.trim().length >= minLength;
  return useQuery({
    queryKey: searchKeys.globalSearch(q.trim(), types),
    queryFn: () => api.globalSearch(q.trim(), types),
    enabled: usable,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
  });
}

export function useSavedViews(teamId: string | undefined) {
  return useQuery({
    queryKey: teamId ? searchKeys.savedViews(teamId) : ["views", "none"],
    queryFn: () => api.listViews(teamId!),
    enabled: Boolean(teamId),
    staleTime: 30_000,
  });
}

export function useCreateSavedView(teamId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: SavedViewCreate) => api.createView(body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: searchKeys.savedViews(teamId) });
    },
  });
}

export function useUpdateSavedView(teamId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: SavedViewUpdate }) => api.updateView(id, body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: searchKeys.savedViews(teamId) });
    },
  });
}

export function useDeleteSavedView(teamId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteView(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: searchKeys.savedViews(teamId) });
    },
  });
}

export function useDuplicateSavedView(teamId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.duplicateView(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: searchKeys.savedViews(teamId) });
    },
  });
}

/** Advanced-filter task listing (POST query endpoint). */
export function useTaskQuery(
  projectId: string | undefined,
  body: { filter?: FilterTree | null; sort?: string; order?: string; page?: number; page_size?: number },
) {
  return useQuery({
    queryKey: ["task-query", projectId, body],
    queryFn: () => api.queryTasks(projectId!, body),
    enabled: Boolean(projectId),
    placeholderData: keepPreviousData,
    staleTime: 10_000,
  });
}
