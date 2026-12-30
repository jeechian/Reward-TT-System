import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { admin, anon } from '../supabase.js';
import { requireAuth, loadCompany, requireAdmin, requirePerm, PERMS, setSession } from '../session.js';
import { generatePassword } from '../password.js';
import { placeInTemplate, plainPhoto } from '../image.js';
import { store, removeFiles, readImage, download, saveUpload } from '../storage.js';
import templateRoutes, { LANGS, findTemplate } from './templates.js';
import { checkBotUrl, normalizeBotUrl, testBot, syncCommunities, addChannelManually, isTelegram } from '../sender.js';

const r = Router();
r.use(requireAuth, loadCompany);

const bad = (res, error, status = 400) => res.status(status).json({ error });
const isUuid = (v) => /^[0-9a-f-]{36}$/i.test(String(v));
const MAX_TEXT = 1024; // Telegram's limit for text under a photo
async function signedUrl(path) {
  if (!path) return null;
  const { data } = await store().createSignedUrl(path, 3600);
  return data?.signedUrl || null;
}

// ---------- account ----------
r.get('/me', async (req, res) => {
  res.json({ email: req.user.email, is_admin: req.isAdmin, can: req.can });
});

// ---------- users (admin only) ----------
r.get('/users', requireAdmin, async (req, res) => {
  const { data, error } = await admin.from('profiles').select(`id,email,is_admin,created_at,${PERMS.join(',')}`)
    .eq('company_id', req.company.id).order('created_at');
  if (error) throw error;
  res.json({ users: data.map((u) => ({ ...u, is_me: u.id === req.user.id })) });
});

// The password is returned once and never stored in readable form.
r.post('/users', requireAdmin, async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return bad(res, 'Enter a valid email address.');
  const password = generatePassword();
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error?.code === 'email_exists') return bad(res, 'This email already has an account.', 409);
  if (error) return bad(res, error.message);
  // New users join the admin's company.
  const { error: cErr } = await admin.from('profiles').update({ company_id: req.company.id }).eq('id', data.user.id);
  if (cErr) {
    await admin.auth.admin.deleteUser(data.user.id);
    throw cErr;
  }
  res.status(201).json({ email, password });
});

// Change what a user may do: any of PERMS and / or is_admin, as true or false.
r.patch('/users/:id', requireAdmin, async (req, res) => {
  if (!isUuid(req.params.id)) return bad(res, 'User not found.', 404);
  const patch = {};
  for (const k of [...PERMS, 'is_admin']) if (typeof req.body[k] === 'boolean') patch[k] = req.body[k];
  if (!Object.keys(patch).length) return bad(res, 'Nothing to change.');
  // Nobody can remove their own admin rights, so a company always keeps an admin.
  if ('is_admin' in patch && req.params.id === req.user.id) return bad(res, 'You cannot change your own admin rights.', 403);
  const { data, error } = await admin.from('profiles').update(patch)
    .eq('id', req.params.id).eq('company_id', req.company.id).select('id').maybeSingle();
  if (error) throw error;
  if (!data) return bad(res, 'User not found.', 404);
  res.json({ ok: true });
});

// Lost password: make a new one. Admin accounts are protected.
r.post('/users/:id/password', requireAdmin, async (req, res) => {
  if (!isUuid(req.params.id)) return bad(res, 'User not found.', 404);
  const { data: user } = await admin.from('profiles').select('email,is_admin')
    .eq('id', req.params.id).eq('company_id', req.company.id).maybeSingle();
  if (!user) return bad(res, 'User not found.', 404);
  if (user.is_admin) return bad(res, 'Admins change their own password on the Account page.', 403);
  const password = generatePassword();
  const { error } = await admin.auth.admin.updateUserById(req.params.id, { password });
  if (error) return bad(res, error.message);
  res.json({ email: user.email, password });
});

