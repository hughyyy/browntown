/**
 * Client-side account shape. `PublicUser` is the shared wire type and is not
 * changed; the directory and profile routes add `kind` so agents can be labelled.
 */
import type { PublicUser } from "../../shared/types";

export type AccountKind = "person" | "agent";

export interface DirectoryUser extends PublicUser {
  /** The server adds this to `GET /api/users` and `GET /api/users/:id`. */
  kind?: AccountKind;
}

export function isAgent(user: { kind?: AccountKind } | null | undefined): boolean {
  return user?.kind === "agent";
}
