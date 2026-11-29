-- =====================================================================
-- 2026-11-29 가짜 결제(fake_billing) 비활성화 마이그레이션
--   실제 스토어 IAP / 검증된 결제 웹훅이 연동되기 전까지
--   무료 사용자의 자가 PRO/TEAM 업그레이드(subscription_checkout)를 차단한다.
-- =====================================================================

create or replace function public.subscription_checkout(
  p_plan text,
  p_client_request_id uuid,
  p_simulate text default null
)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  raise exception 'BILLING_DISABLED: 유료 결제는 정식 스토어 결제 연동 후 이용할 수 있어요' using errcode = 'P0001';
end $$;

revoke all on function public.subscription_checkout(text, uuid, text) from public, anon, authenticated;
