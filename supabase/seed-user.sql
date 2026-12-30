-- TT Schedule: create the first user (admin). Run AFTER schema.sql, in the NEW project.
-- Change the email and password below first.
-- If the email already exists, it gets this password and becomes admin. Nothing is deleted.

create extension if not exists pgcrypto with schema extensions;

do $$
declare
  v_email    text := lower('you@example.com');  -- <- your real email
  v_password text := 'CHANGE-ME';               -- <- at least 8 characters
  v_uid      uuid;
begin
  if to_regclass('public.drafts') is null then
    raise exception 'Run schema.sql first, in the NEW Supabase project (not Daily system).';
  end if;
  if v_email = 'you@example.com' or v_password = 'CHANGE-ME' or char_length(v_password) < 8 then
    raise exception 'Change the email and password at the top first (password: at least 8 characters).';
  end if;

  select id into v_uid from auth.users where email = v_email;

  if v_uid is not null then
    update auth.users
      set encrypted_password = extensions.crypt(v_password, extensions.gen_salt('bf')),
          email_confirmed_at = coalesce(email_confirmed_at, now())
      where id = v_uid;
  else
    v_uid := gen_random_uuid();
    insert into auth.users (
      instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
      confirmation_token, recovery_token, email_change_token_new, email_change
    ) values (
      '00000000-0000-0000-0000-000000000000', v_uid, 'authenticated', 'authenticated',
      v_email, extensions.crypt(v_password, extensions.gen_salt('bf')), now(),
      '{"provider":"email","providers":["email"]}', '{}', now(), now(),
      '', '', '', ''
    );
    insert into auth.identities (
      id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at
    ) values (
      gen_random_uuid(), v_uid, v_uid::text,
      jsonb_build_object('sub', v_uid::text, 'email', v_email, 'email_verified', true),
      'email', now(), now(), now()
    );
  end if;

  update public.profiles set is_admin = true where id = v_uid;
end $$;
