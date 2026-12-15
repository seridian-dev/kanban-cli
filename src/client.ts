/** Dynamic API references are intentionally typed at this CLI boundary. */
export interface CliConvexClient {
  query(reference: unknown, args: unknown): Promise<any>;
  mutation(reference: unknown, args: unknown): Promise<any>;
  /** Convex actions (used by `kanban upgrade`). Sent once, never retried. */
  action?(reference: unknown, args: unknown): Promise<any>;
}
