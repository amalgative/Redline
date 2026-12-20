import test from "node:test";
import assert from "node:assert/strict";
import { useProjectWorkspaceStore } from "./projectWorkspaceStore";

test("projectWorkspaceStore manages lifecycle, assets, cloud sync, and save state", () => {
  useProjectWorkspaceStore.getState().closeProject();
  assert.equal(useProjectWorkspaceStore.getState().manifest, null);

  const created = useProjectWorkspaceStore.getState().newProject({ name: "Harbor Station", number: "P-100" });
  assert.equal(created.name, "Harbor Station");
  assert.equal(useProjectWorkspaceStore.getState().dirty, true);

  useProjectWorkspaceStore.getState().addAsset({
    kind: "redline-set",
    name: "Permit Set.amset",
    path: "/sets/permit.amset",
  });
  assert.equal(useProjectWorkspaceStore.getState().manifest?.assets.length, 1);

  useProjectWorkspaceStore.getState().syncCloudLinks(
    { id: "proj-c1", orgId: "org-1", name: "Harbor Cloud", createdAt: 10 },
    [{ projectId: "proj-c1", kind: "planroom", resourceId: "pr-9", label: "Submittals", linkedAt: 10 }],
    "https://cloud.firm.example",
  );
  assert.equal(useProjectWorkspaceStore.getState().manifest?.assets.length, 2);
  assert.equal(useProjectWorkspaceStore.getState().manifest?.cloudProjectId, "proj-c1");

  useProjectWorkspaceStore.getState().markSaved("/projects/harbor.amproj");
  assert.equal(useProjectWorkspaceStore.getState().dirty, false);
  assert.equal(useProjectWorkspaceStore.getState().filePath, "/projects/harbor.amproj");

  const idToRemove = useProjectWorkspaceStore.getState().manifest!.assets[0]!.id;
  useProjectWorkspaceStore.getState().removeAsset(idToRemove);
  assert.equal(useProjectWorkspaceStore.getState().manifest?.assets.length, 1);

  useProjectWorkspaceStore.getState().closeProject();
  assert.equal(useProjectWorkspaceStore.getState().manifest, null);
});
