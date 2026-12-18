-- SneakersHub 254: delivery arrangements and delivery completion.
-- Local migration only. Do not apply to production without approval.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS delivery_method text,
  ADD COLUMN IF NOT EXISTS delivery_location text,
  ADD COLUMN IF NOT EXISTS delivery_contact_name text,
  ADD COLUMN IF NOT EXISTS delivery_contact_phone text,
  ADD COLUMN IF NOT EXISTS delivery_arrangement_notes text,
  ADD COLUMN IF NOT EXISTS delivery_arrangement_updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS delivery_arrangement_updated_by uuid
    REFERENCES auth.users(id),
  ADD COLUMN IF NOT EXISTS delivered_at timestamptz,
  ADD COLUMN IF NOT EXISTS delivered_by uuid
    REFERENCES auth.users(id);

ALTER TABLE public.orders
  DROP CONSTRAINT IF EXISTS orders_status_check;

ALTER TABLE public.orders
  ADD CONSTRAINT orders_status_check
  CHECK (
    status IN (
      'pending_confirmation',
      'awaiting_payment',
      'paid',
      'processing',
      'shipped',
      'delivered',
      'completed',
      'cancelled'
    )
  );

ALTER TABLE public.orders
  ADD CONSTRAINT orders_delivery_method_check
  CHECK (
    delivery_method IS NULL
    OR delivery_method IN (
      'customer_pickup',
      'meeting_point',
      'rider_delivery'
    )
  );

CREATE OR REPLACE FUNCTION public.save_order_delivery_arrangement(
  p_order_id bigint,
  p_delivery_method text,
  p_delivery_location text,
  p_delivery_contact_name text DEFAULT NULL,
  p_delivery_contact_phone text DEFAULT NULL,
  p_delivery_arrangement_notes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_order public.orders%ROWTYPE;
  v_method text;
  v_location text;
  v_contact_name text;
  v_contact_phone text;
  v_notes text;
BEGIN
  IF NOT public.is_store_admin() OR auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Administrator access required.';
  END IF;

  IF p_order_id IS NULL OR p_order_id <= 0 THEN
    RAISE EXCEPTION 'Invalid order.';
  END IF;

  v_method := lower(btrim(coalesce(p_delivery_method, '')));
  v_location := btrim(coalesce(p_delivery_location, ''));
  v_contact_name := nullif(btrim(coalesce(p_delivery_contact_name, '')), '');
  v_contact_phone := nullif(btrim(coalesce(p_delivery_contact_phone, '')), '');
  v_notes := nullif(btrim(coalesce(p_delivery_arrangement_notes, '')), '');

  IF v_method NOT IN (
    'customer_pickup',
    'meeting_point',
    'rider_delivery'
  ) THEN
    RAISE EXCEPTION 'Choose a valid delivery method.';
  END IF;

  IF v_location = '' OR length(v_location) > 500 THEN
    RAISE EXCEPTION 'Enter a delivery location of no more than 500 characters.';
  END IF;

  IF v_contact_name IS NOT NULL AND length(v_contact_name) > 120 THEN
    RAISE EXCEPTION 'Contact name must be 120 characters or fewer.';
  END IF;

  IF v_contact_phone IS NOT NULL AND length(v_contact_phone) > 40 THEN
    RAISE EXCEPTION 'Contact phone must be 40 characters or fewer.';
  END IF;

  IF v_notes IS NOT NULL AND length(v_notes) > 1000 THEN
    RAISE EXCEPTION 'Delivery notes must be 1000 characters or fewer.';
  END IF;

  SELECT *
  INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found.';
  END IF;

  IF v_order.status IS DISTINCT FROM 'shipped'
     OR v_order.dispatched_at IS NULL
     OR v_order.reservation_status IS DISTINCT FROM 'consumed' THEN
    RAISE EXCEPTION 'Delivery arrangements can only be saved for dispatched orders awaiting delivery.';
  END IF;

  UPDATE public.orders
  SET
    delivery_method = v_method,
    delivery_location = v_location,
    delivery_contact_name = v_contact_name,
    delivery_contact_phone = v_contact_phone,
    delivery_arrangement_notes = v_notes,
    delivery_arrangement_updated_at = now(),
    delivery_arrangement_updated_by = auth.uid(),
    updated_at = now()
  WHERE id = p_order_id;

  RETURN jsonb_build_object(
    'success', true,
    'order_id', p_order_id,
    'delivery_method', v_method,
    'delivery_location', v_location,
    'delivery_arrangement_updated_at', now()
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.mark_order_delivered(
  p_order_id bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_order public.orders%ROWTYPE;
  v_delivered_at timestamptz;
BEGIN
  IF NOT public.is_store_admin() OR auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Administrator access required.';
  END IF;

  IF p_order_id IS NULL OR p_order_id <= 0 THEN
    RAISE EXCEPTION 'Invalid order.';
  END IF;

  SELECT *
  INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found.';
  END IF;

  IF v_order.status = 'delivered' THEN
    RETURN jsonb_build_object(
      'success', true,
      'already_delivered', true,
      'order_id', p_order_id,
      'order_status', v_order.status,
      'delivered_at', v_order.delivered_at
    );
  END IF;

  IF v_order.status IS DISTINCT FROM 'shipped'
     OR v_order.dispatched_at IS NULL
     OR v_order.reservation_status IS DISTINCT FROM 'consumed' THEN
    RAISE EXCEPTION 'Only dispatched orders awaiting delivery can be marked delivered.';
  END IF;

  IF v_order.delivery_method IS NULL
     OR v_order.delivery_location IS NULL
     OR btrim(v_order.delivery_location) = '' THEN
    RAISE EXCEPTION 'Save the delivery arrangements before marking this order delivered.';
  END IF;

  v_delivered_at := now();

  UPDATE public.orders
  SET
    status = 'delivered',
    delivered_at = v_delivered_at,
    delivered_by = auth.uid(),
    updated_at = v_delivered_at
  WHERE id = p_order_id;

  RETURN jsonb_build_object(
    'success', true,
    'already_delivered', false,
    'order_id', p_order_id,
    'order_status', 'delivered',
    'delivered_at', v_delivered_at
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.save_order_delivery_arrangement(
  bigint, text, text, text, text, text
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.save_order_delivery_arrangement(
  bigint, text, text, text, text, text
) TO authenticated, postgres, service_role;

REVOKE ALL ON FUNCTION public.mark_order_delivered(bigint)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.mark_order_delivered(bigint)
  TO authenticated, postgres, service_role;
