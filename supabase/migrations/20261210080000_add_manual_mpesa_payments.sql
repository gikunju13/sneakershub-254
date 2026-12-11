-- Manual M-Pesa payment claims and admin verification.
-- Local only. Do not apply to the hosted database without approval.

ALTER TABLE public.payments
  ADD COLUMN reviewed_at timestamptz,
  ADD COLUMN reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL;

-- Called only by the submit-payment Edge Function using service_role.
CREATE OR REPLACE FUNCTION public.submit_manual_mpesa_payment(
  p_order_id bigint,
  p_provider_reference text,
  p_phone_number text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_order public.orders%ROWTYPE;
  v_reference text;
  v_phone text;
  v_payment_id bigint;
  v_created_at timestamptz;
  v_existing public.payments%ROWTYPE;
BEGIN
  v_reference := pg_catalog.upper(pg_catalog.btrim(p_provider_reference));
  v_phone := nullif(pg_catalog.btrim(p_phone_number), '');

  IF p_order_id IS NULL OR p_order_id < 1 THEN
    RAISE EXCEPTION 'INVALID_PAYMENT_REQUEST';
  END IF;

  IF v_reference IS NULL
     OR pg_catalog.length(v_reference) < 6
     OR pg_catalog.length(v_reference) > 20
     OR v_reference !~ '^[A-Z0-9]+$' THEN
    RAISE EXCEPTION 'INVALID_PAYMENT_REFERENCE';
  END IF;

  IF v_phone IS NOT NULL AND pg_catalog.length(v_phone) > 20 THEN
    RAISE EXCEPTION 'INVALID_PAYMENT_PHONE';
  END IF;

  SELECT *
  INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND';
  END IF;

  IF v_order.status NOT IN ('pending_confirmation', 'awaiting_payment')
     OR v_order.payment_status NOT IN ('unpaid', 'failed', 'pending')
     OR v_order.delivery_fee IS NULL
     OR v_order.total IS NULL
     OR v_order.reservation_status <> 'reserved'
     OR v_order.reservation_expires_at IS NULL
     OR v_order.reservation_expires_at <= pg_catalog.now() THEN
    RAISE EXCEPTION 'ORDER_NOT_READY_FOR_PAYMENT';
  END IF;

  SELECT *
  INTO v_existing
  FROM public.payments
  WHERE order_id = p_order_id
    AND provider = 'mpesa'
    AND payment_method = 'manual'
    AND provider_reference = v_reference
    AND status = 'pending'
  ORDER BY id DESC
  LIMIT 1;

  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'payment_id', v_existing.id,
      'amount', v_existing.amount,
      'status', v_existing.status,
      'provider_reference', v_existing.provider_reference,
      'created_at', v_existing.created_at
    );
  END IF;

  IF v_order.payment_status = 'pending' OR EXISTS (
    SELECT 1
    FROM public.payments
    WHERE order_id = p_order_id
      AND provider = 'mpesa'
      AND payment_method = 'manual'
      AND status = 'pending'
  ) THEN
    RAISE EXCEPTION 'PAYMENT_ALREADY_AWAITING_REVIEW';
  END IF;

  INSERT INTO public.payments (
    order_id, provider, payment_method, amount, currency,
    status, provider_reference, phone_number
  )
  VALUES (
    p_order_id, 'mpesa', 'manual', v_order.total, 'KES',
    'pending', v_reference, v_phone
  )
  RETURNING id, created_at
  INTO v_payment_id, v_created_at;

  UPDATE public.orders
  SET payment_status = 'pending',
      updated_at = pg_catalog.now()
  WHERE id = p_order_id;

  RETURN pg_catalog.jsonb_build_object(
    'payment_id', v_payment_id,
    'amount', v_order.total,
    'status', 'pending',
    'provider_reference', v_reference,
    'created_at', v_created_at
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.submit_manual_mpesa_payment(bigint, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_manual_mpesa_payment(bigint, text, text)
  TO postgres, service_role;


-- Admin verification. Payment and order are locked before being changed.
CREATE OR REPLACE FUNCTION public.verify_manual_mpesa_payment(
  p_payment_id bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_payment public.payments%ROWTYPE;
  v_order public.orders%ROWTYPE;
  v_admin_id uuid;
BEGIN
  IF NOT public.is_store_admin() THEN
    RAISE EXCEPTION 'ADMIN_REQUIRED';
  END IF;

  v_admin_id := auth.uid();

  -- Read the order ID, then consistently lock order before payment.
  SELECT *
  INTO v_payment
  FROM public.payments
  WHERE id = p_payment_id
    AND provider = 'mpesa'
    AND payment_method = 'manual';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PAYMENT_NOT_FOUND';
  END IF;

  SELECT *
  INTO v_order
  FROM public.orders
  WHERE id = v_payment.order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND';
  END IF;

  SELECT *
  INTO v_payment
  FROM public.payments
  WHERE id = p_payment_id
    AND order_id = v_order.id
    AND provider = 'mpesa'
    AND payment_method = 'manual'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PAYMENT_NOT_FOUND';
  END IF;

  IF v_payment.status <> 'pending' THEN
    RAISE EXCEPTION 'PAYMENT_NOT_PENDING';
  END IF;

  IF v_order.payment_status <> 'pending'
     OR v_order.status NOT IN ('pending_confirmation', 'awaiting_payment')
     OR v_order.delivery_fee IS NULL
     OR v_order.total IS NULL
     OR v_payment.amount <> v_order.total
     OR v_payment.currency <> 'KES'
     OR v_order.reservation_status <> 'reserved'
     OR v_order.reservation_expires_at IS NULL
     OR v_order.reservation_expires_at <= pg_catalog.now() THEN
    RAISE EXCEPTION 'PAYMENT_OR_ORDER_NOT_ELIGIBLE';
  END IF;

  UPDATE public.payments
  SET status = 'successful',
      reviewed_at = pg_catalog.now(),
      reviewed_by = v_admin_id,
      updated_at = pg_catalog.now()
  WHERE id = p_payment_id;

  UPDATE public.orders
  SET payment_status = 'paid',
      status = 'paid',
      updated_at = pg_catalog.now()
  WHERE id = v_order.id;

  RETURN pg_catalog.jsonb_build_object(
    'payment_id', p_payment_id,
    'order_id', v_order.id,
    'payment_status', 'paid',
    'order_status', 'paid'
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.verify_manual_mpesa_payment(bigint)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_manual_mpesa_payment(bigint)
  TO authenticated, postgres, service_role;


-- Rejection keeps the delivery fee and total unchanged.
-- The customer may submit a different reference afterwards.
CREATE OR REPLACE FUNCTION public.reject_manual_mpesa_payment(
  p_payment_id bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_payment public.payments%ROWTYPE;
  v_order public.orders%ROWTYPE;
  v_admin_id uuid;
BEGIN
  IF NOT public.is_store_admin() THEN
    RAISE EXCEPTION 'ADMIN_REQUIRED';
  END IF;

  v_admin_id := auth.uid();

  -- Read the order ID, then consistently lock order before payment.
  SELECT *
  INTO v_payment
  FROM public.payments
  WHERE id = p_payment_id
    AND provider = 'mpesa'
    AND payment_method = 'manual';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PAYMENT_NOT_FOUND';
  END IF;

  SELECT *
  INTO v_order
  FROM public.orders
  WHERE id = v_payment.order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND';
  END IF;

  SELECT *
  INTO v_payment
  FROM public.payments
  WHERE id = p_payment_id
    AND order_id = v_order.id
    AND provider = 'mpesa'
    AND payment_method = 'manual'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PAYMENT_NOT_FOUND';
  END IF;

  IF v_payment.status <> 'pending' THEN
    RAISE EXCEPTION 'PAYMENT_NOT_PENDING';
  END IF;

  IF v_order.payment_status <> 'pending' THEN
    RAISE EXCEPTION 'PAYMENT_OR_ORDER_NOT_ELIGIBLE';
  END IF;

  UPDATE public.payments
  SET status = 'failed',
      reviewed_at = pg_catalog.now(),
      reviewed_by = v_admin_id,
      updated_at = pg_catalog.now()
  WHERE id = p_payment_id;

  UPDATE public.orders
  SET payment_status = 'failed',
      updated_at = pg_catalog.now()
  WHERE id = v_order.id;

  RETURN pg_catalog.jsonb_build_object(
    'payment_id', p_payment_id,
    'order_id', v_order.id,
    'payment_status', 'failed'
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.reject_manual_mpesa_payment(bigint)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reject_manual_mpesa_payment(bigint)
  TO authenticated, postgres, service_role;
