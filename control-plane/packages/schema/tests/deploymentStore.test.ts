import {
  createDeploymentStore,
  createMemoryKeyValue,
} from '../src/deploymentStore';
import {
  signedTestDeployment,
  testBundle,
} from '../../../../tests/helpers/signing';

describe('deployment store', () => {
  it('stores signed deployments and active version pointer', async () => {
    const store = createDeploymentStore(createMemoryKeyValue());
    const bundle = testBundle({ workspaceId: 'ws1' });
    const deployment = signedTestDeployment('ws1', 3, bundle);
    await store.putDeployment('ws1', 3, deployment);
    expect(await store.getDeployment('ws1', 3)).toEqual(deployment);
    await store.setDeploymentVersion('ws1', 3);
    expect(await store.getDeploymentVersion('ws1')).toBe(3);
    await store.delete('deployment:ws1:3');
    expect(await store.getDeployment('ws1', 3)).toBeNull();
  });
});
