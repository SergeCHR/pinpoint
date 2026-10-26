import type { CaptureRequest, CaptureResult } from './messages';

const THUMB_WIDTH = 240;

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Crop a captureVisibleTab data URL to a viewport rect. Runs in the service worker. */
export async function crop(dataUrl: string, req: CaptureRequest): Promise<CaptureResult> {
  const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
  // Derive the scale from the capture itself: it folds in DPR and page zoom.
  const scale = bitmap.width / req.viewport.width;
  const sx = Math.max(0, Math.round(req.crop.x * scale));
  const sy = Math.max(0, Math.round(req.crop.y * scale));
  const sw = Math.max(1, Math.min(bitmap.width - sx, Math.round(req.crop.width * scale)));
  const sh = Math.max(1, Math.min(bitmap.height - sy, Math.round(req.crop.height * scale)));

  const full = new OffscreenCanvas(sw, sh);
  full.getContext('2d')!.drawImage(bitmap, sx, sy, sw, sh, 0, 0, sw, sh);
  const png = toBase64(await (await full.convertToBlob({ type: 'image/png' })).arrayBuffer());

  const tw = Math.min(THUMB_WIDTH, sw);
  const th = Math.max(1, Math.round((sh * tw) / sw));
  const small = new OffscreenCanvas(tw, th);
  small.getContext('2d')!.drawImage(full, 0, 0, tw, th);
  const thumb = 'data:image/jpeg;base64,' + toBase64(await (await small.convertToBlob({ type: 'image/jpeg', quality: 0.75 })).arrayBuffer());

  bitmap.close();
  return { png, thumb };
}