// Change password while signed in: current password + new password.
r.post('/password', async (req, res) => {
  const current = String(req.body.current || '');
  const next = String(req.body.next || '');
  if (next.length < 8) return bad(res, 'New password must be at least 8 characters.');
  if (next === current) return bad(res, 'New password must be different from the current one.');

  const check = anon();
  const { error } = await check.auth.signInWithPassword({ email: req.user.email, password: current });
  if (error) return bad(res, 'Current password is wrong.', 401);
  await check.auth.signOut();

  const { error: uErr } = await admin.auth.admin.updateUserById(req.user.id, { password: next });
  if (uErr) return bad(res, uErr.message);
  // Supabase ends existing sessions on a password change: sign in again so the user stays in.
  const { data, error: sErr } = await anon().auth.signInWithPassword({ email: req.user.email, password: next });
  if (!sErr && data.session) setSession(res, data.session);
  res.json({ ok: true });
});

// Delete a user with their unfinished uploads. Their scheduled and sent posts
// stay, because they belong to the company. Admin accounts are protected, so nobody gets locked out.
r.delete('/users/:id', requireAdmin, async (req, res) => {
  if (!isUuid(req.params.id)) return bad(res, 'User not found.', 404);
  const [{ data: user, error: pErr }, { data: drafts, error: dErr }] = await Promise.all([
    admin.from('profiles').select('is_admin').eq('id', req.params.id).eq('company_id', req.company.id).maybeSingle(),
    admin.from('drafts').select('source_path,image_path').eq('user_id', req.params.id),
  ]);
  if (pErr || dErr) throw pErr || dErr;
  if (!user) return bad(res, 'User not found.', 404);
  if (user.is_admin) return bad(res, 'Admin accounts cannot be deleted here.', 403);
  const { error } = await admin.auth.admin.deleteUser(req.params.id);
  if (error) return bad(res, error.message);
  const files = drafts.flatMap((d) => [d.source_path, d.image_path]).filter(Boolean);
  if (files.length) await removeFiles(...files);
  res.json({ ok: true });
});

// ---------- bots ----------
// Bots belong to the company: users with can_manage_bots manage them, the others can post
// with them. Only the first group ever receives the bot token (api_url).
async function readBot(body) {
  const name = String(body.name || '').trim();
  const api_url = normalizeBotUrl(body.api_url);
  if (!name || name.length > 60) throw new Error('Give the bot a name (up to 60 characters).');
  if (!api_url) throw new Error('Enter the bot token or HTTP API URL.');
  if (api_url.length > 500) throw new Error('The API URL is too long.');
  await checkBotUrl(api_url);
  return { name, api_url };
}

r.get('/bots', async (req, res) => {
  const [{ data: bots, error }, { data: queued }] = await Promise.all([
    admin.from('bots')
      .select('id,name,type,api_url,is_active,communities_synced_at,created_at,updated_at,bot_communities(chat_id,title,type,joined_at)')
      .eq('company_id', req.company.id).order('created_at'),
    admin.from('posts').select('bot_id').eq('company_id', req.company.id).eq('status', 'pending'),
  ]);
  if (error) throw error;
  const counts = {};
  for (const p of queued || []) counts[p.bot_id] = (counts[p.bot_id] || 0) + 1;
  res.json({
    bots: bots.map(({ bot_communities, api_url, ...b }) => ({
      ...b,
      ...(req.can.can_manage_bots ? { api_url } : {}),
      telegram: isTelegram(api_url),
      communities: bot_communities || [],
      queued: counts[b.id] || 0,
    })),
  });
});

r.post('/bots/test', requirePerm('can_manage_bots'), async (req, res) => {
  try {
    const bot = await readBot({ name: 'test', ...req.body });
    res.json({ ok: true, message: await testBot(bot) });
  } catch (e) {
    bad(res, e.message);
  }
});

