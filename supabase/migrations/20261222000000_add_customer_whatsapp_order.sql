-- Public WhatsApp checkout: atomic order creation, reservation and tracking.
-- Called only by the create-customer-whatsapp-order Edge Function (service_role).
-- Validation, lock order, pricing and reservation match public.create_customer_order.
-- Reservations are released by the existing expiry job; this migration does not change it.
-- LOCAL REVIEW ONLY. Do not apply to the hosted database without separate approval.

CREATE OR REPLACE FUNCTION public.create_customer_whatsapp_order_with_tracking(
  p_customer_name text,
  p_customer_phone text,
  p_customer_email text,
  p_county text,
  p_town text,
  p_delivery_address text,
  p_delivery_instructions text,
  p_items jsonb,
  p_tracking_token_hash text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_request_hash text;
  v_existing_request_hash text;
  v_existing_revoked_at timestamptz;
  v_order_id bigint;
  v_order_number text;
  v_subtotal numeric(10,2) := 0;
  v_item jsonb;
  v_product record;
  v_lines jsonb := '[]'::jsonb;
  v_result jsonb;
BEGIN
  IF nullif(trim(p_customer_name), '') IS NULL
     OR nullif(trim(p_customer_phone), '') IS NULL
     OR nullif(trim(p_county), '') IS NULL
     OR nullif(trim(p_town), '') IS NULL
     OR nullif(trim(p_delivery_address), '') IS NULL THEN
    RAISE EXCEPTION 'Please complete all required customer and delivery details.';
  END IF;

  IF length(trim(p_customer_name)) > 120
     OR length(trim(p_customer_phone)) > 20
     OR length(trim(p_county)) > 100
     OR length(trim(p_town)) > 100
     OR length(trim(p_delivery_address)) > 500
     OR length(trim(p_customer_email)) > 254
     OR length(trim(p_delivery_instructions)) > 500 THEN
    RAISE EXCEPTION 'Customer or delivery details exceed the allowed length.';
  END IF;

  IF p_tracking_token_hash IS NULL
     OR p_tracking_token_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid tracking token hash.';
  END IF;

  IF p_items IS NULL
     OR jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Your cart is empty or invalid.';
  END IF;

  IF jsonb_array_length(p_items) = 0
     OR jsonb_array_length(p_items) > 30 THEN
    RAISE EXCEPTION 'Your cart is empty or contains too many items.';
  END IF;

  -- Each check is separate so that no value is cast before it has been validated.
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items)
  LOOP
    IF jsonb_typeof(v_item) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'Invalid cart item.';
    END IF;

    IF jsonb_typeof(v_item->'product_id') IS DISTINCT FROM 'number'
       OR coalesce(v_item->>'product_id', '') !~ '^[1-9][0-9]{0,18}$' THEN
      RAISE EXCEPTION 'Invalid product ID.';
    END IF;

    IF (v_item->>'product_id')::numeric > 9223372036854775807 THEN
      RAISE EXCEPTION 'Invalid product ID.';
    END IF;

    IF jsonb_typeof(v_item->'quantity') IS DISTINCT FROM 'number'
       OR coalesce(v_item->>'quantity', '') !~ '^[1-9][0-9]{0,2}$' THEN
      RAISE EXCEPTION 'Requested quantity is too large.';
    END IF;

    IF (v_item->>'quantity')::integer > 100 THEN
      RAISE EXCEPTION 'Requested quantity is too large.';
    END IF;

    IF jsonb_typeof(v_item->'size') IS DISTINCT FROM 'string'
       OR nullif(trim(v_item->>'size'), '') IS NULL
       OR length(trim(v_item->>'size')) > 20 THEN
      RAISE EXCEPTION 'Invalid cart item.';
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p_items)
    GROUP BY (value->>'product_id')::bigint, trim(value->>'size')
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate product sizes are not allowed.';
  END IF;

  -- 'source' keeps a website tracking token from matching a WhatsApp request.
  SELECT encode(
    extensions.digest(
      jsonb_build_object(
        'source', 'whatsapp',
        'customer_name', trim(p_customer_name),
        'customer_phone', trim(p_customer_phone),
        'customer_email', nullif(trim(p_customer_email), ''),
        'county', trim(p_county),
        'town', trim(p_town),
        'delivery_address', trim(p_delivery_address),
        'delivery_instructions', nullif(trim(p_delivery_instructions), ''),
        'items', jsonb_agg(
          jsonb_build_object(
            'product_id', (value->>'product_id')::bigint,
            'size', trim(value->>'size'),
            'quantity', (value->>'quantity')::integer
          )
          ORDER BY (value->>'product_id')::bigint, trim(value->>'size')
        )
      )::text,
      'sha256'
    ),
    'hex'
  )
  INTO v_request_hash
  FROM jsonb_array_elements(p_items);

  -- Serialise concurrent retries that use the same token.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_tracking_token_hash, 0));

  SELECT t.order_id, t.request_hash, t.revoked_at
  INTO v_order_id, v_existing_request_hash, v_existing_revoked_at
  FROM public.order_tracking_tokens AS t
  WHERE t.token_hash = p_tracking_token_hash;

  IF FOUND THEN
    IF v_existing_revoked_at IS NOT NULL THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_REVOKED';
    END IF;

    IF v_existing_request_hash IS DISTINCT FROM v_request_hash THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED';
    END IF;
  ELSE
    -- Lock inventory in the same order as website checkout, then check and price it.
    FOR v_item IN
      SELECT value
      FROM jsonb_array_elements(p_items)
      ORDER BY (value->>'product_id')::bigint, trim(value->>'size')
    LOOP
      SELECT p.id, p.name, p.price, ps.stock, ps.reserved_stock
      INTO v_product
      FROM public.products AS p
      JOIN public.product_sizes AS ps ON ps.product_id = p.id
      WHERE p.id = (v_item->>'product_id')::bigint
        AND ps.size = trim(v_item->>'size')
        AND p.status = 'Published'
      FOR UPDATE OF p, ps;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'A product or selected size is no longer available.';
      END IF;

      IF (v_product.stock - v_product.reserved_stock) < (v_item->>'quantity')::integer THEN
        RAISE EXCEPTION 'Insufficient available stock for % size %.',
          v_product.name, trim(v_item->>'size');
      END IF;

      v_subtotal := v_subtotal + (v_product.price * (v_item->>'quantity')::integer);

      v_lines := v_lines || jsonb_build_object(
        'product_id', v_product.id,
        'product_name', v_product.name,
        'size', trim(v_item->>'size'),
        'quantity', (v_item->>'quantity')::integer,
        'unit_price', v_product.price
      );
    END LOOP;

    v_order_number :=
      'SH254-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));

    INSERT INTO public.orders (
      order_number, customer_name, customer_phone, customer_email,
      county, town, delivery_address, delivery_instructions,
      subtotal, status, payment_status,
      reservation_status, reservation_expires_at, source
    )
    VALUES (
      v_order_number,
      trim(p_customer_name),
      trim(p_customer_phone),
      nullif(trim(p_customer_email), ''),
      trim(p_county),
      trim(p_town),
      trim(p_delivery_address),
      nullif(trim(p_delivery_instructions), ''),
      v_subtotal,
      'pending_confirmation',
      'unpaid',
      'reserved',
      now() + interval '48 hours',
      'whatsapp'
    )
    RETURNING id INTO v_order_id;

    FOR v_item IN SELECT value FROM jsonb_array_elements(v_lines)
    LOOP
      INSERT INTO public.order_items (
        order_id, product_id, product_name, product_size, quantity, unit_price
      )
      VALUES (
        v_order_id,
        (v_item->>'product_id')::bigint,
        v_item->>'product_name',
        v_item->>'size',
        (v_item->>'quantity')::integer,
        (v_item->>'unit_price')::numeric
      );

      UPDATE public.product_sizes
      SET reserved_stock = reserved_stock + (v_item->>'quantity')::integer
      WHERE product_id = (v_item->>'product_id')::bigint
        AND size = v_item->>'size';
    END LOOP;

    INSERT INTO public.order_tracking_tokens (order_id, token_hash, request_hash)
    VALUES (v_order_id, p_tracking_token_hash, v_request_hash);
  END IF;

  -- One response path, read from the saved rows, for new orders and retries.
  SELECT jsonb_build_object(
    'order_id', o.id,
    'order_number', o.order_number,
    'source', o.source,
    'customer_name', o.customer_name,
    'customer_phone', o.customer_phone,
    'customer_email', o.customer_email,
    'county', o.county,
    'town', o.town,
    'delivery_address', o.delivery_address,
    'delivery_instructions', o.delivery_instructions,
    'subtotal', o.subtotal,
    'status', o.status,
    'payment_status', o.payment_status,
    'reservation_status', o.reservation_status,
    'reservation_expires_at', o.reservation_expires_at,
    'items', (
      SELECT jsonb_agg(
        jsonb_build_object(
          'product_name', i.product_name,
          'size', i.product_size,
          'quantity', i.quantity,
          'unit_price', i.unit_price,
          'line_total', i.unit_price * i.quantity
        )
        ORDER BY i.id
      )
      FROM public.order_items AS i
      WHERE i.order_id = o.id
    )
  )
  INTO v_result
  FROM public.orders AS o
  WHERE o.id = v_order_id;

  IF v_result IS NULL THEN
    RAISE EXCEPTION 'The original order could not be retrieved.';
  END IF;

  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.create_customer_whatsapp_order_with_tracking(
  text, text, text, text, text, text, text, jsonb, text
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_customer_whatsapp_order_with_tracking(
  text, text, text, text, text, text, text, jsonb, text
) TO service_role;
