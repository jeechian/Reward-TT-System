import { $, esc, api, toast, fmt, dur, busy, prepareImage } from './common.js';
import { areaPicker, FULL, isFull } from './area.js';
import { initTemplates, LANGS, LANG_NAMES, BOX, boxedText } from './templates.js';

const PAGES = ['schedule', 'templates', 'bots', 'history', 'account', 'users'];
const MAX_TEXT = 1024; // Telegram's limit for text under a photo
const S = { page: 'schedule', bots: [], pending: [], history: [], keepMs: 3 * 864e5, editBot: null, me: null,
  imgTpls: [], crTpls: [], template: null, cr: null, upload: null, ready: false, job: 0 };
const can = (perm) => Boolean(S.me?.can?.[perm]);
const canChannels = () => can('can_add_channels') || can('can_manage_bots');
const pad = (n) => String(n).padStart(2, '0');
const toLocalInput = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const tomorrow8 = () => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 8, 0); };

// ---------- navigation ----------
function show(page) {
  if (!PAGES.includes(page) || (S.me && ((page === 'users' && !S.me.is_admin) || (page === 'templates' && !can('can_manage_templates'))))) page = 'schedule';
  S.page = page;
  for (const p of PAGES) $(`page-${p}`).hidden = p !== page;
  document.querySelectorAll('[data-nav]').forEach((b) =>
    b.dataset.nav === page ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  if (location.hash.slice(1) !== page) history.replaceState(null, '', `#${page}`);
  if (page === 'history') safe(loadHistory);
  if (S.me && ['schedule', 'templates'].includes(page)) safe(loadTemplates);
  if (page === 'users' && S.me?.is_admin) safe(loadUsers);
}
document.querySelectorAll('[data-nav]').forEach((b) => (b.onclick = () => show(b.dataset.nav)));
addEventListener('hashchange', () => show(location.hash.slice(1)));

// ---------- dialog ----------
const dlg = $('dlg');
// big = 90% of the screen
function openDialog(html, big = false) {
  dlg.className = big ? 'dlg-big' : 'dlg';
  dlg.innerHTML = html;
  dlg.showModal();
}
// Close on a click outside, but not when a drag or text selection only ends outside.
let pressed = null;
dlg.addEventListener('pointerdown', (e) => { pressed = e.target; });
dlg.addEventListener('click', (e) => {
  if ((e.target === dlg && pressed === dlg) || e.target.closest('[data-close]')) dlg.close();
});
function confirmDialog(title, text, okLabel) {
  return new Promise((resolve) => {
    openDialog(`<h3 class="mb-2 text-xl">${esc(title)}</h3><p>${esc(text)}</p>
      <div class="mt-5 flex justify-end gap-2.5 max-sm:[&>*]:flex-1"><button class="btn" data-close>Cancel</button><button class="btn btn-pri" id="dlgOk">${esc(okLabel)}</button></div>`);
    $('dlgOk').onclick = () => { dlg.close(); resolve(true); };
    dlg.addEventListener('close', () => resolve(false), { once: true });
  });
}

// ---------- rendering ----------
const card = (p, right, extra) => `
  <div class="grid items-center gap-4 rounded-[14px] border border-line p-3.5 sm:grid-cols-[minmax(0,1fr)_auto]">
    <div class="min-w-0">
      <div class="truncate font-semibold">${esc(p.copyright) || '<span class="text-mut">No text</span>'}</div>
      <div class="mt-0.5 flex flex-wrap gap-x-3.5 gap-y-1 text-sm text-mut"><span>${extra.when}</span><span>${esc(p.bot?.name || 'Removed bot')} → ${extra.where}</span><span class="break-all">by ${esc(p.created_by)}</span></div>
      ${extra.below}
    </div>
    <div class="flex gap-1.5 max-sm:[&>*]:flex-1">${right}</div>
  </div>`;

function whereText(bot) {
  if (!bot) return '';
  if (!bot.telegram) return 'all its channels';
  const n = bot.communities.length;
  return n ? `${n} channel${n === 1 ? '' : 's'}` : 'no channels yet';
}

function renderPending() {
  $('cPend').textContent = S.pending.length || '';
  $('pendList').innerHTML = S.pending.length
    ? S.pending.map((p) => card(p,
        `<button class="btn btn-sm" data-view="${p.id}">View</button>` +
        (p.status === 'pending' && can('can_delete_posts') ? `<button class="btn btn-sm btn-bad" data-del="${p.id}">Delete</button>` : ''),
        {
          when: esc(fmt(p.scheduled_at)),
          where: esc(whereText(p.bot)),
          below: `<div class="mt-1.5 flex flex-wrap gap-2">${p.status === 'sending'
            ? '<span class="pill bg-acc-soft text-acc">Sending now…</span>'
            : `<span class="pill bg-acc-soft text-acc">${new Date(p.scheduled_at) > Date.now() ? `Sends in ${dur(new Date(p.scheduled_at) - Date.now())}` : 'Time reached · press Refresh'}</span>`}
            ${p.attempts && p.error ? `<span class="pill bg-warn/15 text-warn" title="${esc(p.error)}">Retrying (${p.attempts}/3)</span>` : ''}</div>`,
        })).join('')
    : '<div class="rounded-[14px] border border-dashed border-line p-7 text-center text-mut">No scheduled posts.</div>';
}

function renderHistory() {
  $('cHist').textContent = S.history.length || '';
  $('histList').innerHTML = S.history.length
    ? S.history.map((p) => {
        const sentAt = p.sent_at || p.scheduled_at;
        const age = Date.now() - new Date(sentAt);
        const left = S.keepMs - age;
        const failed = p.status === 'failed';
        return card(p, `<button class="btn btn-sm" data-view="${p.id}">View</button>`, {
          when: `${failed ? 'Failed' : 'Sent'} ${esc(fmt(sentAt))}`,
          where: failed ? 'not delivered' : esc(p.bot?.telegram ? `${p.delivered_to} channel${p.delivered_to === 1 ? '' : 's'}` : 'its channels'),
          below: `<div class="mt-1.5">${failed
              ? `<span class="pill bg-bad/10 text-bad" title="${esc(p.error || '')}">Not delivered · deletes in ${dur(left)}</span>`
              : `<span class="pill ${left < 864e5 ? 'bg-warn/15 text-warn' : 'bg-ok/10 text-ok'}">Delivered · deletes in ${dur(left)}</span>`}</div>
            <div class="mt-2 h-1.5 max-w-80 overflow-hidden rounded-full bg-pan"><i class="block h-full bg-warn" style="width:${Math.min(100, (age / S.keepMs) * 100)}%"></i></div>`,
        });
      }).join('')
    : '<div class="rounded-[14px] border border-dashed border-line p-7 text-center text-mut">Nothing sent in the last 3 days.</div>';
}

function ago(t) {
  if (!t) return 'not checked yet';
  const ms = Date.now() - new Date(t);
  return ms < 60_000 ? 'checked just now' : `checked ${dur(ms)} ago`;
}
const dateOnly = (t) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

function channelList(b) {
  if (!b.telegram) {
    return `<p class="text-sm text-mut">This is your own webhook: it shares each post to its channels itself.</p>`;
  }
  const n = b.communities.length;
  const head = `<div class="mb-2 flex flex-wrap items-center justify-between gap-2">
      <b class="text-sm">Channels (${n})</b>
      <span class="text-xs text-mut">${esc(ago(b.communities_synced_at))}</span>
    </div>`;
  const addForm = !canChannels() ? '' : `<form class="mt-2.5 flex gap-2" data-addch="${esc(b.id)}">
      <input class="field min-h-10 flex-1 py-2 text-sm" name="channel" placeholder="Add channel: @username, t.me link or ID" autocomplete="off" aria-label="Add channel">
      <button class="btn btn-sm min-h-10">Add</button>
    </form>`;
  if (!n) {
    return `${head}<p class="rounded-[10px] bg-warn/10 px-3 py-2.5 text-sm text-warn">Not in any channel yet. Make the bot an admin of your channel${canChannels() ? ', then press Refresh, or type the channel below' : ' and it will show up here'}.</p>${addForm}`;
  }
  return `${head}<ul class="divide-y divide-line rounded-[10px] border border-line">${b.communities.map((c) => `
      <li class="flex items-center gap-3 px-3 py-2.5">
        <svg class="size-5 shrink-0 text-acc" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 11v2a1 1 0 0 0 1 1h2l5 4V6L7 10H5a1 1 0 0 0-1 1zM16 9a4 4 0 0 1 0 6M19 6a8 8 0 0 1 0 12"/></svg>
        <div class="min-w-0 flex-1">
          <div class="truncate font-medium">${esc(c.title || 'Untitled channel')}</div>
          <div class="truncate text-xs text-mut">${esc(c.chat_id)}${c.type && c.type !== 'channel' ? ' · group' : ''}</div>
        </div>
        <span class="shrink-0 text-xs text-mut max-sm:hidden">added ${esc(dateOnly(c.joined_at))}</span>
        ${can('can_manage_bots') ? `<button class="btn btn-sm btn-bad min-h-8 px-2" data-rmch="${esc(b.id)}|${esc(c.chat_id)}" aria-label="Stop posting to ${esc(c.title || c.chat_id)}" title="Stop posting here">✕</button>` : ''}
      </li>`).join('')}</ul>${addForm}`;
}

function renderBots() {
  $('cBots').textContent = S.bots.length || '';
  $('refreshAll').hidden = !canChannels() || !S.bots.some((b) => b.telegram);
  $('botList').innerHTML = S.bots.length
    ? S.bots.map((b) => `
      <div class="rounded-[14px] border border-line p-3.5">
        <div class="grid grid-cols-[44px_minmax(0,1fr)] items-center gap-3.5 sm:grid-cols-[44px_minmax(0,1fr)_auto]">
          <div class="grid size-11 place-items-center rounded-xl bg-acc font-bold text-white">${esc(b.name[0]?.toUpperCase() || 'B')}</div>
          <div>
            <b>${esc(b.name)}</b> <span class="pill bg-ok/10 text-ok">Schedule bot · active</span>
            ${b.api_url ? `<div class="text-[13px] break-all text-mut">${esc(b.api_url.replace(/(\/bot\d+:)[^/]+/, '$1••••••'))}</div>` : ''}
            <div class="text-sm text-mut">${b.queued} post${b.queued === 1 ? '' : 's'} queued</div>
          </div>
          <div class="col-span-full flex gap-1.5 sm:col-span-1 max-sm:[&>*]:flex-1">
            ${b.telegram && canChannels() ? `<button class="btn btn-sm" data-refresh="${b.id}">Refresh</button>` : ''}
            ${can('can_manage_bots') ? `<button class="btn btn-sm" data-editbot="${b.id}">Edit</button>
            <button class="btn btn-sm btn-bad" data-rmbot="${b.id}">Remove</button>` : ''}
          </div>
        </div>
        <div class="mt-3.5 border-t border-line pt-3.5">${channelList(b)}</div>
      </div>`).join('')
    : '<div class="rounded-[14px] border border-dashed border-line p-7 text-center text-mut">No bots yet. An admin needs to add one before anyone can schedule.</div>';

  const sel = $('pBot');
  const keep = sel.value;
  sel.innerHTML = S.bots.length
    ? S.bots.map((b) => `<option value="${esc(b.id)}">${esc(b.name)} — ${esc(whereText(b))}</option>`).join('')
    : '<option value="">No bot yet</option>';
  if (S.bots.some((b) => b.id === keep)) sel.value = keep;
  renderPostChannels();
}

// The chosen bot's channels, inside the New post form.
function renderPostChannels() {
  const b = S.bots.find((x) => x.id === $('pBot').value);
  $('pChannels').innerHTML = b
    ? channelList(b) + (b.telegram && canChannels() ? `<button type="button" class="btn btn-sm mt-2.5" data-refresh="${esc(b.id)}">Refresh channels</button>` : '')
    : `<p class="text-sm text-mut">There is no bot yet. ${can('can_manage_bots') ? '<a class="link" href="#bots">Add a bot</a>' : 'Ask your admin to add one.'}</p>`;
}
$('pBot').onchange = renderPostChannels;

// ---------- loading ----------
async function loadBots() {
  S.bots = (await api('/api/bots')).bots;
  renderBots();
}
async function loadPending() {
  const r = await api('/api/posts?status=pending');
  S.pending = r.posts;
  S.keepMs = r.keep_ms;
  renderPending();
}
async function loadHistory() {
  const r = await api('/api/posts?status=history');
  S.history = r.posts;
  renderHistory();
}
const safe = (fn) => fn().catch((e) => toast('Could not load', e.message, 'bad'));

// ---------- refresh (only when asked: nothing is downloaded while a page is just open) ----------
document.querySelectorAll('[data-reload]').forEach((b) => (b.onclick = async () => {
  try {
    await busy(b, 'Refreshing…', () => Promise.all([loadMe(), loadPending(), loadHistory(), loadBots()]));
  } catch (e) {
    toast('Could not refresh', e.message, 'bad');
  }
}));

// The image is downloaded only when View is pressed. The link is kept, so pressing View
// again shows the browser's own copy. (Links work for an hour.)
const imageLinks = new Map();
async function showPostImage(id, box) {
  try {
    let link = imageLinks.get(id);
    if (!link || Date.now() - link.at > 50 * 60_000) {
      link = { url: (await api(`/api/posts/${encodeURIComponent(id)}/image`)).image_url, at: Date.now() };
      imageLinks.set(id, link);
    }
    const img = new Image();
    img.alt = 'Image of this post';
    img.className = 'w-full';
    img.onload = () => box.replaceChildren(img);
    img.onerror = () => { imageLinks.delete(id); box.textContent = 'The image could not be loaded.'; };
    img.src = link.url;
  } catch (e) {
    box.textContent = e.message;
  }
}

// ---------- view / delete posts ----------
document.addEventListener('click', async (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  const { view, del, editbot, rmbot, refresh, rmch } = t.dataset;

  if (rmch) {
    const [botId, chatId] = rmch.split('|');
    const ch = S.bots.find((b) => b.id === botId)?.communities.find((c) => c.chat_id === chatId);
    if (!(await confirmDialog(`Stop posting to ${ch?.title || 'this channel'}?`, 'Scheduled posts from this bot will no longer go there. The bot stays in the channel on Telegram; add it back here any time.', 'Stop posting'))) return;
    try {
      await api(`/api/bots/${encodeURIComponent(botId)}/channels/${encodeURIComponent(chatId)}`, { method: 'DELETE' });
      safe(loadBots);
    } catch (e2) {
      toast('Could not remove', e2.message, 'bad');
    }
  }

  if (t.id === 'refreshAll') {
    const tg = S.bots.filter((b) => b.telegram);
    let total = 0;
    const errors = [];
    await busy(t, 'Checking…', async () => {
      for (const b of tg) {
        try {
          total += (await api(`/api/bots/${encodeURIComponent(b.id)}/refresh`, { method: 'POST' })).count;
        } catch (e2) {
          errors.push(`${b.name}: ${e2.message}`);
        }
      }
    });
    if (errors.length) toast('Some bots could not refresh', errors.join(' · '), 'bad');
    else toast('Channels updated', `${tg.length} bot${tg.length === 1 ? '' : 's'}, ${total} channel${total === 1 ? '' : 's'} in total.`);
    safe(loadBots);
  }

  if (refresh) {
    try {
      const r = await busy(t, 'Checking…', () => api(`/api/bots/${encodeURIComponent(refresh)}/refresh`, { method: 'POST' }));
      toast('Channels updated', `This bot is in ${r.count} channel${r.count === 1 ? '' : 's'}.`);
      safe(loadBots);
    } catch (e2) {
      toast('Could not refresh', e2.message, 'bad');
    }
  }

  if (view) {
    const p = [...S.pending, ...S.history].find((x) => x.id === view);
    if (!p) return;
    const sent = p.status === 'sent' || p.status === 'failed';
    openDialog(`${sent ? '' : '<div id="viewImg" class="mb-3.5 grid min-h-40 place-items-center overflow-hidden rounded-xl bg-pan text-sm text-mut">Loading image…</div>'}
      <h3 class="mb-2 text-xl">${sent ? (p.status === 'failed' ? 'Not delivered' : 'Sent post') : 'Scheduled post'}</h3>
      <p class="whitespace-pre-wrap">${esc(p.copyright) || '<span class="text-mut">No text</span>'}</p>
      <p class="hint">${sent ? 'Sent' : 'Sends'} ${esc(fmt(p.sent_at || p.scheduled_at))} via ${esc(p.bot?.name || '—')} to ${esc(sent && p.bot?.telegram ? `${p.delivered_to} channel${p.delivered_to === 1 ? '' : 's'}` : whereText(p.bot))} · by ${esc(p.created_by)}</p>
      ${!sent && p.bot?.communities?.length ? `<p class="hint">${p.bot.communities.map(esc).join(' · ')}</p>` : ''}
      ${p.error ? `<p class="mt-2 text-sm text-bad">${esc(p.error)}</p>` : ''}
      <div class="mt-5 flex justify-end gap-2.5 max-sm:[&>*]:flex-1"><button class="btn" data-close>Close</button>
      ${p.status === 'pending' && can('can_delete_posts') ? `<button class="btn btn-bad" data-del="${esc(p.id)}">Delete</button>` : ''}</div>`);
  }

  if (view && $('viewImg')) showPostImage(view, $('viewImg'));

  if (del) {
    if (dlg.open) dlg.close();
    if (!(await confirmDialog('Delete this scheduled post?', 'The image and copyright will be removed and the bot will not send it.', 'Delete post'))) return;
    try {
      await api(`/api/posts/${encodeURIComponent(del)}`, { method: 'DELETE' });
      toast('Deleted', 'The scheduled post and its image were removed.');
    } catch (e2) {
      toast('Could not delete', e2.message, 'bad');
    }
    safe(loadPending);
    safe(loadBots);
  }

  if (editbot) {
    const b = S.bots.find((x) => x.id === editbot);
    if (!b) return;
    S.editBot = b.id;
    $('bName').value = b.name;
    $('bApi').value = b.api_url;
    botMode();
    $('bName').focus();
    $('fBot').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  if (rmbot) {
    const b = S.bots.find((x) => x.id === rmbot);
    if (!(await confirmDialog(`Remove ${b?.name || 'this bot'}?`, 'Posts already sent keep their history. You cannot remove a bot that still has scheduled posts.', 'Remove bot'))) return;
    try {
      await api(`/api/bots/${encodeURIComponent(rmbot)}`, { method: 'DELETE' });
      if (S.editBot === rmbot) resetBot();
      toast('Bot removed');
      safe(loadBots);
    } catch (e2) {
      toast('Could not remove', e2.message, 'bad');
    }
  }
});

// ---------- add channel by name ----------
document.addEventListener('submit', async (e) => {
  const f = e.target.closest('[data-addch]');
  if (!f) return;
  e.preventDefault();
  const channel = f.channel.value.trim();
  if (!channel) return f.channel.focus();
  try {
    const r = await busy(f.querySelector('button'), 'Adding…', () =>
      api(`/api/bots/${encodeURIComponent(f.dataset.addch)}/channels`, { method: 'POST', body: { channel } }));
    toast('Channel added', `Posts will also go to ${r.channel.title}.`);
    safe(loadBots);
  } catch (e2) {
    toast('Could not add channel', e2.message, 'bad');
  }
});

// ---------- new post ----------
const drop = $('drop');
function pickFile(f) {
  if (!f) return;
  $('pFile').value = '';
  if (!f.type.startsWith('image/') && !/\.(heic|heif)$/i.test(f.name)) return toast('Not an image', 'Choose a photo or image file.', 'bad');
  cropDialog(f, FULL);
}
// True when every pixel is see-through (e.g. an empty PNG export).
function isEmpty(img) {
  const size = 200;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, size, size);
  const { data } = ctx.getImageData(0, 0, size, size);
  for (let i = 3; i < data.length; i += 4) if (data[i]) return false;
  return true;
}
// Choose the part of the photo to use. Nothing changes until "Use this part" is pressed.
function cropDialog(file, start) {
  const url = URL.createObjectURL(file);
  openDialog(`<h3 class="text-xl">Choose the part to use</h3>
    <p class="mt-1 mb-3 text-sm text-mut">Drag on the photo to mark a part. Drag the box to move it, or its corners to resize it.</p>
    <div class="grid place-items-center rounded-lg bg-pan p-3"><div id="cropStage" class="checker relative cursor-crosshair touch-none select-none"><img id="cropImg" alt="Your photo" draggable="false" class="pointer-events-none block max-h-[55vh] max-w-full"></div></div>
    <div class="mt-3 flex flex-wrap gap-2"><button type="button" class="btn btn-sm" id="cropAll">Whole photo</button><button type="button" class="btn btn-sm" id="cropFit" hidden>Match template shape</button></div>
    <div class="mt-5 flex justify-end gap-2.5 max-sm:[&>*]:flex-1"><button type="button" class="btn" data-close>Cancel</button><button type="button" class="btn btn-pri" id="cropOk" disabled>Use this part</button></div>`);
  dlg.addEventListener('close', () => URL.revokeObjectURL(url), { once: true });
  const img = $('cropImg');
  img.onerror = () => {
    dlg.close();
    toast('Cannot read this image', 'For example iPhone HEIC. Save or share it as JPG/PNG and try again.', 'bad');
  };
  img.onload = () => {
    if (isEmpty(img)) {
      dlg.close();
      return toast('This picture is empty', 'It is fully see-through, so there is nothing to show. Choose another file.', 'bad');
    }
    const picker = areaPicker($('cropStage'), start);
    $('cropOk').disabled = false;
    $('cropAll').onclick = () => picker.set(FULL);
    // The biggest box with the shape of the template's space: then the template is not stretched.
    const t = S.imgTpls.find((x) => x.id === S.template);
    const card = t && document.querySelector(`#tplList [data-tpl="${CSS.escape(t.id)}"] img`);
    if (card?.naturalWidth) {
      const want = ((t.w * card.naturalWidth) / (t.h * card.naturalHeight)) / (img.naturalWidth / img.naturalHeight);
      const w = Math.min(1, want), h = Math.min(1, 1 / want);
      $('cropFit').hidden = false;
      $('cropFit').onclick = () => picker.set({ x: (1 - w) / 2, y: (1 - h) / 2, w, h });
    }
    $('cropOk').onclick = () => {
      const area = picker.get();
      dlg.close();
      usePhoto(file, area);
    };
  };
  img.src = url;
}
function usePhoto(file, area) {
  clearImage();
  S.photo = { file, area };
  $('dropText').hidden = true;
  $('cropAgain').hidden = false;
  // Upload straight away. Kept as a promise, so choosing a template can wait for it.
  const upload = prepareImage(file, { crop: isFull(area) ? null : area }).then((blob) => {
    if (S.upload === upload) {
      $('dropImg').src = URL.createObjectURL(blob);
      $('dropImg').hidden = false;
    }
    return api('/api/drafts', { method: 'POST', blob });
  }).then((r) => r.id);
  S.upload = upload;
  upload.catch((e) => {
    if (S.upload !== upload) return; // another image was chosen meanwhile
    clearImage();
    $('pErr').textContent = e.message;
  });
  if (S.template) generate();
}
$('cropAgain').onclick = () => cropDialog(S.photo.file, S.photo.area);
function clearImage() {
  S.job++; // ignore answers that are still on their way
  S.upload = S.photo = null;
  $('cropAgain').hidden = true;
  S.ready = false;
  if ($('dropImg').src) URL.revokeObjectURL($('dropImg').src);
  $('dropImg').removeAttribute('src');
  $('dropImg').hidden = true;
  $('dropText').hidden = false;
  $('pFile').value = '';
  $('genBox').hidden = $('genImg').hidden = $('genErr').hidden = $('genWait').hidden = true;
  $('genImg').removeAttribute('src');
  $('pErr').textContent = '';
}

// ---------- image template + result ----------
const picked = (on) => (on ? 'border-acc bg-acc-soft' : 'border-line hover:bg-pan');
const noTemplates = (what) => `<p class="col-span-full text-sm text-mut">No ${what} yet. ${can('can_manage_templates') ? '<a class="link" href="#templates">Make one</a>' : 'Ask your admin to add one.'}</p>`;
const PICK_MAX = 3; // shown in the form; the rest is behind "Show more"
// The first few, but always with the chosen one.
function shortList(all, id) {
  const chosen = all.findIndex((t) => t.id === id);
  return chosen < PICK_MAX ? all.slice(0, PICK_MAX) : [all[chosen], ...all.slice(0, PICK_MAX - 1)];
}
function moreButton(btn, all) {
  btn.hidden = all.length <= PICK_MAX;
  btn.textContent = `Show more (${all.length})`;
}
// Big window with every template. choose(id) is called with the clicked one.
function pickFromAll(title, columns, cards, attr, choose) {
  openDialog(`<div class="flex h-full flex-col">
    <div class="flex items-center justify-between gap-3 border-b border-line bg-acc-soft py-3 pr-3 pl-5"><h3 class="text-xl">${esc(title)}</h3>
      <button type="button" data-close aria-label="Close" class="grid size-11 cursor-pointer place-items-center rounded-[10px] text-acc hover:bg-white"><svg class="size-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
    <div id="allList" class="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto p-4 sm:p-5 ${columns}">${cards}</div></div>`, true);
  $('allList').onclick = (e) => {
    const card = e.target.closest(`[${attr}]`);
    if (!card) return;
    dlg.close();
    choose(card.getAttribute(attr));
  };
}

// Choices that are not templates. They always come last.
const NONE = 'none', CUSTOM = 'custom';
const endCard = (attr, id, on, title, hint) => `
    <button type="button" ${attr}="${id}" aria-pressed="${on}" class="cursor-pointer rounded-[14px] border-2 px-3 py-2 text-left ${picked(on)}"><b class="block text-sm">${title}</b><span class="text-xs text-mut">${hint}</span></button>`;
const imgCard = (t) => `
    <button type="button" data-tpl="${esc(t.id)}" aria-pressed="${S.template === t.id}" class="cursor-pointer rounded-[14px] border-2 p-2 text-left ${picked(S.template === t.id)}">
      <img src="${esc(t.image_url)}" alt="" class="mb-2 aspect-square w-full rounded-lg bg-pan object-contain">
      <b class="block text-sm leading-tight break-words">${esc(t.name)}</b>
    </button>`;
function renderImgPicker() {
  $('tplList').innerHTML = shortList(S.imgTpls, S.template).map(imgCard).join('') || noTemplates('image templates');
  moreButton($('tplMore'), S.imgTpls);
  $('tplEnd').innerHTML = endCard('data-tpl', NONE, S.template === NONE, 'None', 'Send the photo without a template');
}
$('tplMore').onclick = () => pickFromAll('Image templates', 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5', S.imgTpls.map(imgCard).join(''), 'data-tpl', chooseImage);
$('tplList').onclick = $('tplEnd').onclick = (e) => chooseImage(e.target.closest('[data-tpl]')?.dataset.tpl);
function chooseImage(id) {
  if (id !== NONE && !S.imgTpls.some((t) => t.id === id)) return;
  S.template = id;
  renderImgPicker();
  if (S.upload) generate();
  else $('pErr').textContent = 'Now choose an image.';
}

async function generate() {
  const job = ++S.job;
  const upload = S.upload;
  S.ready = false;
  $('pErr').textContent = '';
  $('genErr').hidden = true;
  $('genBox').hidden = $('genWait').hidden = false;
  try {
    const draft = await upload;
    if (job !== S.job) return;
    // One at a time: a quick second click waits here, and only the newest one is used.
    await (S.running || Promise.resolve()).catch(() => {});
    if (job !== S.job) return;
    S.running = api(`/api/drafts/${encodeURIComponent(draft)}/generate`, { method: 'POST', body: { template_id: S.template } });
    const r = await S.running;
    if (job !== S.job) return;
    $('genImg').src = r.image_url;
    $('genImg').hidden = false;
    S.ready = true;
  } catch (e) {
    if (job !== S.job) return;
    // Never leave the previous result on screen: it is not what will be sent.
    $('genImg').hidden = true;
    $('genErr').textContent = e.message;
    $('genErr').hidden = false;
  } finally {
    if (job === S.job) $('genWait').hidden = true;
  }
}

// ---------- copyright template: fill in the boxes, or change the text for this post only ----------
// S.cr = { id, on: {en: true}, values: {en: {Price: '10'}}, own: {en: {Price: true}}, free: null | {en: 'text'} }
// id 'custom' = written from scratch (always free text), 'none' = no text.
const crTpl = () => S.crTpls.find((t) => t.id === S.cr?.id);
const crLangs = () => (S.cr?.id === CUSTOM ? LANGS : LANGS.filter((l) => crTpl()?.[l]));
function chooseCopyright(id) {
  if (id === NONE || id === CUSTOM) {
    const all = (v) => Object.fromEntries(LANGS.map((l) => [l, v]));
    S.cr = id === NONE ? { id } : { id, on: all(true), free: all('') };
    return renderCopyright();
  }
  const t = S.crTpls.find((x) => x.id === id);
  const each = (v) => Object.fromEntries(LANGS.filter((l) => t?.[l]).map((l) => [l, v()]));
  S.cr = t ? { id, on: each(() => true), values: each(() => ({})), own: each(() => ({})), free: null } : null;
  renderCopyright();
}
const filled = (l) => crTpl()[l].split(BOX).map((s, i) => (i % 2 ? (S.cr.values[l][s] || '').trim() : s)).join('');
const crText = (l) => (S.cr.free ? S.cr.free[l] : filled(l)).trim();

const crCard = (t, full) => `
    <button type="button" data-cr="${esc(t.id)}" aria-pressed="${S.cr?.id === t.id}" class="cursor-pointer rounded-[14px] border-2 p-2.5 text-left ${picked(S.cr?.id === t.id)}">
      <b class="mb-1 block text-sm break-words">${esc(t.name)}</b>${templates.langPills(t)}
      ${full ? `<span class="mt-2 line-clamp-6 text-sm break-words whitespace-pre-wrap text-mut">${boxedText(LANGS.map((l) => t[l]).find(Boolean))}</span>` : ''}
    </button>`;
$('crMore').onclick = () => pickFromAll('Copyright templates', 'sm:grid-cols-2 lg:grid-cols-3', S.crTpls.map((t) => crCard(t, true)).join(''), 'data-cr', pickCopyright);
function renderCopyright() {
  $('crList').innerHTML = shortList(S.crTpls, S.cr?.id).map((t) => crCard(t)).join('') || noTemplates('copyright templates');
  moreButton($('crMore'), S.crTpls);
  $('crEnd').innerHTML = endCard('data-cr', CUSTOM, S.cr?.id === CUSTOM, 'Custom, no template', 'Write everything yourself') + endCard('data-cr', NONE, S.cr?.id === NONE, 'None', 'Send only the image');
  $('crBox').hidden = !S.cr || S.cr.id === NONE;
  if ($('crBox').hidden) return ($('crFields').innerHTML = '');
  const free = S.cr.free;
  $('crModes').hidden = S.cr.id === CUSTOM;
  $('crHint').textContent = S.cr.id === CUSTOM ? 'Write at least one language. Empty ones are left out. Ticked languages are sent together, in this order.' : free ? 'Change the text as you like. This is only for this post; the template stays the same.' : 'Fill in the empty boxes. Ticked languages are sent together, in this order.';
  $('crUse').setAttribute('aria-pressed', !free);
  $('crMode').setAttribute('aria-pressed', Boolean(free));
  $('crFields').innerHTML = crLangs().map((l) => `
    <div>
      <label class="mb-1.5 flex w-fit cursor-pointer items-center gap-2 text-sm font-semibold"><input type="checkbox" data-on="${l}" class="size-4 accent-acc" ${S.cr.on[l] ? 'checked' : ''}>${LANG_NAMES[l]}</label>
      ${free
        ? `<textarea class="field min-h-[110px] resize-y disabled:bg-pan disabled:text-mut" data-free="${l}" lang="${l}" aria-label="Copyright in ${LANG_NAMES[l]}">${esc(`\n${free[l]}`)}</textarea>`
        : `<div lang="${l}" class="rounded-[10px] border border-line px-3 py-2.5 leading-9 break-words whitespace-pre-wrap">${crTpl()[l].split(BOX).map((s, i) => (i % 2
          ? `<input data-lang="${l}" data-box="${esc(s)}" value="${esc(S.cr.values[l][s] || '')}" placeholder="${esc(s)}" aria-label="${esc(s)}, ${LANG_NAMES[l]}" autocomplete="off" maxlength="300" class="field-sizing-content max-w-full min-w-20 rounded-md border border-acc bg-acc-soft px-2 leading-7 placeholder:text-acc/60 disabled:border-line disabled:bg-pan">`
          : esc(s))).join('')}</div>`}
    </div>`).join('');
  countText();
}
// Clicking the chosen one again keeps what is already filled in.
function pickCopyright(id) {
  if (id && id !== S.cr?.id) chooseCopyright(id);
}
$('crList').onclick = $('crEnd').onclick = (e) => pickCopyright(e.target.closest('[data-cr]')?.dataset.cr);
$('crMode').onclick = () => {
  if (S.cr.free) return;
  S.cr.free = S.cr.kept || Object.fromEntries(crLangs().map((l) => [l, filled(l)]));
  renderCopyright();
};
$('crUse').onclick = () => {
  if (!S.cr.free) return;
  S.cr.kept = S.cr.free; // still there when switching back, unless a box is changed
  S.cr.free = null;
  renderCopyright();
};
$('crBox').addEventListener('input', (e) => {
  const { on, free, lang, box } = e.target.dataset;
  if (on) S.cr.on[on] = e.target.checked;
  if (free) S.cr.free[free] = e.target.value;
  if (box) {
    S.cr.kept = null;
    // The same box in another language gets the same value, until it is typed there itself.
    S.cr.own[lang][box] = Boolean(e.target.value);
    for (const el of $('crFields').querySelectorAll('[data-box]')) {
      const l = el.dataset.lang;
      if (el.dataset.box !== box || (l !== lang && S.cr.own[l][box])) continue;
      S.cr.values[l][box] = e.target.value;
      if (el !== e.target) el.value = e.target.value;
    }
  }
  countText();
});
const chosenText = () => Object.fromEntries((S.cr ? crLangs() : []).filter((l) => S.cr.on[l]).map((l) => [l, crText(l)]));
const textLength = () => Object.values(chosenText()).filter(Boolean).join('\n\n').length;
// The first empty box in a ticked language, or undefined.
const emptyBox = () => [...$('crFields').querySelectorAll('[data-box]')].find((el) => S.cr?.on[el.dataset.lang] && !el.value.trim());
function countText() {
  for (const el of $('crFields').querySelectorAll('[data-free],[data-box]')) el.disabled = !S.cr.on[el.dataset.free || el.dataset.lang];
  const n = textLength();
  $('crCount').textContent = `${n} of ${MAX_TEXT} characters`;
  $('crCount').classList.toggle('text-bad', n > MAX_TEXT);
}

let shownTemplates = '', shownAt = 0;
async function loadTemplates() {
  const r = await api('/api/templates');
  // Nothing new: leave the lists alone, so a click is never lost. (Image links change
  // every time and work for an hour, so they are renewed after 30 minutes.)
  const now = JSON.stringify([r, S.me?.can], (k, v) => (k === 'image_url' ? undefined : v));
  if (now === shownTemplates && Date.now() - shownAt < 30 * 60_000) return;
  shownTemplates = now;
  shownAt = Date.now();
  S.imgTpls = r.image;
  S.crTpls = r.copyright;
  if (S.template && S.template !== NONE && !S.imgTpls.some((t) => t.id === S.template)) { // deleted meanwhile
    S.template = null;
    S.job++;
    S.ready = false;
    $('genBox').hidden = true;
  }
  if (S.cr && ![NONE, CUSTOM].includes(S.cr.id) && !crTpl()) S.cr = null;
  templates.render();
  renderImgPicker();
  renderCopyright();
}
const templates = initTemplates({
  S, openDialog, dlg, confirmDialog,
  changed: (kind, id) => safe(async () => {
    await loadTemplates();
    // The one chosen in the form was changed: use the new version.
    if (kind === 'image' && S.template === id && S.upload) generate();
    if (kind === 'copyright' && S.cr?.id === id) chooseCopyright(id);
  }),
});

$('pFile').onchange = (e) => pickFile(e.target.files[0]);
drop.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('pFile').click(); } };
drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('border-acc'); };
drop.ondragleave = () => drop.classList.remove('border-acc');
drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('border-acc'); pickFile(e.dataTransfer.files[0]); };

