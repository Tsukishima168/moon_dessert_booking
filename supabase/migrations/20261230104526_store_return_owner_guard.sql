-- Keep current staff-verified ownership authoritative if a phone is later paired to a different account.
CREATE OR REPLACE FUNCTION public.store_schedule_return(p_account uuid,p_line_id text,p_slug text)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE ev public.store_events; p public.store_plays; d date:=public.store_gacha_today(); eligible date;
BEGIN
 SELECT * INTO ev FROM public.store_events WHERE slug=p_slug AND is_active AND d BETWEEN starts_on AND ends_on FOR UPDATE;
 IF NOT FOUND THEN RETURN '{"ok":false,"error":"event_closed"}'; END IF;
 IF EXISTS(SELECT 1 FROM public.profiles WHERE line_user_id=p_line_id AND id<>p_account)
 OR EXISTS(SELECT 1 FROM public.profiles WHERE id=p_account AND line_user_id IS NOT NULL AND line_user_id<>p_line_id) THEN
   RETURN '{"ok":false,"error":"line_identity_in_use"}';
 END IF;
 INSERT INTO public.store_line_identity(account,line_id) VALUES(p_account,p_line_id) ON CONFLICT DO NOTHING;
 IF NOT EXISTS(SELECT 1 FROM public.store_line_identity WHERE account=p_account AND line_id=p_line_id) THEN
   RETURN '{"ok":false,"error":"line_identity_in_use"}';
 END IF;
 UPDATE public.store_line_identity SET verified_at=now() WHERE account=p_account;
 SELECT sp.* INTO p FROM public.store_plays sp JOIN public.store_members m ON m.id=sp.member_id
 WHERE sp.event_id=ev.id AND sp.played_on=d AND sp.kind='draw' AND sp.draw_slot=1
 AND (m.user_id=p_account OR (m.user_id IS NULL AND EXISTS(SELECT 1 FROM public.store_prize_claims c WHERE c.play_id=sp.id AND c.account=p_account)))
 ORDER BY sp.created_at,sp.id LIMIT 1;
 IF NOT FOUND THEN RETURN '{"ok":false,"error":"line_base_required"}'; END IF;
 -- Existing first-participation raffle bonus remains once per event; approval is now provider verified.
 IF NOT EXISTS(SELECT 1 FROM public.store_plays WHERE event_id=ev.id AND member_id=p.member_id
       AND kind='draw' AND (played_on<d OR line_bonus)) THEN
   UPDATE public.store_plays SET line_bonus=true,raffle_tickets=raffle_tickets+1 WHERE id=p.id;
 END IF;
 eligible:=public.store_gacha_next_open_day(d+1);
 IF eligible>ev.ends_on THEN RETURN '{"ok":true,"eligible_on":null}'; END IF;
 -- Both the verified account and the phone/member are limited to one grant per day.
 IF EXISTS(SELECT 1 FROM public.store_return_grants WHERE event_id=ev.id AND eligible_on=eligible
              AND account=p_account AND member_id<>p.member_id)
 OR EXISTS(SELECT 1 FROM public.store_return_grants WHERE event_id=ev.id AND eligible_on=eligible
              AND member_id=p.member_id AND account<>p_account) THEN
   RETURN '{"ok":false,"error":"line_grant_in_use"}';
 END IF;
 INSERT INTO public.store_line_approvals(event_id,member_id,approved_on,code)
 VALUES(ev.id,p.member_id,eligible,upper(left(gen_random_uuid()::text,8))) ON CONFLICT DO NOTHING;
 INSERT INTO public.store_return_grants(event_id,member_id,account,eligible_on)
 VALUES(ev.id,p.member_id,p_account,eligible) ON CONFLICT DO NOTHING;
 RETURN jsonb_build_object('ok',true,'eligible_on',eligible);
END $$;

CREATE OR REPLACE FUNCTION public.store_auto_return_draw(p_account uuid,p_slug text,p_phone text,p_code text,p_request_id uuid,p_client_key text)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE bonus text; result jsonb;
BEGIN
 SELECT a.code INTO bonus FROM public.store_return_grants g
 JOIN public.store_events e ON e.id=g.event_id
 JOIN public.store_members m ON m.id=g.member_id
 JOIN public.store_line_approvals a ON a.event_id=g.event_id AND a.member_id=g.member_id AND a.approved_on=g.eligible_on
 WHERE e.slug=p_slug AND g.account=p_account AND g.eligible_on=public.store_gacha_today() AND m.phone=p_phone AND (m.user_id IS NULL OR m.user_id=p_account);
 IF bonus IS NULL THEN RETURN '{"ok":false,"error":"return_not_available"}'; END IF;
 result:=public.store_gacha_draw_with_line(p_slug,p_phone,p_code,p_request_id,p_client_key,NULL,bonus);
 IF result->>'ok'='true' THEN
   PERFORM public.store_claim_prize(p_account,p_request_id);
 END IF;
 RETURN result;
END $$;

