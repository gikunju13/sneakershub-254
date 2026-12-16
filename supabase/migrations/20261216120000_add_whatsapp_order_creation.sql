-- WhatsApp admin order creation with atomic stock reservation and tracking.
-- LOCAL REVIEW ONLY. Do not apply to the hosted database without separate approval.

CREATE OR REPLACE FUNCTION public.create_whatsapp_order_with_tracking(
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
  v_request_payload jsonb;
  v_request_hash text;
  v_existing_order_id bigint;
  v_existing_request_hash text;
  v_existing_revoked_at timestamptz;
  v_order jsonb;
  v_order_id bigint;
  v_order_number text;
  v_subtotal numeric(10,2) := 0;
  v_reservation_expires_at timestamptz;
  v_item record;
  v_product record;
  v_product_id bigint;
  v_quantity integer;
  v_size text;
  v_item_key text;
  v_seen_items text[] := ARRAY[]::text[];
BEGIN
  -- Defence in depth: only a signed-in store administrator may create this order.
  IF NOT public.is_store_admin() OR auth.uid() IS NULL THEN
    RAISE EXCEPTION 'ADMIN_REQUIRED';
  END IF;

  IF p_customer_name IS NULL OR pg_catalog.btrim(p_customer_name) = ''
     OR p_customer_phone IS NULL OR pg_catalog.btrim(p_customer_phone) = ''
     OR p_county IS NULL OR pg_catalog.btrim(p_county) = ''
     OR p_town IS NULL OR pg_catalog.btrim(p_town) = ''
     OR p_delivery_address IS NULL OR pg_catalog.btrim(p_delivery_address) = '' THEN
    RAISE EXCEPTION 'Please complete all required customer and delivery details.';
  END IF;

  IF pg_catalog.length(pg_catalog.btrim(p_customer_name)) > 120
     OR pg_catalog.length(pg_catalog.btrim(p_customer_phone)) > 20
     OR pg_catalog.length(pg_catalog.btrim(p_county)) > 100
     OR pg_catalog.length(pg_catalog.btrim(p_town)) > 100
     OR pg_catalog.length(pg_catalog.btrim(p_delivery_address)) > 500
     OR (p_customer_email IS NOT NULL AND pg_catalog.length(pg_catalog.btrim(p_customer_email)) > 254)
     OR (p_delivery_instructions IS NOT NULL AND pg_catalog.length(pg_catalog.btrim(p_delivery_instructions)) > 500) THEN
    RAISE EXCEPTION 'Customer or delivery details exceed the allowed length.';
  END IF;

  IF p_tracking_token_hash IS NULL
     OR p_tracking_token_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid tracking token hash.';
  END IF;

  IF p_items IS NULL
     OR pg_catalog.jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Invalid WhatsApp order request.';
  END IF;

  IF pg_catalog.jsonb_array_length(p_items) = 0
     OR pg_catalog.jsonb_array_length(p_items) > 30 THEN
    RAISE EXCEPTION 'Invalid WhatsApp order request.';
  END IF;

  -- Validate items before casts, fingerprint construction, or retry lookup.
  FOR v_item IN
    SELECT item.value
    FROM pg_catalog.jsonb_array_elements(p_items) AS item(value)
  LOOP
    IF pg_catalog.jsonb_typeof(v_item.value) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'Invalid cart item.';
    END IF;

    IF pg_catalog.jsonb_typeof(v_item.value->'product_id') IS DISTINCT FROM 'number'
       OR coalesce(v_item.value->>'product_id', '') !~ '^[0-9]{1,19}$' THEN
      RAISE EXCEPTION 'Invalid product ID.';
    END IF;

    IF (v_item.value->>'product_id')::numeric < 1
       OR (v_item.value->>'product_id')::numeric > 9223372036854775807 THEN
      RAISE EXCEPTION 'Invalid product ID.';
    END IF;

    IF pg_catalog.jsonb_typeof(v_item.value->'quantity') IS DISTINCT FROM 'number'
       OR coalesce(v_item.value->>'quantity', '') !~ '^[0-9]{1,3}$'
       OR (v_item.value->>'quantity')::integer < 1
       OR (v_item.value->>'quantity')::integer > 100 THEN
      RAISE EXCEPTION 'Requested quantity is too large.';
    END IF;

    IF pg_catalog.jsonb_typeof(v_item.value->'size') IS DISTINCT FROM 'string'
       OR v_item.value->>'size' IS NULL
       OR pg_catalog.length(pg_catalog.btrim(v_item.value->>'size')) = 0
       OR pg_catalog.length(pg_catalog.btrim(v_item.value->>'size')) > 20 THEN
      RAISE EXCEPTION 'Invalid cart item.';
    END IF;

    v_item_key := (v_item.value->>'product_id')::numeric::text
      || ':' || pg_catalog.btrim(v_item.value->>'size');

    IF v_item_key = ANY(v_seen_items) THEN
      RAISE EXCEPTION 'Duplicate product sizes are not allowed.';
    END IF;

    v_seen_items := pg_catalog.array_append(v_seen_items, v_item_key);
  END LOOP;

  -- Source is part of the fingerprint, preventing website/WhatsApp token reuse.
  v_request_payload := pg_catalog.jsonb_build_object(
    'source', 'whatsapp',
    'customer_name', pg_catalog.btrim(p_customer_name),
    'customer_phone', pg_catalog.btrim(p_customer_phone),
    'customer_email', nullif(pg_catalog.btrim(p_customer_email), ''),
    'county', pg_catalog.btrim(p_county),
    'town', pg_catalog.btrim(p_town),
    'delivery_address', pg_catalog.btrim(p_delivery_address),
    'delivery_instructions', nullif(pg_catalog.btrim(p_delivery_instructions), ''),
    'items', (
      SELECT pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'product_id', (item.value->>'product_id')::bigint,
          'size', pg_catalog.btrim(item.value->>'size'),
          'quantity', (item.value->>'quantity')::integer
        )
        ORDER BY
          (item.value->>'product_id')::bigint,
          pg_catalog.btrim(item.value->>'size')
      )
      FROM pg_catalog.jsonb_array_elements(p_items) AS item(value)
    )
  );

  v_request_hash := pg_catalog.encode(
    extensions.digest(v_request_payload::text, 'sha256'),
    'hex'
  );

  -- Serialize concurrent submissions using the same tracking token.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_tracking_token_hash, 0)
  );

  SELECT tracking.order_id, tracking.request_hash, tracking.revoked_at
  INTO v_existing_order_id, v_existing_request_hash, v_existing_revoked_at
  FROM public.order_tracking_tokens AS tracking
  WHERE tracking.token_hash = p_tracking_token_hash;

  IF FOUND THEN
    IF v_existing_revoked_at IS NOT NULL THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_REVOKED';
    END IF;

    IF v_existing_request_hash <> v_request_hash THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED';
    END IF;

    SELECT pg_catalog.jsonb_build_object(
      'order_id', orders.id,
      'order_number', orders.order_number,
      'subtotal', orders.subtotal,
      'status', orders.status,
      'payment_status', orders.payment_status,
      'reservation_status', orders.reservation_status,
      'reservation_expires_at', orders.reservation_expires_at,
      'source', orders.source
    )
    INTO v_order
    FROM public.orders AS orders
    WHERE orders.id = v_existing_order_id;

    IF v_order IS NULL THEN
      RAISE EXCEPTION 'The original order could not be retrieved.';
    END IF;

    RETURN v_order;
  END IF;

  -- Lock inventory in deterministic order, then validate live prices and stock.
  FOR v_item IN
    SELECT item.value
    FROM pg_catalog.jsonb_array_elements(p_items) AS item(value)
    ORDER BY
      (item.value->>'product_id')::bigint,
      pg_catalog.btrim(item.value->>'size')
  LOOP
    v_product_id := (v_item.value->>'product_id')::bigint;
    v_quantity := (v_item.value->>'quantity')::integer;
    v_size := pg_catalog.btrim(v_item.value->>'size');

    SELECT p.id, p.name, p.price, ps.stock, ps.reserved_stock
    INTO v_product
    FROM public.products AS p
    JOIN public.product_sizes AS ps ON ps.product_id = p.id
    WHERE p.id = v_product_id
      AND ps.size = v_size
      AND p.status = 'Published'
    FOR UPDATE OF p, ps;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'A product or selected size is no longer available.';
    END IF;

    IF (v_product.stock - v_product.reserved_stock) < v_quantity THEN
      RAISE EXCEPTION 'Insufficient available stock for % size %.',
        v_product.name, v_size;
    END IF;

    v_subtotal := v_subtotal + (v_product.price * v_quantity);
  END LOOP;

  v_order_number := 'SH254-' || pg_catalog.upper(
    pg_catalog.substr(
      pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''),
      1,
      10
    )
  );
  v_reservation_expires_at := pg_catalog.now() + interval '48 hours';

  INSERT INTO public.orders (
    order_number,
    customer_name,
    customer_phone,
    customer_email,
    county,
    town,
    delivery_address,
    delivery_instructions,
    subtotal,
    status,
    payment_status,
    reservation_status,
    reservation_expires_at,
    source
  )
  VALUES (
    v_order_number,
    pg_catalog.btrim(p_customer_name),
    pg_catalog.btrim(p_customer_phone),
    nullif(pg_catalog.btrim(p_customer_email), ''),
    pg_catalog.btrim(p_county),
    pg_catalog.btrim(p_town),
    pg_catalog.btrim(p_delivery_address),
    nullif(pg_catalog.btrim(p_delivery_instructions), ''),
    v_subtotal,
    'pending_confirmation',
    'unpaid',
    'reserved',
    v_reservation_expires_at,
    'whatsapp'
  )
  RETURNING id INTO v_order_id;

  -- Save item snapshots and reserve stock while the inventory locks are held.
  FOR v_item IN
    SELECT item.value
    FROM pg_catalog.jsonb_array_elements(p_items) AS item(value)
  LOOP
    v_product_id := (v_item.value->>'product_id')::bigint;
    v_quantity := (v_item.value->>'quantity')::integer;
    v_size := pg_catalog.btrim(v_item.value->>'size');

    SELECT p.id, p.name, p.price
    INTO v_product
    FROM public.products AS p
    JOIN public.product_sizes AS ps ON ps.product_id = p.id
    WHERE p.id = v_product_id
      AND ps.size = v_size
      AND p.status = 'Published';

    INSERT INTO public.order_items (
      order_id, product_id, product_name, product_size, quantity, unit_price
    )
    VALUES (
      v_order_id, v_product.id, v_product.name, v_size, v_quantity, v_product.price
    );

    UPDATE public.product_sizes
    SET reserved_stock = reserved_stock + v_quantity
    WHERE product_id = v_product_id
      AND size = v_size;
  END LOOP;

  INSERT INTO public.order_tracking_tokens (
    order_id,
    token_hash,
    request_hash
  )
  VALUES (
    v_order_id,
    p_tracking_token_hash,
    v_request_hash
  );

  RETURN pg_catalog.jsonb_build_object(
    'order_id', v_order_id,
    'order_number', v_order_number,
    'subtotal', v_subtotal,
    'status', 'pending_confirmation',
    'payment_status', 'unpaid',
    'reservation_status', 'reserved',
    'reservation_expires_at', v_reservation_expires_at,
    'source', 'whatsapp'
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.create_whatsapp_order_with_tracking(
  text, text, text, text, text, text, text, jsonb, text
) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.create_whatsapp_order_with_tracking(
  text, text, text, text, text, text, text, jsonb, text
) TO authenticated;
