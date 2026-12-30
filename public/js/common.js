export const $ = (id) => document.getElementById(id);

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export async function api(path, { method = 'GET', body, form, blob } = {}) {
  const opts = { method, credentials: 'same-origin', headers: { 'X-Requested-With': 'fetch' } };
  if (blob) {
    opts.headers['Content-Type'] = blob.type;
    opts.body = blob;
  } else if (form) opts.body = form;
  else if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(path, opts);
  } catch {
    throw new Error('Cannot reach the server. Check your connection.');
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path.startsWith('/api/')) {
    location.href = '/';
    throw new Error('Please sign in again.');
  }
  if (!res.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}

export function toast(title, msg = '', kind = 'ok') {
  let box = $('toasts');
  if (!box) {
    box = document.createElement('div');
    box.id = 'toasts';
    box.setAttribute('aria-live', 'polite');
    box.className = 'pointer-events-none fixed right-4 bottom-4 z-50 flex max-w-[min(380px,calc(100vw-32px))] flex-col gap-2 max-md:bottom-24';
    document.body.append(box);
  }
  const el = document.createElement('div');
  el.className = `rounded-xl px-4 py-3 text-sm text-white shadow-lg ${kind === 'bad' ? 'bg-bad' : 'bg-ink'}`;
  el.innerHTML = `<b class="block">${esc(title)}</b>${esc(msg)}`;
  box.append(el);
  while (box.children.length > 2) box.firstChild.remove(); // don't pile up over the page
  setTimeout(() => el.remove(), 4500);
}

export const fmt = (t) =>
  new Date(t).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function dur(ms) {
  ms = Math.max(0, ms);
  const d = Math.floor(ms / 864e5), h = Math.floor((ms % 864e5) / 36e5), m = Math.floor((ms % 36e5) / 6e4);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

// Disable a button while an async action runs.
export async function busy(btn, label, fn) {
  const old = btn.innerHTML;
  btn.disabled = true;
  btn.textContent = label;
  try {
    return await fn();
  } finally {
    btn.disabled = false;
    btn.innerHTML = old;
  }
}

// Make any image fit Telegram + Vercel: long side <= 2560 px (the most Telegram shows),
// file <= 3.5 MB. Images that already fit are sent untouched.
const MAX_SIDE = 2560;
const MAX_BYTES = 3.5 * 1024 * 1024;
// crop = the part to use, as fractions. keepAlpha = stay PNG, so see-through parts stay see-through.
export async function prepareImage(file, { crop = null, keepAlpha = false } = {}) {
  let bmp;
  try {
    bmp = await createImageBitmap(file);
  } catch {
    throw new Error('This browser cannot read that image (e.g. iPhone HEIC). Save or share it as JPG/PNG and try again.');
  }
  try {
    const c = crop || { x: 0, y: 0, w: 1, h: 1 };
    const w0 = Math.max(1, Math.round(bmp.width * c.w)), h0 = Math.max(1, Math.round(bmp.height * c.h));
    if (Math.max(w0, h0) / Math.min(w0, h0) > 5) throw new Error('This image is too long and thin. Choose a wider part or another image.');
    if (!crop && /^image\/(jpeg|png)$/.test(file.type) && file.size <= MAX_BYTES && Math.max(w0, h0) <= MAX_SIDE) {
      return file; // already fits: upload the original
    }
    const canvas = document.createElement('canvas');
    const draw = (scale) => {
      canvas.width = Math.max(1, Math.round(w0 * scale));
      canvas.height = Math.max(1, Math.round(h0 * scale));
      const ctx = canvas.getContext('2d');
      if (!keepAlpha) {
        ctx.fillStyle = '#fff'; // transparent areas become white, like Telegram shows them
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      ctx.drawImage(bmp, bmp.width * c.x, bmp.height * c.y, w0, h0, 0, 0, canvas.width, canvas.height);
    };
    const save = (type, q) => new Promise((r) => canvas.toBlob(r, type, q));
    let scale = Math.min(1, MAX_SIDE / Math.max(w0, h0)), out = null;
    draw(scale);
    if (keepAlpha) { // PNG has no quality setting: make it smaller until it fits
      while ((out = await save('image/png')) && out.size > MAX_BYTES) draw((scale *= 0.8));
    } else {
      for (const q of [0.92, 0.85, 0.75, 0.65, 0.5]) {
        out = await save('image/jpeg', q);
        if (out && out.size <= MAX_BYTES) break;
      }
    }
    if (!out) throw new Error('Could not prepare the image. Try another image.');
    return out;
  } finally {
    bmp.close?.();
  }
}
