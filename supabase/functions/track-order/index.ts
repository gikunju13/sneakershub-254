import "@supabase/functions-js/edge-runtime.d.ts";
import { withSupabase } from "@supabase/server";

const NOT_FOUND = {
  code: "TRACKING_NOT_FOUND",
  error: "This tracking link is invalid or no longer available.",
};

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
  fetch: withSupabase({ auth: "publishable" }, async (req, ctx) => {
    if (req.method !== "POST") {
      return Response.json(
        { error: "Method not allowed." },
        { status: 405 },
      );
    }

    if (!(req.headers.get("content-type") || "").includes("application/json")) {
      return Response.json(
        { error: "Content-Type must be application/json." },
        { status: 415 },
      );
    }

    try {
      const rawBody = await req.text();

      if (rawBody.length > 1024) {
        return Response.json(
          { error: "Request is too large." },
          { status: 413 },
        );
      }

      let body;

      try {
        body = JSON.parse(rawBody);
      } catch {
        return Response.json(
          { error: "Invalid tracking request." },
          { status: 400 },
        );
      }

      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return Response.json(
          { error: "Invalid tracking request." },
          { status: 400 },
        );
      }

      const token = body.token;

      if (
        typeof token !== "string" ||
        !/^[A-Za-z0-9_-]{43}$/.test(token)
      ) {
        return Response.json(NOT_FOUND, { status: 404 });
      }

      const tokenHash = await hashToken(token);

      const { data: credential, error: credentialError } =
        await ctx.supabaseAdmin
          .from("order_tracking_tokens")
          .select("order_id")
          .eq("token_hash", tokenHash)
          .is("revoked_at", null)
          .maybeSingle();

      if (credentialError) {
        console.error("Tracking credential lookup failed:", credentialError);
        return Response.json(
          { error: "Order tracking is temporarily unavailable." },
          { status: 503 },
        );
      }

      if (!credential) {
        return Response.json(NOT_FOUND, { status: 404 });
      }

      const { data: order, error: orderError } =
        await ctx.supabaseAdmin
          .from("orders")
          .select(
            "order_number, created_at, status, payment_status, subtotal, delivery_fee, total, reservation_status, reservation_expires_at, county, town, delivery_address, delivery_instructions, delivery_method, delivery_location, delivery_contact_name, delivery_contact_phone, delivery_arrangement_notes, delivery_arrangement_updated_at, delivered_at",
          )
          .eq("id", credential.order_id)
          .maybeSingle();

      if (orderError) {
        console.error("Tracked order lookup failed:", orderError);
        return Response.json(
          { error: "Order tracking is temporarily unavailable." },
          { status: 503 },
        );
      }

      if (!order) {
        return Response.json(NOT_FOUND, { status: 404 });
      }

      const { data: items, error: itemsError } =
        await ctx.supabaseAdmin
          .from("order_items")
          .select("product_name, product_size, quantity, unit_price")
          .eq("order_id", credential.order_id)
          .order("id", { ascending: true });

      if (itemsError) {
        console.error("Tracked order items lookup failed:", itemsError);
        return Response.json(
          { error: "Order tracking is temporarily unavailable." },
          { status: 503 },
        );
      }

      const { data: latestPayment, error: paymentError } =
        await ctx.supabaseAdmin
          .from("payments")
          .select("id, amount, currency, status, provider_reference, phone_number, created_at")
          .eq("order_id", credential.order_id)
          .eq("provider", "mpesa")
          .eq("payment_method", "manual")
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .limit(1)
          .maybeSingle();

      if (paymentError) {
        console.error("Tracked payment lookup failed:", paymentError);
        return Response.json(
          { error: "Order tracking is temporarily unavailable." },
          { status: 503 },
        );
      }

      return Response.json({
        success: true,
        order: {
          ...order,
          items: items ?? [],
          latest_payment: latestPayment ?? null,
        },
      });
    } catch (error) {
      console.error("Tracking request failed:", error);
      return Response.json(
        { error: "Order tracking is temporarily unavailable." },
        { status: 500 },
      );
    }
  }),
};
