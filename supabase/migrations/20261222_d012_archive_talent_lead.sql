-- D-012: admin biasa mengarsipkan talent/lead; hapus permanen khusus SuperAdmin.
-- Jalankan setelah backup freelancers dan wa_leads, sebelum deploy kode.
-- Null berarti aktif; waktu terisi berarti arsip.

alter table public.freelancers
  add column if not exists archived_at timestamptz;

alter table public.wa_leads
  add column if not exists archived_at timestamptz;

create index if not exists freelancers_archived_at_idx
  on public.freelancers (archived_at);

create index if not exists wa_leads_archived_at_idx
  on public.wa_leads (archived_at);

alter table public.freelancers enable row level security;
alter table public.wa_leads enable row level security;
revoke all on table public.freelancers from anon, authenticated;
revoke all on table public.wa_leads from anon, authenticated;
