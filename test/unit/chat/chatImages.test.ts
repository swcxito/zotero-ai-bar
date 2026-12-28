// SPDX-License-Identifier: AGPL-3.0-only
import { assert } from 'chai';
import { imageMessageParts } from '../../../src/utils/chatImages';

describe('Multimodal attachment ordering', function () {
  it('preserves plain screenshot requests', function () {
    assert.deepEqual(imageMessageParts(['one', { src: 'two' }]), [
      { type: 'image', image: 'one' },
      { type: 'image', image: 'two' },
    ]);
  });

  it('pairs each full caption with the right image after captures, even for duplicate images', function () {
    const first = 'Fig. 1. Input "A"\nsecond line';
    const second = '图 3　输出值';
    const parts = imageMessageParts(['captured-page', { src: 'same', caption: first }, { src: 'paste' }, { src: 'same', caption: second }]);
    assert.lengthOf(parts, 8);
    for (const [index, src] of ['captured-page', 'same', 'paste', 'same'].entries()) {
      const label = parts[2 * index];
      assert.equal(label.type, 'text');
      if (label.type !== 'text') throw new Error('missing label');
      assert.include(label.text, '[Image ' + (index + 1) + ']');
      const caption = [undefined, first, undefined, second][index];
      if (caption) assert.include(label.text, JSON.stringify(caption));
      else assert.notInclude(label.text, 'caption');
      assert.deepEqual(parts[2 * index + 1], { type: 'image', image: src });
    }
  });
});
