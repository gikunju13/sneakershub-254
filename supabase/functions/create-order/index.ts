import "@supabase/functions-js/edge-runtime.d.ts";
import { withSupabase } from "@supabase/server";

function textField(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;

  const cleaned = value.trim();

  if (!cleaned || cleaned.length > maxLength) return null;

  return cleaned;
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

      const body = JSON.parse(rawBody);

      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return Response.json(
          { error: "Invalid checkout request." },
          { status: 400 },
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
          { error: "Please complete all required customer and delivery details." },
          { status: 400 },
        );
      }

      if (!/^(?:\+?254|0)?[17][0-9]{8}$/.test(customerPhone)) {
        return Response.json(
          { error: "Please enter a valid Kenyan phone number." },
          { status: 400 },
        );
      }

      if (
        customerEmail !== null &&
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)
      ) {
        return Response.json(
          { error: "Please enter a valid email address." },
          { status: 400 },
        );
      }

      if (
        body.customer_email != null &&
        body.customer_email !== "" &&
        customerEmail === null
      ) {
        return Response.json(
          { error: "Invalid email address." },
          { status: 400 },
        );
      }

      if (
        body.delivery_instructions != null &&
        body.delivery_instructions !== "" &&
        deliveryInstructions === null
      ) {
        return Response.json(
          { error: "Delivery instructions are too long or invalid." },
          { status: 400 },
        );
      }

      if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > 30) {
        return Response.json(
          { error: "Your cart is empty or contains too many items." },
          { status: 400 },
        );
      }

      const seenItems = new Set<string>();

      const items = [];

      for (const item of body.items) {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          return Response.json(
            { error: "Invalid cart item." },
            { status: 400 },
          );
        }

        const productId = Number(item.product_id);
        const quantity = Number(item.quantity);
        const size = textField(item.size, 20);

        if (
          !Number.isSafeInteger(productId) ||
          productId <= 0 ||
          !Number.isSafeInteger(quantity) ||
          quantity < 1 ||
          quantity > 100 ||
          !size
        ) {
          return Response.json(
            { error: "A cart item has invalid product, size or quantity details." },
            { status: 400 },
          );
        }

        const itemKey = `${productId}:${size}`;

        if (seenItems.has(itemKey)) {
          return Response.json(
            { error: "Your cart contains duplicate product sizes." },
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

      const { data, error } = await ctx.supabaseAdmin.rpc(
        "create_customer_order",
        {
          p_customer_name: customerName,
          p_customer_phone: customerPhone,
          p_customer_email: customerEmail,
          p_county: county,
          p_town: town,
          p_delivery_address: deliveryAddress,
          p_delivery_instructions: deliveryInstructions,
          p_items: items,
        },
      );

      if (error) {
        console.error("Order creation failed:", error);

        if (error.code === "P0001") {
          return Response.json(
            { error: error.message },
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
          message: "Your order has been received and is awaiting delivery confirmation.",
        },
        { status: 201 },
      );
    } catch (error) {
      console.error("Checkout request error:", error);

      return Response.json(
        { error: "Invalid checkout request. Please try again." },
        { status: 400 },
      );
    }
  }),
};
