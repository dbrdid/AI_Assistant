-- =====================================================================
-- 2026-11-29 보안 후속 하드닝: public.accept_invite(text) 직접 호출 시
-- 이메일 지정 프로젝트 초대(project_invites.method = 'EMAIL')의 수신자
-- 이메일 일치 검증을 accept_invite 내부에도 강제한다.
-- =====================================================================
do $migration$
declare
  fn_def  text := pg_get_functiondef('public.accept_invite(text)'::regprocedure);
  anchor  text := $fragment$  v_inv := private.find_usable_invite(p_code, true);$fragment$;
  guarded text := $fragment$  v_inv := private.find_usable_invite(p_code, true);

  if exists (
    select 1 from public.project_invites pi
     where pi.invite_id = v_inv.id and pi.status = 'PENDING' and pi.method = 'EMAIL' and pi.email is not null
       and not exists (
         select 1 from public.accounts a
          where a.id = v_uid and lower(coalesce(a.email, '')) = lower(pi.email)
       )
  ) then
    raise exception 'FORBIDDEN: 초대받은 이메일 계정으로만 참여할 수 있어요' using errcode = '42501';
  end if;$fragment$;
begin
  if position('초대받은 이메일 계정으로만 참여할 수 있어요' in fn_def) > 0 then
    return;
  end if;
  if (length(fn_def) - length(replace(fn_def, anchor, ''))) / length(anchor) <> 1 then
    raise exception 'accept_invite_email_guard: unexpected accept_invite anchor';
  end if;
  execute replace(fn_def, anchor, guarded);
end $migration$;
