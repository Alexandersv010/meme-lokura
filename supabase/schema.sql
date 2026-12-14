-- Meme lokura — esquema de Supabase para progreso compartido.
--
-- Cómo usarlo: Supabase → SQL Editor → pegar este archivo → Run.
-- Crea una fila de partida por jugador, protegida con Row Level
-- Security: cada usuario autenticado solo puede ver y modificar
-- su propia fila. La clave pública (anon/publishable) del cliente
-- es segura porque estas políticas son las que mandan.

create table if not exists public.game_saves (
  user_id uuid primary key references auth.users (id) on delete cascade,
  save_data jsonb not null,
  save_version integer not null default 1,
  revision bigint not null default 0,
  client_updated_at timestamptz not null default now(),
  device_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.game_saves is
  'Partida de Meme lokura por jugador (una fila por usuario de Supabase Auth).';

-- Mantener updated_at al día en cada escritura.
create or replace function public.touch_game_saves_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists game_saves_touch_updated_at on public.game_saves;
create trigger game_saves_touch_updated_at
  before update on public.game_saves
  for each row execute function public.touch_game_saves_updated_at();

-- Row Level Security: imprescindible antes de exponer la tabla.
alter table public.game_saves enable row level security;

drop policy if exists "game_saves_select_own" on public.game_saves;
create policy "game_saves_select_own"
  on public.game_saves
  for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "game_saves_insert_own" on public.game_saves;
create policy "game_saves_insert_own"
  on public.game_saves
  for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "game_saves_update_own" on public.game_saves;
create policy "game_saves_update_own"
  on public.game_saves
  for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "game_saves_delete_own" on public.game_saves;
create policy "game_saves_delete_own"
  on public.game_saves
  for delete
  to authenticated
  using (auth.uid() = user_id);

-- Sin políticas para el rol anon: sin sesión no se lee ni escribe nada.
