import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Prng } from './prng.js';
import { uuidV5 } from './uuid.js';

describe('Prng', () => {
  it('repeats the same sequence for the same seed', () => {
    const a = new Prng(123);
    const b = new Prng(123);
    const seqA = Array.from({ length: 20 }, () => a.next());
    const seqB = Array.from({ length: 20 }, () => b.next());
    assert.deepEqual(seqA, seqB);
    assert.notDeepEqual(seqA, Array.from({ length: 20 }, () => new Prng(124).next()));
  });

  it('keeps int() within inclusive bounds and hits both ends', () => {
    const rng = new Prng(1);
    const seen = new Set<number>();
    for (let i = 0; i < 2000; i++) {
      const n = rng.int(3, 6);
      assert.ok(n >= 3 && n <= 6);
      seen.add(n);
    }
    assert.deepEqual([...seen].sort(), [3, 4, 5, 6]);
  });

  it('samples distinct items', () => {
    const picked = new Prng(9).sample(['a', 'b', 'c', 'd', 'e'], 3);
    assert.equal(picked.length, 3);
    assert.equal(new Set(picked).size, 3);
  });

  it('forks into decorrelated, reproducible streams', () => {
    const root = new Prng(42);
    const firstDraws = Array.from({ length: 10 }, (_, i) => root.fork(`patient-${i}`).next());
    assert.deepEqual(firstDraws, Array.from({ length: 10 }, (_, i) => new Prng(42).fork(`patient-${i}`).next()));
    // With 10 forks, both halves of [0,1) should be represented.
    assert.ok(firstDraws.some((x) => x < 0.5) && firstDraws.some((x) => x >= 0.5));
  });
});

describe('uuidV5', () => {
  it('matches the RFC 4122 test vector', () => {
    // Python: uuid.uuid5(uuid.NAMESPACE_DNS, 'python.org')
    assert.equal(uuidV5('python.org', '6ba7b810-9dad-11d1-80b4-00c04fd430c8'), '886313e1-3b8a-5372-9b90-0c9aee199e5d');
  });

  it('is stable per name and distinct across names', () => {
    assert.equal(uuidV5('a'), uuidV5('a'));
    assert.notEqual(uuidV5('a'), uuidV5('b'));
  });
});