// Look for new groups / channels the bot was added to (Telegram), right now.
r.post('/bots/:id/refresh', requirePerm('can_add_channels', 'can_manage_bots'), async (req, res) => {
  if (!isUuid(req.params.id)) return bad(res, 'Bot not found.', 404);
  const { data: bot } = await admin.from('bots').select('id,name,api_url,tg_update_offset')
    .eq('id', req.params.id).eq('company_id', req.company.id).maybeSingle();
  if (!bot) return bad(res, 'Bot not found.', 404);
  if (!isTelegram(bot.api_url)) return bad(res, 'Only Telegram bots list their channels here. Your webhook shares posts itself.');
  try {
    await syncCommunities(bot);
    const { count } = await admin.from('bot_communities').select('id', { count: 'exact', head: true }).eq('bot_id', bot.id);
    res.json({ ok: true, count: count || 0 });
  } catch (e) {
    bad(res, e.message);
  }
});

// Add a channel by @username / t.me link / ID (for channels joined long ago).
r.post('/bots/:id/channels', requirePerm('can_add_channels', 'can_manage_bots'), async (req, res) => {
  if (!isUuid(req.params.id)) return bad(res, 'Bot not found.', 404);
  const { data: bot } = await admin.from('bots').select('id,api_url')
    .eq('id', req.params.id).eq('company_id', req.company.id).maybeSingle();
  if (!bot) return bad(res, 'Bot not found.', 404);
  try {
    res.json({ ok: true, channel: await addChannelManually(bot, req.body.channel) });
  } catch (e) {
    bad(res, e.message);
  }
});

// Stop posting to one channel (the bot stays in it on Telegram).
r.delete('/bots/:id/channels/:chatId', requirePerm('can_manage_bots'), async (req, res) => {
  if (!isUuid(req.params.id)) return bad(res, 'Bot not found.', 404);
  const { data: bot } = await admin.from('bots').select('id').eq('id', req.params.id).eq('company_id', req.company.id).maybeSingle();
  if (!bot) return bad(res, 'Bot not found.', 404);
  await admin.from('bot_communities').delete().eq('bot_id', bot.id).eq('chat_id', String(req.params.chatId));
  res.json({ ok: true });
});

r.post('/bots', requirePerm('can_manage_bots'), async (req, res) => {
  let fields;
  try {
    fields = await readBot(req.body);
  } catch (e) {
    return bad(res, e.message);
  }
  const { data, error } = await admin.from('bots')
    .insert({ ...fields, type: 'schedule', company_id: req.company.id, user_id: req.user.id }).select().single();
  if (error) throw error;
  res.status(201).json({ bot: data });
});

r.put('/bots/:id', requirePerm('can_manage_bots'), async (req, res) => {
  if (!isUuid(req.params.id)) return bad(res, 'Bot not found.', 404);
  let fields;
  try {
    fields = await readBot(req.body);
  } catch (e) {
    return bad(res, e.message);
  }
  const { data: old } = await admin.from('bots').select('api_url')
    .eq('id', req.params.id).eq('company_id', req.company.id).maybeSingle();
  if (!old) return bad(res, 'Bot not found.', 404);
  const changedBot = old.api_url !== fields.api_url;
  const { data, error } = await admin.from('bots')
    .update(changedBot ? { ...fields, tg_update_offset: 0, communities_synced_at: null } : fields)
    .eq('id', req.params.id).eq('company_id', req.company.id).select().maybeSingle();
  if (error) throw error;
  if (!data) return bad(res, 'Bot not found.', 404);
  // A different bot URL = a different bot: forget the old bot's communities.
  if (changedBot) await admin.from('bot_communities').delete().eq('bot_id', data.id);
  res.json({ bot: data });
});

r.delete('/bots/:id', requirePerm('can_manage_bots'), async (req, res) => {
  if (!isUuid(req.params.id)) return bad(res, 'Bot not found.', 404);
  const { count } = await admin.from('posts').select('id', { count: 'exact', head: true })
    .eq('bot_id', req.params.id).in('status', ['pending', 'sending']);
  if (count) return bad(res, `This bot has ${count} scheduled post${count > 1 ? 's' : ''}. Delete them first.`, 409);
  const { error } = await admin.from('bots').delete().eq('id', req.params.id).eq('company_id', req.company.id);
  if (error) throw error;
  res.json({ ok: true });
});

