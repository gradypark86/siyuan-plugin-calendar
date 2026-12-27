import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setupKernel } from './kernel.mjs';
import { createOrFindDoc, findDocByPath } from '@/api/api';

test('old kernels resolve existing paths, create once and reject ambiguous matches', async t => {
  const kernel = setupKernel(t);
  kernel.endpoints.version = () => '3.8.9-alpha.6';
  kernel.endpoints.createDocWithMd = ({ path, notebook }) => {
    kernel.doc('created', path, {}, notebook);
    return 'created';
  };
  const path = "/Notes/What's new";
  const first = await createOrFindDoc('box', path, '');
  const second = await createOrFindDoc('box', path, '');
  assert.deepEqual(first, { id: 'created', created: true });
  assert.deepEqual(second, { id: 'created', created: false });
  kernel.doc('duplicate', path);
  await assert.rejects(findDocByPath('box', path), /ambiguous/);
  assert.equal(kernel.count('createDocWithMd'), 1);
  assert.equal(kernel.count('resolveDocPath'), 0);
});
