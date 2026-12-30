import sharp from 'sharp';

const SEE_THROUGH = 128; // alpha below this counts as empty (soft shadows over the space still do)

/**
 * Finds the empty (see-through) space of a template: the box around its largest see-through part.
 * Returns { x, y, w, h } as fractions (0 to 1) of the template, or null if there is none.
 */
export async function findSpace(template) {
  const { data, info: { width: W, height: H } } = await sharp(template).rotate().ensureAlpha()
    .extractChannel(3).raw().toBuffer({ resolveWithObject: true });
  const seen = new Uint8Array(W * H);
  const stack = new Int32Array(W * H);
  let best = null;
  for (let start = 0; start < data.length; start++) {
    if (seen[start] || data[start] >= SEE_THROUGH) continue;
    let top = 0, size = 0, x0 = W, x1 = 0, y0 = H, y1 = 0;
    const visit = (i) => {
      if (!seen[i] && data[i] < SEE_THROUGH) {
        seen[i] = 1;
        stack[top++] = i;
      }
    };
    visit(start);
    while (top) {
      const i = stack[--top], x = i % W, y = (i - x) / W;
      size++;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (x > 0) visit(i - 1);
      if (x < W - 1) visit(i + 1);
      if (y > 0) visit(i - W);
      if (y < H - 1) visit(i + W);
    }
    if (!best || size > best.size) best = { size, x: x0 / W, y: y0 / H, w: (x1 - x0 + 1) / W, h: (y1 - y0 + 1) / H };
  }
  if (!best) return null;
  const { size, ...space } = best;
  return space;
}

// No template: the photo itself, as a JPEG that Telegram accepts.
export const plainPhoto = (photo) => sharp(photo).rotate().flatten({ background: '#ffffff' })
  .resize(2560, 2560, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 90 }).toBuffer();

/**
 * Puts a photo in the empty space of a template, BEHIND the template, so its decorations
 * and shadows lie over the photo. Returns a JPEG. space = { x, y, w, h } from findSpace().
 *
 * The photo is never squeezed: the template is stretched instead, until its space has
 * the same shape as the photo.
 */
export async function placeInTemplate({ photo, template, space }) {
  const { data, info } = await sharp(photo).rotate() // rotate() = follow the phone's orientation flag
    .flatten({ background: '#ffffff' }).png().toBuffer({ resolveWithObject: true });
  const fullW = info.width / space.w, fullH = info.height / space.h;
  if (Math.max(fullW, fullH) / Math.min(fullW, fullH) > 19) { // Telegram refuses more than 20
    throw new Error('This photo and template together are too long and thin. Choose another template.');
  }
  // Long side between 1280 and 2560 px.
  const long = Math.max(fullW, fullH);
  const k = Math.min(2560, Math.max(1280, long)) / long;
  const W = Math.round(fullW * k), H = Math.round(fullH * k);
  // 1 px bigger on each side, so no white line shows along the edge of the space.
  const left = Math.max(0, Math.round(space.x * W) - 1), top = Math.max(0, Math.round(space.y * H) - 1);
  const w = Math.min(W - left, Math.round(space.w * W) + 2), h = Math.min(H - top, Math.round(space.h * H) + 2);

  const under = { input: await sharp(data).resize(w, h, { fit: 'fill' }).png().toBuffer(), left, top };
  const cover = await sharp(template).rotate().resize(W, H, { fit: 'fill' }).ensureAlpha().png().toBuffer();
  // Templates saved before this version may have no see-through space: then the photo goes on top.
  const alpha = await sharp(cover).extractChannel(3).extract({ left, top, width: w, height: h }).stats();
  const over = { input: cover, left: 0, top: 0 };
  return sharp({ create: { width: W, height: H, channels: 3, background: '#ffffff' } })
    .composite(alpha.channels[0].min < SEE_THROUGH ? [under, over] : [over, under])
    .jpeg({ quality: 90 }).toBuffer();
}
