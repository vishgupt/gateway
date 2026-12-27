export function deploymentKey(workspaceId: string, version: number) {
  return `deployment:${workspaceId}:${version}`;
}
