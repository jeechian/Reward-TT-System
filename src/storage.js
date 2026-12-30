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
// Saves the request's image in a folder. Returns its path, or null if it is not an image.
export async function saveUpload(req, folder) {
  const type = String(req.get('Content-Type') || '').split(';')[0];
  if (!EXT[type] || !hasImage(req)) return null;
  const path = `${folder}/${randomUUID()}.${EXT[type]}`;
  const { error } = await store().upload(path, req.body, { contentType: type, upsert: false });
  if (error) throw error;
  return path;
}
