// Templates page: image templates (a picture with a see-through space for the photo) and
// copyright templates (text in up to 3 languages, with empty boxes to fill in).
import { $, esc, api, toast, busy, prepareImage } from './common.js';

export const LANGS = ['zh', 'ms', 'en']; // the order on screen and in the sent post
export const LANG_NAMES = { en: 'English', zh: 'Chinese', ms: 'Malay' };
// Splitting text by this gives: text, box name, text, box name, text...
export const BOX = /\[\[([^[\]\n]{1,40})\]\]/g;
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
        <div class="mb-3 grid min-h-40 place-items-center rounded-lg bg-pan p-2"><div class="relative"><div data-area="${esc(t.id)}" class="absolute grid place-items-center overflow-hidden bg-acc-soft text-xs font-semibold text-acc">Photo</div><img src="${esc(t.image_url)}" alt="" class="relative block max-h-64 max-w-full"></div></div>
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
    let file = null, fileUrl = null;
    openDialog(`<form id="fTi" class="space-y-4" novalidate>
      <h3 class="text-xl">${t ? 'Edit image template' : 'New image template'}</h3>
      <div><label class="lbl" for="tiName">Name</label><input class="field" id="tiName" maxlength="60" placeholder="e.g. Winner frame"></div>
      <div><input id="tiFile" type="file" accept="image/png,image/webp" class="sr-only" tabindex="-1" aria-label="Template image"><button type="button" class="btn w-full" id="tiPick">${t ? 'Change template image' : 'Choose template image'}</button>
        <p class="hint">Use a PNG with a see-through (transparent) empty space. The photo goes behind it, so your decorations stay on top.</p></div>
      <div id="tiStageBox" class="grid place-items-center rounded-lg bg-acc-soft p-3" hidden><img id="tiImg" alt="Template" class="block max-h-[46vh] max-w-full"></div>
      <p class="err" id="tiErr" role="alert"></p>
      <div class="flex justify-end gap-2.5 max-sm:[&>*]:flex-1"><button type="button" class="btn" data-close>Cancel</button><button class="btn btn-pri" id="tiSave">Save template</button></div>
    </form>`);
    const form = $('fTi');
    const showImage = (src) => {
      $('tiImg').src = src;
      $('tiStageBox').hidden = false;
    };
    $('tiName').value = t?.name || '';
    if (t) showImage(t.image_url);
    dlg.addEventListener('close', () => fileUrl && URL.revokeObjectURL(fileUrl), { once: true });

    $('tiPick').onclick = () => $('tiFile').click();
    $('tiFile').onchange = async (e) => {
      const f = e.target.files[0];
      e.target.value = '';
      if (!f) return;
      $('tiErr').textContent = '';
      try {
        const ready = await busy($('tiPick'), 'Reading…', () => prepareImage(f, { keepAlpha: true }));
        if (!form.isConnected) return;
        file = ready;
        if (fileUrl) URL.revokeObjectURL(fileUrl);
        showImage((fileUrl = URL.createObjectURL(file)));
        $('tiPick').textContent = 'Change template image';
      } catch (err) {
        $('tiErr').textContent = err.message;
      }
    };
    form.onsubmit = (e) => {
      e.preventDefault();
      const name = $('tiName').value.trim();
      $('tiErr').textContent = !name ? 'Give the template a name.' : !t && !file ? 'Choose a template image.' : '';
      if ($('tiErr').textContent) return;
      save(form, $('tiSave'), $('tiErr'), () => api(`/api/templates/image${t ? `/${encodeURIComponent(t.id)}` : ''}?${new URLSearchParams({ name })}`, { method: t ? 'PUT' : 'POST', blob: file || undefined }), 'image', t?.id);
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
