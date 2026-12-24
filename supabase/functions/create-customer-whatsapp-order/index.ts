import "@supabase/functions-js/edge-runtime.d.ts";
import { withSupabase } from "@supabase/server";

function textField(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;

  const cleaned = value.trim();

  if (!cleaned || cleaned.length > maxLength) return null;

  return cleaned;
}

async function hashIdempotencyToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token),
  );

  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function publicOrderError(message: string) {
  const stockMatch = message.match(
    /^Insufficient available stock for (.+) size (.+)\.$/
  );

  if (stockMatch) {
    return {
      code: "INSUFFICIENT_STOCK",
      error: "The requested quantity is no longer available. Update your bag and try again.",
      product: stockMatch[1],
      size: stockMatch[2],
    };
  }

  const knownErrors: Record<string, { code: string; error: string }> = {
    "Please complete all required customer and delivery details.": {
      code: "INVALID_CUSTOMER_DETAILS",
      error: "Some required delivery details are missing. Check your details and try again.",
    },
    "Your cart is empty or invalid.": {
      code: "INVALID_CART",
      error: "Your shopping bag is empty or invalid. Review it and try again.",
    },
    "Your cart is empty or contains too many items.": {
      code: "INVALID_CART",
      error: "Your shopping bag is empty or contains too many items.",
    },
    "Invalid cart item.": {
      code: "INVALID_CART",
      error: "One of the items in your bag is invalid. Review your bag and try again.",
    },
    "Invalid product ID.": {
      code: "INVALID_CART",
      error: "One of the products in your bag is no longer valid. Review your bag.",
    },
    "Requested quantity is too large.": {
      code: "INVALID_QUANTITY",
      error: "The requested quantity is too large. Update the quantity and try again.",
    },
    "Duplicate product sizes are not allowed.": {
      code: "INVALID_CART",
      error: "Your bag contains duplicate entries for the same product and size. Review it and try again.",
    },
    "A product or selected size is no longer available.": {
      code: "ITEM_UNAVAILABLE",
      error: "A product or selected size is no longer available. Remove it or choose another size.",
    },
  };

  return knownErrors[message] ?? {
    code: "ORDER_REJECTED",
    error: "We couldn't reserve the items in your bag. Review your products and sizes, then try again.",
  };
}

