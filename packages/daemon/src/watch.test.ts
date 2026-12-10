import { describe, expect, test } from 'bun:test';
import { ACTIVE_MS, Watch } from './watch';

function clock() {
  let t = 1_000_000;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

describe('Watch', () => {
  test('a send with nobody watching goes nowhere', async () => {
    const w = new Watch();
    expect(w.watching).toBe(false);
    expect(w.sent('b1')).toBe(false);
    expect(await w.wait(20)).toBeUndefined();
  });

  test('a waiting agent gets the send; a timed-out one keeps watching for a while', async () => {
    const c = clock();
    const changes: boolean[] = [];
    const w = new Watch((x) => changes.push(x), c.now);
    const p = w.wait(1000);
    expect(changes).toEqual([true]);
    expect(w.sent('b1')).toBe(true);
    expect(await p).toBe('b1');

    expect(await w.wait(10)).toBeUndefined();
    expect(w.watching).toBe(true);
    c.advance(ACTIVE_MS);
    expect(w.watching).toBe(false);
    w.stop();
  });

  test('a send between calls is held for the next one, once', async () => {
    const w = new Watch();
    expect(await w.wait(10)).toBeUndefined();
    expect(w.sent('b1')).toBe(true);
    expect(await w.wait(1000)).toBe('b1');
    expect(await w.wait(10)).toBeUndefined();
    w.stop();
  });

  test('every agent waiting at the moment of the send gets it', async () => {
    const w = new Watch();
    const a = w.wait(1000);
    const b = w.wait(1000);
    w.sent('b1');
    expect(await Promise.all([a, b])).toEqual(['b1', 'b1']);
    w.stop();
  });

  test('an aborted wait stops the watch and drops nothing into a dead queue', async () => {
    const changes: boolean[] = [];
    const w = new Watch((x) => changes.push(x));
    const abort = new AbortController();
    const p = w.wait(1000, abort.signal);
    abort.abort();
    expect(await p).toBeUndefined();
    expect(changes).toEqual([true, false]);
    expect(w.sent('b1')).toBe(false);
  });

  test('deliver reports the snips an agent already received unchanged', () => {
    const w = new Watch();
    const s = (n: number, note: string) => ({ id: `s${n}`, n, note }) as never;
    expect(w.deliver('b1', [s(1, 'a')])).toEqual([]);
    const old = w.deliver('b1', [s(1, 'a'), s(2, 'b')]);
    expect(old.map((x: { n: number }) => x.n)).toEqual([1]);
    expect(w.deliver('b1', [s(1, 'changed'), s(2, 'b')]).map((x: { n: number }) => x.n)).toEqual([2]);
  });
});
