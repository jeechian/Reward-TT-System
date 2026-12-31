// Image templates and copyright templates. Mounted at /api/templates.
// Everyone in the company can use them; can_manage_templates is needed to change them.
import { Router } from 'express';
import { admin } from '../supabase.js';
import { requirePerm } from '../session.js';
import { readImage, hasImage, saveUpload, removeFiles, sendImage } from '../storage.js';
import { findSpace } from '../image.js';

export const LANGS = ['zh', 'ms', 'en']; // the order on screen and in the sent post
const MAX_TEXT = 1024;
const MIN_SPACE = 0.1; // the empty space is at least 10% of the template's width and height

const r = Router();
const manage = requirePerm('can_manage_templates');
const bad = (res, error, status = 400) => res.status(status).json({ error });
const isUuid = (v) => /^[0-9a-f-]{36}$/i.test(String(v));
const GONE = 'Template not found.';
// Every uploaded picture gets a new file name, so this changes only when the picture does.
const version = (path) => path.split('/').pop().split('.')[0];

export async function findTemplate(table, id, companyId) {
  if (!isUuid(id)) return null;
  const { data, error } = await admin.from(table).select('*').eq('id', id).eq('company_id', companyId).maybeSingle();
  if (error) throw error;
  return data;
}
function readName(v) {
  const name = String(v || '').trim();
  if (!name || name.length > 60) throw new Error('Give the template a name (up to 60 characters).');
  return name;
}

r.get('/', async (req, res) => {
  const get = (table, cols) => admin.from(table).select(cols).eq('company_id', req.company.id).order('created_at');
  const [img, cr] = await Promise.all([get('image_templates', 'id,name,image_path,x,y,w,h'), get('copyright_templates', 'id,name,en,zh,ms')]);
  if (img.error || cr.error) throw img.error || cr.error;
  res.json({ image: img.data.map(({ image_path, ...t }) => ({ ...t, image_url: `/api/templates/image/${t.id}/file?v=${version(image_path)}` })), copyright: cr.data });
});

// The picture itself. The browser keeps it until the address changes (a new picture).
r.get('/image/:id/file', async (req, res) => {
  const t = await findTemplate('image_templates', req.params.id, req.company.id);
  if (!t) return bad(res, GONE, 404);
  // An old address: show the new picture, but never keep it under the old address.
  await sendImage(res, t.image_path, req.query.v === version(t.image_path));
});

// ---------- image templates ----------
// The body is the image file (PNG with a see-through space for the photo); the name is in the address (?name=).
async function readSpace(req) {
  if (!hasImage(req)) throw new Error('Choose a template image.');
  let space;
  try {
    space = await findSpace(req.body);
  } catch {
    throw new Error('This file is not an image the system can read. Save it as PNG and try again.');
  }
  if (!space || space.w < MIN_SPACE || space.h < MIN_SPACE) {
    throw new Error('No empty space found. The place for the photo must be see-through (transparent), saved as PNG. White does not count.');
  }
  return space;
}
const folder = (req) => `company-${req.company.id}/templates`;

r.post('/image', manage, readImage, async (req, res) => {
  let form;
  try {
    form = { name: readName(req.query.name), ...(await readSpace(req)) };
  } catch (e) {
    return bad(res, e.message);
  }
  const path = await saveUpload(req, folder(req));
  const { data, error } = await admin.from('image_templates')
    .insert({ ...form, image_path: path, company_id: req.company.id }).select('id').single();
  if (error) {
    await removeFiles(path);
    throw error;
  }
  res.status(201).json({ id: data.id });
});

// Send an image only to replace the old one.
r.put('/image/:id', manage, readImage, async (req, res) => {
  const old = await findTemplate('image_templates', req.params.id, req.company.id);
  if (!old) return bad(res, GONE, 404);
  let row;
  try {
    row = { name: readName(req.query.name), ...(hasImage(req) && (await readSpace(req))) };
  } catch (e) {
    return bad(res, e.message);
  }
  if (hasImage(req)) row.image_path = await saveUpload(req, folder(req));
  const { error } = await admin.from('image_templates').update(row).eq('id', old.id).eq('company_id', req.company.id);
  if (error) {
    if (row.image_path) await removeFiles(row.image_path);
    throw error;
  }
  if (row.image_path) await removeFiles(old.image_path);
  res.json({ ok: true });
});

// ---------- copyright templates ----------
// An empty box in the text is written as [[its name]].
function readCopyrightForm(body) {
  const row = { name: readName(body.name) };
  for (const l of LANGS) {
    const text = String(body[l] || '').trim();
    if (text.length > MAX_TEXT) throw new Error(`Each text can have up to ${MAX_TEXT} characters.`);
    if (/\[\[|\]\]/.test(text.replace(/\[\[[^[\]\n]{1,40}\]\]/g, ''))) {
      throw new Error('One empty box is not written correctly. It must look like [[Price]], with up to 40 characters inside.');
    }
    row[l] = text || null;
  }
  if (!LANGS.some((l) => row[l])) throw new Error('Write the text in at least one language.');
  return row;
}

r.post('/copyright', manage, async (req, res) => {
  let row;
  try {
    row = readCopyrightForm(req.body);
  } catch (e) {
    return bad(res, e.message);
  }
  const { data, error } = await admin.from('copyright_templates').insert({ ...row, company_id: req.company.id }).select('id').single();
  if (error) throw error;
  res.status(201).json({ id: data.id });
});

r.put('/copyright/:id', manage, async (req, res) => {
  if (!(await findTemplate('copyright_templates', req.params.id, req.company.id))) return bad(res, GONE, 404);
  let row;
  try {
    row = readCopyrightForm(req.body);
  } catch (e) {
    return bad(res, e.message);
  }
  const { error } = await admin.from('copyright_templates').update(row).eq('id', req.params.id).eq('company_id', req.company.id);
  if (error) throw error;
  res.json({ ok: true });
});

// Posts that already use a template do not change: they keep their finished image and text.
r.delete('/:kind/:id', manage, async (req, res) => {
  const table = { image: 'image_templates', copyright: 'copyright_templates' }[req.params.kind];
  const old = table && (await findTemplate(table, req.params.id, req.company.id));
  if (!old) return bad(res, GONE, 404);
  const { error } = await admin.from(table).delete().eq('id', old.id).eq('company_id', req.company.id);
  if (error) throw error;
  if (old.image_path) await removeFiles(old.image_path);
  res.json({ ok: true });
});

export default r;