// "Now" means the moment Schedule is pressed, so it never becomes a time in the past.
function setNow(on) {
  S.sendNow = on;
  if (on) $('pAt').value = toLocalInput(new Date());
  $('pNow').setAttribute('aria-pressed', on);
  $('pNow').classList.toggle('btn-pri', on);
  $('pNowHint').hidden = !on;
}
$('pNow').onclick = () => setNow(true);
$('pAt').oninput = () => setNow(false);

$('pGo').onclick = async () => {
  const when = S.sendNow ? new Date() : new Date($('pAt').value);
  const bot = $('pBot').value;
  let err = '';
  if (!S.upload) err = 'Choose an image.';
  else if (!S.template) err = 'Choose an image template, or None.';
  else if (!S.ready) err = 'Wait for the image to finish, or choose the template again.';
  else if (!S.cr) err = 'Choose a copyright template, Custom or None.';
  else if (S.cr.id !== NONE && !S.cr.free && emptyBox()) err = `Fill in "${emptyBox().dataset.box}" (${LANG_NAMES[emptyBox().dataset.lang]}).`;
  else if (S.cr.id !== NONE && !textLength()) err = 'Add the copyright text in at least one language.';
  else if (textLength() > MAX_TEXT) err = `The text is too long. Shorten it to ${MAX_TEXT} characters or untick a language.`;
  else if (!bot) err = can('can_manage_bots') ? 'Add a bot first (Bots page).' : 'There is no bot yet. Ask your admin to add one.';
  else if (Number.isNaN(when.getTime())) err = 'Pick a date and time.';
  else if (!S.sendNow && when <= new Date()) err = 'Pick a time in the future.';
  $('pErr').textContent = err;
  if (err) return;

  try {
    await busy($('pGo'), 'Scheduling…', async () => api('/api/posts', {
      method: 'POST',
      body: { draft_id: await S.upload, copyright: chosenText(), no_text: S.cr.id === NONE, scheduled_at: when.toISOString(), bot_id: bot },
    }));
    toast('Scheduled', S.sendNow ? 'Will send within about a minute.' : `Will send ${fmt(when)}.`);
    setNow(false);
    clearImage();
    S.template = null;
    renderImgPicker();
    chooseCopyright(null);
    $('pAt').value = toLocalInput(tomorrow8());
    safe(loadPending);
    safe(loadBots);
  } catch (e2) {
    $('pErr').textContent = e2.message;
  }
};

