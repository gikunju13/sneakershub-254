import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, RefreshCw, PackageCheck } from "lucide-react";

const formatPrice = (amount) => {
  if (amount == null || !Number.isFinite(Number(amount))) {
    return "To be confirmed";
  }

  return `KSh ${Number(amount).toLocaleString("en-KE")}`;
};

const formatStatus = (value) =>
  String(value || "unknown")
    .replaceAll("_", " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());

const getErrorMessage = (error) =>
  error.message === "Failed to fetch"
    ? "We couldn't connect. Check your internet connection and try again."
    : error.message || "Order tracking is temporarily unavailable.";

export default function OrderTracking({ token, onBack }) {
  const [order, setOrder] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const requestIdRef = useRef(0);
  const refreshingRef = useRef(false);

  const [paymentReference, setPaymentReference] = useState("");
  const [paymentPhone, setPaymentPhone] = useState("");
  const [paymentSubmitting, setPaymentSubmitting] = useState(false);
  const [paymentError, setPaymentError] = useState("");
  const [paymentSuccess, setPaymentSuccess] = useState("");
  const [paymentTurnstileToken, setPaymentTurnstileToken] = useState("");
  const paymentTurnstileContainerRef = useRef(null);
  const paymentTurnstileWidgetIdRef = useRef(null);

  const mpesaPhoneNumber = import.meta.env.VITE_MPESA_PHONE_NUMBER || "";
  const mpesaAccountName = import.meta.env.VITE_MPESA_ACCOUNT_NAME || "";
  const paymentConfigured = Boolean(
    mpesaPhoneNumber.trim() && mpesaAccountName.trim()
  );
  const latestPaymentStatus = order?.latest_payment?.status || "";
  const paymentAlreadySubmitted = ["pending", "successful"].includes(
    latestPaymentStatus
  );
  const canAcceptPaymentClaim = Boolean(
    order &&
    order.delivery_fee != null &&
    order.total != null &&
    Number(order.total) > 0 &&
    order.payment_status !== "paid" &&
    !paymentAlreadySubmitted
  );

  const fetchOrder = useCallback(async () => {
    const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
    const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

    if (!supabaseUrl || !publishableKey) {
      throw new Error("Order tracking is not configured.");
    }

    const response = await fetch(
      `${supabaseUrl}/functions/v1/track-order`,
      {
        method: "POST",
        headers: {
          apikey: publishableKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ token }),
      }
    );

    let result;

    try {
      result = await response.json();
    } catch {
      throw new Error("The tracking service returned an invalid response.");
    }

    if (
      !response.ok ||
      result?.success !== true ||
      !result.order ||
      typeof result.order.order_number !== "string" ||
      !Array.isArray(result.order.items)
    ) {
      throw new Error(
        typeof result?.error === "string"
          ? result.error
          : "We couldn't retrieve this order."
      );
    }

    return result.order;
  }, [token]);

  const loadOrder = useCallback(async () => {
    const requestId = ++requestIdRef.current;

    setLoading(true);
    setError("");

    try {
      const data = await fetchOrder();

      if (requestId === requestIdRef.current) {
        setOrder(data);
      }
    } catch (err) {
      console.error("Order tracking failed:", err);

      if (requestId === requestIdRef.current) {
        setOrder(null);
        setError(getErrorMessage(err));
      }
    } finally {
      if (requestId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }, [fetchOrder]);

  const refreshOrder = useCallback(async () => {
    if (refreshingRef.current || document.visibilityState !== "visible") {
      return;
    }

    refreshingRef.current = true;

    try {
      const data = await fetchOrder();
      setOrder(data);
      setError("");
    } catch (err) {
      console.warn("Background order refresh failed:", err);
    } finally {
      refreshingRef.current = false;
    }
  }, [fetchOrder]);

  useEffect(() => {
    if (!canAcceptPaymentClaim || !paymentConfigured) return;

    let cancelled = false;
    let script = null;
    let loadHandler = null;

    const renderWidget = () => {
      if (
        cancelled ||
        !window.turnstile ||
        !paymentTurnstileContainerRef.current
      ) return;

      const siteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY;
      if (!siteKey) {
        setPaymentError("Secure payment verification is temporarily unavailable.");
        return;
      }

      setPaymentTurnstileToken("");
      paymentTurnstileWidgetIdRef.current = window.turnstile.render(
        paymentTurnstileContainerRef.current,
        {
          sitekey: siteKey,
          callback: (value) => {
            setPaymentTurnstileToken(value);
            setPaymentError("");
          },
          "expired-callback": () => {
            setPaymentTurnstileToken("");
            setPaymentError("Security verification expired. Please complete it again.");
          },
          "error-callback": () => {
            setPaymentTurnstileToken("");
            setPaymentError("Security verification failed. Please try again.");
          },
        }
      );
    };

    const scriptUrl =
      "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script = document.querySelector(`script[src="${scriptUrl}"]`);

    if (window.turnstile) {
      renderWidget();
    } else if (script) {
      loadHandler = renderWidget;
      script.addEventListener("load", loadHandler);
    } else {
      script = document.createElement("script");
      script.src = scriptUrl;
      script.async = true;
      script.defer = true;
      script.onload = renderWidget;
      script.onerror = () => {
        if (!cancelled) {
          setPaymentError("Security verification could not load. Refresh and try again.");
        }
      };
      document.head.appendChild(script);
    }

    return () => {
      cancelled = true;
      if (script && loadHandler) {
        script.removeEventListener("load", loadHandler);
      }
      if (
        paymentTurnstileWidgetIdRef.current !== null &&
        window.turnstile
      ) {
        window.turnstile.remove(paymentTurnstileWidgetIdRef.current);
        paymentTurnstileWidgetIdRef.current = null;
      }
    };
  }, [canAcceptPaymentClaim, paymentConfigured]);

  const submitPaymentClaim = async (event) => {
    event.preventDefault();
    if (paymentSubmitting || !canAcceptPaymentClaim) return;

    const reference = paymentReference.trim().toUpperCase();
    if (!/^[A-Z0-9]{6,20}$/.test(reference)) {
      setPaymentError("Enter a valid M-Pesa transaction code.");
      return;
    }

    if (!paymentTurnstileToken) {
      setPaymentError("Complete the security check before submitting.");
      return;
    }

    const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
    const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

    if (!supabaseUrl || !publishableKey) {
      setPaymentError("Payment submission is temporarily unavailable.");
      return;
    }

    setPaymentSubmitting(true);
    setPaymentError("");
    setPaymentSuccess("");

    try {
      const response = await fetch(
        `${supabaseUrl}/functions/v1/submit-payment`,
        {
          method: "POST",
          headers: {
            apikey: publishableKey,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            token,
            provider_reference: reference,
            phone_number: paymentPhone.trim() || null,
            turnstile_token: paymentTurnstileToken,
          }),
        }
      );

      const result = await response.json().catch(() => null);
      if (!response.ok || result?.success !== true) {
        throw new Error(
          typeof result?.error === "string"
            ? result.error
            : "We couldn't submit your payment details. Please try again."
        );
      }

      setPaymentSuccess(
        "Your payment details have been submitted. The shop will verify the transaction before confirming payment."
      );
      setPaymentReference("");
      setPaymentPhone("");
      setPaymentTurnstileToken("");
      await refreshOrder();
    } catch (err) {
      setPaymentError(getErrorMessage(err));
    } finally {
      setPaymentSubmitting(false);
    }
  };

  useEffect(() => {
    const refreshIfVisible = () => {
      if (document.visibilityState === "visible") {
        refreshOrder();
      }
    };

    const intervalId = window.setInterval(refreshIfVisible, 60_000);
    document.addEventListener("visibilitychange", refreshIfVisible);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", refreshIfVisible);
    };
  }, [refreshOrder]);

  useEffect(() => {
    const requestId = ++requestIdRef.current;

    fetchOrder()
      .then((data) => {
        if (requestId === requestIdRef.current) {
          setOrder(data);
          setError("");
        }
      })
      .catch((err) => {
        console.error("Order tracking failed:", err);

        if (requestId === requestIdRef.current) {
          setOrder(null);
          setError(getErrorMessage(err));
        }
      })
      .finally(() => {
        if (requestId === requestIdRef.current) {
          setLoading(false);
        }
      });

    return () => {
      requestIdRef.current += 1;
    };
  }, [fetchOrder]);

  return (
    <div className="tracking-page">
      <header className="tracking-header">
        <a href="/" className="brand">
          sneakers<span>Hub</span><small>254</small>
        </a>
        <button className="tracking-back" onClick={onBack}>
          <ArrowLeft size={17} /> Store
        </button>
      </header>

      <main className="tracking-content">
        {loading ? (
          <div className="tracking-message">
            <RefreshCw className="tracking-spinner" size={28} />
            <h1>Finding your order</h1>
            <p>Please wait while we retrieve your order details.</p>
          </div>
        ) : error ? (
          <div className="tracking-message">
            <PackageCheck size={36} />
            <h1>Order unavailable</h1>
            <p>{error}</p>
            <button className="primary-button" onClick={loadOrder}>
              Try again
            </button>
            <button className="tracking-text-button" onClick={onBack}>
              Return to store
            </button>
          </div>
        ) : order ? (
          <>
            <div className="tracking-title">
              <span className="eyebrow">ORDER TRACKING</span>
              <h1>Your order</h1>
              <p>
                Order number: <strong>{order.order_number}</strong>
              </p>
            </div>

            <section className="tracking-status-card">
              <span className="tracking-status-icon">
                <PackageCheck size={25} />
              </span>
              <div>
                <span className="tracking-label">Order status</span>
                <h2>{formatStatus(order.status)}</h2>
                <p>Payment: {formatStatus(order.payment_status)}</p>
              </div>
              <button
                className="tracking-refresh"
                onClick={loadOrder}
                aria-label="Refresh order status"
                title="Refresh order status"
              >
                <RefreshCw size={18} />
              </button>
            </section>

            <section className="tracking-section">
              <h2>Items ordered</h2>
              {order.items.map((item, index) => (
                <div
                  className="tracking-item"
                  key={`${item.product_name}-${item.product_size}-${index}`}
                >
                  <div>
                    <strong>{item.product_name}</strong>
                    <p>Size {item.product_size} · Qty {item.quantity}</p>
                  </div>
                  <strong>
                    {formatPrice(Number(item.unit_price) * Number(item.quantity))}
                  </strong>
                </div>
              ))}
            </section>

            <section className="tracking-section tracking-totals">
              <h2>Order summary</h2>
              <div>
                <span>Subtotal</span>
                <strong>{formatPrice(order.subtotal)}</strong>
              </div>
              <div>
                <span>Delivery</span>
                <strong>
                  {order.delivery_fee == null
                    ? "Awaiting confirmation"
                    : Number(order.delivery_fee) === 0
                      ? "Free"
                      : formatPrice(order.delivery_fee)}
                </strong>
              </div>
              <div className="tracking-grand-total">
                <span>Total</span>
                <strong>{formatPrice(order.total)}</strong>
              </div>
            </section>

            <section className="tracking-section">
              <h2>Delivery & payment</h2>
              {order.delivery_fee == null ? (
                <p>
                  Your delivery fee is awaiting confirmation. Please wait until
                  the fee is confirmed before making payment.
                </p>
              ) : (
                <p>
                  {Number(order.delivery_fee) === 0
                    ? "Your delivery is free."
                    : `Your confirmed delivery fee is ${formatPrice(order.delivery_fee)}.`}
                  {" "}Full payment of the order amount is required before
                  dispatch. Deposits are not accepted.
                </p>
              )}
            </section>

            <section className="tracking-section tracking-payment-section">
              <h2>M-Pesa payment</h2>

              {order.payment_status === "paid" ||
              latestPaymentStatus === "successful" ? (
                <p className="tracking-payment-success">
                  Payment confirmed. Thank you. The shop will update your order
                  separately when it is ready for dispatch.
                </p>
              ) : latestPaymentStatus === "pending" ? (
                <div className="tracking-payment-pending">
                  <strong>Payment awaiting verification</strong>
                  <p>
                    Transaction reference:{" "}
                    <strong>{order.latest_payment.provider_reference}</strong>
                  </p>
                  <p>
                    The shop owner must verify the payment before your order is
                    marked as paid. Please do not submit the same payment again.
                  </p>
                </div>
              ) : (
                <>
                  {order.delivery_fee == null || order.total == null ? (
                    <p>
                      Payment instructions will appear after the shop confirms
                      your delivery fee and final order total.
                    </p>
                  ) : !paymentConfigured ? (
                    <p>
                      M-Pesa payment instructions are being prepared. Please
                      check back later. Do not send money until the official
                      recipient details appear here.
                    </p>
                  ) : (
                    <>
                      <p>
                        Send the full amount of{" "}
                        <strong>{formatPrice(order.total)}</strong> using
                        M-Pesa Send Money to the personal number below.
                      </p>
                      <div className="tracking-payment-recipient">
                        <span>Send money to</span>
                        <strong>{mpesaPhoneNumber}</strong>
                        <span>Registered account name</span>
                        <strong>{mpesaAccountName}</strong>
                      </div>
                      <p>
                        Confirm that the recipient name matches before sending.
                        After payment, enter the transaction code below. Your
                        payment is not confirmed until the shop verifies it.
                      </p>

                      {canAcceptPaymentClaim ? (
                        <form
                          className="tracking-payment-form"
                          onSubmit={submitPaymentClaim}
                        >
                          <label htmlFor="payment-reference">
                            M-Pesa transaction code
                          </label>
                          <input
                            id="payment-reference"
                            type="text"
                            value={paymentReference}
                            onChange={(event) =>
                              setPaymentReference(event.target.value.toUpperCase())
                            }
                            placeholder="e.g. QWE123ABC4"
                            maxLength={20}
                            autoComplete="off"
                            required
                          />

                          <label htmlFor="payment-phone">
                            Phone number used to pay (optional)
                          </label>
                          <input
                            id="payment-phone"
                            type="tel"
                            value={paymentPhone}
                            onChange={(event) => setPaymentPhone(event.target.value)}
                            placeholder="e.g. 07XXXXXXXX"
                            maxLength={20}
                            autoComplete="tel"
                          />

                          <div
                            className="tracking-payment-turnstile"
                            ref={paymentTurnstileContainerRef}
                          />

                          {paymentError && (
                            <p className="tracking-payment-error" role="alert">
                              {paymentError}
                            </p>
                          )}
                          {paymentSuccess && (
                            <p className="tracking-payment-success" role="status">
                              {paymentSuccess}
                            </p>
                          )}

                          <button
                            className="primary-button"
                            type="submit"
                            disabled={paymentSubmitting || !paymentTurnstileToken}
                          >
                            {paymentSubmitting
                              ? "Submitting..."
                              : "Submit payment details"}
                          </button>
                        </form>
                      ) : null}
                    </>
                  )}

                  {paymentError && !canAcceptPaymentClaim && (
                    <p className="tracking-payment-error" role="alert">
                      {paymentError}
                    </p>
                  )}
                  {paymentSuccess && (
                    <p className="tracking-payment-success" role="status">
                      {paymentSuccess}
                    </p>
                  )}
                </>
              )}

              {latestPaymentStatus === "failed" && (
                <p className="tracking-payment-error">
                  The previous payment claim was not verified. If you have
                  already paid, contact the shop before submitting another claim.
                </p>
              )}
            </section>

            <section className="tracking-section">
              <h2>Reservation</h2>
              <p>
                Status: <strong>{formatStatus(order.reservation_status)}</strong>
              </p>
              {order.reservation_expires_at && (
                <p>
                  Reservation expiry:{" "}
                  <strong>
                    {new Date(order.reservation_expires_at).toLocaleString("en-KE")}
                  </strong>
                </p>
              )}
            </section>

            <section className="tracking-section">
              <h2>Delivery arrangements</h2>

              {(order.county || order.town || order.delivery_address) && (
                <div className="tracking-item">
                  <div>
                    <strong>Original delivery destination</strong>
                    <p>
                      {[order.delivery_address, order.town, order.county]
                        .filter(Boolean)
                        .join(", ")}
                    </p>
                    {order.delivery_instructions && (
                      <p>Checkout instructions: {order.delivery_instructions}</p>
                    )}
                  </div>
                </div>
              )}

              {order.delivery_method && order.delivery_location ? (
                <>
                  <div className="tracking-item">
                    <div>
                      <strong>Agreed delivery method</strong>
                      <p>
                        {({
                          customer_pickup: "Customer pickup",
                          meeting_point: "Meeting point",
                          rider_delivery: "Rider delivery",
                        })[order.delivery_method] || formatStatus(order.delivery_method)}
                      </p>
                    </div>
                  </div>

                  <div className="tracking-item">
                    <div>
                      <strong>Agreed location or destination</strong>
                      <p>{order.delivery_location}</p>
                    </div>
                  </div>

                  {(order.delivery_contact_name || order.delivery_contact_phone) && (
                    <div className="tracking-item">
                      <div>
                        <strong>Handover contact</strong>
                        {order.delivery_contact_name && (
                          <p>{order.delivery_contact_name}</p>
                        )}
                        {order.delivery_contact_phone && (
                          <p>{order.delivery_contact_phone}</p>
                        )}
                      </div>
                    </div>
                  )}

                  {order.delivery_arrangement_notes && (
                    <div className="tracking-item">
                      <div>
                        <strong>Additional arrangements</strong>
                        <p>{order.delivery_arrangement_notes}</p>
                      </div>
                    </div>
                  )}

                  {order.delivery_arrangement_updated_at && (
                    <p>
                      Arrangement last updated:{" "}
                      <strong>
                        {new Date(order.delivery_arrangement_updated_at).toLocaleString("en-KE")}
                      </strong>
                    </p>
                  )}
                </>
              ) : (
                <p>
                  The shop has not confirmed your delivery arrangements yet.
                  Please check back here for the agreed delivery details.
                </p>
              )}

              {order.status === "delivered" && order.delivered_at && (
                <p className="tracking-payment-success">
                  <strong>Delivery confirmed.</strong> The shop has marked your
                  order as delivered on{" "}
                  {new Date(order.delivered_at).toLocaleString("en-KE")}.
                </p>
              )}
            </section>

            <p className="tracking-note">
              Your order details refresh automatically every minute while this
              page is open. You can also use the refresh button to check manually.
            </p>
          </>
        ) : null}
      </main>
    </div>
  );
}
