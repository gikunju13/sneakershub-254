import "@supabase/functions-js/edge-runtime.d.ts";
import { withSupabase } from "@supabase/server";

function textField(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;

  const cleaned = value.trim();

  if (!cleaned || cleaned.length > maxLength) return null;

  return cleaned;
}

export default {
  fetch: withSupabase({ auth: "user" }, async (req, ctx) => {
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

      if (rawBody.length > 4096) {
        return Response.json(
          { error: "Request is too large." },
          { status: 413 },
        );
      }

      let parsed: unknown;

      try {
        parsed = JSON.parse(rawBody);
      } catch {
        return Response.json(
          { code: "INVALID_REQUEST", error: "Invalid payment recording request." },
          { status: 400 },
        );
      }

      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return Response.json(
          { code: "INVALID_REQUEST", error: "Invalid payment recording request." },
          { status: 400 },
        );
      }

      const body = parsed as Record<string, unknown>;
      const orderId = body.order_id;
      const reference = textField(body.provider_reference, 20);
      const phone = body.phone_number == null || body.phone_number === ""
        ? null
        : textField(body.phone_number, 20);
      const amount = body.amount;

      if (
        typeof orderId !== "number" ||
        !Number.isSafeInteger(orderId) ||
        orderId <= 0
      ) {
        return Response.json(
          { code: "INVALID_ORDER_ID", error: "The order ID is invalid." },
          { status: 400 },
        );
      }

      if (!reference || !/^[A-Za-z0-9]{6,20}$/.test(reference)) {
        return Response.json(
          {
            code: "INVALID_PAYMENT_REFERENCE",
            error: "Enter a valid M-Pesa transaction code.",
          },
          { status: 400 },
        );
      }

      if (
        body.phone_number != null &&
        body.phone_number !== "" &&
        (!phone || !/^(?:\+?254|0)?[17][0-9]{8}$/.test(phone))
      ) {
        return Response.json(
          {
            code: "INVALID_PHONE_NUMBER",
            error: "Enter a valid Kenyan phone number or leave it blank.",
          },
          { status: 400 },
        );
      }

      if (
        typeof amount !== "number" ||
        !Number.isFinite(amount) ||
        amount <= 0 ||
        Math.round(amount * 100) !== amount * 100
      ) {
        return Response.json(
          {
            code: "INVALID_PAYMENT_AMOUNT",
            error: "Enter a valid payment amount with no more than two decimal places.",
          },
          { status: 400 },
        );
      }

      const { data, error } = await ctx.supabase.rpc(
        "record_whatsapp_manual_mpesa_payment",
        {
          p_order_id: orderId,
          p_provider_reference: reference,
          p_phone_number: phone,
          p_amount: amount,
        },
      );

      if (error) {
        console.error("WhatsApp M-Pesa payment recording failed:", error);

        const knownErrors: Record<
          string,
          { code: string; error: string; status: number }
        > = {
          ADMIN_REQUIRED: {
            code: "ADMIN_REQUIRED",
            error: "Administrator access is required.",
            status: 403,
          },
          INVALID_ORDER_ID: {
            code: "INVALID_ORDER_ID",
            error: "The order ID is invalid.",
            status: 400,
          },
          INVALID_PAYMENT_REFERENCE: {
            code: "INVALID_PAYMENT_REFERENCE",
            error: "Enter a valid M-Pesa transaction code.",
            status: 400,
          },
          INVALID_PHONE_NUMBER: {
            code: "INVALID_PHONE_NUMBER",
            error: "Enter a valid Kenyan phone number.",
            status: 400,
          },
          INVALID_PAYMENT_AMOUNT: {
            code: "INVALID_PAYMENT_AMOUNT",
            error: "Enter a valid payment amount.",
            status: 400,
          },
          ORDER_NOT_FOUND: {
            code: "ORDER_NOT_FOUND",
            error: "The order could not be found.",
            status: 404,
          },
          WHATSAPP_ORDER_REQUIRED: {
            code: "WHATSAPP_ORDER_REQUIRED",
            error: "This payment-recording action is only available for WhatsApp orders.",
            status: 400,
          },
          ORDER_NOT_READY_FOR_PAYMENT: {
            code: "ORDER_NOT_READY_FOR_PAYMENT",
            error: "Confirm the delivery fee and total, and check that the stock reservation is still active.",
            status: 409,
          },
          PAYMENT_AMOUNT_MUST_MATCH_ORDER_TOTAL: {
            code: "PAYMENT_AMOUNT_MUST_MATCH_ORDER_TOTAL",
            error: "The payment amount must exactly match the confirmed order total.",
            status: 400,
          },
          PAYMENT_ALREADY_AWAITING_REVIEW: {
            code: "PAYMENT_ALREADY_AWAITING_REVIEW",
            error: "This order already has a payment awaiting review.",
            status: 409,
          },
          DUPLICATE_PAYMENT_REFERENCE: {
            code: "DUPLICATE_PAYMENT_REFERENCE",
            error: "This M-Pesa transaction code has already been recorded.",
            status: 409,
          },
        };

        const knownError = knownErrors[error.message];

        if (knownError) {
          return Response.json(knownError, { status: knownError.status });
        }

        if (error.code === "23505") {
          return Response.json(
            {
              code: "PAYMENT_REFERENCE_ALREADY_USED",
              error: "This M-Pesa transaction code has already been submitted. Check the code or contact the store.",
            },
            { status: 409 },
          );
        }

        return Response.json(
          {
            code: "PAYMENT_RECORDING_FAILED",
            error: "The payment could not be recorded. Please try again.",
          },
          { status: 500 },
        );
      }

      if (!data || typeof data !== "object" || Array.isArray(data)) {
        return Response.json(
          {
            code: "INVALID_PAYMENT_RESPONSE",
            error: "The payment recording result was invalid.",
          },
          { status: 500 },
        );
      }

      return Response.json(
        {
          success: true,
          payment: data,
          message: "WhatsApp M-Pesa payment recorded for admin review.",
        },
        { status: 201 },
      );
    } catch (error) {
      console.error("Unexpected WhatsApp payment recording error:", error);

      return Response.json(
        {
          code: "PAYMENT_RECORDING_FAILED",
          error: "The payment could not be recorded. Please try again.",
        },
        { status: 500 },
      );
    }
  }),
};