// ---------- bots ----------
function botMode() {
  const editing = Boolean(S.editBot);
  $('bHead').textContent = editing ? 'Edit bot' : 'Add a bot';
  $('bSave').textContent = editing ? 'Save changes' : 'Save bot';
  $('bCancel').hidden = !editing;
  $('bErr').textContent = '';
  $('bOk').hidden = true;
}
function resetBot() {
  S.editBot = null;
  $('bName').value = $('bApi').value = '';
  botMode();
}
$('bCancel').onclick = resetBot;
const botBody = () => ({ name: $('bName').value.trim(), api_url: $('bApi').value.trim() });

$('bTest').onclick = async () => {
  const b = botBody();
  $('bOk').hidden = true;
  if (!b.api_url) return ($('bErr').textContent = 'Enter the bot token or HTTP API URL first.');
  $('bErr').textContent = '';
  try {
    const r = await busy($('bTest'), 'Testing…', () => api('/api/bots/test', { method: 'POST', body: b }));
    $('bOk').textContent = `✓ ${r.message}`;
    $('bOk').hidden = false;
  } catch (e) {
    $('bErr').textContent = e.message;
  }
};

$('fBot').addEventListener('submit', async (e) => {
  e.preventDefault();
  const b = botBody();
  let err = '';
  if (!b.name) err = 'Give the bot a name.';
  else if (!b.api_url) err = 'Enter the bot token or HTTP API URL.';
  $('bErr').textContent = err;
  if (err) return;
  try {
    const editing = S.editBot;
    await busy($('bSave'), 'Saving…', () =>
      editing
        ? api(`/api/bots/${encodeURIComponent(editing)}`, { method: 'PUT', body: b })
        : api('/api/bots', { method: 'POST', body: b }));
    toast(editing ? 'Bot updated' : 'Bot saved', `${b.name} will post to every channel it is in.`);
    resetBot();
    safe(loadBots);
  } catch (e2) {
    $('bErr').textContent = e2.message;
  }
});