// ---------- posts ----------
// Posts belong to the company: every user in it sees the same list and history, and users with
// can_delete_posts can delete any scheduled post.
r.get('/posts', async (req, res) => {
  const history = req.query.status === 'history';
  let q = admin.from('posts')
    .select('id,user_id,copyright,scheduled_at,status,sent_at,delivered_to,error,attempts,bot_id,bots(name,api_url,bot_communities(title))')
    .eq('company_id', req.company.id);
  q = history
    ? q.in('status', ['sent', 'failed']).order('scheduled_at', { ascending: false })
    : q.in('status', ['pending', 'sending']).order('scheduled_at');
  const { data, error } = await q.limit(200);
  if (error) throw error;

  const emails = {};
  if (data.length) {
    const { data: people } = await admin.from('profiles').select('id,email')
      .in('id', [...new Set(data.map((p) => p.user_id).filter(Boolean))]);
    for (const u of people || []) emails[u.id] = u.email;
  }
  res.json({
    posts: data.map(({ bots, user_id, ...p }) => ({
      ...p,
      created_by: emails[user_id] || 'deleted user',
      bot: bots && {
        name: bots.name,
        telegram: isTelegram(bots.api_url),
        communities: (bots.bot_communities || []).map((c) => c.title).filter(Boolean),
      },
    })),
    keep_ms: config.keepMs,
  });
});

r.use('/templates', templateRoutes);

// Step 1: the browser sends the (already resized) photo to OUR site, which stores it.
// Same address as the page, so nothing blocks it, and it fits Vercel's 4.5 MB request limit.
r.post('/drafts', requirePerm('can_schedule'), readImage, async (req, res) => {
  const path = await saveUpload(req, req.user.id);
  if (!path) return bad(res, 'Choose an image.');
  const { data, error } = await admin.from('drafts').insert({ user_id: req.user.id, source_path: path }).select('id').single();
  if (error) {
    await removeFiles(path);
    throw error;
  }
  res.status(201).json({ id: data.id });
});

// Step 2: put the photo into the chosen image template.
const DRAFT_GONE = 'This upload has expired. Please choose the image again.';
r.post('/drafts/:id/generate', requirePerm('can_schedule'), async (req, res) => {
  if (!isUuid(req.params.id)) return bad(res, DRAFT_GONE, 404);
  const plain = req.body.template_id === 'none';
  const template = plain ? { id: 'none' } : await findTemplate('image_templates', req.body.template_id, req.company.id);
  if (!template) return bad(res, 'This template was removed. Choose another one.');
  const { data: draft, error } = await admin.from('drafts').select('id,source_path,image_path')
    .eq('id', req.params.id).eq('user_id', req.user.id).maybeSingle();
  if (error) throw error;
  if (!draft) return bad(res, DRAFT_GONE, 404);

  const [photo, frame] = await Promise.all([download(draft.source_path), plain ? null : download(template.image_path)]);
  let image;
  try {
    image = plain ? await plainPhoto(photo) : await placeInTemplate({ photo, template: frame, space: template });
  } catch (e) {
    console.warn('[generate]', e.message);
    return bad(res, /^This photo/.test(e.message) ? e.message : 'Could not make the image. Try another photo or template.', 422);
  }

  const path = `${req.user.id}/${randomUUID()}.jpg`;
  const { error: upErr } = await store().upload(path, image, { contentType: 'image/jpeg', upsert: false });
  if (upErr) throw upErr;
  const { data: saved } = await admin.from('drafts').update({ image_path: path, template_id: template.id })
    .eq('id', draft.id).select('id').maybeSingle();
  if (!saved) {
    await removeFiles(path);
    return bad(res, DRAFT_GONE, 404);
  }
  if (draft.image_path) await removeFiles(draft.image_path); // image from the previous template
  res.json({ image_url: await signedUrl(path) });
});

