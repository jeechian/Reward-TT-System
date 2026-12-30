-- Reward TT System: run in the NEW Supabase project > SQL Editor.
-- Safe to run again: it only creates what is missing and never deletes data.

-- Stop if this is the Daily system project by mistake.
do $$
begin
  if to_regclass('public.posts') is not null and not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'posts' and column_name = 'template_id'
  ) then
    raise exception 'This looks like the Daily system database. Open the NEW Supabase project and run it there.';
  end if;
end $$;

-- ---------- companies ----------
-- One company for now. Users, bots and posts belong to it, so more can be added later.
create table if not exists public.companies (
  id uuid primary key default gen_random_uuid(),
  name text not null default 'My company',
  created_at timestamptz not null default now()
);
insert into public.companies (name) select 'My company' where not exists (select 1 from public.companies);

-- ---------- profiles (one per auth user) ----------
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text,
  is_admin boolean not null default false,  -- admins manage users and can do everything
  created_at timestamptz not null default now()
);
alter table public.profiles add column if not exists company_id uuid references public.companies (id);
-- What a partner may do. Admins may do everything. Set on the Users page.
alter table public.profiles add column if not exists can_schedule boolean not null default true;
alter table public.profiles add column if not exists can_delete_posts boolean not null default true;
alter table public.profiles add column if not exists can_add_channels boolean not null default true;
alter table public.profiles add column if not exists can_manage_bots boolean not null default false;
alter table public.profiles add column if not exists can_manage_templates boolean not null default false;

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- Joins the first company. (The app moves users it creates to the admin's company.)
  insert into public.profiles (id, email, company_id)
  values (new.id, new.email, (select id from public.companies order by created_at limit 1))
  on conflict do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- users that existed before this script
insert into public.profiles (id, email, company_id)
select id, email, (select id from public.companies order by created_at limit 1) from auth.users
on conflict do nothing;
update public.profiles set company_id = (select id from public.companies order by created_at limit 1) where company_id is null;
alter table public.profiles alter column company_id set not null;

-- ---------- bots (shared by the company, managed by admins) ----------
create table if not exists public.bots (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users (id) on delete set null,  -- the admin who added it
  name text not null check (char_length(name) between 1 and 60),
  type text not null default 'schedule' check (type = 'schedule'),
  api_url text not null check (char_length(api_url) <= 500),
  is_active boolean not null default true,
  tg_update_offset bigint not null default 0,  -- Telegram getUpdates position
  communities_synced_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists bots_user_idx on public.bots (user_id);
-- Databases made with an earlier version of this file: only the schedule bot type is left.
alter table public.bots drop constraint if exists bots_type_check;
alter table public.bots add constraint bots_type_check check (type = 'schedule');
alter table public.bots add column if not exists company_id uuid references public.companies (id);
update public.bots set company_id = (select id from public.companies order by created_at limit 1) where company_id is null;
alter table public.bots alter column company_id set not null;
create index if not exists bots_company_idx on public.bots (company_id);
-- Databases made with the first version of this file: a shared bot must survive its creator.
alter table public.bots alter column user_id drop not null;
alter table public.bots drop constraint if exists bots_user_id_fkey;
alter table public.bots add constraint bots_user_id_fkey
  foreign key (user_id) references auth.users (id) on delete set null;

create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

drop trigger if exists bots_touch on public.bots;
create trigger bots_touch before update on public.bots
  for each row execute function public.touch_updated_at();

-- ---------- bot_communities: every channel a bot is in ----------
create table if not exists public.bot_communities (
  id uuid primary key default gen_random_uuid(),
  bot_id uuid not null references public.bots (id) on delete cascade,
  chat_id text not null,
  title text,
  type text,  -- group | supergroup | channel
  joined_at timestamptz not null default now(),
  unique (bot_id, chat_id)
);

-- ---------- drafts: uploaded, but not scheduled yet ----------
-- Becomes a post when scheduled. Unused drafts are deleted after 1 day.
create table if not exists public.drafts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  source_path text not null,  -- the photo the user uploaded
  image_path text,            -- the image made from the template
  template_id text,
  created_at timestamptz not null default now()
);
create index if not exists drafts_created_idx on public.drafts (created_at);

-- ---------- posts (shared by the company) ----------
-- Deleted, with the image file, 3 days after sending.
create table if not exists public.posts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users (id) on delete set null,  -- who created it
  bot_id uuid references public.bots (id) on delete set null,
  template_id text not null,  -- 'none' = no template
  image_path text not null,
  copyright text not null check (char_length(copyright) <= 1024),  -- final text, all chosen languages; empty = image only
  scheduled_at timestamptz not null,
  status text not null default 'pending'
    check (status in ('pending', 'sending', 'sent', 'failed')),
  sent_at timestamptz,
  delivered_to int not null default 0,
  error text,
  attempts int not null default 0,
  claimed_at timestamptz,
  created_at timestamptz not null default now()
);
-- Databases made with an earlier version of this file: a post may have no text.
alter table public.posts drop constraint if exists posts_copyright_check;
alter table public.posts add constraint posts_copyright_check check (char_length(copyright) <= 1024);
create index if not exists posts_due_idx on public.posts (status, scheduled_at);
create index if not exists posts_user_idx on public.posts (user_id, status);
alter table public.posts add column if not exists company_id uuid references public.companies (id);
update public.posts set company_id = (select id from public.companies order by created_at limit 1) where company_id is null;
alter table public.posts alter column company_id set not null;
create index if not exists posts_company_idx on public.posts (company_id);
-- Same upgrade as bots: a shared post must survive its creator.
alter table public.posts alter column user_id drop not null;
alter table public.posts drop constraint if exists posts_user_id_fkey;
alter table public.posts add constraint posts_user_id_fkey
  foreign key (user_id) references auth.users (id) on delete set null;

-- ---------- templates (shared by the company) ----------
create table if not exists public.image_templates (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  image_path text not null,
  -- the empty space for the photo (found by the app), as fractions (0 to 1) of the template's width and height
  x real not null, y real not null, w real not null, h real not null,
  created_at timestamptz not null default now()
);
create index if not exists image_templates_company_idx on public.image_templates (company_id);

-- Text per language; null = not offered. An empty box is written as [[its name]].
create table if not exists public.copyright_templates (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  en text, zh text, ms text,
  created_at timestamptz not null default now(),
  check (coalesce(en, zh, ms) is not null)
);
create index if not exists copyright_templates_company_idx on public.copyright_templates (company_id);

-- ---------- access ----------
-- Only our server (service role key) may touch these tables. Row level security is on
-- with no policies, so nobody can read them, or make themselves admin, any other way.
alter table public.companies enable row level security;
alter table public.profiles enable row level security;
alter table public.bots enable row level security;
alter table public.bot_communities enable row level security;
alter table public.drafts enable row level security;
alter table public.posts enable row level security;
alter table public.image_templates enable row level security;
alter table public.copyright_templates enable row level security;
grant usage on schema public to service_role;
grant all on public.companies, public.profiles, public.bots, public.bot_communities, public.drafts, public.posts,
  public.image_templates, public.copyright_templates to service_role;

-- ---------- storage bucket for images (private) ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('post-images', 'post-images', false, 10485760, array['image/jpeg', 'image/png'])
on conflict (id) do nothing;