// ---------- password ----------
$('fPw').addEventListener('submit', async (e) => {
  e.preventDefault();
  const current = $('pw0').value, next = $('pw1').value;
  let err = '';
  if (!current) err = 'Enter your current password.';
  else if (next.length < 8) err = 'New password must be at least 8 characters.';
  else if (next !== $('pw2').value) err = 'New passwords do not match.';
  $('pwErr').textContent = err;
  if (err) return;
  try {
    await busy($('pwGo'), 'Updating…', () => api('/api/password', { method: 'POST', body: { current, next } }));
    ['pw0', 'pw1', 'pw2'].forEach((i) => ($(i).value = ''));
    toast('Password updated', 'Use your new password next time you sign in.');
  } catch (e2) {
    $('pwErr').textContent = e2.message;
  }
});

// ---------- users (admin) ----------
const PERM_LABELS = {
  can_schedule: 'Schedule posts',
  can_delete_posts: 'Delete scheduled posts',
  can_add_channels: 'Add or refresh channels',
  can_manage_bots: 'Manage bots (also sees the token)',
  can_manage_templates: 'Manage templates',
};
async function loadUsers() {
  const { users } = await api('/api/users');
  const btn = (u, attr, label, cls = '') => `<button class="btn btn-sm ${cls}" ${attr}="${esc(u.id)}" data-email="${esc(u.email)}">${label}</button>`;
  $('userList').innerHTML = users.map((u) => `
    <div class="rounded-[14px] border border-line p-3.5">
      <div class="flex flex-wrap items-center gap-2">
        <div class="min-w-48 flex-1"><b class="break-all">${esc(u.email)}</b> ${u.is_admin ? '<span class="pill bg-acc-soft text-acc">Admin</span>' : ''}${u.is_me ? ' <span class="text-sm text-mut">(you)</span>' : ''}
          <div class="text-sm text-mut">Added ${esc(dateOnly(u.created_at))}</div></div>
        ${u.is_me ? '' : u.is_admin ? btn(u, 'data-unadmin', 'Remove admin')
          : btn(u, 'data-mkadmin', 'Make admin') + btn(u, 'data-newpw', 'New password') + btn(u, 'data-deluser', 'Delete', 'btn-bad')}
      </div>
      ${u.is_admin ? '<p class="mt-2 text-sm text-mut">Can do everything.</p>' : `
      <fieldset class="mt-3 grid gap-x-4 border-t border-line pt-2 sm:grid-cols-2"><legend class="sr-only">What ${esc(u.email)} can do</legend>
        ${Object.entries(PERM_LABELS).map(([k, label]) => `<label class="flex min-h-10 cursor-pointer items-center gap-2.5 text-sm"><input type="checkbox" class="size-4 shrink-0 accent-acc" data-perm="${k}" data-user="${esc(u.id)}" ${u[k] ? 'checked' : ''}>${esc(label)}</label>`).join('')}
      </fieldset>`}
    </div>`).join('');
}
const setUser = (id, body) => api(`/api/users/${encodeURIComponent(id)}`, { method: 'PATCH', body });