export default {
  fetch: withSupabase({ auth: "publishable" }, async (req, ctx) => {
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
          { error: "Checkout request is too large." },
          { status: 413 },
        );
      }

      let body;

      try {
        body = JSON.parse(rawBody);
      } catch {
        return Response.json(
          {
            code: "INVALID_CHECKOUT_REQUEST",
            error: "Your checkout request could not be validated. Refresh the page and try again.",
          },
          { status: 400 },
        );
      }

      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return Response.json(
          { code: "INVALID_CHECKOUT_REQUEST", error: "Your checkout request could not be validated. Refresh the page and try again." },
          { status: 400 },
        );
      }

      const idempotencyToken = body.idempotency_token;

      if (
        typeof idempotencyToken !== "string" ||
        !/^[A-Za-z0-9_-]{43}$/.test(idempotencyToken)
      ) {
        return Response.json(
          {
            code: "INVALID_IDEMPOTENCY_KEY",
            error: "Your checkout session could not be validated. Refresh the page and try again.",
          },
          { status: 400 },
        );
      }

      const turnstileToken = textField(body.turnstile_token, 2048);
      const turnstileSecret = Deno.env.get("TURNSTILE_SECRET_KEY");

      if (!turnstileToken) {
        return Response.json(
          { code: "SECURITY_VERIFICATION_REQUIRED", error: "Please complete the security verification." },
          { status: 400 },
        );
      }

      if (!turnstileSecret) {
        console.error("TURNSTILE_SECRET_KEY is not configured.");
        return Response.json(
          { error: "Security verification is temporarily unavailable." },
          { status: 503 },
        );
      }

      let verificationResponse: Response;
      let verificationResult: {
        success?: boolean;
        hostname?: string;
        "error-codes"?: string[];
      } | null = null;

      try {
        verificationResponse = await fetch(
          "https://challenges.cloudflare.com/turnstile/v0/siteverify",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/x-www-form-urlencoded",
            },
            body: new URLSearchParams({
              secret: turnstileSecret,
              response: turnstileToken,
            }),
          },
        );

        verificationResult = await verificationResponse.json();
      } catch (verificationError) {
        console.error("Turnstile verification request failed:", verificationError);
        return Response.json(
          { error: "Security verification is temporarily unavailable. Please try again." },
          { status: 503 },
        );
      }

      if (!verificationResponse.ok || !verificationResult) {
        console.error("Turnstile Siteverify returned an invalid response.");
        return Response.json(
          { error: "Security verification is temporarily unavailable." },
          { status: 503 },
        );
      }

      const allowedHostnames = new Set([
        "sneakershub-254.vercel.app",
      ]);

      if (
        verificationResult.success !== true ||
        !verificationResult.hostname ||
        !allowedHostnames.has(verificationResult.hostname)
      ) {
        console.warn("Turnstile verification rejected:", {
          success: verificationResult.success,
          hostname: verificationResult.hostname,
          errorCodes: verificationResult["error-codes"],
        });

        return Response.json(
          { error: "Security verification failed. Please try again." },
          { status: 403 },
        );
      }

      const customerName = textField(body.customer_name, 120);
      const customerPhone = textField(body.customer_phone, 20);
      const county = textField(body.county, 100);
      const town = textField(body.town, 100);
      const deliveryAddress = textField(body.delivery_address, 500);

      const customerEmail =
        body.customer_email === "" || body.customer_email == null
          ? null
          : textField(body.customer_email, 254);

      const deliveryInstructions =
        body.delivery_instructions == null ||
        body.delivery_instructions === ""
          ? null
          : textField(body.delivery_instructions, 500);

      if (
        !customerName ||
        !customerPhone ||
        !county ||
        !town ||
        !deliveryAddress
      ) {
        return Response.json(
          { code: "INVALID_CUSTOMER_DETAILS", error: "Please complete all required customer and delivery details." },
          { status: 400 },
        );
      }

      if (!/^(?:\+?254|0)?[17][0-9]{8}$/.test(customerPhone)) {
        return Response.json(
          { code: "INVALID_PHONE", error: "Please enter a valid Kenyan phone number." },
          { status: 400 },
        );
      }

      if (
        customerEmail !== null &&
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)
      ) {
        return Response.json(
          { code: "INVALID_EMAIL", error: "Please enter a valid email address." },
          { status: 400 },
        );
      }

      if (
        body.customer_email != null &&
        body.customer_email !== "" &&
        customerEmail === null
      ) {
        return Response.json(
          { code: "INVALID_EMAIL", error: "Please enter a valid email address." },
          { status: 400 },
        );
      }

      if (
        body.delivery_instructions != null &&
        body.delivery_instructions !== "" &&
        deliveryInstructions === null
      ) {
        return Response.json(
          { code: "INVALID_DELIVERY_INSTRUCTIONS", error: "Delivery instructions are too long or invalid. Shorten them and try again." },
          { status: 400 },
        );
      }

      if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > 30) {
        return Response.json(
          { code: "INVALID_CART", error: "Your cart is empty or contains too many items." },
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
            { code: "INVALID_CART_ITEM", error: "One of the items in your bag is invalid. Review your bag and try again." },
            { status: 400 },
          );
        }

        const productId = Number(item.product_id);
        const quantity = Number(item.quantity);
        const size = textField(item.size, 20);

        if (
          typeof item.product_id !== "number" ||
          typeof item.quantity !== "number" ||
          !Number.isSafeInteger(productId) ||
          productId <= 0 ||
          !Number.isSafeInteger(quantity) ||
          quantity < 1 ||
          quantity > 100 ||
          !size
        ) {
          return Response.json(
            { code: "INVALID_CART_ITEM", error: "One of the items in your bag has invalid size or quantity details. Review your bag and try again." },
            { status: 400 },
          );
        }

        const itemKey = `${productId}:${size}`;

        if (seenItems.has(itemKey)) {
          return Response.json(
            { code: "DUPLICATE_CART_ITEMS", error: "Your bag contains the same product and size more than once. Review your bag and try again." },
            { status: 400 },
          );
        }

        seenItems.add(itemKey);

        items.push({
          product_id: productId,
          size,
          quantity,
        });
      }

      const trackingTokenHash = await hashIdempotencyToken(idempotencyToken);

      const { data, error } = await ctx.supabaseAdmin.rpc(
        "create_customer_whatsapp_order_with_tracking",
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
        console.error("WhatsApp order creation failed:", error.code, error.message);

        if (
          error.message === "IDEMPOTENCY_KEY_REUSED" ||
          error.message === "IDEMPOTENCY_KEY_REVOKED"
        ) {
          return Response.json(
            {
              code: error.message,
              error: "This checkout session was already used with different details or is no longer valid. Please contact the store before placing another order.",
            },
            { status: 409 },
          );
        }

        if (error.code === "P0001") {
          return Response.json(
            publicOrderError(error.message || ""),
            { status: 400 },
          );
        }

        return Response.json(
          { error: "We couldn't process your order. Please try again." },
          { status: 500 },
        );
      }

      return Response.json(
        {
          success: true,
          order: data,
          tracking_path: `/#/track/${idempotencyToken}`,
          message: "Your order has been saved. Send it to the store on WhatsApp to confirm.",
        },
        { status: 201 },
      );
    } catch (error) {
      console.error("Checkout request error:", error);

      return Response.json(
        {
          code: "INTERNAL_SERVER_ERROR",
          error: "We couldn't process your order. Please try again.",
        },
        { status: 500 },
      );
    }
  }),
};
