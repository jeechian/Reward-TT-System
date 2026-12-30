import sharp from 'sharp';

/**
 * Puts a photo into the marked area of a template image. Returns a JPEG.
 * area = { x, y, w, h } as fractions (0 to 1) of the template.
 *
 * The photo is never cropped or squeezed. The template is stretched instead, until
 * its area has the same shape as the photo.
 */
export async function placeInTemplate({ photo, template, area }) {
  const { data, info } = await sharp(photo).rotate() // rotate() = follow the phone's orientation flag
    .flatten({ background: '#ffffff' }).png().toBuffer({ resolveWithObject: true });
  const fullW = info.width / area.w, fullH = info.height / area.h;
  if (Math.max(fullW, fullH) / Math.min(fullW, fullH) > 19) { // Telegram refuses more than 20
    throw new Error('This photo and template together are too long and thin. Choose another template.');
  }
  // Long side between 1280 and 2560 px.
  const long = Math.max(fullW, fullH);
  const k = Math.min(2560, Math.max(1280, long)) / long;
  const W = Math.round(fullW * k), H = Math.round(fullH * k);
  const left = Math.round(area.x * W), top = Math.round(area.y * H);
  const w = Math.min(W - left, Math.round(info.width * k)), h = Math.min(H - top, Math.round(info.height * k));

  const inside = await sharp(data).resize(w, h, { fit: 'fill' }).png().toBuffer();
  return sharp(template).rotate().resize(W, H, { fit: 'fill' })
    .flatten({ background: '#ffffff' })
    .composite([{ input: inside, left, top }])
    .jpeg({ quality: 90 }).toBuffer();
}

export const isReadableImage = (buffer) => sharp(buffer).stats().then(() => true, () => false);
