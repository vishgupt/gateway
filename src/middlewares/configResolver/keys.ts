export type ArtifactType = 'rcfg' | 'key' | 'enf' | 'price';

export function artifactKey(type: ArtifactType, id: string, version: number) {
  return `artifact:${type}:${id}@${version}`;
}

export function manifestKey(workspaceId: string, release: number) {
  return `manifest:${workspaceId}:${release}`;
}

export function artifactRefId(ref: {
  type: ArtifactType;
  id: string;
  version: number;
}) {
  return `${ref.type}:${ref.id}:${ref.version}`;
}
