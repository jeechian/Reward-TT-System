// Templates page: image templates (a picture + the area for the photo) and
// copyright templates (text in up to 3 languages, with empty boxes to fill in).
import { $, esc, api, toast, busy, prepareImage } from './common.js';

export const LANGS = ['zh', 'ms', 'en']; // the order on screen and in the sent post
export const LANG_NAMES = { en: 'English', zh: 'Chinese', ms: 'Malay' };
// Splitting text by this gives: text, box name, text, box name, text...
export const BOX = /\[\[([^[\]\n]{1,40})\]\]/g;
const MIN = 0.1; // smallest photo area: 10% of the template
export const boxedText = (text) => text.split(BOX)
  .map((s, i) => (i % 2 ? `<span class="rounded-md border border-dashed border-acc bg-acc-soft px-1.5 text-acc">${esc(s)}</span>` : esc(s))).join('');
const langPills = (t) => LANGS.filter((l) => t[l]).map((l) => `<span class="pill bg-acc-soft text-acc">${LANG_NAMES[l]}</span>`).join(' ');

function placeArea(el, a) {
  for (const [k, v] of [['left', a.x], ['top', a.y], ['width', a.w], ['height', a.h]]) el.style[k] = `${v * 100}%`;
}

// ctx = shared parts of app.js. ctx.changed(kind, id) is called after every save or delete.
export function initTemplates({ S, openDialog, dlg, confirmDialog, changed }) {
  const buttons = (kind, t) => `<div class="flex gap-1.5"><button type="button" class="btn btn-sm" data-edit="${kind}" data-id="${esc(t.id)}">Edit</button><button type="button" class="btn btn-sm btn-bad" data-remove="${kind}" data-id="${esc(t.id)}">Delete</button></div>`;
  const empty = (what) => `<div class="col-span-full rounded-[14px] border border-dashed border-line p-7 text-center text-mut">No ${what} yet.</div>`;

  function render() {
    $('tiList').innerHTML = S.imgTpls.map((t) => `
      <div class="rounded-[14px] border border-line p-3">
        <div class="mb-3 grid min-h-40 place-items-center rounded-lg bg-pan p-2"><div class="relative"><img src="${esc(t.image_url)}" alt="" class="block max-h-64 max-w-full"><div data-area="${esc(t.id)}" class="absolute grid place-items-center overflow-hidden border-2 border-dashed border-acc bg-white/80 text-xs font-semibold text-acc">Photo</div></div></div>
        <div class="flex flex-wrap items-center justify-between gap-2"><b class="min-w-0 break-words">${esc(t.name)}</b>${buttons('image', t)}</div>
      </div>`).join('') || empty('image templates');
    for (const el of $('tiList').querySelectorAll('[data-area]')) placeArea(el, S.imgTpls.find((t) => t.id === el.dataset.area));
    $('tcList').innerHTML = S.crTpls.map((t) => `
      <div class="rounded-[14px] border border-line p-3.5">
        <div class="mb-2 flex flex-wrap items-center justify-between gap-2"><div class="min-w-0"><b class="mr-1 break-words">${esc(t.name)}</b> ${langPills(t)}</div>${buttons('copyright', t)}</div>
        <p class="line-clamp-4 text-sm break-words whitespace-pre-wrap text-mut">${boxedText(LANGS.map((l) => t[l]).find(Boolean))}</p>
      </div>`).join('') || empty('copyright templates');
  }

  // Runs a save with the button locked. Closes the dialog when it worked.
  async function save(form, btn, errEl, fn, kind, id) {
    errEl.textContent = '';
    try {
      const r = await busy(btn, 'Saving…', fn);
      if (form.isConnected) dlg.close();
      toast('Template saved');
      changed(kind, id || r.id);
    } catch (e) {
      errEl.textContent = e.message;
    }
  }

  // ---------- image template editor ----------
  function editImage(t) {
    let area = t ? { x: t.x, y: t.y, w: t.w, h: t.h } : null;
    let file = null, fileUrl = null;
    openDialog(`<form id="fTi" class="space-y-4" novalidate>
      <h3 class="text-xl">${t ? 'Edit image template' : 'New image template'}</h3>
      <div><label class="lbl" for="tiName">Name</label><input class="field" id="tiName" maxlength="60" placeholder="e.g. Red promo frame"></div>
      <div><input id="tiFile" type="file" accept="image/*" class="sr-only" tabindex="-1" aria-label="Template image"><button type="button" class="btn w-full" id="tiPick">${t ? 'Change template image' : 'Choose template image'}</button></div>
      <div id="tiStageBox" hidden>
        <p class="mb-2 text-sm"><b>Drag on the template to mark where the photo goes.</b> <span class="text-mut">Drag the box to move it, or its corners to resize it.</span></p>
        <div class="grid place-items-center rounded-lg bg-pan p-3">
          <div id="tiStage" class="relative cursor-crosshair touch-none select-none"><img id="tiImg" alt="Template" draggable="false" class="pointer-events-none block max-h-[46vh] max-w-full">
            <div id="tiArea" class="absolute cursor-move border-2 border-acc bg-white/80" hidden><span class="pointer-events-none absolute inset-0 grid place-items-center overflow-hidden text-xs font-semibold text-acc">Original image</span>
              ${['nw -top-3 -left-3 cursor-nwse-resize', 'ne -top-3 -right-3 cursor-nesw-resize', 'sw -bottom-3 -left-3 cursor-nesw-resize', 'se -right-3 -bottom-3 cursor-nwse-resize'].map((c) => `<i data-corner="${c.slice(0, 2)}" class="absolute grid size-6 place-items-center ${c.slice(3)}"><b class="pointer-events-none size-3 rounded-full border-2 border-white bg-acc"></b></i>`).join('')}
            </div>
          </div>
        </div>
        <p class="hint">The whole photo is always shown. If its shape is different from this box, the template stretches to fit the photo.</p>
      </div>
      <p class="err" id="tiErr" role="alert"></p>
      <div class="flex justify-end gap-2.5 max-sm:[&>*]:flex-1"><button type="button" class="btn" data-close>Cancel</button><button class="btn btn-pri" id="tiSave">Save template</button></div>
    </form>`);
    const stage = $('tiStage'), box = $('tiArea'), form = $('fTi');
    const draw = () => {
      box.hidden = !area;
      if (area) placeArea(box, area);
    };
    $('tiName').value = t?.name || '';
    if (t) {
      $('tiImg').src = t.image_url;
      $('tiStageBox').hidden = false;
      draw();
    }
    dlg.addEventListener('close', () => fileUrl && URL.revokeObjectURL(fileUrl), { once: true });

    $('tiPick').onclick = () => $('tiFile').click();
    $('tiFile').onchange = async (e) => {
      const f = e.target.files[0];
      e.target.value = '';
      if (!f) return;
      $('tiErr').textContent = '';
      try {
        const ready = await busy($('tiPick'), 'Reading…', () => prepareImage(f));
        if (!form.isConnected) return;
        file = ready;
        if (fileUrl) URL.revokeObjectURL(fileUrl);
        fileUrl = URL.createObjectURL(file);
        $('tiImg').src = fileUrl;
        $('tiPick').textContent = 'Change template image';
        $('tiStageBox').hidden = false;
        area = null; // another picture: mark the area again
        draw();
      } catch (err) {
        $('tiErr').textContent = err.message;
      }
    };

    // Drawing and resizing are the same thing: one corner stays, the other follows the pointer.
    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
    let drag = null;
    stage.onpointerdown = (e) => {
      if (e.button) return;
      e.preventDefault();
      const r = stage.getBoundingClientRect();
      const at = (ev) => ({ x: clamp((ev.clientX - r.left) / r.width, 0, 1), y: clamp((ev.clientY - r.top) / r.height, 0, 1) });
      const p = at(e);
      const corner = e.target.closest('[data-corner]')?.dataset.corner;
      drag = { at, before: area, moved: false };
      if (corner) drag.fix = { x: corner[1] === 'w' ? area.x + area.w : area.x, y: corner[0] === 'n' ? area.y + area.h : area.y };
      else if (e.target.closest('#tiArea')) drag.grab = { x: p.x - area.x, y: p.y - area.y };
      else drag.fix = p;
      stage.setPointerCapture(e.pointerId);
    };
    stage.onpointermove = (e) => {
      if (!drag) return;
      const p = drag.at(e);
      drag.moved = true;
      if (drag.grab) area = { ...area, x: clamp(p.x - drag.grab.x, 0, 1 - area.w), y: clamp(p.y - drag.grab.y, 0, 1 - area.h) };
      else {
        const side = (fix, to) => { // [start, size], never smaller than MIN and never outside
          const size = Math.max(MIN, Math.abs(to - fix));
          return [clamp(to < fix ? fix - size : fix, 0, 1 - size), size];
        };
        const [x, w] = side(drag.fix.x, p.x), [y, h] = side(drag.fix.y, p.y);
        area = { x, y, w, h };
      }
      draw();
    };
    stage.onpointerup = () => {
      drag = null;
      $('tiErr').textContent = '';
    };
    stage.onpointercancel = () => {
      if (drag) area = drag.before;
      drag = null;
      draw();
    };

    form.onsubmit = (e) => {
      e.preventDefault();
      const name = $('tiName').value.trim();
      $('tiErr').textContent = !name ? 'Give the template a name.' : !t && !file ? 'Choose a template image.' : !area ? 'Drag on the template to mark where the photo goes.' : '';
      if ($('tiErr').textContent) return;
      const q = new URLSearchParams({ name, ...Object.fromEntries(Object.entries(area).map(([k, v]) => [k, v.toFixed(5)])) });
      save(form, $('tiSave'), $('tiErr'), () => api(`/api/templates/image${t ? `/${encodeURIComponent(t.id)}` : ''}?${q}`, { method: t ? 'PUT' : 'POST', blob: file || undefined }), 'image', t?.id);
    };
  }

  // ---------- copyright template editor ----------
  function editCopyright(t) {
    openDialog(`<form id="fTc" class="space-y-4" novalidate>
      <h3 class="text-xl">${t ? 'Edit copyright template' : 'New copyright template'}</h3>
      <div><label class="lbl" for="tcName">Name</label><input class="field" id="tcName" maxlength="60" placeholder="e.g. Weekend sale"></div>
      <p class="text-sm text-mut">Write at least one language. An empty box is a blank to fill in when scheduling. Boxes with the same name are filled in together.</p>
      ${LANGS.map((l) => `<div>
        <div class="mb-1.5 flex items-center justify-between gap-2"><label class="text-sm font-semibold" for="tc_${l}">${LANG_NAMES[l]}</label><button type="button" class="link text-sm" data-addbox="${l}">+ Add empty box</button></div>
        <textarea class="field min-h-[92px] resize-y" id="tc_${l}" lang="${l}" maxlength="1024" placeholder="Leave empty if you do not need ${LANG_NAMES[l]}"></textarea>
        <p class="mt-1.5 rounded-[10px] bg-pan px-3 py-2 text-sm break-words whitespace-pre-wrap" id="tcp_${l}" hidden></p></div>`).join('')}
      <p class="err" id="tcErr" role="alert"></p>
      <div class="flex justify-end gap-2.5 max-sm:[&>*]:flex-1"><button type="button" class="btn" data-close>Cancel</button><button class="btn btn-pri" id="tcSave">Save template</button></div>
    </form>`);
    const form = $('fTc');
    const preview = () => {
      for (const l of LANGS) {
        const v = $(`tc_${l}`).value;
        $(`tcp_${l}`).hidden = v.split(BOX).length < 2;
        $(`tcp_${l}`).innerHTML = boxedText(v);
      }
    };
    $('tcName').value = t?.name || '';
    for (const l of LANGS) $(`tc_${l}`).value = t?.[l] || '';
    preview();
    form.oninput = preview;
    form.onclick = (e) => {
      const l = e.target.closest('[data-addbox]')?.dataset.addbox;
      if (!l) return;
      const area = $(`tc_${l}`);
      area.focus();
      const at = area.selectionStart;
      area.setRangeText('[[name]]', at, area.selectionEnd);
      area.setSelectionRange(at + 2, at + 6); // "name" is selected: just type the real name
      preview();
    };
    form.onsubmit = (e) => {
      e.preventDefault();
      const body = { name: $('tcName').value.trim(), ...Object.fromEntries(LANGS.map((l) => [l, $(`tc_${l}`).value.trim()])) };
      $('tcErr').textContent = !body.name ? 'Give the template a name.' : !LANGS.some((l) => body[l]) ? 'Write the text in at least one language.' : '';
      if ($('tcErr').textContent) return;
      save(form, $('tcSave'), $('tcErr'), () => api(`/api/templates/copyright${t ? `/${encodeURIComponent(t.id)}` : ''}`, { method: t ? 'PUT' : 'POST', body }), 'copyright', t?.id);
    };
  }

  $('tiAdd').onclick = () => editImage();
  $('tcAdd').onclick = () => editCopyright();
  $('page-templates').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-edit],[data-remove]');
    if (!b) return;
    const kind = b.dataset.edit || b.dataset.remove;
    const t = (kind === 'image' ? S.imgTpls : S.crTpls).find((x) => x.id === b.dataset.id);
    if (!t) return;
    if (b.dataset.edit) return kind === 'image' ? editImage(t) : editCopyright(t);
    if (!(await confirmDialog(`Delete ${t.name}?`, 'Nobody can use this template any more. Posts that are already scheduled do not change.', 'Delete template'))) return;
    try {
      await busy(b, 'Deleting…', () => api(`/api/templates/${kind}/${encodeURIComponent(t.id)}`, { method: 'DELETE' }));
      toast('Template deleted', t.name);
    } catch (e2) {
      toast('Could not delete', e2.message, 'bad');
    }
    changed(kind, t.id);
  });
  return { render, langPills };
}