$('userList').onchange = async (e) => {
  const c = e.target.closest('[data-perm]');
  if (!c) return;
  c.disabled = true;
  try {
    await setUser(c.dataset.user, { [c.dataset.perm]: c.checked });
    toast('Saved', `${PERM_LABELS[c.dataset.perm]}: ${c.checked ? 'on' : 'off'}`);
  } catch (e2) {
    c.checked = !c.checked;
    toast('Could not save', e2.message, 'bad');
  } finally {
    c.disabled = false;
  }
};

function showPassword({ email, password }, title) {
  const text = `Website: ${location.origin}\nEmail: ${email}\nPassword: ${password}`;
  openDialog(`<h3 class="mb-2 text-xl">${esc(title)}</h3>
    <p class="mb-3 text-sm text-mut">Copy this now and send it to them. The password is not shown again.</p>
    <pre id="pwText" class="rounded-[10px] border border-line bg-pan p-3.5 text-sm break-all whitespace-pre-wrap select-all">${esc(text)}</pre>
    <div class="mt-5 flex justify-end gap-2.5 max-sm:[&>*]:flex-1"><button class="btn" data-close>Done</button><button class="btn btn-pri" id="pwCopy">Copy</button></div>`);
  $('pwCopy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(text);
      $('pwCopy').textContent = 'Copied ✓';
    } catch {
      getSelection().selectAllChildren($('pwText'));
      $('pwCopy').textContent = 'Press Ctrl+C';
    }
  };
}

