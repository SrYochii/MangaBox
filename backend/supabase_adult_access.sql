-- MangaBox: códigos de activación para acceso restringido.
-- Ejecutar en el SQL Editor del proyecto Supabase.
-- No guarda la edad declarada ni el código en texto plano.

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.adult_activation_codes (
  id uuid primary key default gen_random_uuid(),
  code_hash text not null unique,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  redeemed_at timestamptz,
  redeemed_installation_id text
);

create table if not exists public.adult_activation_attempts (
  installation_id text primary key,
  attempts integer not null default 0,
  window_started_at timestamptz not null default now()
);

alter table public.adult_activation_codes enable row level security;
alter table public.adult_activation_attempts enable row level security;
revoke all on public.adult_activation_codes from anon, authenticated;
revoke all on public.adult_activation_attempts from anon, authenticated;

create or replace function public.redeem_adult_activation_code(
  p_age integer,
  p_code text,
  p_installation_id text
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_hash text;
  v_code_id uuid;
  v_attempts integer;
begin
  if p_age is null or p_age < 18 or p_age > 120 or p_code is null or length(trim(p_code)) < 8
     or p_installation_id is null or length(trim(p_installation_id)) < 8 then
    return false;
  end if;

  -- Límite básico de intentos por instalación: 10 cada 24 horas.
  insert into public.adult_activation_attempts as existing_attempts(installation_id, attempts, window_started_at)
  values (p_installation_id, 1, now())
  on conflict (installation_id) do update
    set attempts = case
          when existing_attempts.window_started_at < now() - interval '24 hours' then 1
          else existing_attempts.attempts + 1
        end,
        window_started_at = case
          when existing_attempts.window_started_at < now() - interval '24 hours' then now()
          else existing_attempts.window_started_at
        end;

  select attempts into v_attempts
  from public.adult_activation_attempts
  where installation_id = p_installation_id;
  if v_attempts > 10 then
    return false;
  end if;

  v_hash := encode(extensions.digest(upper(trim(p_code)), 'sha256'), 'hex');

  select id into v_code_id
  from public.adult_activation_codes
  where code_hash = v_hash
    and is_active = true
    and (expires_at is null or expires_at > now())
    and (redeemed_at is null or redeemed_installation_id = p_installation_id)
  for update;

  if v_code_id is null then
    return false;
  end if;

  update public.adult_activation_codes
  set redeemed_at = coalesce(redeemed_at, now()),
      redeemed_installation_id = coalesce(redeemed_installation_id, p_installation_id)
  where id = v_code_id;

  return true;
end;
$$;

revoke all on function public.redeem_adult_activation_code(integer, text, text) from public;
grant execute on function public.redeem_adult_activation_code(integer, text, text) to anon, authenticated;

-- Genera códigos de una sola instalación y devuelve el texto plano únicamente en esta ejecución.
-- Solo roles administrativos deben poder ejecutarla.
create or replace function public.generate_adult_activation_codes(p_count integer default 10)
returns table (activation_code text)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_code text;
  v_i integer;
begin
  if p_count is null or p_count < 1 or p_count > 100 then
    raise exception 'Cantidad permitida: 1 a 100';
  end if;
  for v_i in 1..p_count loop
    v_code := 'MBOX18-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 16));
    insert into public.adult_activation_codes(code_hash)
    values (encode(extensions.digest(v_code, 'sha256'), 'hex'));
    activation_code := v_code;
    return next;
  end loop;
end;
$$;

revoke all on function public.generate_adult_activation_codes(integer) from public, anon, authenticated;
grant execute on function public.generate_adult_activation_codes(integer) to service_role;

-- Para generar códigos: ejecutar en SQL Editor como administrador:
-- select * from public.generate_adult_activation_codes(10);
-- Copiar y guardar los códigos mostrados; no se pueden recuperar después.
