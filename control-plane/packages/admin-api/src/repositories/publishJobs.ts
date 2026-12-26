export interface PublishJobInput {
  workspaceId: string;
  entityType:
    | 'routing_config'
    | 'provider'
    | 'apikey'
    | 'gateway_settings'
    | 'policy'
    | 'price';
  entityId: string;
}

export async function enqueuePublishJob(
  client: { query: (...a: any[]) => Promise<any> },
  job: PublishJobInput
): Promise<void> {
  await client.query(
    'INSERT INTO publish_jobs (workspace_id, entity_type, entity_id) VALUES ($1,$2,$3)',
    [job.workspaceId, job.entityType, job.entityId]
  );
}