$('fUser').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('uEmail').value.trim();
  $('uErr').textContent = /^\S+@\S+\.\S+$/.test(email) ? '' : 'Enter a valid email address.';
  if ($('uErr').textContent) return;
  try {
    const r = await busy($('uGo'), 'Adding…', () => api('/api/users', { method: 'POST', body: { email } }));
    $('uEmail').value = '';
    showPassword(r, 'User added');
    safe(loadUsers);
  } catch (e2) {
    $('uErr').textContent = e2.message;
  }
});

$('userList').onclick = async (e) => {
  const a = e.target.closest('[data-mkadmin],[data-unadmin]');
  if (a) {
    const make = Boolean(a.dataset.mkadmin);
    const yes = make
      ? await confirmDialog(`Make ${a.dataset.email} an admin?`, 'They can do everything, including adding and deleting users and removing your admin rights.', 'Make admin')
      : await confirmDialog(`Remove admin from ${a.dataset.email}?`, 'They become a partner again. Check their tick boxes afterwards.', 'Remove admin');
    if (!yes) return;
    try {
      await busy(a, 'Saving…', () => setUser(a.dataset.mkadmin || a.dataset.unadmin, { is_admin: make }));
      toast(make ? 'Now an admin' : 'No longer an admin', a.dataset.email);
    } catch (e2) {
      toast('Could not save', e2.message, 'bad');
    }
    return safe(loadUsers);
  }
  const d = e.target.closest('[data-deluser]');
  if (d) {
    if (!(await confirmDialog(`Delete ${d.dataset.email}?`, 'They can no longer sign in. Posts they scheduled stay and will still be sent.', 'Delete user'))) return;
    try {
      await busy(d, 'Deleting…', () => api(`/api/users/${encodeURIComponent(d.dataset.deluser)}`, { method: 'DELETE' }));
      toast('User deleted', d.dataset.email);
    } catch (e2) {
      toast('Could not delete the user', e2.message, 'bad');
    }
    return safe(loadUsers);
  }
  const t = e.target.closest('[data-newpw]');
  if (!t) return;
  if (!(await confirmDialog('Make a new password?', `The current password of ${t.dataset.email} will stop working.`, 'Make new password'))) return;
  try {
    showPassword(await busy(t, 'Making…', () => api(`/api/users/${encodeURIComponent(t.dataset.newpw)}/password`, { method: 'POST' })), 'New password');
  } catch (e2) {
    toast('Could not make a new password', e2.message, 'bad');
  }
};

