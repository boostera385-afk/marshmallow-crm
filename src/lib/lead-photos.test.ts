import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  rows: [] as { lead_id: string; photo_url: string }[],
  mayDelete: true,
  deleteError: null as Error | null,
  readError: null as Error | null,
  storageError: null as Error | null,
  removedFiles: [] as string[][],
  reads: 0,
}));

// Behaves like PostgREST under RLS: a denied delete returns no rows and no error.
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => {
      let lead = "";
      let paths: string[] = [];
      let deleting = false;
      const run = () => {
        const error = deleting ? state.deleteError : state.readError;
        if (!deleting) state.reads += 1;
        if (error) return { data: null, error };
        const match = state.rows.filter((row) => row.lead_id === lead && paths.includes(row.photo_url));
        if (!deleting) return { data: match, error: null };
        if (!state.mayDelete) return { data: [], error: null };
        state.rows = state.rows.filter((row) => !match.includes(row));
        return { data: match, error: null };
      };
      const query = {
        delete: () => { deleting = true; return query; },
        select: () => query,
        eq: (_column: string, value: string) => { lead = value; return query; },
        in: (_column: string, value: string[]) => { paths = value; return query; },
        then: (resolve: (value: unknown) => unknown) => Promise.resolve(run()).then(resolve),
      };
      return query;
    },
    storage: { from: () => ({
      remove: async (files: string[]) => { state.removedFiles.push(files); return { data: [], error: state.storageError }; },
      createSignedUrl: async (path: string) => path === "gone.jpg"
        ? { data: null, error: new Error("Object not found") }
        : { data: { signedUrl: "https://example.test/signed" }, error: null },
    }) },
  },
}));

const { canSignLeadPhoto, deleteLeadPhotos } = await import("./lead-photos");

beforeEach(() => {
  Object.assign(state, {
    rows: [{ lead_id: "lead-1", photo_url: "a.jpg" }, { lead_id: "lead-1", photo_url: "b.jpg" }, { lead_id: "lead-2", photo_url: "c.jpg" }],
    mayDelete: true, deleteError: null, readError: null, storageError: null, removedFiles: [], reads: 0,
  });
});

describe("deleteLeadPhotos", () => {
  it("removes the row and its file, without an extra read", async () => {
    await expect(deleteLeadPhotos("lead-1", ["a.jpg"])).resolves.toEqual({ removed: ["a.jpg"], blocked: [] });
    expect(state.rows.map((row) => row.photo_url)).toEqual(["b.jpg", "c.jpg"]);
    expect(state.removedFiles).toEqual([["a.jpg"]]);
    expect(state.reads).toBe(0);
  });

  it("keeps the file when the row delete is silently denied", async () => {
    state.mayDelete = false;
    await expect(deleteLeadPhotos("lead-1", ["a.jpg"])).resolves.toEqual({ removed: [], blocked: ["a.jpg"] });
    expect(state.removedFiles).toEqual([]);
  });

  it("keeps the file when the row delete fails", async () => {
    state.deleteError = new Error("network");
    await expect(deleteLeadPhotos("lead-1", ["a.jpg"])).rejects.toThrow("network");
    expect(state.removedFiles).toEqual([]);
  });

  it("treats a photo someone else already removed as removed", async () => {
    await expect(deleteLeadPhotos("lead-1", ["old.jpg", "a.jpg"])).resolves.toEqual({ removed: ["old.jpg", "a.jpg"], blocked: [] });
    expect(state.removedFiles).toEqual([["a.jpg"]]);
  });

  it("does not report a failed removal when only the file cleanup fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    state.storageError = new Error("storage down");
    await expect(deleteLeadPhotos("lead-1", ["a.jpg"])).resolves.toEqual({ removed: ["a.jpg"], blocked: [] });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("never touches another lead's photo", async () => {
    await deleteLeadPhotos("lead-1", ["c.jpg"]);
    expect(state.rows).toContainEqual({ lead_id: "lead-2", photo_url: "c.jpg" });
    expect(state.removedFiles).toEqual([]);
  });
});

it("canSignLeadPhoto tells a missing file from an available one", async () => {
  await expect(canSignLeadPhoto("gone.jpg")).resolves.toBe(false);
  await expect(canSignLeadPhoto("a.jpg")).resolves.toBe(true);
});
