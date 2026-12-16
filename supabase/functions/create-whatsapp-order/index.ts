import "@supabase/functions-js/edge-runtime.d.ts";
import { withSupabase } from "@supabase/server";

function textField(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;

  const cleaned = value.trim();
  if (!cleaned || cleaned.length > maxLength) return null;

  return cleaned;
}

function optionalText(value: unknown, maxLength: number): string | null {
  if (value === undefined || value === null) return "";

  if (typeof value !== "string") return null;

  const cleaned = value.trim();

  if (cleaned.length > maxLength) return null;

  return cleaned;
}

async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token),
  );

  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export default {
  fetch: withSupabase({ auth: "user" }, async (req, ctx) => {
    if (req.method !== "POST") {
      return Response.json(
        { error: "Method not allowed." },
        { status: 405 },
      );
    }

    const contentType = req.headers.get("content-type") || "";
    if (!contentType.includes("application/json")) {
      return Response.json(
        { error: "Content-Type must be application/json." },
        { status: 415 },
      );
    }

    try {
      const rawBody = await req.text();

      if (rawBody.length > 16000) {
        return Response.json(
          { error: "Order request is too large." },
          { status: 413 },
        );
      }

      let parsed: unknown;

      try {
        parsed = JSON.parse(rawBody);
      } catch {
        return Response.json(
          { code: "INVALID_REQUEST", error: "The order details could not be read." },
          { status: 400 },
        );
      }

      if (
        !parsed ||
        typeof parsed !== "object" ||
        Array.isArray(parsed)
      ) {
        return Response.json(
          { code: "INVALID_REQUEST", error: "Invalid order request." },
          { status: 400 },
        );
      }

      const body = parsed as Record<string, unknown>;

      const idempotencyToken = body.idempotency_token;

      if (
        typeof idempotencyToken !== "string" ||
        !/^[A-Za-z0-9_-]{43}$/.test(idempotencyToken)
      ) {
        return Response.json(
          {
            code: "INVALID_IDEMPOTENCY_TOKEN",
            error: "The order session is invalid. Please refresh and try again.",
          },
          { status: 400 },
        );
      }

      const customerName = textField(body.customer_name, 120);
      const customerPhone = textField(body.customer_phone, 30);
      const county = textField(body.county, 100);
      const town = textField(body.town, 100);
      const deliveryAddress = textField(body.delivery_address, 300);

      if (
        !customerName ||
        !customerPhone ||
        !county ||
        !town ||
        !deliveryAddress
      ) {
        return Response.json(
          {
            code: "INVALID_CUSTOMER_DETAILS",
            error: "Enter the customer's name, phone number, county, town and delivery address.",
          },
          { status: 400 },
        );
      }

      if (!/^(?:\+?254|0)?[17][0-9]{8}$/.test(customerPhone)) {
        return Response.json(
          {
            code: "INVALID_PHONE",
            error: "Enter a valid Kenyan mobile number.",
          },
          { status: 400 },
        );
      }

      const customerEmail = optionalText(body.customer_email, 254);
      const deliveryInstructions = optionalText(
        body.delivery_instructions,
        500,
      );

      if (customerEmail === null || deliveryInstructions === null) {
        return Response.json(
          {
            code: "INVALID_OPTIONAL_DETAILS",
            error: "The email address or delivery instructions are invalid or too long.",
          },
          { status: 400 },
        );
      }

      if (
        customerEmail &&
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)
      ) {
        return Response.json(
          { code: "INVALID_EMAIL", error: "Enter a valid email address or leave it blank." },
          { status: 400 },
        );
      }

      if (
        !Array.isArray(body.items) ||
        body.items.length < 1 ||
        body.items.length > 30
      ) {
        return Response.json(
          { code: "INVALID_CART", error: "Add between 1 and 30 order items." },
          { status: 400 },
        );
      }

      const seenItems = new Set<string>();
      const items: Array<{
        product_id: number;
        size: string;
        quantity: number;
      }> = [];

      for (const item of body.items) {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          return Response.json(
            { code: "INVALID_CART_ITEM", error: "One of the order items is invalid." },
            { status: 400 },
          );
        }

        const row = item as Record<string, unknown>;
        const productId = row.product_id;
        const size = textField(row.size, 20);
        const quantity = row.quantity;

        if (
          typeof productId !== "number" ||
          !Number.isSafeInteger(productId) ||
          productId <= 0 ||
          !size ||
          typeof quantity !== "number" ||
          !Number.isSafeInteger(quantity) ||
          quantity < 1 ||
          quantity > 100
        ) {
          return Response.json(
            { code: "INVALID_CART_ITEM", error: "Check each product, size and quantity." },
            { status: 400 },
          );
        }

        const key = `${productId}:${size}`;
        if (seenItems.has(key)) {
          return Response.json(
            { code: "DUPLICATE_CART_ITEMS", error: "The same product and size appears more than once." },
            { status: 400 },
          );
        }

        seenItems.add(key);
        items.push({
          product_id: productId,
          size,
          quantity,
        });
      }

      const trackingToken = idempotencyToken;
      const trackingTokenHash = await hashToken(trackingToken);

      const { data, error } = await ctx.supabase.rpc(
        "create_whatsapp_order_with_tracking",
        {
          p_customer_name: customerName,
          p_customer_phone: customerPhone,
          p_customer_email: customerEmail,
          p_county: county,
          p_town: town,
          p_delivery_address: deliveryAddress,
          p_delivery_instructions: deliveryInstructions,
          p_items: items,
          p_tracking_token_hash: trackingTokenHash,
        },
      );

      if (error) {
        console.error("WhatsApp order creation failed:", error);

        if (error.code === "P0001") {
          const stockMatch = error.message.match(
            /^Insufficient available stock for (.+) size ([^.]+)\.$/,
          );

          if (stockMatch) {
            return Response.json(
              {
                code: "INSUFFICIENT_STOCK",
                error: `Not enough available stock for ${stockMatch[1]}, size ${stockMatch[2]}. Refresh the catalogue and adjust the order.`,
              },
              { status: 409 },
            );
          }

          const messages: Record<string, string> = {
            "Please complete all required customer and delivery details.": "Some required customer or delivery details are missing.",
            "Your cart is empty or invalid.": "The order items are invalid.",
            "Your cart is empty or contains too many items.": "The order must contain between 1 and 30 items.",
            "Invalid cart item.": "One of the order items is invalid.",
            "Invalid product ID.": "One of the selected products is invalid.",
            "Requested quantity is too large.": "A requested quantity is too large.",
            "Duplicate product sizes are not allowed.": "The same product and size appears more than once.",
            "A product or selected size is no longer available.": "A selected product or size is no longer available.",
          };

          return Response.json(
            {
              code: "ORDER_REJECTED",
              error: messages[error.message] || "The database rejected this order. Check the details and try again.",
            },
            { status: 400 },
          );
        }

        if (
          error.message === "IDEMPOTENCY_KEY_REUSED" ||
          error.message === "IDEMPOTENCY_KEY_REVOKED"
        ) {
          return Response.json(
            { code: error.message, error: "The tracking session could not be reused. Please create a fresh order." },
            { status: 409 },
          );
        }

        return Response.json(
          { error: "The order could not be created. Please try again." },
          { status: 500 },
        );
      }

      return Response.json(
        {
          success: true,
          order: data,
          tracking_path: `/#/track/${trackingToken}`,
          message: "WhatsApp order created and stock reserved.",
        },
        { status: 201 },
      );
    } catch (error) {
      console.error("WhatsApp order request failed:", error);

      return Response.json(
        { code: "INTERNAL_SERVER_ERROR", error: "The order could not be created. Please try again." },
        { status: 500 },
      );
    }
  }),
};
