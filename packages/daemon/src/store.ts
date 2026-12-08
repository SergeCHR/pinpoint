import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import * as v from 'valibot';
import { Batch, markedImagePath, type Snip } from '@pinpoint/shared';
import { decodePng, drawInk, encodePng } from './png';

const RETENTION_MS = 14 * 24 * 60 * 60 * 1000;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

export function dataDir(): string {
  if (process.env.PINPOINT_DATA) return process.env.PINPOINT_DATA;
  const base = process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share');
  return join(base, 'pinpoint');
}

function checkId(id: string): string {
  if (!ID.test(id)) throw new Error(`invalid id: ${id}`);
  return id;
}

export class Store {
  readonly root: string;
  readonly batchesDir: string;

  /** The ink last drawn into each marked PNG, so a sync that only changed a note doesn't redraw every image. */
  private drawn = new Map<string, string>();

  constructor(root = dataDir()) {
    this.root = root;
    this.batchesDir = join(root, 'batches');
  }

  async init() {
    await mkdir(this.batchesDir, { recursive: true });
  }

  batchDir(batchId: string) {
    return join(this.batchesDir, checkId(batchId));
  }

  imagePath(batchId: string, snipId: string) {
    return join(this.batchDir(batchId), `${checkId(snipId)}.png`);
  }

  async saveBatch(batch: Batch) {
    const dir = this.batchDir(batch.id);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'batch.json'), JSON.stringify(batch, null, 2));
    await writeFile(join(this.root, 'current.json'), JSON.stringify({ batchId: batch.id }));
    for (const snip of batch.snips) await this.drawMarks(batch.id, snip);
  }

  /** Keeps `<snip>.marked.png` in step with the snip's ink; the original PNG is never touched. */
  private async drawMarks(batchId: string, snip: Snip) {
    const original = this.imagePath(batchId, snip.id);
    const marked = markedImagePath(original);
    const key = JSON.stringify(snip.ink ?? []);
    if (this.drawn.get(marked) === key) return;
    if (!snip.ink?.length) {
      await rm(marked, { force: true });
      this.drawn.set(marked, key);
      return;
    }
    let file: Buffer;
    try {
      file = await readFile(original);
    } catch {
      return; // the image hasn't arrived yet; the next sync draws it
    }
    try {
      const img = decodePng(file);
      drawInk(img, snip.ink, img.width / snip.screenshot.crop.width);
      await writeFile(marked, encodePng(img));
      this.drawn.set(marked, key);
    } catch (err) {
      console.error(`pinpoint: could not draw the marks on #${snip.n}: ${(err as Error).message}`);
    }
  }

  async saveImage(batchId: string, snipId: string, pngBase64: string): Promise<string> {
    await mkdir(this.batchDir(batchId), { recursive: true });
    const path = this.imagePath(batchId, snipId);
    await writeFile(path, Buffer.from(pngBase64, 'base64'));
    return path;
  }

  async readImage(path: string): Promise<string | undefined> {
    if (!path.startsWith(this.batchesDir)) return undefined;
    try {
      return (await readFile(path)).toString('base64');
    } catch {
      return undefined;
    }
  }

  async loadBatch(batchId: string): Promise<Batch | undefined> {
    try {
      const raw = JSON.parse(await readFile(join(this.batchDir(batchId), 'batch.json'), 'utf8'));
      const parsed = v.safeParse(Batch, raw);
      return parsed.success ? parsed.output : undefined;
    } catch {
      return undefined;
    }
  }

  async markSent(batchId: string) {
    const batch = await this.loadBatch(batchId);
    if (!batch) throw new Error(`unknown batch ${batchId}`);
    batch.sentAt = new Date().toISOString();
    await this.saveBatch(batch);
    await writeFile(join(this.root, 'latest.json'), JSON.stringify({ batchId }));
  }

  private async pointer(name: 'latest' | 'current'): Promise<string | undefined> {
    try {
      return JSON.parse(await readFile(join(this.root, `${name}.json`), 'utf8')).batchId;
    } catch {
      return undefined;
    }
  }

  /**
   * The batch the user last sent; falls back to the one being edited when nothing was sent yet.
   */
  async latest(): Promise<{ batch: Batch; sent: boolean } | undefined> {
    const sentId = await this.pointer('latest');
    const sent = sentId ? await this.loadBatch(sentId) : undefined;
    if (sent) return { batch: sent, sent: true };
    const currentId = await this.pointer('current');
    const current = currentId ? await this.loadBatch(currentId) : undefined;
    return current ? { batch: current, sent: false } : undefined;
  }

  async prune(now = Date.now()) {
    let entries: string[] = [];
    try {
      entries = await readdir(this.batchesDir);
    } catch {
      return;
    }
    for (const id of entries) {
      const dir = join(this.batchesDir, id);
      try {
        const s = await stat(join(dir, 'batch.json')).catch(() => stat(dir));
        if (now - s.mtimeMs > RETENTION_MS) await rm(dir, { recursive: true, force: true });
      } catch {
        // already gone
      }
    }
  }
}
