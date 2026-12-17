-- LOCAL REVIEW ONLY.
-- Do not apply to the hosted database without separate approval.
-- Records full WhatsApp-order M-Pesa payments as pending for admin review.
-- Does not verify payments or change dispatch behavior.

CREATE OR REPLACE FUNCTION public.record_whatsapp_manual_mpesa_payment(
  p_order_id bigint,
  p_provider_reference text,
  p_phone_number text,
  p_amount numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_reference text;
  v_phone text;
  v_payment_id bigint;
  v_created_at timestamptz;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_store_admin() THEN
    RAISE EXCEPTION 'ADMIN_REQUIRED';
  END IF;

  IF p_order_id IS NULL OR p_order_id <= 0 THEN
    RAISE EXCEPTION 'INVALID_ORDER_ID';
  END IF;

  v_reference := upper(btrim(coalesce(p_provider_reference, '')));
  v_phone := nullif(btrim(coalesce(p_phone_number, '')), '');

  IF v_reference !~ '^[A-Z0-9]{6,20}$' THEN
    RAISE EXCEPTION 'INVALID_PAYMENT_REFERENCE';
  END IF;

  IF v_phone IS NOT NULL AND length(v_phone) > 20 THEN
    RAISE EXCEPTION 'INVALID_PHONE_NUMBER';
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 OR p_amount <> round(p_amount, 2) THEN
    RAISE EXCEPTION 'INVALID_PAYMENT_AMOUNT';
  END IF;

  SELECT *
  INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND';
  END IF;

  IF v_order.source IS DISTINCT FROM 'whatsapp' THEN
    RAISE EXCEPTION 'WHATSAPP_ORDER_REQUIRED';
  END IF;

  IF v_order.status IS NULL
    OR v_order.status NOT IN ('pending_confirmation', 'awaiting_payment')
    OR v_order.payment_status IS NULL
    OR v_order.payment_status NOT IN ('unpaid', 'failed')
    OR v_order.delivery_fee IS NULL
    OR v_order.total IS NULL
    OR v_order.reservation_status IS DISTINCT FROM 'reserved'
    OR v_order.reservation_expires_at IS NULL
    OR v_order.reservation_expires_at <= now()
  THEN
    RAISE EXCEPTION 'ORDER_NOT_READY_FOR_PAYMENT';
  END IF;

  IF p_amount <> v_order.total THEN
    RAISE EXCEPTION 'PAYMENT_AMOUNT_MUST_MATCH_ORDER_TOTAL';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.payments
    WHERE order_id = p_order_id
      AND provider = 'mpesa'
      AND payment_method = 'manual'
      AND status = 'pending'
  ) THEN
    RAISE EXCEPTION 'PAYMENT_ALREADY_AWAITING_REVIEW';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.payments
    WHERE provider = 'mpesa'
      AND upper(btrim(provider_reference)) = v_reference
  ) THEN
    RAISE EXCEPTION 'DUPLICATE_PAYMENT_REFERENCE';
  END IF;

  INSERT INTO public.payments (
    order_id,
    provider,
    payment_method,
    amount,
    currency,
    status,
    provider_reference,
    phone_number
  )
  VALUES (
    p_order_id,
    'mpesa',
    'manual',
    v_order.total,
    'KES',
    'pending',
    v_reference,
    v_phone
  )
  RETURNING id, created_at
  INTO v_payment_id, v_created_at;

  UPDATE public.orders
  SET
    payment_status = 'pending',
    updated_at = now()
  WHERE id = p_order_id;

  RETURN jsonb_build_object(
    'payment_id', v_payment_id,
    'order_id', p_order_id,
    'amount', v_order.total,
    'status', 'pending',
    'provider_reference', v_reference,
    'created_at', v_created_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_whatsapp_manual_mpesa_payment(
  bigint, text, text, numeric
) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.record_whatsapp_manual_mpesa_payment(
  bigint, text, text, numeric
) TO authenticated;
