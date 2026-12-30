import { config } from './config.js';
import { admin, anon } from './supabase.js';

const base = { httpOnly: true, sameSite: 'lax', secure: config.secureCookies, path: '/' };

export function setSession(res, session) {
  res.cookie('tt_at', session.access_token, { ...base, maxAge: (session.expires_in || 3600) * 1000 });
  res.cookie('tt_rt', session.refresh_token, { ...base, maxAge: 30 * 24 * 3600 * 1000 });
}

export function clearSession(res) {
  res.clearCookie('tt_at', base);
  res.clearCookie('tt_rt', base);
}

// Returns { user, access_token, refresh_token } or null. Refreshes expired tokens.
export async function currentSession(req, res) {
  const at = req.cookies.tt_at;
  const rt = req.cookies.tt_rt;
  if (at) {
    const { data, error } = await admin.auth.getUser(at);
    if (!error && data.user) return { user: data.user, access_token: at, refresh_token: rt };
  }
  if (rt) {
    const { data, error } = await anon().auth.refreshSession({ refresh_token: rt });
    if (!error && data.session) {
      setSession(res, data.session);
      return {
        user: data.session.user,
        access_token: data.session.access_token,
        refresh_token: data.session.refresh_token,
      };
    }
  }
  return null;
}

export async function requireAuth(req, res, next) {
  const s = await currentSession(req, res);
  if (!s) {
    clearSession(res);
    return res.status(401).json({ error: 'Please sign in again.' });
  }
  req.user = s.user;
  req.session = s;
  next();
}

// Partner permissions (columns in profiles). Admins always have all of them.
export const PERMS = ['can_schedule', 'can_delete_posts', 'can_add_channels', 'can_manage_bots', 'can_manage_templates'];

// Use after requireAuth. Loads the user's company: everything except uploads in
// progress belongs to the company, so queries must filter by req.company.id.
export async function loadCompany(req, res, next) {
  const { data, error } = await admin.from('profiles')
    .select(`is_admin,${PERMS.join(',')},companies(id)`).eq('id', req.user.id).maybeSingle();
  if (error) throw error;
  if (!data?.companies) return res.status(403).json({ error: 'Your account is not linked to a company. Ask your admin.' });
  req.isAdmin = data.is_admin;
  req.can = Object.fromEntries(PERMS.map((p) => [p, data.is_admin || data[p] === true]));
  req.company = data.companies;
  next();
}

// Use after loadCompany.
export function requireAdmin(req, res, next) {
  if (!req.isAdmin) return res.status(403).json({ error: 'Only an admin can do this.' });
  next();
}

// Use after loadCompany: the user needs at least one of these permissions.
export const requirePerm = (...perms) => (req, res, next) => {
  if (!perms.some((p) => req.can[p])) return res.status(403).json({ error: 'You do not have permission to do this. Ask your admin.' });
  next();
};