$('signOut').onclick = async () => {
  await api('/auth/logout', { method: 'POST' }).catch(() => {});
  location.href = '/';
};

// ---------- start ----------
$('pAt').value = toLocalInput(tomorrow8());
show(location.hash.slice(1) || 'schedule');
// Who am I and what may I do. Checked every minute, so permission changes show up by themselves.
async function loadMe() {
  const before = S.me && JSON.stringify([S.me.is_admin, S.me.can]);
  const me = (S.me = await api('/api/me'));
  if (before === JSON.stringify([me.is_admin, me.can])) return;
  $('me').textContent = me.email;
  $('sEmail').textContent = me.email;
  $('navUsers').hidden = !me.is_admin;
  $('navTemplates').hidden = !can('can_manage_templates');
  // Hide forms the user may not use, and let the list beside them take the full width.
  for (const [form, list, perm] of [['fPost', 'pendList', 'can_schedule'], ['fBot', 'botList', 'can_manage_bots']]) {
    $(form).hidden = !can(perm);
    $(list).classList.toggle('lg:col-span-2', !can(perm));
  }
  renderPending();
  safe(loadTemplates);
  if (['users', 'templates'].includes(S.page)) show(S.page); // load it, or leave if not allowed
  await loadBots(); // what is shown depends on the permissions
}
safe(loadMe);
safe(loadPending);
if (S.page !== 'history') safe(loadHistory);

// Keep the countdowns right. This only redraws the page, it downloads nothing.
setInterval(renderPending, 60_000);
