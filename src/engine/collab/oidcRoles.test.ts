import test from "node:test";
import assert from "node:assert/strict";
import { resolveOidcRolePolicy } from "./oidcRoles";
import type { ServerInfo } from "../../ipc/serverAuthClient";

test("resolveOidcRolePolicy locks local overrides for OIDC group-managed roles", () => {
  const info = {
    auth: { oidcEnabled: true },
    capabilities: { cloud: { oidcGroupMapping: true } },
  } as unknown as ServerInfo;

  const grouped = resolveOidcRolePolicy({ serverInfo: info, roleSource: "oidc-group", verified: true });
  assert.equal(grouped.badge, "OIDC Group Role");
  assert.equal(grouped.isGroupManaged, true);
  assert.equal(grouped.canOverrideLocally, false);
  assert.ok(grouped.lockReason);

  const verified = resolveOidcRolePolicy({ serverInfo: info, verified: true });
  assert.equal(verified.badge, "OIDC Verified");
  assert.equal(verified.isGroupManaged, false);
  assert.equal(verified.canOverrideLocally, true);

  const plain = resolveOidcRolePolicy({ serverInfo: null, verified: false });
  assert.equal(plain.badge, null);
  assert.equal(plain.canOverrideLocally, true);
});
