/**
 * Shared OIDC Group→Role enforcement policy for Plan Rooms & Huddles (`Track F4`).
 */

import type { ServerInfo } from "../../ipc/serverAuthClient";

export interface OidcRolePolicyInput {
  serverInfo?: ServerInfo | null;
  roleSource?: string;
  verified?: boolean;
}

export interface OidcRolePolicy {
  badge: "OIDC Group Role" | "OIDC Verified" | null;
  isGroupManaged: boolean;
  canOverrideLocally: boolean;
  lockReason: string | null;
}

export function resolveOidcRolePolicy(input: OidcRolePolicyInput): OidcRolePolicy {
  const oidcEnabled = Boolean(input.serverInfo?.auth?.oidcEnabled);
  const groupMapping = Boolean(
    input.serverInfo?.capabilities?.cloud?.oidcGroupMapping ||
      input.serverInfo?.capabilities?.cloud?.oidcRoleMapping,
  );
  const isGroupManaged = input.roleSource === "oidc-group" || input.roleSource === "oidc_group";
  const badge: OidcRolePolicy["badge"] = isGroupManaged
    ? "OIDC Group Role"
    : input.verified && oidcEnabled
      ? "OIDC Verified"
      : null;

  if (isGroupManaged) {
    return {
      badge,
      isGroupManaged: true,
      canOverrideLocally: false,
      lockReason: groupMapping
        ? "Role is managed by your organization's OIDC group mapping."
        : "Role is enforced by SSO/OIDC claims.",
    };
  }

  return {
    badge,
    isGroupManaged: false,
    canOverrideLocally: true,
    lockReason: null,
  };
}
