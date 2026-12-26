export async function bumpDraftRevision(
  client: { query: (sql: string, params?: any[]) => Promise<any> },
  workspaceId: string
) {
  await client.query(
    'UPDATE workspaces SET draft_revision = draft_revision + 1, updated_at = now() WHERE id = $1',
    [workspaceId]
  );
}
