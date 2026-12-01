import { describe, expect, it } from "vitest";
import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  countNodes,
  emptyFilter,
  isFilterUsable,
  makeCondition,
  operatorsFor,
} from "@/lib/filters";
import { FilterBuilder } from "@/components/app/FilterBuilder";
import type { FilterGroup } from "@/lib/filters";
import type { Label, Member } from "@/api/client";

describe("filter model", () => {
  it("starts a condition with the default operator per field kind", () => {
    expect(makeCondition("status").operator).toBe("in");
    expect(makeCondition("assignee_id").operator).toBe("is");
    expect(makeCondition("due_date").operator).toBe("between");
    expect(makeCondition("title").operator).toBe("contains");
    expect(makeCondition("overdue").operator).toBe("is");
  });

  it("exposes the operator families the backend compiler accepts", () => {
    expect(operatorsFor("status")).toEqual(["in", "not_in"]);
    expect(operatorsFor("assignee_id")).toEqual(["is", "is_not", "is_empty", "is_not_empty"]);
    expect(operatorsFor("label_id")).toEqual(["has_any", "has_none"]);
    expect(operatorsFor("description")).toEqual(["contains", "not_contains"]);
  });

  it("rejects incomplete trees and accepts complete ones", () => {
    const tree = emptyFilter();
    // Starter has a status condition with no values selected yet.
    expect(isFilterUsable(tree)).toBe(false);

    const usable: FilterGroup = {
      kind: "group",
      op: "and",
      children: [{ ...makeCondition("status"), value: ["todo"] }],
    };
    expect(isFilterUsable(usable)).toBe(true);
  });

  it("counts nested nodes for the size limit", () => {
    const tree: FilterGroup = {
      kind: "group",
      op: "or",
      children: [
        { ...makeCondition("status"), value: ["todo"] },
        {
          kind: "group",
          op: "and",
          children: [{ ...makeCondition("priority"), value: ["high"] }],
        },
      ],
    };
    expect(countNodes(tree)).toBe(4); // root + 2 conditions + nested group
  });
});

const members: Member[] = [
  { user: { id: "u1", display_name: "Mona Member", email: "mona@t.example" }, role: "member", created_at: 0 },
];
const labels: Label[] = [{ id: "l1", name: "bug", color: "#f00", created_at: 0, icon: null }];

function withProviders(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("FilterBuilder", () => {
  it("applies a completed tree and closes", async () => {
    const user = userEvent.setup();
    const Applied = ({ onApply }: { onApply: (f: FilterGroup) => void }) => {
      const [open, setOpen] = useState(true);
      return (
        <FilterBuilder
          open={open}
          onOpenChange={setOpen}
          initial={null}
          members={members}
          labels={labels}
          onApply={(f) => {
            onApply(f);
            setOpen(false);
          }}
        />
      );
    };
    let applied: FilterGroup | null = null;
    withProviders(
      <Applied
        onApply={(f) => {
          applied = f;
        }}
      />,
    );

    const dialog = screen.getByTestId("filter-builder");
    expect(dialog).toBeVisible();

    // The starter condition (status in []) has no values: Apply is disabled.
    const apply = screen.getByTestId("filter-apply");
    expect(apply).toBeDisabled();

    // Select the Todo status chip, then apply.
    await user.click(screen.getByRole("button", { name: "Todo" }));
    expect(apply).toBeEnabled();
    await user.click(apply);

    await waitFor(() => expect(applied).not.toBeNull());
    expect(applied!.children[0]).toMatchObject({
      kind: "condition",
      field: "status",
      operator: "in",
      value: ["todo"],
    });
  });

  it("adds a condition and renders the field picker with whitelisted fields", async () => {
    const user = userEvent.setup();
    withProviders(
      <FilterBuilder
        open
        onOpenChange={() => {}}
        initial={null}
        members={members}
        labels={labels}
        onApply={() => {}}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Add condition" }));
    const rows = screen.getAllByTestId("filter-condition");
    expect(rows.length).toBe(2);

    // Field dropdown offers exactly the backend whitelist.
    const fieldTrigger = rows[1]!.querySelector('button[role="combobox"]')!;
    await user.click(fieldTrigger);
    for (const field of [
      "Status",
      "Priority",
      "Assignee",
      "Reporter",
      "Label",
      "Due date",
      "Deadline",
      "Created at",
      "Title",
      "Description",
      "Overdue",
    ]) {
      expect(screen.getByRole("option", { name: field })).toBeVisible();
    }
  });
});
