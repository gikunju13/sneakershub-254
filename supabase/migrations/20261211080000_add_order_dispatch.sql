-- Secure, atomic order dispatch.
-- Local only. Do not apply to the hosted database without approval.

ALTER TABLE public.orders
  ADD COLUMN dispatched_at timestamptz,
  ADD COLUMN dispatched_by uuid REFERENCES auth.users(id);

CREATE OR REPLACE FUNCTION public.dispatch_order(
  p_order_id bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_order public.orders%ROWTYPE;
  v_size public.product_sizes%ROWTYPE;
  v_required record;
  v_admin_id uuid;
  v_expected_reserved bigint;
  v_updated_rows integer;
  v_dispatched_at timestamptz;
BEGIN
  IF NOT public.is_store_admin() THEN
    RAISE EXCEPTION 'ADMIN_REQUIRED';
  END IF;

  IF p_order_id IS NULL OR p_order_id < 1 THEN
    RAISE EXCEPTION 'INVALID_ORDER_ID';
  END IF;

  v_admin_id := auth.uid();

  IF v_admin_id IS NULL THEN
    RAISE EXCEPTION 'ADMIN_REQUIRED';
  END IF;

  -- Lock the order before touching its stock rows.
  SELECT *
  INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND';
  END IF;

  -- A retry after successful dispatch must never deduct stock again.
  IF v_order.status IN ('shipped', 'completed')
     AND v_order.reservation_status = 'consumed'
     AND v_order.dispatched_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'order_id', v_order.id,
      'order_status', v_order.status,
      'reservation_status', v_order.reservation_status,
      'dispatched_at', v_order.dispatched_at,
      'already_dispatched', true
    );
  END IF;

  IF v_order.status NOT IN ('paid', 'processing')
     OR v_order.payment_status <> 'paid'
     OR v_order.reservation_status <> 'reserved' THEN
    RAISE EXCEPTION 'ORDER_NOT_ELIGIBLE_FOR_DISPATCH';
  END IF;

  IF v_order.delivery_fee IS NULL OR v_order.total IS NULL THEN
    RAISE EXCEPTION 'ORDER_TOTAL_NOT_CONFIRMED';
  END IF;

  -- Require a matching, verified M-Pesa payment record.
  IF NOT EXISTS (
    SELECT 1
    FROM public.payments p
    WHERE p.order_id = v_order.id
      AND p.provider = 'mpesa'
      AND p.payment_method = 'manual'
      AND p.status = 'successful'
      AND p.currency = 'KES'
      AND p.amount = v_order.total
  ) THEN
    RAISE EXCEPTION 'VERIFIED_PAYMENT_RECORD_NOT_FOUND';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.order_items oi
    WHERE oi.order_id = v_order.id
  ) THEN
    RAISE EXCEPTION 'ORDER_HAS_NO_ITEMS';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.order_items oi
    WHERE oi.order_id = v_order.id
      AND (
        oi.product_id IS NULL
        OR oi.product_size IS NULL
        OR pg_catalog.btrim(oi.product_size) = ''
      )
  ) THEN
    RAISE EXCEPTION 'ORDER_ITEM_PRODUCT_OR_SIZE_MISSING';
  END IF;

  -- Aggregate duplicate product-size lines and lock stock rows
  -- in a consistent order to reduce deadlock risk.
  FOR v_required IN
    SELECT
      oi.product_id,
      oi.product_size,
      pg_catalog.sum(oi.quantity)::bigint AS quantity
    FROM public.order_items oi
    WHERE oi.order_id = v_order.id
    GROUP BY oi.product_id, oi.product_size
    ORDER BY oi.product_id, oi.product_size
  LOOP
    SELECT *
    INTO v_size
    FROM public.product_sizes ps
    WHERE ps.product_id = v_required.product_id
      AND ps.size = v_required.product_size
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'PRODUCT_SIZE_STOCK_ROW_NOT_FOUND';
    END IF;

    IF v_size.stock < v_required.quantity
       OR v_size.reserved_stock < v_required.quantity THEN
      RAISE EXCEPTION 'INSUFFICIENT_RESERVED_STOCK';
    END IF;

    -- The stored reservation count must match all active orders.
    SELECT COALESCE(
      pg_catalog.sum(oi.quantity),
      0
    )::bigint
    INTO v_expected_reserved
    FROM public.order_items oi
    JOIN public.orders o ON o.id = oi.order_id
    WHERE oi.product_id = v_required.product_id
      AND oi.product_size = v_required.product_size
      AND o.reservation_status = 'reserved';

    IF v_size.reserved_stock::bigint <> v_expected_reserved THEN
      RAISE EXCEPTION 'STOCK_RESERVATION_MISMATCH';
    END IF;

    UPDATE public.product_sizes
    SET
      stock = stock - v_required.quantity,
      reserved_stock = reserved_stock - v_required.quantity
    WHERE id = v_size.id
      AND stock >= v_required.quantity
      AND reserved_stock >= v_required.quantity;

    GET DIAGNOSTICS v_updated_rows = ROW_COUNT;

    IF v_updated_rows <> 1 THEN
      RAISE EXCEPTION 'STOCK_UPDATE_FAILED';
    END IF;
  END LOOP;

  v_dispatched_at := pg_catalog.now();

  UPDATE public.orders
  SET
    status = 'shipped',
    reservation_status = 'consumed',
    dispatched_at = v_dispatched_at,
    dispatched_by = v_admin_id,
    updated_at = v_dispatched_at
  WHERE id = v_order.id;

  RETURN pg_catalog.jsonb_build_object(
    'order_id', v_order.id,
    'order_status', 'shipped',
    'reservation_status', 'consumed',
    'dispatched_at', v_dispatched_at,
    'already_dispatched', false
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.dispatch_order(bigint)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.dispatch_order(bigint)
  TO authenticated, postgres, service_role;
