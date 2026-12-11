-- Checkout idempotency.
-- This migration is local until explicitly applied to the hosted database.

ALTER TABLE public.order_tracking_tokens
  ADD COLUMN request_hash text;

DO $migration$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.order_tracking_tokens
    WHERE request_hash IS NULL
  ) THEN
    RAISE EXCEPTION
      'Cannot enable checkout idempotency: existing tracking records need a reviewed fingerprint migration.';
  END IF;
END;
$migration$;

ALTER TABLE public.order_tracking_tokens
  ALTER COLUMN request_hash SET NOT NULL;

ALTER TABLE public.order_tracking_tokens
  ADD CONSTRAINT order_tracking_tokens_request_hash_check
  CHECK (request_hash ~ '^[a-f0-9]{64}$');


CREATE OR REPLACE FUNCTION public.create_customer_order_with_tracking(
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
  v_item jsonb;
  v_product_id_text text;
  v_quantity_text text;
  v_size text;
  v_item_key text;
  v_seen_items text[] := ARRAY[]::text[];
BEGIN
  IF p_tracking_token_hash IS NULL
     OR p_tracking_token_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid tracking token hash.';
  END IF;

  IF p_items IS NULL
     OR pg_catalog.jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Invalid checkout request.';
  END IF;

  IF pg_catalog.jsonb_array_length(p_items) = 0
     OR pg_catalog.jsonb_array_length(p_items) > 30 THEN
    RAISE EXCEPTION 'Invalid checkout request.';
  END IF;

  -- Validate every item before fingerprint casts or retry lookup.
  FOR v_item IN
    SELECT item.value
    FROM pg_catalog.jsonb_array_elements(p_items) AS item(value)
  LOOP
    IF pg_catalog.jsonb_typeof(v_item) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'Invalid cart item.';
    END IF;

    v_product_id_text := v_item->>'product_id';
    v_quantity_text := v_item->>'quantity';
    v_size := v_item->>'size';

    IF pg_catalog.jsonb_typeof(v_item->'product_id') IS DISTINCT FROM 'number'
       OR v_product_id_text !~ '^[0-9]{1,19}$' THEN
      RAISE EXCEPTION 'Invalid product ID.';
    END IF;

    IF v_product_id_text::numeric < 1
       OR v_product_id_text::numeric > 9223372036854775807 THEN
      RAISE EXCEPTION 'Invalid product ID.';
    END IF;

    IF pg_catalog.jsonb_typeof(v_item->'quantity') IS DISTINCT FROM 'number'
       OR v_quantity_text !~ '^[0-9]{1,3}$' THEN
      RAISE EXCEPTION 'Requested quantity is too large.';
    END IF;

    IF v_quantity_text::integer < 1
       OR v_quantity_text::integer > 100 THEN
      RAISE EXCEPTION 'Requested quantity is too large.';
    END IF;

    IF pg_catalog.jsonb_typeof(v_item->'size') IS DISTINCT FROM 'string'
       OR v_size IS NULL
       OR pg_catalog.length(pg_catalog.btrim(v_size)) = 0
       OR pg_catalog.length(pg_catalog.btrim(v_size)) > 20 THEN
      RAISE EXCEPTION 'Invalid cart item.';
    END IF;

    v_item_key := (v_product_id_text::numeric)::text || ':' || pg_catalog.btrim(v_size);

    IF v_item_key = ANY(v_seen_items) THEN
      RAISE EXCEPTION 'Duplicate product sizes are not allowed.';
    END IF;

    v_seen_items := pg_catalog.array_append(v_seen_items, v_item_key);
  END LOOP;

  -- Normalize fields exactly as create_customer_order does.
  -- Sort cart items so their submitted order does not affect the fingerprint.
  v_request_payload := pg_catalog.jsonb_build_object(
    'customer_name', trim(p_customer_name),
    'customer_phone', trim(p_customer_phone),
    'customer_email', nullif(trim(p_customer_email), ''),
    'county', trim(p_county),
    'town', trim(p_town),
    'delivery_address', trim(p_delivery_address),
    'delivery_instructions', nullif(trim(p_delivery_instructions), ''),
    'items', (
      SELECT pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'product_id', (item.value->>'product_id')::bigint,
          'size', trim(item.value->>'size'),
          'quantity', (item.value->>'quantity')::integer
        )
        ORDER BY
          (item.value->>'product_id')::bigint,
          trim(item.value->>'size')
      )
      FROM pg_catalog.jsonb_array_elements(p_items) AS item(value)
    )
  );

  v_request_hash := encode(
    extensions.digest(v_request_payload::text, 'sha256'),
    'hex'
  );

  -- Serialize requests using the same token, including concurrent retries.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_tracking_token_hash, 0)
  );

  SELECT
    tracking.order_id,
    tracking.request_hash,
    tracking.revoked_at
  INTO
    v_existing_order_id,
    v_existing_request_hash,
    v_existing_revoked_at
  FROM public.order_tracking_tokens AS tracking
  WHERE tracking.token_hash = p_tracking_token_hash;

  IF FOUND THEN
    IF v_existing_revoked_at IS NOT NULL THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_REVOKED';
    END IF;

    IF v_existing_request_hash <> v_request_hash THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED';
    END IF;

    -- Identical retry: return the original order without reserving stock again.
    SELECT pg_catalog.jsonb_build_object(
      'order_id', orders.id,
      'order_number', orders.order_number,
      'subtotal', orders.subtotal,
      'status', orders.status,
      'payment_status', orders.payment_status,
      'reservation_status', orders.reservation_status,
      'reservation_expires_at', orders.reservation_expires_at
    )
    INTO v_order
    FROM public.orders AS orders
    WHERE orders.id = v_existing_order_id;

    IF v_order IS NULL THEN
      RAISE EXCEPTION 'The original order could not be retrieved.';
    END IF;

    RETURN v_order;
  END IF;

  -- First submission: create the order and reserve inventory.
  v_order := public.create_customer_order(
    p_customer_name,
    p_customer_phone,
    p_customer_email,
    p_county,
    p_town,
    p_delivery_address,
    p_delivery_instructions,
    p_items
  );

  v_order_id := (v_order->>'order_id')::bigint;

  IF v_order_id IS NULL THEN
    RAISE EXCEPTION 'Order creation did not return an order ID.';
  END IF;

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

  RETURN v_order;
END;
$function$;

-- Preserve the restricted RPC access.
REVOKE ALL ON FUNCTION public.create_customer_order_with_tracking(
  text, text, text, text, text, text, text, jsonb, text
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_customer_order_with_tracking(
  text, text, text, text, text, text, text, jsonb, text
) TO postgres, service_role;
