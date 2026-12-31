-- VocabFlow 行级安全（RLS）策略
-- 用法：在 Supabase Dashboard → SQL Editor 中整段执行，可重复执行。
--
-- 权限模型：
--   * word_books / words：匿名角色只能读写 space_id 等于请求头 x-space-id 的行。
--     前端每个请求都会带上当前空间码对应的 x-space-id 请求头（src/lib/supabase.ts）。
--     空间码仍是访问凭证（16 位随机码，请勿公开分享），但只拿到 Publishable Key
--     的人无法再枚举、篡改或删除其他空间的数据。
--   * dict_words：公共词库，匿名角色只读（SELECT），不能写入 / 修改 / 删除。

-- 清掉三张表上现有的所有策略（包括旧 README 里 using (true) 的全放开策略）
do $$
declare
  pol record;
begin
  for pol in
    select policyname, tablename
    from pg_policies
    where schemaname = 'public'
      and tablename in ('word_books', 'words', 'dict_words')
  loop
    execute format('drop policy if exists %I on public.%I', pol.policyname, pol.tablename);
  end loop;
end
$$;

alter table word_books enable row level security;
alter table words enable row level security;
alter table dict_words enable row level security;

create policy "space rw word_books" on word_books
  for all to anon
  using (space_id = coalesce(current_setting('request.headers', true)::jsonb ->> 'x-space-id', ''))
  with check (space_id = coalesce(current_setting('request.headers', true)::jsonb ->> 'x-space-id', ''));

create policy "space rw words" on words
  for all to anon
  using (space_id = coalesce(current_setting('request.headers', true)::jsonb ->> 'x-space-id', ''))
  with check (space_id = coalesce(current_setting('request.headers', true)::jsonb ->> 'x-space-id', ''));

create policy "anon select dict_words" on dict_words
  for select to anon
  using (true);

-- 兜底：公共词库不向匿名角色开放任何写权限（RLS 之外再撤一次表级权限）
revoke insert, update, delete, truncate on dict_words from anon;
