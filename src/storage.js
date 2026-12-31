// Image files in the private storage bucket.
import express from 'express';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { admin } from './supabase.js';

const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png' };
export const store = () => admin.storage.from(config.bucket);
export const removeFiles = (...paths) => store().remove(paths.filter(Boolean));
export const readImage = express.raw({ type: Object.keys(EXT), limit: '4mb' });
export const hasImage = (req) => Buffer.isBuffer(req.body) && req.body.length > 0;

export async function download(path) {
  const { data, error } = await store().download(path);
  if (error) throw new Error(`Could not read ${path}: ${error.message}`);
  return Buffer.from(await data.arrayBuffer());
}
// Answers with an image that never changes at its address, so the browser keeps it for 30 days
// and shows that copy first. private = only this person's browser. Signing out clears it
// (see /auth/logout). keep = false: show it, but do not keep it.
export async function sendImage(res, path, keep = true) {
  const { data: file, error } = await store().download(path);
  if (error) return res.status(404).json({ error: 'The image could not be loaded.' });
  // Vercel cannot answer with more than 4.5 MB: send the browser to the file itself.
  if (file.size > 4.3 * 1024 * 1024) {
    const { data: signed } = await store().createSignedUrl(path, 3600);
    return signed?.signedUrl ? res.redirect(signed.signedUrl) : res.status(404).json({ error: 'The image could not be loaded.' });
  }
  res.set('Cache-Control', keep ? 'private, max-age=2592000, immutable' : 'no-store');
  res.type(path.split('.').pop()).send(Buffer.from(await file.arrayBuffer()));
}
// Saves the request's image in a folder. Returns its path, or null if it is not an image.
export async function saveUpload(req, folder) {
  const type = String(req.get('Content-Type') || '').split(';')[0];
  if (!EXT[type] || !hasImage(req)) return null;
  const path = `${folder}/${randomUUID()}.${EXT[type]}`;
  const { error } = await store().upload(path, req.body, { contentType: type, upsert: false });
  if (error) throw error;
  return path;
}