// Step 3: schedule. copyright = { en, zh, ms }; leave a language out to not send it. no_text: true = image only.
r.post('/posts', requirePerm('can_schedule'), async (req, res) => {
  const texts = req.body.copyright && typeof req.body.copyright === 'object' ? req.body.copyright : {};
  const copyright = LANGS.map((l) => String(texts[l] ?? '').trim()).filter(Boolean).join('\n\n');
  const when = new Date(String(req.body.scheduled_at || ''));
  const botId = String(req.body.bot_id || '');
  const draftId = String(req.body.draft_id || '');
  if (!isUuid(draftId)) return bad(res, 'Upload an image and choose a template first.');
  if (!copyright && req.body.no_text !== true) return bad(res, 'Add the copyright text in at least one language.');
  if (copyright.length > MAX_TEXT) return bad(res, `The text is too long: ${copyright.length} of ${MAX_TEXT} characters.`);
  if (Number.isNaN(when.getTime())) return bad(res, 'Pick a date and time.');
  if (when.getTime() < Date.now() - 60_000) return bad(res, 'Pick a time in the future.');
  if (!isUuid(botId)) return bad(res, 'Choose a bot.');

  const { data: bot } = await admin.from('bots').select('id').eq('id', botId).eq('company_id', req.company.id).maybeSingle();
  if (!bot) return bad(res, 'This bot was removed. Choose another one.');

  // Take the draft out first, so a double click can never schedule it twice.
  const { data: draft, error: dErr } = await admin.from('drafts').delete()
    .eq('id', draftId).eq('user_id', req.user.id).not('image_path', 'is', null)
    .select('*').maybeSingle();
  if (dErr) throw dErr;
  if (!draft) return bad(res, 'This image was already scheduled or has expired. Please choose it again.', 409);

  const { data, error } = await admin.from('posts').insert({
    company_id: req.company.id, user_id: req.user.id, bot_id: bot.id, template_id: draft.template_id, image_path: draft.image_path,
    copyright, scheduled_at: when.toISOString(),
  }).select('id,scheduled_at').single();
  if (error) {
    await admin.from('drafts').insert(draft); // put it back so the user can try again
    throw error;
  }
  await removeFiles(draft.source_path);
  res.status(201).json({ post: data });
});

// The image of one waiting post, only when somebody presses View. Lists never include
// images: loading them again and again used up the Supabase download limit (egress).
r.get('/posts/:id/image', async (req, res) => {
  if (!isUuid(req.params.id)) return bad(res, 'Post not found.', 404);
  const { data, error } = await admin.from('posts').select('image_path')
    .eq('id', req.params.id).eq('company_id', req.company.id).in('status', ['pending', 'sending']).maybeSingle();
  if (error) throw error;
  if (!data) return bad(res, 'This post was already sent, so its image is gone.', 404);
  const bucket = admin.storage.from(config.bucket);
  const { data: file, error: fErr } = await bucket.download(data.image_path);
  if (fErr) return bad(res, 'The image could not be loaded.', 404);
  // Vercel cannot answer with more than 4.5 MB: send the browser to the file itself.
  if (file.size > 4.3 * 1024 * 1024) {
    const { data: signed } = await bucket.createSignedUrl(data.image_path, 3600);
    return signed?.signedUrl ? res.redirect(signed.signedUrl) : bad(res, 'The image could not be loaded.', 404);
  }
  // The image of a post never changes, so the browser keeps it and View shows that copy first.
  // private = only this person's browser. Signing out clears it (see /auth/logout).
  res.set('Cache-Control', 'private, max-age=2592000, immutable');
  res.type(data.image_path.split('.').pop()).send(Buffer.from(await file.arrayBuffer()));
});

// Only posts that have not been sent can be deleted by the user.
r.delete('/posts/:id', requirePerm('can_delete_posts'), async (req, res) => {
  if (!isUuid(req.params.id)) return bad(res, 'Post not found.', 404);
  const { data, error } = await admin.from('posts').delete()
    .eq('id', req.params.id).eq('company_id', req.company.id).eq('status', 'pending')
    .select('image_path').maybeSingle();
  if (error) throw error;
  if (!data) return bad(res, 'This post was already sent or no longer exists.', 409);
  await admin.storage.from(config.bucket).remove([data.image_path]);
  res.json({ ok: true });
});

export default r;
