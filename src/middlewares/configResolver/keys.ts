export type ArtifactType = 'rcfg' | 'key' | 'gs' | 'price';

export function artifactKey(type: ArtifactType, id: string, version: number) {
  return `artifact:${type}:${id}@${version}`;
}

export function manifestKey(workspaceId: string, version: number) {
  return `manifest:${workspaceId}:${version}`;
}

export function artifactRefId(ref: {
  type: ArtifactType;
  id: string;
  version: number;
}) {
  return `${ref.type}:${ref.id}:${ref.version}`;
}
