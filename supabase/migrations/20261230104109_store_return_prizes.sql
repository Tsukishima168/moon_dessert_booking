-- Private prize ownership, verified LINE identity and next-operating-day return entitlement.
SET LOCAL lock_timeout='3s';
CREATE TABLE public.store_prize_claims (
 play_id uuid PRIMARY KEY REFERENCES public.store_plays(id) ON DELETE CASCADE,
 account uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 claimed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX store_prize_claims_account_idx ON public.store_prize_claims(account);
CREATE TABLE public.store_line_identity (
 account uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
 line_id text NOT NULL UNIQUE CHECK (line_id ~ '^U[0-9A-Za-z]{32}$'),
 verified_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.store_return_grants (
 event_id uuid NOT NULL REFERENCES public.store_events(id),
 member_id uuid NOT NULL REFERENCES public.store_members(id) ON DELETE CASCADE,
 account uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 eligible_on date NOT NULL,
 issued_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(event_id,member_id,eligible_on),
 UNIQUE(event_id,account,eligible_on),
 FOREIGN KEY(event_id,member_id,eligible_on) REFERENCES public.store_line_approvals(event_id,member_id,approved_on) ON DELETE CASCADE
);
ALTER TABLE public.store_prize_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_line_identity ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_return_grants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.store_prize_claims,public.store_line_identity,public.store_return_grants FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.store_prize_claims,public.store_line_identity,public.store_return_grants TO service_role;

-- Proof is the original random request ID, never the publicly displayed voucher ID or phone alone.
CREATE FUNCTION public.store_claim_prize(p_account uuid,p_request uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE p public.store_plays; owner uuid;
BEGIN
 SELECT * INTO p FROM public.store_plays WHERE request_id=p_request AND kind='draw';
 IF NOT FOUND THEN RETURN '{"ok":false,"error":"claim_not_found"}'; END IF;
 SELECT user_id INTO owner FROM public.store_members WHERE id=p.member_id FOR SHARE;
 IF owner IS NOT NULL AND owner<>p_account THEN RETURN '{"ok":false,"error":"claim_in_use"}'; END IF;
 INSERT INTO public.store_prize_claims(play_id,account) VALUES(p.id,p_account) ON CONFLICT DO NOTHING;
 IF NOT EXISTS(SELECT 1 FROM public.store_prize_claims WHERE play_id=p.id AND account=p_account) THEN
   RETURN '{"ok":false,"error":"claim_in_use"}';
 END IF;
 RETURN '{"ok":true}';
END $$;

-- Called only after the server verifies a real LINE token and friendship with the official account.
CREATE FUNCTION public.store_schedule_return(p_account uuid,p_line_id text,p_slug text)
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
 AND (m.user_id=p_account OR EXISTS(SELECT 1 FROM public.store_prize_claims c WHERE c.play_id=sp.id AND c.account=p_account))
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

CREATE FUNCTION public.store_schedule_verified_return(p_account uuid,p_slug text)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE verified_id text;
BEGIN
 SELECT line_id INTO verified_id FROM public.store_line_identity WHERE account=p_account
 AND (verified_at AT TIME ZONE 'Asia/Taipei')::date=public.store_gacha_today();
 IF NOT FOUND THEN RETURN '{"ok":false,"error":"line_friend_required"}'; END IF;
 RETURN public.store_schedule_return(p_account,verified_id,p_slug);
END $$;

-- A logged-in account redeems only its grant for the original phone today, after today's basic draw.
-- The existing draw RPC performs the transactional lock, slot limit, and prize caps.
CREATE FUNCTION public.store_auto_return_draw(p_account uuid,p_slug text,p_phone text,p_code text,p_request_id uuid,p_client_key text)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE bonus text; result jsonb;
BEGIN
 SELECT a.code INTO bonus FROM public.store_return_grants g
 JOIN public.store_events e ON e.id=g.event_id
 JOIN public.store_members m ON m.id=g.member_id
 JOIN public.store_line_approvals a ON a.event_id=g.event_id AND a.member_id=g.member_id AND a.approved_on=g.eligible_on
 WHERE e.slug=p_slug AND g.account=p_account AND g.eligible_on=public.store_gacha_today() AND m.phone=p_phone;
 IF bonus IS NULL THEN RETURN '{"ok":false,"error":"return_not_available"}'; END IF;
 result:=public.store_gacha_draw_with_line(p_slug,p_phone,p_code,p_request_id,p_client_key,NULL,bonus);
 IF result->>'ok'='true' THEN
   PERFORM public.store_claim_prize(p_account,p_request_id);
 END IF;
 RETURN result;
END $$;

-- Account-only wallet: explicit original-draw claims plus existing verified staff-paired history.
CREATE FUNCTION public.passport_store_prizes()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE uid uuid:=auth.uid(); items jsonb; grants jsonb;
BEGIN
 IF uid IS NULL THEN RAISE insufficient_privilege; END IF;
 SELECT coalesce(jsonb_agg(x ORDER BY x.played_on DESC,x.play_id),'[]') INTO items FROM (
   SELECT p.id AS play_id,p.prize_id,p.prize_label,p.played_on,p.redeem_from,p.expires_on,p.redeemed_at,p.raffle_tickets
   FROM public.store_plays p JOIN public.store_members m ON m.id=p.member_id
   WHERE m.user_id=uid OR (m.user_id IS NULL AND EXISTS(SELECT 1 FROM public.store_prize_claims c WHERE c.play_id=p.id AND c.account=uid))
   ORDER BY p.played_on DESC,p.created_at DESC LIMIT 200
 ) x;
 SELECT coalesce(jsonb_agg(x ORDER BY x.eligible_on),'[]') INTO grants FROM (
   SELECT g.eligible_on,a.consumed_at FROM public.store_return_grants g
   JOIN public.store_line_approvals a ON a.event_id=g.event_id AND a.member_id=g.member_id AND a.approved_on=g.eligible_on
   WHERE g.account=uid AND g.eligible_on>=public.store_gacha_today()
 ) x;
 RETURN jsonb_build_object('items',items,'grants',grants,'today',public.store_gacha_today());
END $$;
REVOKE ALL ON FUNCTION public.store_claim_prize(uuid,uuid),public.store_schedule_return(uuid,text,text),public.store_schedule_verified_return(uuid,text),public.store_auto_return_draw(uuid,text,text,text,uuid,text),public.passport_store_prizes() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.store_claim_prize(uuid,uuid),public.store_schedule_return(uuid,text,text),public.store_schedule_verified_return(uuid,text),public.store_auto_return_draw(uuid,text,text,text,uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.passport_store_prizes() TO authenticated;
