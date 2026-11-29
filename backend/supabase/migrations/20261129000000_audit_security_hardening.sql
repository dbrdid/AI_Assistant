-- =====================================================================
-- 2026-11-29 독립 보안 검수 하드닝 마이그레이션
--   1. 그룹 제한 문서 첨부파일(assets / storage / sync_snapshot / sync_pull) 기밀성 보호
--   2. sync_push 충돌 오라클(ALREADY_EXISTS 등)을 통한 그룹 제한 문서·할 일 평문 노출 차단
--   3. project_groups / project_group_members / item_group_access.created_by FK를
--      nullable + ON DELETE SET NULL로 변경해 회원탈퇴(23503) 영구 실패 해결
--   4. set_item_groups에 공간 EDITOR/OWNER 권한 검증 추가(비멤버 존재 확인·동기화 DoS 차단)
--   5. bridge_login_start 코드 생성을 CSPRNG(extensions.gen_random_bytes)로 교체
--   6. 푸시 알림·알림함(private.notify)에서 그룹 제한 항목 제목 유출 차단
--   7. 이메일 지정 프로젝트 초대(join_with_invite) 시 수신자 이메일 일치 검증
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. 첨부파일(assets / Storage) 그룹 가시성 보호
-- ---------------------------------------------------------------------
create or replace function private.asset_visible(p_ws uuid, p_asset_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select not exists (
    select 1 from public.note_attachments na
     where na.workspace_id = p_ws and na.asset_id = p_asset_id
       and not private.note_visible(p_ws, na.note_id)
  )
$$;
revoke all on function private.asset_visible(uuid, uuid) from public, anon, authenticated;
grant execute on function private.asset_visible(uuid, uuid) to authenticated;

alter policy assets_select on public.assets
  using (
    (purpose = 'ATTACHMENT' and (
        (status = 'AVAILABLE' and private.is_active_member(workspace_id) and private.asset_visible(workspace_id, id))
        or (owner_account_id = (select auth.uid()) and status in ('PENDING', 'FAILED'))
    ))
    or (purpose = 'BACKUP' and owner_account_id = (select auth.uid()) and status <> 'DELETED')
  );

create or replace function private.can_read_asset_object(p_bucket_id text, p_object_name text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.assets a
    where a.bucket_id   = p_bucket_id
      and a.object_path = p_object_name
      and a.status      = 'AVAILABLE'
      and (
        (a.purpose = 'ATTACHMENT' and private.is_active_member(a.workspace_id) and private.asset_visible(a.workspace_id, a.id))
        or (a.purpose = 'BACKUP' and a.owner_account_id = (select auth.uid()))
      )
  );
$$;
revoke all on function private.can_read_asset_object(text, text) from public, anon;
grant execute on function private.can_read_asset_object(text, text) to authenticated;

create or replace function private.change_visible(p_ws uuid, p_entity text, p_key text, p_data jsonb)
returns boolean language plpgsql stable security definer set search_path = '' as $$
begin
  if p_data is null then return true; end if;
  return case p_entity
    when 'notes'                then private.item_access(p_ws, 'notes', p_key::uuid, (p_data ->> 'created_by')::uuid) is not null
    when 'tasks'                then private.item_access(p_ws, 'tasks', p_key::uuid, (p_data ->> 'created_by')::uuid) is not null
    when 'note_projects'        then private.note_visible(p_ws, (p_data ->> 'note_id')::uuid)
    when 'note_attachments'     then private.note_visible(p_ws, (p_data ->> 'note_id')::uuid)
    when 'assets'               then private.asset_visible(p_ws, p_key::uuid)
    when 'input_sources'        then private.source_visible(p_ws, p_key::uuid)
    when 'source_text_versions' then private.source_visible(p_ws, (p_data ->> 'source_id')::uuid)
    else true end;
end $$;
revoke all on function private.change_visible(uuid, text, text, jsonb) from public, anon, authenticated;

do $migration$
declare
  snap_def text := pg_get_functiondef('public.sync_snapshot(uuid)'::regprocedure);
  anchor   text := $fragment$from public.assets t               where t.workspace_id = p_workspace_id and t.status = 'AVAILABLE'$fragment$;
begin
  if (length(snap_def) - length(replace(snap_def, anchor, ''))) / length(anchor) <> 1 then
    raise exception 'audit security hardening: unexpected sync_snapshot assets fragment';
  end if;
  execute replace(
    snap_def,
    anchor,
    $fragment$from public.assets t               where t.workspace_id = p_workspace_id and t.status = 'AVAILABLE' and private.asset_visible(p_workspace_id, t.id)$fragment$
  );
end $migration$;

-- ---------------------------------------------------------------------
-- 2. sync_push 충돌 응답 오라클 차단 (권한 없는 notes/tasks 평문 반환 방지)
-- ---------------------------------------------------------------------
do $migration$
declare
  push_def text := pg_get_functiondef('public.sync_push(uuid,uuid,jsonb,uuid)'::regprocedure);
  anchor   text := $fragment$      elsif v_base is null then
        v_conflicts := v_conflicts || jsonb_build_object('index', i, 'entity', v_entity, 'id', v_id,
                         'reason', 'ALREADY_EXISTS', 'server', v_row);$fragment$;
  guarded  text := $fragment$      elsif v_entity in ('notes', 'tasks')
        and coalesce(private.item_access(p_workspace_id, v_entity, v_id, (v_row ->> 'created_by')::uuid), 'none') in ('none', 'view') then
        raise exception 'FORBIDDEN: 이 항목을 고칠 권한이 없어요' using errcode = '42501';
      elsif v_base is null then
        v_conflicts := v_conflicts || jsonb_build_object('index', i, 'entity', v_entity, 'id', v_id,
                         'reason', 'ALREADY_EXISTS', 'server', v_row);$fragment$;
begin
  if (length(push_def) - length(replace(push_def, anchor, ''))) / length(anchor) <> 1 then
    raise exception 'audit security hardening: unexpected sync_push conflict anchor';
  end if;
  execute replace(push_def, anchor, guarded);
end $migration$;

-- ---------------------------------------------------------------------
-- 3. 회원탈퇴 FK 충돌 해결 (project_groups 계열 created_by -> ON DELETE SET NULL)
-- ---------------------------------------------------------------------
alter table public.project_groups
  alter column created_by drop not null,
  drop constraint if exists project_groups_created_by_fkey,
  add constraint project_groups_created_by_fkey
    foreign key (created_by) references public.accounts (id) on delete set null;

alter table public.project_group_members
  alter column created_by drop not null,
  drop constraint if exists project_group_members_created_by_fkey,
  add constraint project_group_members_created_by_fkey
    foreign key (created_by) references public.accounts (id) on delete set null;

alter table public.item_group_access
  alter column created_by drop not null,
  drop constraint if exists item_group_access_created_by_fkey,
  add constraint item_group_access_created_by_fkey
    foreign key (created_by) references public.accounts (id) on delete set null;

-- ---------------------------------------------------------------------
-- 4. set_item_groups 비멤버/VIEWER 차단 (오라클 프로브·동기화 DoS 방지)
-- ---------------------------------------------------------------------
create or replace function public.set_item_groups(p_workspace_id uuid, p_entity text, p_key uuid, p_group_ids uuid[])
returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := (select auth.uid()); v_creator uuid; v_access text; v_g uuid; v_project uuid; r record;
begin
  if v_uid is null then raise exception 'AUTH_REQUIRED' using errcode = '28000'; end if;
  if not private.has_role(p_workspace_id, array['OWNER', 'EDITOR']) then
    raise exception 'FORBIDDEN: 이 공간에서 공개 범위를 바꿀 권한이 없어요' using errcode = '42501';
  end if;
  if p_entity = 'notes' then select created_by into v_creator from public.notes where workspace_id = p_workspace_id and id = p_key;
  elsif p_entity = 'tasks' then select created_by into v_creator from public.tasks where workspace_id = p_workspace_id and id = p_key;
  else raise exception 'INVALID_REQUEST: 문서(notes)나 할 일(tasks)만 정할 수 있어요' using errcode = '22023';
  end if;
  if not found then raise exception 'NOT_FOUND: 항목이 없어요' using errcode = 'P0002'; end if;
  v_access := private.item_access(p_workspace_id, p_entity, p_key, v_creator);
  if v_access is null or v_access = 'view' then
    raise exception 'FORBIDDEN: 이 항목을 고칠 권한이 없어요' using errcode = '42501';
  end if;
  foreach v_g in array coalesce(p_group_ids, '{}') loop
    select project_id into v_project from public.project_groups where workspace_id = p_workspace_id and id = v_g and deleted_at is null;
    if v_project is null then raise exception 'NOT_FOUND: 그룹이 없어요' using errcode = 'P0002'; end if;
    if not private.can_manage_group(p_workspace_id, v_project, v_g) then
      raise exception 'FORBIDDEN: 그룹을 관리할 권한이 없어요' using errcode = '42501';
    end if;
  end loop;
  for v_g in
    select group_id from public.item_group_access
     where workspace_id = p_workspace_id and entity = p_entity and entity_key = p_key and deleted_at is null
       and not (group_id = any (coalesce(p_group_ids, '{}')))
  loop
    select project_id into v_project from public.project_groups where workspace_id = p_workspace_id and id = v_g;
    if v_project is not null and not private.can_manage_group(p_workspace_id, v_project, v_g) then
      raise exception 'FORBIDDEN: 공개 범위에서 그룹을 빼려면 그 그룹을 관리할 수 있어야 해요' using errcode = '42501';
    end if;
  end loop;
  for r in update public.item_group_access set deleted_at = now(), revision = revision + 1, updated_at = now()
            where workspace_id = p_workspace_id and entity = p_entity and entity_key = p_key and deleted_at is null
              and not (group_id = any (coalesce(p_group_ids, '{}'))) returning * loop
    perform private.log_row_change(p_workspace_id, 'item_group_access', r.id::text, to_jsonb(r), v_uid);
  end loop;
  for r in insert into public.item_group_access (workspace_id, entity, entity_key, group_id, created_by)
            select p_workspace_id, p_entity, p_key, g, v_uid from unnest(coalesce(p_group_ids, '{}')) g
           on conflict (entity, entity_key, group_id) do update
             set deleted_at = null, revision = public.item_group_access.revision + 1, updated_at = now()
             where public.item_group_access.deleted_at is not null
           returning * loop
    perform private.log_row_change(p_workspace_id, 'item_group_access', r.id::text, to_jsonb(r), v_uid);
  end loop;
  perform private.mark_access_changed(p_workspace_id);
end $$;
revoke all on function public.set_item_groups(uuid, text, uuid, uuid[]) from public, anon;
grant execute on function public.set_item_groups(uuid, text, uuid, uuid[]) to authenticated;

-- ---------------------------------------------------------------------
-- 5. bridge_login_start CSPRNG(gen_random_bytes) 코드 생성 적용
-- ---------------------------------------------------------------------
create or replace function public.bridge_login_start(p_secret_hash text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_row      public.bridge_logins%rowtype;
  v_code     text;
  v_bytes    bytea;
  v_try      int := 0;
  v_alphabet text := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
begin
  if p_secret_hash is null or p_secret_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'INVALID_REQUEST: 잘못된 요청입니다' using errcode = '22023';
  end if;
  delete from public.bridge_logins where expires_at < now() - interval '1 hour';
  if (select count(*) from public.bridge_logins where expires_at > now()) > 1000 then
    raise exception 'RATE_LIMITED: 잠시 후 다시 시도해 주세요' using errcode = 'P0001';
  end if;
  loop
    v_try := v_try + 1;
    v_bytes := extensions.gen_random_bytes(8);
    v_code := (
      select string_agg(substr(v_alphabet, 1 + (get_byte(v_bytes, i) % 32), 1), '')
        from generate_series(0, 7) i
    );
    begin
      insert into public.bridge_logins (code, secret_hash) values (v_code, p_secret_hash) returning * into v_row;
      exit;
    exception when unique_violation then
      if v_try >= 5 then raise; end if;
    end;
  end loop;
  return jsonb_build_object('id', v_row.id, 'code', left(v_code, 4) || '-' || right(v_code, 4), 'expires_at', v_row.expires_at);
end $$;
revoke all on function public.bridge_login_start(text) from public;
grant execute on function public.bridge_login_start(text) to anon, authenticated;

-- ---------------------------------------------------------------------
-- 6. 푸시 알림·알림함(private.notify)의 그룹 제한 항목 제목 유출 차단
-- ---------------------------------------------------------------------
create or replace function private.account_can_view_item(p_account uuid, p_ws uuid, p_entity text, p_key uuid)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare v_creator uuid;
begin
  if p_account is null or p_ws is null or p_key is null then return false; end if;
  if not exists (
    select 1 from public.item_group_access a
     where a.workspace_id = p_ws and a.entity = p_entity and a.entity_key = p_key and a.deleted_at is null
  ) then
    return true;
  end if;
  if p_entity = 'notes' then
    select created_by into v_creator from public.notes where workspace_id = p_ws and id = p_key;
  elsif p_entity = 'tasks' then
    select created_by into v_creator from public.tasks where workspace_id = p_ws and id = p_key;
  else
    return true;
  end if;
  if v_creator = p_account then return true; end if;
  if exists (
    select 1 from public.workspace_members m
     where m.workspace_id = p_ws and m.account_id = p_account and m.status = 'ACTIVE' and m.role = 'OWNER'
  ) then
    return true;
  end if;
  if exists (
    select 1 from public.item_group_access a
      join public.project_groups g  on g.workspace_id = a.workspace_id and g.id = a.group_id and g.deleted_at is null
      join public.project_members pm on pm.workspace_id = a.workspace_id and pm.project_id = g.project_id and pm.deleted_at is null
     where a.workspace_id = p_ws and a.entity = p_entity and a.entity_key = p_key and a.deleted_at is null
       and pm.account_id = p_account and btrim(pm.role) = '팀장'
  ) then
    return true;
  end if;
  return exists (
    select 1 from public.item_group_access a
      join public.project_groups g         on g.workspace_id = a.workspace_id and g.id = a.group_id and g.deleted_at is null
      join public.project_group_members gm on gm.workspace_id = a.workspace_id and gm.group_id = g.id and gm.deleted_at is null
      join public.project_members pm       on pm.workspace_id = a.workspace_id and pm.id = gm.member_id and pm.deleted_at is null
     where a.workspace_id = p_ws and a.entity = p_entity and a.entity_key = p_key and a.deleted_at is null
       and pm.account_id = p_account
  );
end $$;
revoke all on function private.account_can_view_item(uuid, uuid, text, uuid) from public, anon, authenticated;

do $migration$
declare
  notify_def text := pg_get_functiondef('private.notify(uuid,uuid,text,text,text,jsonb,text,text,uuid)'::regprocedure);
  anchor     text := $fragment$  insert into public.notifications (account_id, workspace_id, kind, ref_table, ref_id, title, body, data, dedupe_key)$fragment$;
  guarded    text := $fragment$  if p_workspace is not null and p_ref_table in ('notes', 'tasks') and p_ref_id is not null
     and not private.account_can_view_item(p_account, p_workspace, p_ref_table, p_ref_id) then
    return false;
  end if;
  insert into public.notifications (account_id, workspace_id, kind, ref_table, ref_id, title, body, data, dedupe_key)$fragment$;
begin
  if (length(notify_def) - length(replace(notify_def, anchor, ''))) / length(anchor) <> 1 then
    raise exception 'audit security hardening: unexpected private.notify anchor';
  end if;
  execute replace(notify_def, anchor, guarded);
end $migration$;

-- ---------------------------------------------------------------------
-- 7. 이메일 지정 프로젝트 초대(join_with_invite) 이메일 일치 검증
-- ---------------------------------------------------------------------
do $migration$
declare
  join_def text := pg_get_functiondef('public.join_with_invite(text)'::regprocedure);
  anchor   text := $fragment$  v_res := public.accept_invite(p_code);$fragment$;
  guarded  text := $fragment$  if v_inv_id is not null and exists (
    select 1 from public.project_invites pi
     where pi.invite_id = v_inv_id and pi.status = 'PENDING' and pi.method = 'EMAIL' and pi.email is not null
       and not exists (
         select 1 from public.accounts a
          where a.id = v_uid and lower(coalesce(a.email, '')) = lower(pi.email)
       )
  ) then
    raise exception 'FORBIDDEN: 초대받은 이메일 계정으로만 참여할 수 있어요' using errcode = '42501';
  end if;

  v_res := public.accept_invite(p_code);$fragment$;
begin
  if (length(join_def) - length(replace(join_def, anchor, ''))) / length(anchor) <> 1 then
    raise exception 'audit security hardening: unexpected join_with_invite anchor';
  end if;
  execute replace(join_def, anchor, guarded);
end $migration$;
