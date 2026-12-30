# Reward TT System

Upload an image → choose an image template → choose a copyright template and fill in its empty boxes
(or change the text for this post) → choose a bot → it posts to every channel
the bot is in, at the time you set. Images are deleted right after sending, and the text 3 days later.

Same base as Daily system, but a separate project: own code, database, website and Telegram bot.

## Set up

1. **Supabase:** create a **new** project. In **SQL Editor** run `supabase/schema.sql`. Then change the
   email and password at the top of `supabase/seed-user.sql` and run it. That is the first admin.
2. Fill in the three `SUPABASE_...` values in `.env` (**Project Settings → API**).
3. Check and start:
   ```bash
   npm install
   npm run check:db
   npm run dev        # http://localhost:3001
   ```
4. **Telegram:** create a **new bot** with @BotFather. Do not reuse the Daily system bot: two systems
   reading the same bot clash, and channels go missing.

   The admin adds it once on the **Bots** page; every user can then post with it.

## Put it live (Vercel)

1. Push this folder to a new GitHub repo and import it in Vercel.
2. Environment variables: copy the ones in `.env`, but set `APP_URL=https://your-site.vercel.app`
   (no `/reset`) and `SECURE_COOKIES=true`. `PORT` is not needed.
3. **Supabase → Authentication → URL Configuration:** Site URL = `https://your-site.vercel.app`,
   Redirect URLs = `https://your-site.vercel.app/reset`.
4. Put your address in `supabase/cron.sql` and run it in the SQL Editor.
5. Stop `npm run dev` on your computer once the site is live, so two copies don't use the bot at once.

Run `npm run build:css` before committing style changes.

## Templates

Made on the **Templates** page and shared by the company.

- **Image template:** a PNG with a see-through (transparent) space. The app finds the space and puts the photo
  behind the template, so decorations lie over the photo. If the photo has another shape than the space, the
  template is stretched to fit (`src/image.js`). When uploading, the user can choose a part of the photo.
- **Copyright template:** text in 1 to 3 languages. `[[Price]]` in the text is an empty box called Price.
- When scheduling, both can also be **None** (plain photo / no text), and the text can be **Custom** (written from scratch).

## Who can do what

All users belong to one company and share its templates, bots, channels, scheduled posts and history.
Admins can do everything. For each partner, an admin ticks what they may do on the **Users** page:

| Permission | New partner |
|---|---|
| Schedule posts | on |
| Delete scheduled posts | on |
| Add or refresh channels | on |
| Manage bots (also sees the bot token) | off |
| Manage templates | off |

Only admins add, delete and change users. Deleting a user keeps the posts they scheduled.

Users, bots and posts carry a `company_id`, so more companies can be added later. There is no page
for that yet.

## Limits

- Text: 1024 characters in total for all ticked languages (Telegram's limit under a photo).
- Photos: any size; the browser shrinks them to 2560 px, and the finished image is about 1280 px.
- Uploads that are never scheduled are deleted after 1 day.
