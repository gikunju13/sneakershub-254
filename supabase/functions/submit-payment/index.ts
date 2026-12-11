import "@supabase/functions-js/edge-runtime.d.ts";
import { withSupabase } from "@supabase/server";

const NOT_FOUND = {
  code: "TRACKING_NOT_FOUND",
  error: "This tracking link is invalid or no longer available.",
};

function textField(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;

  const cleaned = value.trim();

  if (!cleaned || cleaned.length > maxLength) return null;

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
  fetch: withSupabase({ auth: "publishable" }, async (req, ctx) => {
    if (req.method !== "POST") {
      return Response.json({ error: "Method not allowed." }, { status: 405 });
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
        return Response.json({ error: "Request is too large." }, { status: 413 });
      }

      let body;

      try {
        body = JSON.parse(rawBody);
      } catch {
        return Response.json(
          { code: "INVALID_REQUEST", error: "Invalid payment submission." },
          { status: 400 },
        );
      }

      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return Response.json(
          { code: "INVALID_REQUEST", error: "Invalid payment submission." },
          { status: 400 },
        );
      }

      const token = body.token;

      if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
        return Response.json(NOT_FOUND, { status: 404 });
      }

      const reference = textField(body.provider_reference, 20);

      if (!reference || !/^[A-Za-z0-9]{6,20}$/.test(reference)) {
        return Response.json(
          {
            code: "INVALID_PAYMENT_REFERENCE",
            error: "Enter a valid M-Pesa transaction code.",
          },
          { status: 400 },
        );
      }

      const phone = body.phone_number == null || body.phone_number === ""
        ? null
        : textField(body.phone_number, 20);

      if (
        body.phone_number != null &&
        body.phone_number !== "" &&
        (!phone || !/^(?:\+?254|0)?[17][0-9]{8}$/.test(phone))
      ) {
        return Response.json(
          {
            code: "INVALID_PAYMENT_PHONE",
            error: "Enter a valid Kenyan phone number or leave it blank.",
          },
          { status: 400 },
        );
      }

      const turnstileToken = textField(body.turnstile_token, 2048);
      const turnstileSecret = Deno.env.get("TURNSTILE_SECRET_KEY");

      if (!turnstileToken) {
        return Response.json(
          {
            code: "SECURITY_VERIFICATION_REQUIRED",
            error: "Please complete the security verification.",
          },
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
      } catch (error) {
        console.error("Turnstile verification request failed:", error);
        return Response.json(
          { error: "Security verification is temporarily unavailable." },
          { status: 503 },
        );
      }

      const allowedHostnames = new Set([
        "sneakershub-254.vercel.app",
      ]);

      if (
        !verificationResponse.ok ||
        verificationResult?.success !== true ||
        !verificationResult.hostname ||
        !allowedHostnames.has(verificationResult.hostname)
      ) {
        return Response.json(
          { error: "Security verification failed. Please try again." },
          { status: 403 },
        );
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
        console.error("Payment tracking credential lookup failed:", credentialError);
        return Response.json(
          { error: "Payment submission is temporarily unavailable." },
          { status: 503 },
        );
      }

      if (!credential) {
        return Response.json(NOT_FOUND, { status: 404 });
      }

      const { data, error } = await ctx.supabaseAdmin.rpc(
        "submit_manual_mpesa_payment",
        {
          p_order_id: credential.order_id,
          p_provider_reference: reference,
          p_phone_number: phone,
        },
      );

      if (error) {
        console.error("Manual M-Pesa claim failed:", error);

        const knownErrors: Record<string, { code: string; error: string; status: number }> = {
          INVALID_PAYMENT_REFERENCE: {
            code: "INVALID_PAYMENT_REFERENCE",
            error: "Enter a valid M-Pesa transaction code.",
            status: 400,
          },
          INVALID_PAYMENT_PHONE: {
            code: "INVALID_PAYMENT_PHONE",
            error: "Enter a valid Kenyan phone number.",
            status: 400,
          },
          ORDER_NOT_FOUND: {
            code: "TRACKING_NOT_FOUND",
            error: "This tracking link is invalid or no longer available.",
            status: 404,
          },
          ORDER_NOT_READY_FOR_PAYMENT: {
            code: "ORDER_NOT_READY_FOR_PAYMENT",
            error: "This order is not currently eligible for payment submission. Refresh your tracking page or contact the store.",
            status: 409,
          },
          PAYMENT_ALREADY_AWAITING_REVIEW: {
            code: "PAYMENT_ALREADY_AWAITING_REVIEW",
            error: "A payment claim is already awaiting review. Please wait for the store to verify it.",
            status: 409,
          },
        };

        const known = knownErrors[error.message];

        if (known) {
          return Response.json(
            { code: known.code, error: known.error },
            { status: known.status },
          );
        }

        if (error.code === "23505") {
          return Response.json(
            {
              code: "PAYMENT_REFERENCE_ALREADY_USED",
              error: "That M-Pesa transaction code has already been submitted. Check the code or contact the store.",
            },
            { status: 409 },
          );
        }

        return Response.json(
          { error: "We couldn't submit your payment details. Please try again." },
          { status: 500 },
        );
      }

      return Response.json({
        success: true,
        payment: data,
        message: "Your payment details have been submitted for verification. Do not make another payment while this claim is being reviewed.",
      });
    } catch (error) {
      console.error("Payment submission request failed:", error);
      return Response.json(
        { error: "Payment submission is temporarily unavailable." },
        { status: 500 },
      );
    }
  }),
};
