import { useState, useEffect, useRef } from "react";
import { useNotifications } from "./components/NotificationContext";
import { getCloudProducts, saveCloudProduct, updateCloudProductStatus, deleteCloudProduct } from "./lib/cloudProducts";
import {
  getCloudOrders,
  setCloudOrderDeliveryFee,
  verifyCloudManualMpesaPayment,
  rejectCloudManualMpesaPayment,
  dispatchCloudOrder,
  saveCloudOrderDeliveryArrangement,
  markCloudOrderDelivered,
  createWhatsAppCloudOrder,
  recordWhatsAppCloudPayment,
} from "./lib/cloudOrders";
import { supabase } from "./lib/supabase";
import {
  LayoutDashboard,
  Package,
  ShoppingCart,
  Users,
  Settings,
  Search,
  RefreshCw,
  Plus,
  Bell,
  Menu,
  X,
  TrendingUp,
  Wallet,
  ArrowUpRight,
  MoreHorizontal,
  ImagePlus,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import "./Admin.css";

const money = (amount) => `KSh ${amount.toLocaleString("en-KE")}`;

const WHATSAPP_ORDER_IDEMPOTENCY_STORAGE_KEY =
  "sneakershub.admin.whatsapp-order.idempotency.v1";
const WHATSAPP_ORDER_PENDING_STORAGE_KEY =
  "sneakershub.admin.whatsapp-order.pending.v1";
const WHATSAPP_TRACKING_LINKS_STORAGE_KEY =
  "sneakershub.admin.whatsapp-tracking-links.v1";

function getSavedWhatsAppTrackingLinks() {
  try {
    const saved = JSON.parse(
      window.localStorage.getItem(WHATSAPP_TRACKING_LINKS_STORAGE_KEY) || "{}"
    );

    if (!saved || typeof saved !== "object" || Array.isArray(saved)) {
      return {};
    }

    return Object.fromEntries(
      Object.entries(saved).filter(([, trackingPath]) =>
        typeof trackingPath === "string" &&
        /^\/#\/track\/[A-Za-z0-9_-]{43}$/.test(trackingPath)
      )
    );
  } catch {
    return {};
  }
}

function saveWhatsAppTrackingLink(orderId, trackingPath) {
  if (
    orderId === null ||
    orderId === undefined ||
    typeof trackingPath !== "string" ||
    !/^\/#\/track\/[A-Za-z0-9_-]{43}$/.test(trackingPath)
  ) {
    return null;
  }

  try {
    const saved = getSavedWhatsAppTrackingLinks();
    saved[String(orderId)] = trackingPath;
    window.localStorage.setItem(
      WHATSAPP_TRACKING_LINKS_STORAGE_KEY,
      JSON.stringify(saved)
    );
    return saved;
  } catch {
    return null;
  }
}

function getWhatsAppOrderIdempotencyToken() {
  try {
    const existing = window.sessionStorage.getItem(
      WHATSAPP_ORDER_IDEMPOTENCY_STORAGE_KEY
    );

    if (existing !== null) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(existing)) {
        throw new Error("WHATSAPP_ORDER_SESSION_INVALID");
      }
      return existing;
    }

    if (!window.crypto?.getRandomValues) {
      throw new Error("WHATSAPP_ORDER_SESSION_UNAVAILABLE");
    }

    const bytes = window.crypto.getRandomValues(new Uint8Array(32));
    const token = btoa(String.fromCharCode(...bytes))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");

    window.sessionStorage.setItem(
      WHATSAPP_ORDER_IDEMPOTENCY_STORAGE_KEY,
      token
    );

    if (
      window.sessionStorage.getItem(WHATSAPP_ORDER_IDEMPOTENCY_STORAGE_KEY) !==
      token
    ) {
      throw new Error("WHATSAPP_ORDER_SESSION_UNAVAILABLE");
    }

    return token;
  } catch (error) {
    if (
      error.message === "WHATSAPP_ORDER_SESSION_INVALID" ||
      error.message === "WHATSAPP_ORDER_SESSION_UNAVAILABLE"
    ) {
      throw error;
    }
    throw new Error("WHATSAPP_ORDER_SESSION_UNAVAILABLE");
  }
}

function getSavedWhatsAppOrderAttempt() {
  try {
    const raw = window.sessionStorage.getItem(
      WHATSAPP_ORDER_PENDING_STORAGE_KEY
    );
    if (!raw) return null;

    const attempt = JSON.parse(raw);
    const payload = attempt?.payload;
    const token = attempt?.token;

    if (
      !/^[A-Za-z0-9_-]{43}$/.test(token || "") ||
      payload?.idempotency_token !== token ||
      typeof payload.customer_name !== "string" ||
      typeof payload.customer_phone !== "string" ||
      typeof payload.county !== "string" ||
      typeof payload.town !== "string" ||
      typeof payload.delivery_address !== "string" ||
      !Array.isArray(payload.items) ||
      payload.items.length < 1 ||
      payload.items.length > 30
    ) {
      return null;
    }

    return attempt;
  } catch (error) {
    console.error("Could not restore the pending WhatsApp order:", error);
    return null;
  }
}


async function prepareProductImage(originalFile) {
  let bitmap;

  try {
    if (typeof createImageBitmap !== "function") {
      throw new Error("Image processing is not supported by this browser.");
    }

    bitmap = await createImageBitmap(originalFile);

    const canvas = document.createElement("canvas");
    canvas.width = 1000;
    canvas.height = 1000;

    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not prepare the photo canvas.");

    context.fillStyle = "#f3f3f0";
    context.fillRect(0, 0, 1000, 1000);

    const scale = Math.min(
      1,
      1000 / bitmap.width,
      1000 / bitmap.height
    );

    const width = bitmap.width * scale;
    const height = bitmap.height * scale;
    const x = (1000 - width) / 2;
    const y = (1000 - height) / 2;

    context.drawImage(bitmap, x, y, width, height);

    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob(
        (result) => result ? resolve(result) : reject(
          new Error("Could not create the prepared photo.")
        ),
        "image/jpeg",
        0.9
      );
    });

    const filename = originalFile.name.replace(/\.[^.]+$/, "") || "product-photo";
    const preparedFile = new File(
      [blob],
      `${filename}.jpg`,
      { type: "image/jpeg", lastModified: Date.now() }
    );

    return {
      file: preparedFile,
      originalFile,
      warning: Math.min(bitmap.width, bitmap.height) < 700
        ? "This photo has low resolution. A clearer original may look better."
        : "",
    };
  } catch (error) {
    console.warn("Photo preparation failed; using the original photo:", error);

    return {
      file: originalFile,
      originalFile,
      warning: "This photo could not be automatically prepared. The original will be uploaded.",
    };
  } finally {
    bitmap?.close();
  }
}

function AdminDashboard({ session, onSignOut }) {
  const { notify, confirmAction } = useNotifications();
  const [products, setProducts] = useState([]);
  const [orders, setOrders] = useState([]);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [ordersRefreshing, setOrdersRefreshing] = useState(false);
  const [ordersError, setOrdersError] = useState("");
  const [ordersSearch, setOrdersSearch] = useState("");
  const [whatsAppDraft] = useState(() => getSavedWhatsAppOrderAttempt());
  const [whatsAppOrderOpen, setWhatsAppOrderOpen] = useState(Boolean(whatsAppDraft));
  const [whatsAppCustomerName, setWhatsAppCustomerName] = useState(
    () => whatsAppDraft?.payload.customer_name || ""
  );
  const [whatsAppCustomerPhone, setWhatsAppCustomerPhone] = useState(
    () => whatsAppDraft?.payload.customer_phone || ""
  );
  const [whatsAppCustomerEmail, setWhatsAppCustomerEmail] = useState(
    () => whatsAppDraft?.payload.customer_email || ""
  );
  const [whatsAppCounty, setWhatsAppCounty] = useState(
    () => whatsAppDraft?.payload.county || ""
  );
  const [whatsAppTown, setWhatsAppTown] = useState(
    () => whatsAppDraft?.payload.town || ""
  );
  const [whatsAppDeliveryAddress, setWhatsAppDeliveryAddress] = useState(
    () => whatsAppDraft?.payload.delivery_address || ""
  );
  const [whatsAppDeliveryInstructions, setWhatsAppDeliveryInstructions] = useState(
    () => whatsAppDraft?.payload.delivery_instructions || ""
  );
  const [whatsAppCartItems, setWhatsAppCartItems] = useState(
    () => whatsAppDraft?.payload.items || []
  );
  const [whatsAppSubmitting, setWhatsAppSubmitting] = useState(false);
  const [whatsAppOrderError, setWhatsAppOrderError] = useState("");
  const [whatsAppOrderResult, setWhatsAppOrderResult] = useState(null);
  const [whatsAppTrackingLinks, setWhatsAppTrackingLinks] = useState(
    () => getSavedWhatsAppTrackingLinks()
  );
  const [whatsAppOrderResultCheckedAt, setWhatsAppOrderResultCheckedAt] = useState(null);
  const [whatsAppPendingAttempt, setWhatsAppPendingAttempt] = useState(whatsAppDraft);
  const [selectedOrder, setSelectedOrder] = useState(null);
  const [orderOpenedAt, setOrderOpenedAt] = useState(0);
  const [deliveryFeeInput, setDeliveryFeeInput] = useState("");
  const [deliveryFeeSaving, setDeliveryFeeSaving] = useState(false);
  const [deliveryFeeError, setDeliveryFeeError] = useState("");
  const [paymentActionId, setPaymentActionId] = useState(null);
  const [whatsAppPaymentReference, setWhatsAppPaymentReference] = useState("");
  const [whatsAppPaymentPhone, setWhatsAppPaymentPhone] = useState("");
  const [whatsAppPaymentAmount, setWhatsAppPaymentAmount] = useState("");
  const [whatsAppPaymentRecording, setWhatsAppPaymentRecording] = useState(false);
  const [whatsAppPaymentError, setWhatsAppPaymentError] = useState("");
  const [dispatchingOrderId, setDispatchingOrderId] = useState(null);
  const [deliveryMethodInput, setDeliveryMethodInput] = useState("rider_delivery");
  const [deliveryLocationInput, setDeliveryLocationInput] = useState("");
  const [deliveryContactNameInput, setDeliveryContactNameInput] = useState("");
  const [deliveryContactPhoneInput, setDeliveryContactPhoneInput] = useState("");
  const [deliveryArrangementNotesInput, setDeliveryArrangementNotesInput] = useState("");
  const [deliveryArrangementSaving, setDeliveryArrangementSaving] = useState(false);
  const [deliveryArrangementError, setDeliveryArrangementError] = useState("");
  const [markingDelivered, setMarkingDelivered] = useState(false);
  const [productSaving, setProductSaving] = useState(false);
  const productSavingRef = useRef(false);
  const [readingPhotos, setReadingPhotos] = useState(false);
  const editorSessionRef = useRef(0);
  const readingPhotosRef = useRef(false);
  const [activePage, setActivePage] = useState("Overview");
  const [showForm, setShowForm] = useState(false);
  const [editingProductId, setEditingProductId] = useState(null);
  const [productImages, setProductImages] = useState([]);
  const productImagesRef = useRef([]);
  const [primaryImageIndex, setPrimaryImageIndex] = useState(0);
  const [mobileMenu, setMobileMenu] = useState(false);

  useEffect(() => {
    if (!mobileMenu) return undefined;

    const handleKeyDown = (event) => {
      if (event.key === "Escape") setMobileMenu(false);
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [mobileMenu]);
  const [search, setSearch] = useState("");
  const [productQuickFilter, setProductQuickFilter] = useState("all");
  const [orderQuickFilter, setOrderQuickFilter] = useState("all");
  const [orderSourceFilter, setOrderSourceFilter] = useState("all");
  const [customerSearch, setCustomerSearch] = useState("");
  const [selectedCustomerKey, setSelectedCustomerKey] = useState(null);
  const [newProduct, setNewProduct] = useState({
    name: "",
    description: "",
    category: "Everyday Sneakers",
    price: "",
    sizeStock: {
      "38": "",
      "39": "",
      "40": "",
      "41": "",
      "42": "",
      "43": "",
      "44": "",
    },
  });

  useEffect(() => {
    let active = true;

    async function loadCloudCatalogue() {
      try {
        const cloudProducts = await getCloudProducts();

        if (active) {
          setProducts(cloudProducts);
        }
      } catch (error) {
        console.error("Could not load cloud products:", error);

        if (active) {
          notify({
            type: "error",
            title: "Catalogue could not be loaded",
            message: "The catalogue could not be retrieved. Check your connection and reload the page. Your saved products have not been changed.",
            duration: 0,
          });
        }
      }
    }

    loadCloudCatalogue();

    return () => {
      active = false;
    };
  }, [notify]);

  useEffect(() => {
    if (!["Overview", "Orders", "Customers"].includes(activePage)) return;

    let active = true;

    async function loadOrders() {
      setOrdersLoading(true);
      setOrdersError("");

      try {
        const cloudOrders = await getCloudOrders();

        if (active) {
          setOrders(cloudOrders);
        }
      } catch (error) {
        console.error("Could not load customer orders:", error);

        if (active) {
          setOrdersError(
            "Customer orders could not be retrieved. Check your connection and try again. No orders have been changed."
          );
        }
      } finally {
        if (active) {
          setOrdersLoading(false);
        }
      }
    }

    loadOrders();

    return () => {
      active = false;
    };
  }, [activePage]);

  async function refreshCloudCatalogue() {
    const latestProducts = await getCloudProducts();
    setProducts(latestProducts);
    return latestProducts;
  }

  async function submitWhatsAppOrder(event) {
    event.preventDefault();

    if (whatsAppSubmitting) return;

    setWhatsAppOrderError("");

    let attempt = whatsAppPendingAttempt;

    if (!attempt) {
      if (
        !whatsAppCustomerName.trim() ||
        !whatsAppCustomerPhone.trim() ||
        !whatsAppCounty.trim() ||
        !whatsAppTown.trim() ||
        !whatsAppDeliveryAddress.trim() ||
        whatsAppCartItems.length === 0
      ) {
        setWhatsAppOrderError(
          "Complete the required customer and delivery details, then add at least one item."
        );
        return;
      }

      let idempotencyToken;

      try {
        idempotencyToken = getWhatsAppOrderIdempotencyToken();
      } catch {
        setWhatsAppOrderError(
          "A secure order session could not be created. Refresh the dashboard and try again."
        );
        return;
      }

      attempt = {
        token: idempotencyToken,
        payload: {
          customer_name: whatsAppCustomerName.trim(),
          customer_phone: whatsAppCustomerPhone.trim(),
          customer_email: whatsAppCustomerEmail.trim(),
          county: whatsAppCounty.trim(),
          town: whatsAppTown.trim(),
          delivery_address: whatsAppDeliveryAddress.trim(),
          delivery_instructions: whatsAppDeliveryInstructions.trim(),
          items: whatsAppCartItems.map((item) => ({
            product_id: Number(item.product_id),
            size: String(item.size),
            quantity: Number(item.quantity),
          })),
          idempotency_token: idempotencyToken,
        },
      };

      try {
        window.sessionStorage.setItem(
          WHATSAPP_ORDER_PENDING_STORAGE_KEY,
          JSON.stringify(attempt)
        );
      } catch (storageError) {
        console.error("Could not save the pending WhatsApp order:", storageError);
        setWhatsAppOrderError(
          "The order details could not be saved for safe retry. Check browser storage and try again. The order has not been submitted."
        );
        return;
      }

      setWhatsAppPendingAttempt(attempt);
    }

    if (!session?.access_token) {
      setWhatsAppOrderError(
        "Your admin session has expired. Sign in again before creating this order."
      );
      return;
    }

    setWhatsAppSubmitting(true);

    try {
      const result = await createWhatsAppCloudOrder(
        session.access_token,
        attempt.payload
      );

      setWhatsAppOrderResult({
        ...result,
        reservation_checked_at: Date.now(),
      });

      const savedTrackingLinks = saveWhatsAppTrackingLink(
        result.order.order_id,
        result.tracking_path
      );

      if (savedTrackingLinks) {
        setWhatsAppTrackingLinks(savedTrackingLinks);
      } else {
        notify({
          type: "error",
          title: "Tracking link not saved",
          message: "The order was created, but this browser could not save its tracking link. Copy it from the creation confirmation now.",
        });
      }

      setWhatsAppOrderResultCheckedAt(Date.now());
      setWhatsAppPendingAttempt(null);

      try {
        window.sessionStorage.removeItem(
          WHATSAPP_ORDER_IDEMPOTENCY_STORAGE_KEY
        );
        window.sessionStorage.removeItem(
          WHATSAPP_ORDER_PENDING_STORAGE_KEY
        );
      } catch (storageError) {
        console.error("Could not clear the completed order session:", storageError);
      }

      setWhatsAppCustomerName("");
      setWhatsAppCustomerPhone("");
      setWhatsAppCustomerEmail("");
      setWhatsAppCounty("");
      setWhatsAppTown("");
      setWhatsAppDeliveryAddress("");
      setWhatsAppDeliveryInstructions("");
      setWhatsAppCartItems([]);

      notify({
        type: "success",
        title: "WhatsApp order created",
        message: `${result.order.order_number} was created and stock was reserved.`,
      });

      try {
        await refreshCloudCatalogue();
      } catch (catalogueRefreshError) {
        console.error("WhatsApp order created, but catalogue refresh failed:", catalogueRefreshError);
        notify({
          type: "warning",
          title: "Stock display needs refreshing",
          message: "The order was created and stock was reserved, but the product catalogue could not refresh. Reload the admin page to retrieve the latest stock.",
          duration: 0,
        });
      }

      try {
        const latestOrders = await getCloudOrders();
        setOrders(latestOrders);
      } catch (refreshError) {
        console.error("WhatsApp order created, but order refresh failed:", refreshError);
        notify({
          type: "error",
          title: "Order list needs refreshing",
          message: "The order was created successfully, but the latest order list could not be retrieved.",
        });
      }
    } catch (error) {
      console.error("Could not create WhatsApp order:", error);
      setWhatsAppOrderError(
        `${error.message || "The order could not be created."} The submitted details are locked so you can safely retry the same request.`
      );
    } finally {
      setWhatsAppSubmitting(false);
    }
  }

  function openOrder(order) {
    setSelectedOrder(order);
    setDeliveryFeeInput(
      order.delivery_fee === null ? "" : String(order.delivery_fee)
    );
    setDeliveryFeeError("");
    setDeliveryMethodInput(order.delivery_method || "rider_delivery");
    setDeliveryLocationInput(order.delivery_location || "");
    setDeliveryContactNameInput(order.delivery_contact_name || "");
    setDeliveryContactPhoneInput(order.delivery_contact_phone || "");
    setDeliveryArrangementNotesInput(order.delivery_arrangement_notes || "");
    setDeliveryArrangementError("");
    setWhatsAppPaymentReference("");
    setWhatsAppPaymentPhone("");
    setWhatsAppPaymentAmount(
      order.total === null ? "" : String(order.total)
    );
    setWhatsAppPaymentError("");
  }

  async function refreshOrders() {
    if (ordersLoading || ordersRefreshing) return;

    setOrdersRefreshing(true);

    try {
      const latestOrders = await getCloudOrders();
      setOrders(latestOrders);
      notify({
        type: "success",
        title: "Orders refreshed",
        message: `${latestOrders.length} order${latestOrders.length === 1 ? "" : "s"} retrieved. No orders were changed.`,
      });
    } catch (error) {
      console.error("Could not refresh customer orders:", error);
      notify({
        type: "error",
        title: "Orders could not be refreshed",
        message: "The latest orders could not be retrieved. Your current order list has been kept unchanged.",
      });
    } finally {
      setOrdersRefreshing(false);
    }
  }

  async function saveDeliveryFee(event) {
    event.preventDefault();

    if (!selectedOrder || deliveryFeeSaving) return;

    const rawFee = deliveryFeeInput.trim();

    if (!/^\d+(\.\d{1,2})?$/.test(rawFee)) {
      setDeliveryFeeError("Enter a valid amount, using no more than 2 decimal places.");
      return;
    }

    const fee = Number(rawFee);

    if (!Number.isFinite(fee) || fee < 0 || fee > 1000000) {
      setDeliveryFeeError("Delivery fee must be between KSh 0 and KSh 1,000,000.");
      return;
    }

    setDeliveryFeeSaving(true);
    setDeliveryFeeError("");

    try {
      await setCloudOrderDeliveryFee(selectedOrder.id, fee);

      notify({
        type: "success",
        title: "Delivery fee saved",
        message: `${money(fee)} has been saved for order ${selectedOrder.order_number}. The order total has been recalculated.`,
      });

      try {
        const latestOrders = await getCloudOrders();
        setOrders(latestOrders);

        const updatedOrder = latestOrders.find(
          (order) => order.id === selectedOrder.id
        );

        if (updatedOrder) setSelectedOrder(updatedOrder);
      } catch (refreshError) {
        console.error("Delivery fee saved, but order refresh failed:", refreshError);
        notify({
          type: "warning",
          title: "Order details need refreshing",
          message: "The delivery fee was saved successfully, but the latest audit details could not be retrieved. Close and reopen this order to refresh them.",
        });
      }

      setDeliveryFeeInput("");
    } catch (error) {
      console.error("Could not save order delivery fee:", error);
      setDeliveryFeeError(
        error?.message === "Invalid delivery fee."
          ? "Enter a valid delivery fee."
          : error?.message === "The order does not have an active stock reservation."
            ? "This order's stock reservation has expired or is no longer active. The delivery fee cannot be changed."
            : "The delivery fee could not be saved. Check the order status and try again. No payment or stock status was changed."
      );
    } finally {
      setDeliveryFeeSaving(false);
    }
  }

  async function recordWhatsAppPayment() {
    if (!selectedOrder || whatsAppPaymentRecording) return;

    const reference = whatsAppPaymentReference.trim().toUpperCase();
    const phone = whatsAppPaymentPhone.trim();
    const amount = Number(whatsAppPaymentAmount);

    if (!/^[A-Z0-9]{6,20}$/.test(reference)) {
      setWhatsAppPaymentError(
        "Enter a valid M-Pesa reference containing 6–20 letters or numbers."
      );
      return;
    }

    if (phone && !/^(?:\+?254|0)?[17][0-9]{8}$/.test(phone)) {
      setWhatsAppPaymentError(
        "Enter a valid Kenyan phone number, or leave the phone field blank."
      );
      return;
    }

    if (
      !Number.isFinite(amount) ||
      amount <= 0 ||
      Math.round(amount * 100) !== amount * 100 ||
      selectedOrder.total === null ||
      amount !== Number(selectedOrder.total)
    ) {
      setWhatsAppPaymentError(
        "Enter the exact confirmed order total. Partial payments are not supported."
      );
      return;
    }

    if (!session?.access_token) {
      setWhatsAppPaymentError(
        "Your admin session has expired. Sign in again before recording payment."
      );
      return;
    }

    setWhatsAppPaymentRecording(true);
    setWhatsAppPaymentError("");

    try {
      await recordWhatsAppCloudPayment(session.access_token, {
        order_id: selectedOrder.id,
        provider_reference: reference,
        phone_number: phone || null,
        amount,
      });

      const latestOrders = await getCloudOrders();
      setOrders(latestOrders);

      const updatedOrder = latestOrders.find(
        (order) => order.id === selectedOrder.id
      );

      if (updatedOrder) setSelectedOrder(updatedOrder);

      setWhatsAppPaymentReference("");
      setWhatsAppPaymentPhone("");
      setWhatsAppPaymentAmount(
        updatedOrder?.total === null || updatedOrder?.total === undefined
          ? ""
          : String(updatedOrder.total)
      );

      notify({
        type: "success",
        title: "Payment recorded for review",
        message: `The M-Pesa claim for order ${selectedOrder.order_number} is pending review. It has not been verified or marked paid.`,
      });
    } catch (error) {
      console.error("Could not record WhatsApp M-Pesa payment:", error);
      setWhatsAppPaymentError(
        error?.message ||
          "The payment could not be recorded. Refresh the order and check its current status before trying again."
      );
    } finally {
      setWhatsAppPaymentRecording(false);
    }
  }

  async function reviewManualMpesaPayment(payment, decision) {
    if (!selectedOrder || paymentActionId) return;
    if (payment.status !== "pending") return;

    const isVerify = decision === "verify";
    const confirmed = await confirmAction({
      title: isVerify ? "Verify M-Pesa payment?" : "Reject payment claim?",
      message: isVerify
        ? `Confirm that you checked the actual M-Pesa transaction and verified reference ${payment.provider_reference} for exactly ${money(payment.amount)}. This marks the order as paid but does not authorize dispatch.`
        : `Reject the submitted M-Pesa claim with reference ${payment.provider_reference}? The order will remain unpaid and the customer can submit a corrected claim.`,
      confirmLabel: isVerify ? "Confirm payment" : "Reject claim",
      cancelLabel: "Go back",
      danger: !isVerify,
    });

    if (!confirmed) return;

    setPaymentActionId(payment.id);

    try {
      if (isVerify) {
        await verifyCloudManualMpesaPayment(payment.id);
      } else {
        await rejectCloudManualMpesaPayment(payment.id);
      }

      const latestOrders = await getCloudOrders();
      setOrders(latestOrders);

      const updatedOrder = latestOrders.find(
        (order) => order.id === selectedOrder.id
      );

      if (updatedOrder) setSelectedOrder(updatedOrder);

      notify({
        type: "success",
        title: isVerify ? "Payment verified" : "Payment claim rejected",
        message: isVerify
          ? `Payment for order ${selectedOrder.order_number} is recorded as paid. Dispatch is still a separate step.`
          : `The claim for order ${selectedOrder.order_number} was rejected. The order remains unpaid.`,
      });
    } catch (error) {
      console.error("Could not review manual M-Pesa payment:", error);
      notify({
        type: "error",
        title: isVerify ? "Payment could not be verified" : "Claim could not be rejected",
        message: error?.message || "The payment review failed. Refresh the order and check its current status before trying again.",
        duration: 0,
      });
    } finally {
      setPaymentActionId(null);
    }
  }

  async function dispatchOrder() {
    if (
      !selectedOrder ||
      dispatchingOrderId !== null ||
      selectedOrder.payment_status !== "paid" ||
      selectedOrder.reservation_status !== "reserved" ||
      !["paid", "processing"].includes(selectedOrder.status)
    ) return;

    const confirmed = await confirmAction({
      title: "Confirm order dispatch?",
      message: `Dispatch order ${selectedOrder.order_number}? This permanently deducts the ordered quantities from physical stock, consumes the reservation and marks the order as shipped. Only continue after the shoes have been checked and handed to the delivery carrier.`,
      confirmLabel: "Confirm dispatch",
      cancelLabel: "Go back",
      danger: false,
    });

    if (!confirmed) return;

    const orderId = selectedOrder.id;
    const orderNumber = selectedOrder.order_number;
    setDispatchingOrderId(orderId);

    try {
      const result = await dispatchCloudOrder(orderId);

      try {
        await refreshCloudCatalogue();
      } catch (catalogueRefreshError) {
        console.error("Dispatch succeeded, but catalogue refresh failed:", catalogueRefreshError);
        notify({
          type: "warning",
          title: "Stock display needs refreshing",
          message: "The order was dispatched successfully, but the product catalogue could not refresh. Reload the admin page to retrieve the latest stock.",
          duration: 0,
        });
      }

      try {
        const latestOrders = await getCloudOrders();
        setOrders(latestOrders);

        const updatedOrder = latestOrders.find(
          (order) => order.id === orderId
        );

        if (updatedOrder) {
          setSelectedOrder(updatedOrder);
        } else {
          setSelectedOrder((current) =>
            current?.id === orderId
              ? {
                  ...current,
                  status: result?.order_status || "shipped",
                  reservation_status: result?.reservation_status || "consumed",
                  dispatched_at: result?.dispatched_at || current.dispatched_at,
                }
              : current
          );
        }

        notify({
          type: "success",
          title: result?.already_dispatched ? "Order already dispatched" : "Order dispatched",
          message: result?.already_dispatched
            ? `Order ${orderNumber} was already dispatched. No additional stock was deducted.`
            : `Order ${orderNumber} is now marked as shipped. Physical stock has been deducted and its reservation consumed.`,
        });
      } catch (refreshError) {
        console.error("Dispatch succeeded, but order refresh failed:", refreshError);

        setSelectedOrder((current) =>
          current?.id === orderId
            ? {
                ...current,
                status: result?.order_status || "shipped",
                reservation_status: result?.reservation_status || "consumed",
                dispatched_at: result?.dispatched_at || current.dispatched_at,
              }
            : current
        );

        notify({
          type: "warning",
          title: "Order dispatched, refresh needed",
          message: `Order ${orderNumber} was successfully dispatched. The order list could not refresh. Reload the admin page to retrieve the latest data.`,
          duration: 0,
        });
      }
    } catch (error) {
      console.error("Could not dispatch order:", error);
      notify({
        type: "error",
        title: "Order could not be dispatched",
        message: error?.message || "Dispatch failed. Refresh the order and check its current status before trying again.",
        duration: 0,
      });
    } finally {
      setDispatchingOrderId(null);
    }
  }

  async function saveDeliveryArrangement(event) {
    event.preventDefault();

    if (!selectedOrder || deliveryArrangementSaving) return;

    const location = deliveryLocationInput.trim();

    if (!["customer_pickup", "meeting_point", "rider_delivery"].includes(deliveryMethodInput)) {
      setDeliveryArrangementError("Choose a valid delivery method.");
      return;
    }

    if (!location) {
      setDeliveryArrangementError("Enter the agreed pickup or delivery location.");
      return;
    }

    if (location.length > 500 || deliveryContactNameInput.trim().length > 120 ||
        deliveryContactPhoneInput.trim().length > 40 ||
        deliveryArrangementNotesInput.trim().length > 1000) {
      setDeliveryArrangementError("One or more fields exceed their allowed length.");
      return;
    }

    const orderId = selectedOrder.id;
    const orderNumber = selectedOrder.order_number;
    const arrangement = {
      delivery_method: deliveryMethodInput,
      delivery_location: location,
      delivery_contact_name: deliveryContactNameInput.trim(),
      delivery_contact_phone: deliveryContactPhoneInput.trim(),
      delivery_arrangement_notes: deliveryArrangementNotesInput.trim(),
    };

    setDeliveryArrangementSaving(true);
    setDeliveryArrangementError("");

    try {
      await saveCloudOrderDeliveryArrangement(orderId, arrangement);
    } catch (error) {
      console.error("Could not save delivery arrangement:", error);
      setDeliveryArrangementError(
        error?.message || "The delivery arrangement could not be saved. Refresh the order and try again."
      );
      setDeliveryArrangementSaving(false);
      return;
    }

    setSelectedOrder((current) =>
      current?.id === orderId ? { ...current, ...arrangement } : current
    );
    setOrders((current) =>
      current.map((order) =>
        order.id === orderId ? { ...order, ...arrangement } : order
      )
    );

    setDeliveryMethodInput(arrangement.delivery_method);
    setDeliveryLocationInput(arrangement.delivery_location);
    setDeliveryContactNameInput(arrangement.delivery_contact_name);
    setDeliveryContactPhoneInput(arrangement.delivery_contact_phone);
    setDeliveryArrangementNotesInput(arrangement.delivery_arrangement_notes);

    notify({
      type: "success",
      title: "Delivery arrangement saved",
      message: `The delivery arrangement for order ${orderNumber} has been saved.`,
    });

    try {
      const latestOrders = await getCloudOrders();
      setOrders(latestOrders);

      const updatedOrder = latestOrders.find((order) => order.id === orderId);
      if (updatedOrder) setSelectedOrder(updatedOrder);
    } catch (refreshError) {
      console.error("Arrangement saved, but order refresh failed:", refreshError);
      notify({
        type: "warning",
        title: "Arrangement saved, refresh unavailable",
        message: "The arrangement was saved. The order list could not refresh. Reload it later to verify the latest details.",
      });
    } finally {
      setDeliveryArrangementSaving(false);
    }
  }

  async function confirmOrderDelivered() {
    if (
      !selectedOrder ||
      markingDelivered ||
      selectedOrder.status !== "shipped" ||
      !selectedOrder.delivery_method ||
      !selectedOrder.delivery_location
    ) return;

    const confirmed = await confirmAction({
      title: "Confirm customer received the order?",
      message: `Only continue if you have independently confirmed that the customer received order ${selectedOrder.order_number}. This changes its status to delivered. It does not change stock or payment.`,
      confirmLabel: "Mark as delivered",
      cancelLabel: "Go back",
      danger: false,
    });

    if (!confirmed) return;

    const orderId = selectedOrder.id;
    const orderNumber = selectedOrder.order_number;
    setMarkingDelivered(true);

    try {
      await markCloudOrderDelivered(orderId);
    } catch (error) {
      console.error("Could not mark order as delivered:", error);
      notify({
        type: "error",
        title: "Delivery status was not updated",
        message: error?.message || "Could not confirm delivery. Refresh the order and check its current status.",
        duration: 0,
      });
      setMarkingDelivered(false);
      return;
    }

    setSelectedOrder((current) =>
      current?.id === orderId ? { ...current, status: "delivered" } : current
    );
    setOrders((current) =>
      current.map((order) =>
        order.id === orderId ? { ...order, status: "delivered" } : order
      )
    );

    notify({
      type: "success",
      title: "Order marked as delivered",
      message: `Order ${orderNumber} is now marked as delivered.`,
    });

    try {
      const latestOrders = await getCloudOrders();
      setOrders(latestOrders);

      const updatedOrder = latestOrders.find((order) => order.id === orderId);
      if (updatedOrder) setSelectedOrder(updatedOrder);
    } catch (refreshError) {
      console.error("Delivery confirmed, but order refresh failed:", refreshError);
      notify({
        type: "warning",
        title: "Delivery confirmed, refresh unavailable",
        message: "The order was marked as delivered. The order list could not refresh. Reload it later to verify the latest details.",
      });
    } finally {
      setMarkingDelivered(false);
    }
  }

  // The ref always holds the latest list, so preview cleanup never happens inside a state updater.
  function replaceProductImages(images) {
    productImagesRef.current = images;
    setProductImages(images);
  }

  async function handleImageUpload(event) {
    // State updates are not immediate, so a ref blocks a second selection event.
    if (productSavingRef.current || readingPhotosRef.current) {
      event.target.value = "";
      return;
    }

    const files = Array.from(event.target.files || []);
    const allowedTypes = ["image/jpeg", "image/png", "image/webp"];
    const remainingSlots = 5 - productImagesRef.current.length;

    if (remainingSlots <= 0) {
      notify({
        type: "warning",
        title: "Photo limit reached",
        message: "A product can have up to 5 photos. Remove an existing photo before adding another.",
      });
      event.target.value = "";
      return;
    }

    const acceptedFiles = files.slice(0, remainingSlots);
    const validImages = [];
    const rejectedFiles = [];

    if (files.length > remainingSlots) {
      notify({
        type: "warning",
        title: "Photo limit exceeded",
        message: `Only ${remainingSlots} more photo${remainingSlots === 1 ? " can" : "s can"} be added. A product can have no more than 5 photos.`,
      });
    }

    const input = event.target;
    const session = editorSessionRef.current;
    let added = false;
    readingPhotosRef.current = true;
    setReadingPhotos(true);

    try {
      for (const file of acceptedFiles) {
        if (!allowedTypes.includes(file.type)) {
          rejectedFiles.push(`${file.name}: use JPG, PNG or WebP.`);
          continue;
        }

        if (file.size > 5 * 1024 * 1024) {
          rejectedFiles.push(`${file.name}: file is larger than 5 MB.`);
          continue;
        }

        try {
          // Copy into memory now, so saving does not depend on the phone or cloud file still being readable.
          const originalCopy = new File([await file.arrayBuffer()], file.name, {
            type: file.type,
            lastModified: file.lastModified,
          });

          const prepared = await prepareProductImage(originalCopy);

          validImages.push({
            id: `${file.name}-${file.lastModified}-${Math.random()}`,
            file: prepared.file,
            originalFile: prepared.originalFile,
            warning: prepared.warning,
            preview: URL.createObjectURL(prepared.file),
          });
        } catch (error) {
          console.error("Could not read selected photo:", error);
          rejectedFiles.push(`${file.name}: could not be read. Save it to this device, then select it again.`);
        }
      }

      // The editor was closed or switched while the photos were being read.
      // Nothing is awaited between this check and the update below.
      if (session !== editorSessionRef.current) return;

      const current = productImagesRef.current;
      const room = Math.max(0, 5 - current.length);
      validImages.slice(room).forEach(({ preview }) => URL.revokeObjectURL(preview));
      replaceProductImages([...current, ...validImages.slice(0, room)]);
      added = true;

      if (rejectedFiles.length > 0) {
        notify({
          type: "error",
          title: "Some photos could not be added",
          message: rejectedFiles.join(" "),
          duration: 0,
        });
      } else if (validImages.length > 0) {
        notify({
          type: "success",
          title: "Photos added",
          message: `${validImages.length} photo${validImages.length === 1 ? " was" : "s were"} added to this product.`,
        });
      }
    } catch (error) {
      console.error("Photo selection failed:", error);
      notify({
        type: "error",
        title: "Photos could not be added",
        message: "Something went wrong while reading your photos. Please select them again.",
        duration: 0,
      });
    } finally {
      if (!added) validImages.forEach(({ preview }) => URL.revokeObjectURL(preview));
      input.value = "";
      readingPhotosRef.current = false;
      setReadingPhotos(false);
    }
  }

  function moveProductImage(index, direction) {
    if (productSavingRef.current) return;

    const targetIndex = index + direction;
    const updated = [...productImagesRef.current];

    if (targetIndex < 0 || targetIndex >= updated.length) return;

    [updated[index], updated[targetIndex]] = [updated[targetIndex], updated[index]];
    replaceProductImages(updated);

    setPrimaryImageIndex((current) => {
      if (current === index) return targetIndex;
      if (current === targetIndex) return index;
      return current;
    });
  }

  function setMainProductImage(index) {
    if (productSavingRef.current) return;
    setPrimaryImageIndex(index);
  }

  function removeProductImage(imageId) {
    if (productSavingRef.current) return;

    const current = productImagesRef.current;
    const imageIndex = current.findIndex((image) => image.id === imageId);
    if (imageIndex === -1) return;

    const { preview } = current[imageIndex];
    if (preview?.startsWith("blob:")) URL.revokeObjectURL(preview);

    replaceProductImages(current.filter((image) => image.id !== imageId));

    if (imageIndex === primaryImageIndex) {
      setPrimaryImageIndex(0);
    } else if (imageIndex < primaryImageIndex) {
      setPrimaryImageIndex((index) => Math.max(0, index - 1));
    }
  }

  function openDashboardFilter(page, filter) {
    if (page === "Products") {
      setProductQuickFilter(filter);
      setSearch("");
    } else {
      setOrderQuickFilter(filter);
      setOrdersSearch("");
    }
    setActivePage(page);
    setMobileMenu(false);
  }

  const filteredProducts = products.filter((product) => {
    const matchesSearch = product.name.toLowerCase().includes(search.toLowerCase());
    const matchesFilter =
      productQuickFilter === "all" ||
      (productQuickFilter === "published" && product.status === "Published") ||
      (productQuickFilter === "draft" && product.status === "Draft") ||
      (productQuickFilter === "out-of-stock" && Number(product.stock) === 0);

    return matchesSearch && matchesFilter;
  });

  function resetProductEditor() {
    editorSessionRef.current += 1;
    productImagesRef.current.forEach(({ preview }) => {
      if (preview?.startsWith("blob:")) URL.revokeObjectURL(preview);
    });

    setEditingProductId(null);
    replaceProductImages([]);
    setPrimaryImageIndex(0);

    setNewProduct({
      name: "",
      description: "",
      category: "Everyday Sneakers",
      price: "",
      sizeStock: {
        "38": "",
        "39": "",
        "40": "",
        "41": "",
        "42": "",
        "43": "",
        "44": "",
      },
    });
  }

  function closeProductEditor() {
    resetProductEditor();
    setShowForm(false);
  }

  function openAddProduct() {
    if (productSavingRef.current) return;

    resetProductEditor();
    setShowForm(true);
  }

  async function addProduct(event) {
    event.preventDefault();
    if (productSavingRef.current || readingPhotosRef.current) return;

    const existingProduct = products.find(
      (product) => product.id === editingProductId
    );

    if (editingProductId !== null && !existingProduct) {
      notify({
        type: "error",
        title: "Product no longer available",
        message: "The product being edited is no longer in the catalogue. Nothing was saved. Reload the admin page before trying again.",
        duration: 0,
      });
      return;
    }

    const availableSizes = Object.entries(newProduct.sizeStock)
      .filter(([size, quantity]) => {
        const reservedStock = Number(
          existingProduct?.sizes?.find(
            (item) => String(item.size) === size
          )?.reservedStock ?? 0
        );

        return quantity !== "" && Number(quantity) > 0 || reservedStock > 0;
      })
      .map(([size, quantity]) => ({
        size,
        stock: Number(quantity || 0),
      }));

    if (!newProduct.name.trim() || !newProduct.price || availableSizes.length === 0) {
      notify({
        type: "warning",
        title: "Product details are incomplete",
        message: "Enter a product name, set a price, and add stock for at least one shoe size before saving.",
      });
      return;
    }

    const invalidStockEntry = Object.entries(newProduct.sizeStock).find(
      ([, quantity]) => quantity !== "" && (!Number.isInteger(Number(quantity)) || Number(quantity) < 0)
    );

    if (invalidStockEntry) {
      notify({
        type: "error",
        title: "Invalid size stock",
        message: `Stock for size ${invalidStockEntry[0]} must be a whole number of 0 or more. No changes were saved.`,
        duration: 0,
      });
      return;
    }

    const productData = {
      name: newProduct.name.trim(),
      description: newProduct.description.trim(),
      category: newProduct.category,
      price: Number(newProduct.price),
      sizes: availableSizes,
      images: productImages.map(({ id, file, preview, path }) => ({
        id,
        file,
        preview,
        path,
      })),
      primaryImageIndex,
    };

    productSavingRef.current = true;
    setProductSaving(true);

    try {
      const { product: savedProduct, warnings = [] } = await saveCloudProduct(
        productData,
        existingProduct || null
      );

      if (editingProductId !== null) {
        setProducts((current) =>
          current.map((product) =>
            product.id === editingProductId ? savedProduct : product
          )
        );
      } else {
        setProducts((current) => [...current, savedProduct]);
      }

      if (warnings.length > 0) {
        notify({
          type: "warning",
          title: "Product saved with follow-up issues",
          message: `${savedProduct.name} was saved successfully. ${warnings.join(" ")}`,
          duration: 0,
        });
      } else {
        notify({
          type: "success",
          title: editingProductId !== null ? "Product changes saved" : "Draft product created",
          message: editingProductId !== null
            ? `${savedProduct.name} was updated successfully. Product details, photos and size stock are saved.`
            : `${savedProduct.name} was added as a draft. Publish it when it is ready for customers.`,
        });
      }
    } catch (error) {
      console.error("Could not save cloud product:", error);
      const stockMatch = error.message?.match(/stock cannot be lower than reserved stock for size\s+(.+)/i);

      if (stockMatch) {
        const size = stockMatch[1].trim();
        const reserved = Number(
          existingProduct?.sizes?.find((item) => String(item.size) === size)?.reservedStock ?? 1
        );
        notify({
          type: "error",
          title: `Stock update blocked for size ${size}`,
          message: `Size ${size} has ${reserved} pair${reserved === 1 ? "" : "s"} reserved for customer orders. Physical stock must stay at ${reserved} or higher. Your changes were not saved.`,
          duration: 0,
        });
      } else {
        notify({
          type: "error",
          title: error.stage || "Product save failed",
          message: error.message || "The product save could not be completed. Check your connection and try again.",
          duration: 0,
        });
      }
      return;
    } finally {
      productSavingRef.current = false;
      setProductSaving(false);
    }

    closeProductEditor();
    setActivePage("Products");
  }

  function openEdit(product) {
    if (productSavingRef.current) return;

    resetProductEditor();

    const sizeStock = {
      "38": "",
      "39": "",
      "40": "",
      "41": "",
      "42": "",
      "43": "",
      "44": "",
    };

    if (product.sizes && product.sizes.length > 0) {
      product.sizes.forEach(({ size, stock }) => {
        if (sizeStock[size] !== undefined) {
          sizeStock[size] = String(stock);
        }
      });
    } else if (product.stock > 0) {
      sizeStock["42"] = String(product.stock);
    }

    setNewProduct({
      name: product.name,
      description: product.description || "",
      category: product.category,
      price: String(product.price),
      sizeStock,
    });

    setEditingProductId(product.id);
    replaceProductImages(product.images || []);
    setPrimaryImageIndex(product.primaryImageIndex || 0);
    setShowForm(true);
  }

  async function toggleProductStatus(productId) {
    const product = products.find((item) => item.id === productId);
    if (!product) return;

    const nextStatus =
      product.status === "Published" ? "Draft" : "Published";

    try {
      await updateCloudProductStatus(productId, nextStatus);
      setProducts((current) =>
        current.map((item) =>
          item.id === productId
            ? { ...item, status: nextStatus }
            : item
        )
      );
      notify({
        type: "success",
        title: nextStatus === "Published" ? "Product published" : "Product unpublished",
        message: nextStatus === "Published"
          ? `${product.name} is now visible in the customer storefront.`
          : `${product.name} is now hidden from the customer storefront. Its product record and stock remain saved.`,
      });
    } catch (error) {
      console.error("Could not update product status:", error);
      notify({
        type: "error",
        title: "Publication status not changed",
        message: `The status for ${product.name} could not be updated. Check your connection and try again.`,
        duration: 0,
      });
    }
  }

  async function deleteProduct(productId) {
    const product = products.find((item) => item.id === productId);
    if (!product) return;

    const confirmed = await confirmAction({
      title: `Delete ${product.name}?`,
      message: "This permanently removes the product from the catalogue. This action cannot be undone. Products with active customer stock reservations cannot be deleted.",
      confirmLabel: "Delete product",
      cancelLabel: "Keep product",
      danger: true,
    });

    if (!confirmed) return;

    try {
      await deleteCloudProduct(productId);
      setProducts((current) =>
        current.filter((item) => item.id !== productId)
      );
      notify({
        type: "success",
        title: "Product deleted",
        message: `${product.name} was removed from the catalogue.`,
      });
    } catch (error) {
      console.error("Could not delete product:", error);
      const hasReservation = /reserved|reservation/i.test(error.message || "");
      notify({
        type: "error",
        title: hasReservation ? "Product has reserved stock" : "Product could not be deleted",
        message: hasReservation
          ? `${product.name} has stock reserved for a customer order. Resolve or release the reservation before deleting this product. The product is still in your catalogue.`
          : `The catalogue could not delete ${product.name}. Check your connection and try again. The product is still in your catalogue.`,
        duration: 0,
      });
    }
  }

  const publishedCount = products.filter(
    (product) => product.status === "Published"
  ).length;

  const draftCount = products.filter(
    (product) => product.status === "Draft"
  ).length;

  const totalStock = products.reduce(
    (sum, product) => sum + (Number(product.stock) || 0), 0
  );

  const outOfStockCount = products.filter(
    (product) => Number(product.stock) === 0
  ).length;

  const activeOrders = orders.filter(
    (order) => !["cancelled", "completed", "delivered"].includes(order.status)
  );

  const awaitingDeliveryFee = activeOrders.filter(
    (order) => order.delivery_fee === null
  ).length;

  const awaitingPayment = activeOrders.filter(
    (order) =>
      order.payment_status === "unpaid" &&
      order.delivery_fee !== null
  ).length;

  // Group customers by phone first, then email. Never merge on name alone.
  const customerGroups = new Map();

  orders.forEach((order) => {
    const phoneKey = String(order.customer_phone || "").replace(/\D/g, "");
    const emailKey = String(order.customer_email || "").trim().toLowerCase();
    const key = phoneKey
      ? `phone:${phoneKey}`
      : emailKey
        ? `email:${emailKey}`
        : `order:${order.id}`;

    if (!customerGroups.has(key)) {
      customerGroups.set(key, {
        key,
        name: order.customer_name || "Customer",
        phone: order.customer_phone || "",
        email: order.customer_email || "",
        orders: [],
        productValue: 0,
      });
    }

    const customer = customerGroups.get(key);
    customer.orders.push(order);
    customer.productValue += Number(order.subtotal || 0);

    if (!customer.phone && order.customer_phone) {
      customer.phone = order.customer_phone;
    }
    if (!customer.email && order.customer_email) {
      customer.email = order.customer_email;
    }
  });

  const customers = [...customerGroups.values()].sort(
    (a, b) =>
      new Date(b.orders[0]?.created_at || 0) -
      new Date(a.orders[0]?.created_at || 0)
  );

  const filteredCustomers = customers.filter((customer) => {
    const query = customerSearch.trim().toLowerCase();
    return !query || [
      customer.name,
      customer.phone,
      customer.email,
    ].some((value) => String(value || "").toLowerCase().includes(query));
  });

  const selectedCustomer = customers.find(
    (customer) => customer.key === selectedCustomerKey
  );

  const navigation = [
    { label: "Overview", icon: LayoutDashboard },
    { label: "Products", icon: Package },
    { label: "Orders", icon: ShoppingCart },
    { label: "Customers", icon: Users },
    { label: "Settings", icon: Settings },
  ];

  return (
    <div className="admin-shell">
      {mobileMenu && (
        <button
          className="admin-mobile-backdrop"
          aria-label="Close menu"
          onClick={() => setMobileMenu(false)}
        />
      )}

      <aside id="admin-sidebar" className={`admin-sidebar ${mobileMenu ? "admin-sidebar-open" : ""}`}>
        <div className="admin-brand">
          <span>sneakers<span>Hub</span><small>254</small></span>
          <button
            type="button"
            className="admin-mobile-close"
            aria-label="Close navigation menu"
            onClick={() => setMobileMenu(false)}
          >
            <X size={20} />
          </button>
        </div>

        <div className="admin-store-label">STORE MANAGEMENT</div>

        <nav className="admin-navigation">
          {navigation.map(({ label, icon: Icon }) => (
            <button
              key={label}
              className={activePage === label ? "active" : ""}
              onClick={() => {
                setProductQuickFilter("all");
                setOrderQuickFilter("all");
                setActivePage(label);
                setMobileMenu(false);
              }}
            >
              <Icon size={19} />
              <span>{label}</span>
            </button>
          ))}
        </nav>

        <div className="admin-sidebar-bottom">
          <div className="admin-profile">
            <div className="admin-avatar">SH</div>
            <div>
              <strong>Store Owner</strong>
              <span>Authenticated administrator</span>
            </div>
          </div>
          <a href="/" className="admin-store-link">View storefront ↗</a>
          <button
            type="button"
            className="admin-signout-button"
            onClick={onSignOut}
          >
            Sign out
          </button>
        </div>
      </aside>

      <main className="admin-main">
        <header className="admin-topbar">
          <button
            type="button"
            className="admin-menu-button"
            aria-label={mobileMenu ? "Close navigation menu" : "Open navigation menu"}
            aria-expanded={mobileMenu}
            aria-controls="admin-sidebar"
            onClick={() => setMobileMenu((open) => !open)}
          >
            {mobileMenu ? <X size={22} /> : <Menu size={22} />}
          </button>
          <div className="admin-breadcrumb">Store / <strong>{activePage}</strong></div>
          <div className="admin-top-actions">
            <span className="admin-demo-label">STORE ADMIN</span>
            <button aria-label="Notifications"><Bell size={19} /></button>
          </div>
        </header>

        <div className="admin-content">
          <div className="admin-page-heading">
            <div>
              <span className="admin-eyebrow">SNEAKERSHUB 254</span>
              <h1>{activePage}</h1>
              <p>Manage your sneaker store from one place.</p>
            </div>
            {activePage === "Products" && (
              <button className="admin-primary-button" onClick={openAddProduct} disabled={productSaving}>
                <Plus size={18} /> Add product
              </button>
            )}
          </div>

          {activePage === "Overview" && (
            <>
              <div className="admin-welcome">
                <div>
                  <span>YOUR STORE AT A GLANCE</span>
                  <h2>Welcome to your dashboard.</h2>
                  <p>Your store management workspace is ready.</p>
                </div>
                <Package size={58} strokeWidth={1} />
              </div>

              <div className="admin-stat-grid">
                <button type="button" className="admin-stat-card" onClick={() => openDashboardFilter("Products", "published")}>
                  <span>Published products</span>
                  <Package size={20} />
                  <strong>{publishedCount}</strong>
                  <small>Visible in your storefront</small>
                </button>
                <button type="button" className="admin-stat-card" onClick={() => openDashboardFilter("Products", "all")}>
                  <span>Total stock</span>
                  <TrendingUp size={20} />
                  <strong>{totalStock}</strong>
                  <small>Pairs across your catalogue</small>
                </button>
                <button type="button" className="admin-stat-card" onClick={() => openDashboardFilter("Orders", "all")}>
                  <span>Total orders</span>
                  <ShoppingCart size={20} />
                  <strong>{orders.length}</strong>
                  <small>Orders recorded by the store</small>
                </button>
                <button type="button" className="admin-stat-card" onClick={() => openDashboardFilter("Orders", "active")}>
                  <span>Active orders</span>
                  <Wallet size={20} />
                  <strong>{activeOrders.length}</strong>
                  <small>Awaiting fulfilment or delivery</small>
                </button>
                <button type="button" className="admin-stat-card" onClick={() => openDashboardFilter("Orders", "delivery-fee")}>
                  <span>Delivery fee pending</span>
                  <Wallet size={20} />
                  <strong>{awaitingDeliveryFee}</strong>
                  <small>Active orders needing a fee</small>
                </button>
                <button type="button" className="admin-stat-card" onClick={() => openDashboardFilter("Orders", "payment")}>
                  <span>Payment pending</span>
                  <ShoppingCart size={20} />
                  <strong>{awaitingPayment}</strong>
                  <small>Fee confirmed, still unpaid</small>
                </button>
                <button type="button" className="admin-stat-card" onClick={() => openDashboardFilter("Products", "draft")}>
                  <span>Draft products</span>
                  <Package size={20} />
                  <strong>{draftCount}</strong>
                  <small>Not visible to customers</small>
                </button>
                <button type="button" className="admin-stat-card" onClick={() => openDashboardFilter("Products", "out-of-stock")}>
                  <span>Out of stock</span>
                  <TrendingUp size={20} />
                  <strong>{outOfStockCount}</strong>
                  <small>Products needing restock</small>
                </button>
              </div>

              <section className="admin-panel">
                <div className="admin-panel-heading">
                  <div>
                    <h2>Recent products</h2>
                    <p>Your current product catalogue</p>
                  </div>
                  <button onClick={() => setActivePage("Products")}>View all <ArrowUpRight size={15} /></button>
                </div>
                <ProductTable
                  products={products.slice(0, 4)}
                  onEdit={openEdit}
                  editDisabled={productSaving}
                  onToggleStatus={toggleProductStatus}
                  onDelete={deleteProduct}
                />
              </section>

              <section className="admin-panel admin-recent-orders">
                <div className="admin-panel-heading">
                  <div>
                    <h2>Recent orders</h2>
                    <p>Latest customer activity from your store</p>
                  </div>
                  <button onClick={() => setActivePage("Orders")}>
                    View all <ArrowUpRight size={15} />
                  </button>
                </div>

                {ordersLoading && (
                  <div className="admin-orders-message">Loading recent orders...</div>
                )}

                {!ordersLoading && ordersError && (
                  <div className="admin-orders-error">{ordersError}</div>
                )}

                {!ordersLoading && !ordersError && orders.length === 0 && (
                  <div className="admin-orders-message">
                    <strong>No customer orders yet</strong>
                    <span>New storefront orders will appear here.</span>
                  </div>
                )}

                {!ordersLoading && !ordersError && orders.length > 0 && (
                  <div className="admin-table-wrap">
                    <table className="admin-product-table">
                      <thead>
                        <tr>
                          <th>Order</th>
                          <th>Customer</th>
                          <th>Order total</th>
                          <th>Payment</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {orders.slice(0, 5).map((order) => (
                          <tr
                            key={order.id}
                            className="admin-order-row"
                            onClick={() => {
                              setOrderOpenedAt(Date.now());
                              openOrder(order);
                            }}
                            onKeyDown={(event) => {
                              if (event.key === "Enter" || event.key === " ") {
                                event.preventDefault();
                                setOrderOpenedAt(Date.now());
                                openOrder(order);
                              }
                            }}
                            tabIndex={0}
                            aria-label={`View order ${order.order_number}`}
                          >
                            <td><strong>{order.order_number}</strong></td>
                            <td>
                              <strong>{order.customer_name}</strong>
                              <small className="admin-order-date">{order.customer_phone}</small>
                            </td>
                            <td>
                              <strong>
                                {order.total === null ? "Awaiting fee" : money(order.total)}
                              </strong>
                            </td>
                            <td>
                              <span className={`admin-order-status ${String(order.payment_status).toLowerCase()}`}>
                                {String(order.payment_status).replaceAll("_", " ")}
                              </span>
                            </td>
                            <td>
                              <span className={`admin-order-status ${String(order.status).toLowerCase()}`}>
                                {String(order.status).replaceAll("_", " ")}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}

          {activePage === "Products" && (
            <section className="admin-panel">
              <div className="admin-panel-heading">
                <div>
                  <h2>Product catalogue</h2>
                  <p>{products.length} products in your workspace</p>
                </div>
                <div className="admin-search">
                  <Search size={17} />
                  <input
                    placeholder="Search products..."
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                </div>
              </div>
              <ProductTable
                products={filteredProducts}
                onEdit={openEdit}
                editDisabled={productSaving}
                onToggleStatus={toggleProductStatus}
                onDelete={deleteProduct}
              />
            </section>
          )}

          {activePage === "Orders" && (
            <section className="admin-panel">
              <div className="admin-panel-heading">
                <div>
                  <h2>Customer orders</h2>
                  <p>{orders.length} order{orders.length === 1 ? "" : "s"} retrieved from your store</p>
                </div>
                <div className="admin-orders-heading-actions">
                  <button
                    type="button"
                    className="admin-whatsapp-new-order"
                    onClick={async () => {
                      try {
                        await refreshCloudCatalogue();

                        if (!whatsAppPendingAttempt) {
                          setWhatsAppOrderError("");
                          setWhatsAppOrderResult(null);
                        }
                        setWhatsAppOrderOpen(true);
                      } catch (error) {
                        console.error("Could not refresh stock before opening WhatsApp order:", error);
                        notify({
                          type: "error",
                          title: "Latest stock could not be loaded",
                          message: "The WhatsApp order form was not opened because current product availability could not be retrieved. Check your connection and try again.",
                          duration: 0,
                        });
                      }
                    }}
                  >
                    <Plus size={15} />
                    New WhatsApp order
                  </button>
                  <div className="admin-search">
                    <Search size={17} />
                    <input
                      placeholder="Search order or customer..."
                      value={ordersSearch}
                      onChange={(event) => setOrdersSearch(event.target.value)}
                    />
                    <button
                      type="button"
                      className="admin-orders-refresh"
                    onClick={refreshOrders}
                    disabled={ordersLoading || ordersRefreshing}
                  >
                    <RefreshCw size={14} className={ordersRefreshing ? "admin-refresh-spinning" : ""} />
                    {ordersRefreshing ? "Refreshing..." : "Refresh"}
                    </button>
                  </div>
                </div>
              </div>

              <div className="admin-order-source-stats">
                <div className="admin-order-source-stat">
                  <span>Total orders</span>
                  <strong>{orders.length}</strong>
                </div>
                <div className="admin-order-source-stat">
                  <span>WhatsApp orders</span>
                  <strong>{orders.filter((order) => order.source === "whatsapp").length}</strong>
                </div>
                <div className="admin-order-source-stat">
                  <span>Website orders</span>
                  <strong>{orders.filter((order) => order.source === "website").length}</strong>
                </div>
              </div>

              <div className="admin-order-source-filters" aria-label="Filter orders by source">
                <span>Order channel</span>
                {[
                  { value: "all", label: "All channels" },
                  { value: "whatsapp", label: "WhatsApp" },
                  { value: "website", label: "Website" },
                ].map((filter) => (
                  <button
                    key={filter.value}
                    type="button"
                    className={orderSourceFilter === filter.value ? "active" : ""}
                    aria-pressed={orderSourceFilter === filter.value}
                    onClick={() => setOrderSourceFilter(filter.value)}
                  >
                    {filter.label}
                  </button>
                ))}
              </div>

              {ordersLoading && (
                <div className="admin-orders-message">
                  Loading customer orders...
                </div>
              )}

              {!ordersLoading && ordersError && (
                <div className="admin-orders-error">
                  {ordersError}
                </div>
              )}

              {!ordersLoading && !ordersError && orders.length === 0 && (
                <div className="admin-orders-message">
                  <strong>No customer orders yet</strong>
                  <span>New orders placed through your storefront will appear here.</span>
                </div>
              )}

              {!ordersLoading && !ordersError && orders.length > 0 && (() => {
                const query = ordersSearch.trim().toLowerCase();
                const filteredOrders = orders.filter((order) => {
                  const searchable = [
                    order.order_number,
                    order.source,
                    order.customer_name,
                    order.customer_phone,
                    order.customer_email,
                    order.town,
                    order.county,
                    ...(order.items || []).map((item) =>
                      `${item.product_name} ${item.product_size}`
                    ),
                  ].join(" ").toLowerCase();

                  const isActive = !["cancelled", "completed", "delivered"].includes(order.status);
                  const matchesSource =
                    orderSourceFilter === "all" ||
                    order.source === orderSourceFilter;
                  const matchesFilter =
                    orderQuickFilter === "all" ||
                    (orderQuickFilter === "active" && isActive) ||
                    (orderQuickFilter === "delivery-fee" && isActive && order.delivery_fee === null) ||
                    (orderQuickFilter === "payment" &&
                      isActive &&
                      order.payment_status === "unpaid" &&
                      order.delivery_fee !== null);

                  return searchable.includes(query) && matchesSource && matchesFilter;
                });

                return filteredOrders.length === 0 ? (
                  <div className="admin-orders-message">
                    No orders match "{ordersSearch}".
                  </div>
                ) : (
                  <div className="admin-table-wrap">
                    <table className="admin-product-table admin-orders-table">
                      <thead>
                        <tr>
                          <th>Order</th>
                          <th>Source</th>
                          <th>Customer</th>
                          <th>Items</th>
                          <th>Order value</th>
                          <th>Payment</th>
                          <th>Order status</th>
                          <th>Reservation</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredOrders.map((order) => (
                          <tr
                            key={order.id}
                            className="admin-order-row"
                            onClick={() => {
                              setOrderOpenedAt(Date.now());
                              openOrder(order);
                            }}
                            onKeyDown={(event) => {
                              if (event.key === "Enter" || event.key === " ") {
                                event.preventDefault();
                                setOrderOpenedAt(Date.now());
                                openOrder(order);
                              }
                            }}
                            tabIndex={0}
                            aria-label={`View order ${order.order_number}`}
                          >
                            <td>
                              <strong>{order.order_number}</strong>
                              <small className="admin-order-date">
                                {new Date(order.created_at).toLocaleString("en-KE", {
                                  dateStyle: "medium",
                                  timeStyle: "short",
                                })}
                              </small>
                            </td>
                            <td>
                              <span className={`admin-order-status ${order.source === "whatsapp" ? "paid" : "pending"}`}>
                                {order.source === "whatsapp" ? "WhatsApp" : "Website"}
                              </span>
                            </td>
                            <td>
                              <strong>{order.customer_name}</strong>
                              <small className="admin-order-date">{order.customer_phone}</small>
                              <small className="admin-order-date">
                                {[order.town, order.county].filter(Boolean).join(", ")}
                              </small>
                            </td>
                            <td>
                              <div className="admin-order-items">
                                {order.items.map((item, index) => (
                                  <span key={`${order.id}-${index}`}>
                                    {item.product_name} · Size {item.product_size} × {item.quantity}
                                  </span>
                                ))}
                              </div>
                            </td>
                            <td>
                              <strong>{money(order.subtotal)}</strong>
                              <small className="admin-order-date">
                                {order.delivery_fee === null
                                  ? "Delivery: pending"
                                  : `Delivery: ${money(order.delivery_fee)}`}
                              </small>
                              <small className="admin-order-date">
                                {order.total === null
                                  ? "Final total pending"
                                  : `Total: ${money(order.total)}`}
                              </small>
                            </td>
                            <td>
                              <span className={`admin-order-status ${String(order.payment_status).toLowerCase()}`}>
                                {String(order.payment_status).replaceAll("_", " ")}
                              </span>
                            </td>
                            <td>
                              <span className={`admin-order-status ${String(order.status).toLowerCase()}`}>
                                {String(order.status).replaceAll("_", " ")}
                              </span>
                            </td>
                            <td>
                              <span className={`admin-order-status ${String(order.reservation_status).toLowerCase()}`}>
                                {String(order.reservation_status).replaceAll("_", " ")}
                              </span>
                              {order.reservation_status === "reserved" && order.reservation_expires_at && (
                                <small className="admin-order-date">
                                  Expires {new Date(order.reservation_expires_at).toLocaleString("en-KE", {
                                    dateStyle: "medium",
                                    timeStyle: "short",
                                  })}
                                </small>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                );
              })()}
            </section>
          )}

          {activePage === "Customers" && (
            <section className="admin-panel">
              <div className="admin-panel-heading">
                <div>
                  <h2>Customer directory</h2>
                  <p>{customers.length} customers from {orders.length} recorded orders</p>
                </div>
              </div>

              {ordersLoading && (
                <div className="admin-orders-message">Loading customer records...</div>
              )}

              {!ordersLoading && ordersError && (
                <div className="admin-orders-error">{ordersError}</div>
              )}

              {!ordersLoading && !ordersError && orders.length === 0 && (
                <div className="admin-orders-message">
                  <strong>No customers yet</strong>
                  <span>Customers will appear here when orders are placed.</span>
                </div>
              )}

              {!ordersLoading && !ordersError && orders.length > 0 && (
                <>
                  <div className="admin-customer-toolbar">
                    <input
                      type="search"
                      className="admin-customer-search"
                      placeholder="Search name, phone or email..."
                      value={customerSearch}
                      onChange={(event) => setCustomerSearch(event.target.value)}
                    />
                    <span>{filteredCustomers.length} results</span>
                  </div>

                  {filteredCustomers.length === 0 ? (
                    <div className="admin-orders-message">
                      <strong>No matching customers</strong>
                      <span>Try another name, phone number or email.</span>
                    </div>
                  ) : (
                    <div className="admin-table-wrap">
                      <table className="admin-product-table admin-customer-table">
                        <thead>
                          <tr>
                            <th>Customer</th>
                            <th>Contact</th>
                            <th>Orders</th>
                            <th>Product value</th>
                            <th>Latest order</th>
                            <th>History</th>
                          </tr>
                        </thead>
                        <tbody>
                          {filteredCustomers.map((customer) => (
                            <tr key={customer.key}>
                              <td><strong>{customer.name}</strong></td>
                              <td>
                                <strong>{customer.phone || "No phone"}</strong>
                                {customer.email && (
                                  <small className="admin-order-date">{customer.email}</small>
                                )}
                              </td>
                              <td>{customer.orders.length}</td>
                              <td><strong>{money(customer.productValue)}</strong></td>
                              <td>
                                {new Date(customer.orders[0].created_at).toLocaleDateString("en-KE", {
                                  dateStyle: "medium",
                                })}
                              </td>
                              <td>
                                <button
                                  type="button"
                                  className="admin-customer-history-button"
                                  onClick={() => setSelectedCustomerKey(
                                    selectedCustomerKey === customer.key ? null : customer.key
                                  )}
                                >
                                  {selectedCustomerKey === customer.key ? "Close" : "View history"}
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {selectedCustomer && (
                    <div className="admin-customer-history">
                      <div className="admin-panel-heading">
                        <div>
                          <h2>{selectedCustomer.name}</h2>
                          <p>
                            {selectedCustomer.phone || "No phone provided"}
                            {selectedCustomer.email ? ` · ${selectedCustomer.email}` : ""}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setSelectedCustomerKey(null)}
                        >
                          Close history
                        </button>
                      </div>

                      <div className="admin-customer-history-summary">
                        <span>{selectedCustomer.orders.length} orders</span>
                        <strong>{money(selectedCustomer.productValue)} product value</strong>
                      </div>

                      <div className="admin-customer-order-list">
                        {selectedCustomer.orders.map((order) => (
                          <div className="admin-customer-order" key={order.id}>
                            <div>
                              <strong>{order.order_number}</strong>
                              <small>
                                {new Date(order.created_at).toLocaleDateString("en-KE", {
                                  dateStyle: "medium",
                                })}
                              </small>
                              <small>
                                {(order.items || []).map((item) =>
                                  `${item.product_name} · Size ${item.product_size} × ${item.quantity}`
                                ).join(", ") || "No item details"}
                              </small>
                            </div>
                            <div>
                              <strong>{money(order.subtotal)}</strong>
                              <small>{String(order.status || "unknown").replaceAll("_", " ")}</small>
                            </div>
                            <button
                              type="button"
                              className="admin-customer-history-button"
                              onClick={() => openOrder(order)}
                            >
                              Open order
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </section>
          )}

          {activePage !== "Overview" && activePage !== "Products" && activePage !== "Orders" && activePage !== "Customers" && (
            <section className="admin-panel admin-coming-soon">
              <div className="admin-coming-icon"><MoreHorizontal size={30} /></div>
              <span className="admin-eyebrow">UPCOMING FEATURE</span>
              <h2>{activePage} management</h2>
              <p>
                {activePage === "Orders" &&
                  "Track customer purchases, payment status, fulfilment and delivery from one place."}
                {activePage === "Customers" &&
                  "View customer profiles, contact details and purchase history."}
                {activePage === "Settings" &&
                  "Configure store details, delivery options, payment methods and account preferences."}
              </p>
              <span className="admin-coming-label">Coming soon</span>
            </section>
          )}
        </div>
      </main>

      {whatsAppOrderOpen && (
        <div
          className="admin-form-backdrop"
          onClick={() => !whatsAppSubmitting && setWhatsAppOrderOpen(false)}
        >
          <section
            className="admin-product-form admin-order-drawer admin-whatsapp-order-drawer"
            role="dialog"
            aria-modal="true"
            aria-labelledby="admin-whatsapp-order-title"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="admin-form-heading">
              <div>
                <span className="admin-eyebrow">MANUAL ORDER ENTRY</span>
                <h2 id="admin-whatsapp-order-title">New WhatsApp order</h2>
                <p className="admin-whatsapp-intro">
                  Record an order agreed with a customer in WhatsApp. Creating it reserves stock and generates a tracking link.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setWhatsAppOrderOpen(false)}
                disabled={whatsAppSubmitting}
                aria-label="Close WhatsApp order form"
              >
                <X size={21} />
              </button>
            </div>

            {whatsAppOrderResult ? (
              <div className="admin-whatsapp-success" role="status">
                <h3>Order created successfully</h3>
                <p>
                  Order <strong>{whatsAppOrderResult.order.order_number}</strong>{" "}
                  {whatsAppOrderResult.order.reservation_status === "reserved" &&
                  whatsAppOrderResult.order.reservation_expires_at &&
                  new Date(whatsAppOrderResult.order.reservation_expires_at).getTime() > whatsAppOrderResultCheckedAt
                    ? "has been created and stock is currently reserved."
                    : whatsAppOrderResult.order.reservation_status === "reserved"
                      ? "has been created, but its reservation may have expired. Check the order before confirming stock."
                      : `has been created. Stock reservation status: ${whatsAppOrderResult.order.reservation_status || "unknown"}.`}
                </p>
                <label>Customer tracking link</label>
                <a
                  href={`${window.location.origin}${whatsAppOrderResult.tracking_path}`}
                  target="_blank"
                  rel="noreferrer"
                  className="admin-whatsapp-tracking-link"
                >
                  {`${window.location.origin}${whatsAppOrderResult.tracking_path}`}
                </a>
                <button
                  type="button"
                  className="admin-primary-button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(
                        `${window.location.origin}${whatsAppOrderResult.tracking_path}`
                      );
                      notify({
                        type: "success",
                        title: "Tracking link copied",
                        message: "You can now paste the link into the customer's WhatsApp chat.",
                      });
                    } catch {
                      notify({
                        type: "error",
                        title: "Could not copy link",
                        message: "Select and copy the tracking link above.",
                      });
                    }
                  }}
                >
                  Copy tracking link
                </button>
                <p className="admin-form-note">
                  Send this link to the customer in WhatsApp. Payment is not verified by creating the order.
                </p>
                <button
                  type="button"
                  className="admin-whatsapp-secondary"
                  onClick={() => setWhatsAppOrderOpen(false)}
                >
                  Close
                </button>
              </div>
            ) : (
              <form onSubmit={submitWhatsAppOrder} className="admin-whatsapp-order-form">
                {whatsAppPendingAttempt && (
                  <div className="admin-whatsapp-retry-notice" role="alert">
                    <strong>Order submission needs confirmation</strong>
                    <p>
                      The previous request may have reached the server. Your details are locked. Retry below using the same request to avoid creating a duplicate order.
                    </p>
                  </div>
                )}

                <fieldset disabled={Boolean(whatsAppPendingAttempt) || whatsAppSubmitting}>
                  <legend>Customer details</legend>
                  <label>
                    Customer name *
                    <input
                      value={whatsAppCustomerName}
                      onChange={(event) => setWhatsAppCustomerName(event.target.value)}
                      maxLength={120}
                      autoComplete="name"
                      required
                    />
                  </label>
                  <div className="admin-form-row">
                    <label>
                      WhatsApp phone *
                      <input
                        value={whatsAppCustomerPhone}
                        onChange={(event) => setWhatsAppCustomerPhone(event.target.value)}
                        placeholder="07XXXXXXXX or +2547XXXXXXXX"
                        maxLength={20}
                        autoComplete="tel"
                        required
                      />
                    </label>
                    <label>
                      Email (optional)
                      <input
                        type="email"
                        value={whatsAppCustomerEmail}
                        onChange={(event) => setWhatsAppCustomerEmail(event.target.value)}
                        maxLength={254}
                        autoComplete="email"
                      />
                    </label>
                  </div>

                  <legend>Delivery details</legend>
                  <div className="admin-form-row">
                    <label>
                      County *
                      <input
                        value={whatsAppCounty}
                        onChange={(event) => setWhatsAppCounty(event.target.value)}
                        maxLength={100}
                        required
                      />
                    </label>
                    <label>
                      Town *
                      <input
                        value={whatsAppTown}
                        onChange={(event) => setWhatsAppTown(event.target.value)}
                        maxLength={100}
                        required
                      />
                    </label>
                  </div>
                  <label>
                    Delivery address *
                    <input
                      value={whatsAppDeliveryAddress}
                      onChange={(event) => setWhatsAppDeliveryAddress(event.target.value)}
                      maxLength={250}
                      required
                    />
                  </label>
                  <label>
                    Delivery instructions (optional)
                    <textarea
                      value={whatsAppDeliveryInstructions}
                      onChange={(event) => setWhatsAppDeliveryInstructions(event.target.value)}
                      maxLength={500}
                      rows={3}
                    />
                  </label>

                  <div className="admin-whatsapp-cart-heading">
                    <legend>Order items</legend>
                    <button
                      type="button"
                      className="admin-whatsapp-add-item"
                      disabled={
                        products.filter((product) =>
                          product.status === "Published" &&
                          product.sizes?.some((size) => size.availableStock > 0)
                        ).length === 0
                      }
                      onClick={() => {
                        const eligible = products.filter((product) =>
                          product.status === "Published" &&
                          product.sizes?.some((size) => size.availableStock > 0)
                        );
                        const firstProduct = eligible[0];
                        const firstSize = firstProduct?.sizes.find(
                          (size) => size.availableStock > 0
                        );
                        if (!firstProduct || !firstSize) return;
                        setWhatsAppCartItems((current) => [
                          ...current,
                          {
                            product_id: firstProduct.id,
                            size: String(firstSize.size),
                            quantity: 1,
                          },
                        ]);
                      }}
                    >
                      <Plus size={14} /> Add item
                    </button>
                  </div>

                  {whatsAppCartItems.map((item, index) => {
                    const product = products.find(
                      (entry) => entry.id === Number(item.product_id)
                    );
                    const availableSizes = product?.sizes?.filter(
                      (size) => size.availableStock > 0
                    ) || [];
                    const selectedSize = product?.sizes?.find(
                      (size) => String(size.size) === String(item.size)
                    );

                    return (
                      <div className="admin-whatsapp-cart-row" key={`${index}-${item.product_id}`}>
                        <label>
                          Product
                          <select
                            value={item.product_id}
                            onChange={(event) => {
                              const nextProduct = products.find(
                                (entry) => entry.id === Number(event.target.value)
                              );
                              const nextSize = nextProduct?.sizes?.find(
                                (size) => size.availableStock > 0
                              );
                              setWhatsAppCartItems((current) =>
                                current.map((entry, itemIndex) =>
                                  itemIndex === index
                                    ? {
                                        product_id: nextProduct.id,
                                        size: String(nextSize.size),
                                        quantity: 1,
                                      }
                                    : entry
                                )
                              );
                            }}
                          >
                            {products
                              .filter((entry) =>
                                entry.status === "Published" &&
                                entry.sizes?.some((size) => size.availableStock > 0)
                              )
                              .map((entry) => (
                                <option key={entry.id} value={entry.id}>
                                  {entry.name} · {money(entry.price)}
                                </option>
                              ))}
                          </select>
                        </label>
                        <div className="admin-form-row">
                          <label>
                            Size
                            <select
                              value={item.size}
                              onChange={(event) =>
                                setWhatsAppCartItems((current) =>
                                  current.map((entry, itemIndex) =>
                                    itemIndex === index
                                      ? { ...entry, size: event.target.value, quantity: 1 }
                                      : entry
                                  )
                                )
                              }
                            >
                              {availableSizes.map((size) => (
                                <option key={size.size} value={size.size}>
                                  {size.size} · {size.availableStock} available
                                </option>
                              ))}
                            </select>
                          </label>
                          <label>
                            Quantity
                            <input
                              type="number"
                              min="1"
                              max={selectedSize?.availableStock || 1}
                              value={item.quantity}
                              onChange={(event) =>
                                setWhatsAppCartItems((current) =>
                                  current.map((entry, itemIndex) =>
                                    itemIndex === index
                                      ? { ...entry, quantity: event.target.value }
                                      : entry
                                  )
                                )
                              }
                              required
                            />
                          </label>
                        </div>
                        <div className="admin-whatsapp-cart-row-footer">
                          <span>
                            {product
                              ? `${money(product.price)} each · ${selectedSize?.availableStock ?? 0} available`
                              : "Product unavailable"}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setWhatsAppCartItems((current) =>
                                current.filter((_, itemIndex) => itemIndex !== index)
                              )
                            }
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                    );
                  })}

                  {whatsAppCartItems.length === 0 && (
                    <p className="admin-form-note">
                      No items added yet. Add at least one published product with available stock.
                    </p>
                  )}
                </fieldset>

                {whatsAppOrderError && (
                  <p className="admin-whatsapp-error" role="alert">
                    {whatsAppOrderError}
                  </p>
                )}

                <div className="admin-form-actions">
                  <button
                    type="button"
                    onClick={() => setWhatsAppOrderOpen(false)}
                    disabled={whatsAppSubmitting}
                  >
                    Close
                  </button>
                  <button
                    type="submit"
                    className="admin-primary-button"
                    disabled={whatsAppSubmitting || (!whatsAppPendingAttempt && whatsAppCartItems.length === 0)}
                  >
                    {whatsAppSubmitting
                      ? "Creating order..."
                      : whatsAppPendingAttempt
                        ? "Retry same order"
                        : "Create WhatsApp order"}
                  </button>
                </div>
                <p className="admin-form-note">
                  Creating an order reserves stock for 48 hours. Confirm the product, price, size, delivery details and delivery fee with the customer before submitting. Payment must be verified separately.
                </p>
              </form>
            )}
          </section>
        </div>
      )}

      {selectedOrder && (
        <div className="admin-form-backdrop" onClick={() => setSelectedOrder(null)}>
          <section
            className="admin-product-form admin-order-drawer"
            role="dialog"
            aria-modal="true"
            aria-labelledby="admin-order-drawer-title"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="admin-form-heading">
              <div>
                <span className="admin-eyebrow">ORDER DETAILS</span>
                <h2 id="admin-order-drawer-title">{selectedOrder.order_number}</h2>
                <small className="admin-order-date">
                  Placed {new Date(selectedOrder.created_at).toLocaleString("en-KE", {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                </small>
              </div>
              <button type="button" onClick={() => setSelectedOrder(null)} aria-label="Close order details">
                <X size={21} />
              </button>
            </div>

            {whatsAppTrackingLinks[String(selectedOrder.id)] && (
              <div className="admin-order-detail-section">
                <h3>Customer tracking link</h3>
                <a
                  href={`${window.location.origin}${whatsAppTrackingLinks[String(selectedOrder.id)]}`}
                  target="_blank"
                  rel="noreferrer"
                  className="admin-whatsapp-tracking-link"
                >
                  {`${window.location.origin}${whatsAppTrackingLinks[String(selectedOrder.id)]}`}
                </a>
                <div className="admin-order-actions">
                  <button
                    type="button"
                    className="admin-primary-button"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(
                          `${window.location.origin}${whatsAppTrackingLinks[String(selectedOrder.id)]}`
                        );
                        notify({
                          type: "success",
                          title: "Tracking link copied",
                          message: "You can now share the original tracking link with the customer.",
                        });
                      } catch {
                        notify({
                          type: "error",
                          title: "Could not copy link",
                          message: "Open the tracking link above and copy it from the address bar.",
                        });
                      }
                    }}
                  >
                    Copy tracking link
                  </button>
                </div>
              </div>
            )}

            <div className="admin-order-detail-section">
              <h3>Customer</h3>
              <p><strong>{selectedOrder.customer_name}</strong></p>
              <p>{selectedOrder.customer_phone}</p>
              <p>{selectedOrder.customer_email || "No email provided"}</p>
            </div>

            <div className="admin-order-detail-section">
              <h3>Delivery information</h3>
              <p>{[selectedOrder.delivery_address, selectedOrder.town, selectedOrder.county].filter(Boolean).join(", ") || "No delivery address provided"}</p>
              <p>{selectedOrder.delivery_instructions || "No delivery instructions"}</p>
              <p className="admin-order-detail-muted">
                Delivery fee: {selectedOrder.delivery_fee === null ? "Awaiting confirmation" : money(selectedOrder.delivery_fee)}
              </p>
            </div>

            <div className="admin-order-detail-section admin-delivery-fee-editor">
              <h3>Delivery fee confirmation</h3>

              {selectedOrder.delivery_fee_set_at && (
                <p className="admin-order-detail-muted">
                  Last set by administrator
                  {selectedOrder.delivery_fee_set_by
                    ? ` (${selectedOrder.delivery_fee_set_by.slice(0, 8)})`
                    : ""}
                  on {new Date(selectedOrder.delivery_fee_set_at).toLocaleString("en-KE", {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                </p>
              )}

              {selectedOrder.status && (
                selectedOrder.status === "pending_confirmation" ||
                selectedOrder.status === "awaiting_payment"
              ) &&
              selectedOrder.payment_status === "unpaid" &&
              selectedOrder.reservation_status === "reserved" &&
              selectedOrder.reservation_expires_at &&
              new Date(selectedOrder.reservation_expires_at).getTime() > orderOpenedAt ? (
                <form onSubmit={saveDeliveryFee} className="admin-delivery-fee-form">
                  <label htmlFor="admin-delivery-fee-input">
                    Delivery fee (KES)
                  </label>
                  <input
                    id="admin-delivery-fee-input"
                    type="number"
                    min="0"
                    max="1000000"
                    step="0.01"
                    inputMode="decimal"
                    placeholder="Enter delivery fee"
                    value={deliveryFeeInput}
                    onChange={(event) => {
                      setDeliveryFeeInput(event.target.value);
                      setDeliveryFeeError("");
                    }}
                    disabled={deliveryFeeSaving}
                    required
                  />

                  <p className="admin-order-detail-muted">
                    Enter the confirmed fee for this customer's destination. The final total is recalculated when saved.
                  </p>

                  {deliveryFeeError && (
                    <p className="admin-delivery-fee-error" role="alert">
                      {deliveryFeeError}
                    </p>
                  )}

                  <button
                    type="submit"
                    className="admin-delivery-fee-save"
                    disabled={deliveryFeeSaving || !deliveryFeeInput.trim()}
                  >
                    {deliveryFeeSaving ? "Saving delivery fee..." : "Save delivery fee"}
                  </button>
                </form>
              ) : (
                <p className="admin-order-detail-muted">
                  Delivery fee editing is unavailable because this order is no longer eligible for a fee update.
                </p>
              )}
            </div>

            <div className="admin-order-detail-section">
              <h3>Items ordered</h3>
              <div className="admin-order-detail-items">
                {selectedOrder.items.map((item, index) => (
                  <div className="admin-order-detail-item" key={`${selectedOrder.id}-${index}`}>
                    <div>
                      <strong>{item.product_name}</strong>
                      <span>Size {item.product_size} · Quantity {item.quantity}</span>
                    </div>
                    <strong>{money(item.unit_price * item.quantity)}</strong>
                  </div>
                ))}
              </div>
            </div>

            <div className="admin-order-detail-section admin-order-summary">
              <h3>Order summary</h3>
              <div><span>Products subtotal</span><strong>{money(selectedOrder.subtotal)}</strong></div>
              <div><span>Delivery</span><strong>{selectedOrder.delivery_fee === null ? "Pending" : money(selectedOrder.delivery_fee)}</strong></div>
              <div className="admin-order-total">
                <span>Final total</span>
                <strong>{selectedOrder.total === null ? "Awaiting delivery fee" : money(selectedOrder.total)}</strong>
              </div>
            </div>

            <div className="admin-order-detail-section admin-payment-review">
              <h3>M-Pesa payment review</h3>

              {selectedOrder.source === "whatsapp" &&
              ["pending_confirmation", "awaiting_payment"].includes(selectedOrder.status) &&
              ["unpaid", "failed"].includes(selectedOrder.payment_status) &&
              selectedOrder.delivery_fee !== null &&
              selectedOrder.total !== null &&
              selectedOrder.reservation_status === "reserved" &&
              selectedOrder.reservation_expires_at &&
              !selectedOrder.payments?.some(
                (payment) =>
                  payment.payment_method === "manual" &&
                  payment.status === "pending"
              ) ? (
                <form
                  className="admin-payment-record-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    recordWhatsAppPayment();
                  }}
                >
                  <h4>Record WhatsApp M-Pesa payment</h4>
                  <p className="admin-order-detail-muted">
                    Record a full payment claim after the customer pays directly.
                    This creates a pending review entry only. It does not verify
                    payment or authorize dispatch.
                  </p>

                  <label>
                    M-Pesa transaction reference
                    <input
                      type="text"
                      value={whatsAppPaymentReference}
                      onChange={(event) =>
                        setWhatsAppPaymentReference(event.target.value.toUpperCase())
                      }
                      maxLength={20}
                      required
                      autoComplete="off"
                      placeholder="e.g. QWE123ABC4"
                    />
                  </label>

                  <label>
                    Payer phone number (optional)
                    <input
                      type="tel"
                      value={whatsAppPaymentPhone}
                      onChange={(event) =>
                        setWhatsAppPaymentPhone(event.target.value)
                      }
                      maxLength={20}
                      autoComplete="tel"
                      placeholder="e.g. 07XXXXXXXX"
                    />
                  </label>

                  <label>
                    Confirmed full order amount (KSh)
                    <input
                      type="number"
                      value={whatsAppPaymentAmount}
                      onChange={(event) =>
                        setWhatsAppPaymentAmount(event.target.value)
                      }
                      min="0.01"
                      step="0.01"
                      required
                    />
                  </label>

                  <p className="admin-order-detail-muted">
                    Confirmed total: <strong>{money(selectedOrder.total)}</strong>.
                    Partial payments are not supported.
                  </p>

                  {whatsAppPaymentError && (
                    <p className="admin-payment-form-error" role="alert">
                      {whatsAppPaymentError}
                    </p>
                  )}

                  <button
                    type="submit"
                    className="admin-payment-verify"
                    disabled={whatsAppPaymentRecording}
                  >
                    {whatsAppPaymentRecording
                      ? "Recording payment..."
                      : "Record payment for review"}
                  </button>
                </form>
              ) : null}

              {selectedOrder.payments?.filter(
                (payment) => payment.payment_method === "manual"
              ).length ? (
                selectedOrder.payments
                  .filter((payment) => payment.payment_method === "manual")
                  .map((payment) => (
                    <article className="admin-payment-card" key={payment.id}>
                      <div className="admin-payment-card-heading">
                        <strong>{payment.provider_reference}</strong>
                        <span className={`admin-payment-status ${payment.status}`}>
                          {payment.status}
                        </span>
                      </div>

                      <div className="admin-payment-card-details">
                        <div><span>Claimed amount</span><strong>{money(payment.amount)}</strong></div>
                        <div><span>Payer phone</span><strong>{payment.phone_number || "Not provided"}</strong></div>
                        <div><span>Submitted</span><strong>{new Date(payment.created_at).toLocaleString("en-KE", {
                          dateStyle: "medium",
                          timeStyle: "short",
                        })}</strong></div>
                        {payment.reviewed_at && (
                          <div><span>Reviewed</span><strong>{new Date(payment.reviewed_at).toLocaleString("en-KE", {
                            dateStyle: "medium",
                            timeStyle: "short",
                          })}</strong></div>
                        )}
                      </div>

                      {payment.status === "pending" ? (
                        <div className="admin-payment-actions">
                          <button
                            type="button"
                            className="admin-payment-verify"
                            onClick={() => reviewManualMpesaPayment(payment, "verify")}
                            disabled={paymentActionId !== null}
                          >
                            {paymentActionId === payment.id ? "Processing..." : "Verify payment"}
                          </button>
                          <button
                            type="button"
                            className="admin-payment-reject"
                            onClick={() => reviewManualMpesaPayment(payment, "reject")}
                            disabled={paymentActionId !== null}
                          >
                            Reject claim
                          </button>
                        </div>
                      ) : (
                        <p className="admin-order-detail-muted">
                          This payment claim has already been reviewed.
                        </p>
                      )}
                    </article>
                  ))
              ) : (
                <p className="admin-order-detail-muted">
                  No M-Pesa payment claim has been submitted for this order yet.
                </p>
              )}
              <p className="admin-payment-review-warning">
                Only verify after checking the actual M-Pesa transaction in the recipient's account. A customer-submitted reference is not proof of payment. Verification marks the order paid, but dispatch must be authorized separately.
              </p>
            </div>

            <div className="admin-order-detail-section admin-fulfilment">
              <h3>Fulfilment</h3>

              {selectedOrder.dispatched_at ? (
                <>
                  <p className="admin-order-detail-muted">
                    Dispatched on {new Date(selectedOrder.dispatched_at).toLocaleString("en-KE", {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })}
                  </p>
                  {selectedOrder.dispatched_by && (
                    <p className="admin-order-detail-muted">
                      Dispatched by administrator {selectedOrder.dispatched_by.slice(0, 8)}
                    </p>
                  )}
                  <p className="admin-order-detail-muted">
                    Stock has been deducted and the reservation consumed. Delivery status is managed separately below.
                  </p>
                </>
              ) : (
                <>
                  <p className="admin-order-detail-muted">
                    Dispatch requires verified full payment, a confirmed delivery fee and an active stock reservation.
                  </p>

                  {selectedOrder.payment_status === "paid" &&
                  ["paid", "processing"].includes(selectedOrder.status) &&
                  selectedOrder.reservation_status === "reserved" &&
                  selectedOrder.delivery_fee !== null &&
                  selectedOrder.total !== null ? (
                    <button
                      type="button"
                      className="admin-dispatch-button"
                      onClick={dispatchOrder}
                      disabled={dispatchingOrderId !== null || paymentActionId !== null}
                    >
                      {dispatchingOrderId === selectedOrder.id
                        ? "Dispatching order..."
                        : "Confirm dispatch"}
                    </button>
                  ) : (
                    <p className="admin-order-detail-muted">
                      Dispatch is locked until all payment, delivery and reservation requirements are satisfied.
                    </p>
                  )}
                </>
              )}

              {selectedOrder.dispatched_at && (
                <div className="admin-delivery-arrangement">
                  <h4>Delivery arrangement</h4>

                  {selectedOrder.status === "delivered" ? (
                    <p className="admin-order-detail-muted">
                      Customer receipt confirmed
                      {selectedOrder.delivered_at
                        ? ` on ${new Date(selectedOrder.delivered_at).toLocaleString("en-KE", {
                            dateStyle: "medium",
                            timeStyle: "short",
                          })}`
                        : "."}
                      {selectedOrder.delivered_by
                        ? ` by administrator ${selectedOrder.delivered_by.slice(0, 8)}.`
                        : ""}
                    </p>
                  ) : (
                    <>
                      <form onSubmit={saveDeliveryArrangement} className="admin-delivery-arrangement-form">
                        <label htmlFor="admin-delivery-method">Delivery method</label>
                        <select
                          id="admin-delivery-method"
                          value={deliveryMethodInput}
                          onChange={(event) => setDeliveryMethodInput(event.target.value)}
                          disabled={deliveryArrangementSaving}
                        >
                          <option value="customer_pickup">Customer pickup</option>
                          <option value="meeting_point">Meeting point</option>
                          <option value="rider_delivery">Rider delivery</option>
                        </select>

                        <label htmlFor="admin-delivery-location">Agreed pickup or delivery location</label>
                        <textarea
                          id="admin-delivery-location"
                          value={deliveryLocationInput}
                          onChange={(event) => setDeliveryLocationInput(event.target.value)}
                          maxLength={500}
                          rows={3}
                          placeholder="Enter the agreed location or destination"
                          required
                          disabled={deliveryArrangementSaving}
                        />

                        <label htmlFor="admin-delivery-contact-name">Handover contact name (optional)</label>
                        <input
                          id="admin-delivery-contact-name"
                          value={deliveryContactNameInput}
                          onChange={(event) => setDeliveryContactNameInput(event.target.value)}
                          maxLength={120}
                          placeholder="Contact person"
                          disabled={deliveryArrangementSaving}
                        />

                        <label htmlFor="admin-delivery-contact-phone">Handover contact phone (optional)</label>
                        <input
                          id="admin-delivery-contact-phone"
                          value={deliveryContactPhoneInput}
                          onChange={(event) => setDeliveryContactPhoneInput(event.target.value)}
                          maxLength={40}
                          placeholder="Contact phone number"
                          disabled={deliveryArrangementSaving}
                        />

                        <label htmlFor="admin-delivery-notes">Additional arrangement notes (optional)</label>
                        <textarea
                          id="admin-delivery-notes"
                          value={deliveryArrangementNotesInput}
                          onChange={(event) => setDeliveryArrangementNotesInput(event.target.value)}
                          maxLength={1000}
                          rows={3}
                          placeholder="Any agreed handover details"
                          disabled={deliveryArrangementSaving}
                        />

                        {deliveryArrangementError && (
                          <p className="admin-delivery-error" role="alert">{deliveryArrangementError}</p>
                        )}

                        <button
                          type="submit"
                          className="admin-dispatch-button"
                          disabled={deliveryArrangementSaving || markingDelivered || !deliveryLocationInput.trim()}
                        >
                          {deliveryArrangementSaving
                            ? "Saving arrangement..."
                            : selectedOrder.delivery_method
                              ? "Update delivery arrangement"
                              : "Save delivery arrangement"}
                        </button>
                      </form>

                      {selectedOrder.delivery_method && selectedOrder.delivery_location && (
                        <div className="admin-delivery-saved">
                          <p className="admin-order-detail-muted">
                            Current arrangement: {
                              selectedOrder.delivery_method === "customer_pickup"
                                ? "Customer pickup"
                                : selectedOrder.delivery_method === "meeting_point"
                                  ? "Meeting point"
                                  : "Rider delivery"
                            }
                          </p>
                          <p>{selectedOrder.delivery_location}</p>
                          {selectedOrder.delivery_contact_name && <p>Contact: {selectedOrder.delivery_contact_name}</p>}
                          {selectedOrder.delivery_contact_phone && <p>Phone: {selectedOrder.delivery_contact_phone}</p>}
                          {selectedOrder.delivery_arrangement_notes && <p>Notes: {selectedOrder.delivery_arrangement_notes}</p>}
                          {selectedOrder.delivery_arrangement_updated_at && (
                            <p className="admin-order-detail-muted">
                              Last updated {new Date(selectedOrder.delivery_arrangement_updated_at).toLocaleString("en-KE", {
                                dateStyle: "medium",
                                timeStyle: "short",
                              })}
                            </p>
                          )}
                        </div>
                      )}

                      <button
                        type="button"
                        className="admin-delivered-button"
                        onClick={confirmOrderDelivered}
                        disabled={
                          markingDelivered ||
                          deliveryArrangementSaving ||
                          !selectedOrder.delivery_method ||
                          !selectedOrder.delivery_location
                        }
                      >
                        {markingDelivered ? "Updating delivery status..." : "Confirm customer received order"}
                      </button>
                      <p className="admin-order-detail-muted">
                        Save the arrangement first. Only mark delivered after confirming the customer has received the shoes.
                      </p>
                    </>
                  )}
                </div>
              )}
            </div>

            <div className="admin-order-detail-section">
              <h3>Current status</h3>
              <div className="admin-order-detail-statuses">
                <div>
                  <span>Order</span>
                  <strong className={`admin-order-status ${String(selectedOrder.status).toLowerCase()}`}>
                    {String(selectedOrder.status).replaceAll("_", " ")}
                  </strong>
                </div>
                <div>
                  <span>Payment</span>
                  <strong className={`admin-order-status ${String(selectedOrder.payment_status).toLowerCase()}`}>
                    {String(selectedOrder.payment_status).replaceAll("_", " ")}
                  </strong>
                </div>
                <div>
                  <span>Stock reservation</span>
                  <strong className={`admin-order-status ${String(selectedOrder.reservation_status).toLowerCase()}`}>
                    {String(selectedOrder.reservation_status).replaceAll("_", " ")}
                  </strong>
                </div>
              </div>
              {selectedOrder.reservation_status === "reserved" && selectedOrder.reservation_expires_at && (
                <p className="admin-order-detail-muted">
                  Reservation expires {new Date(selectedOrder.reservation_expires_at).toLocaleString("en-KE", {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                </p>
              )}
            </div>

            <p className="admin-order-readonly-note">
              Delivery fees and submitted M-Pesa claims can be reviewed here. Payment verification does not authorize dispatch or change fulfilment status.
            </p>
          </section>
        </div>
      )}

      {showForm && (
        <div className="admin-form-backdrop" onClick={() => !productSaving && closeProductEditor()}>
          <form className="admin-product-form" onSubmit={addProduct} onClick={(event) => event.stopPropagation()}>
            <div className="admin-form-heading">
              <div>
                <span className="admin-eyebrow">CATALOGUE MANAGEMENT</span>
                <h2>{editingProductId !== null ? "Edit product" : "Add a product"}</h2>
              </div>
              <button type="button" onClick={closeProductEditor} disabled={productSaving}><X size={21} /></button>
            </div>

            <div className="admin-photo-section">
              <div className="admin-photo-heading">
                <div>
                  <strong>Product photography</strong>
                  <span>{productImages.length}/5 photos selected</span>
                </div>
                <label className="admin-photo-upload">
                  <ImagePlus size={17} />
                  Add photos
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    multiple
                    onChange={handleImageUpload}
                    disabled={productSaving || readingPhotos || productImages.length >= 5}
                  />
                </label>
              </div>

              {productImages.length === 0 ? (
                <label className="admin-photo-dropzone">
                  <ImagePlus size={30} />
                  <strong>Choose sneaker photos</strong>
                  <span>JPG, PNG or WebP. Maximum 5 MB per photo.</span>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    multiple
                    onChange={handleImageUpload}
                    disabled={productSaving || readingPhotos}
                  />
                </label>
              ) : (
                <div className="admin-photo-grid">
                  {productImages.map((image, index) => (
                    <div
                      className={`admin-photo-card ${primaryImageIndex === index ? "primary" : ""}`}
                      key={image.id}
                    >
                      <img src={image.preview} alt={`Product photo ${index + 1}`} />
                      {image.warning && (
                        <p className="admin-photo-warning">{image.warning}</p>
                      )}
                      {primaryImageIndex === index && (
                        <span className="admin-primary-photo-label">Main photo</span>
                      )}
                      <div className="admin-photo-actions">
                        <button
                          type="button"
                          onClick={() => moveProductImage(index, -1)}
                          disabled={productSaving || index === 0}
                          aria-label="Move photo left"
                        >
                          <ChevronLeft size={15} />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveProductImage(index, 1)}
                          disabled={productSaving || index === productImages.length - 1}
                          aria-label="Move photo right"
                        >
                          <ChevronRight size={15} />
                        </button>
                        <button
                          type="button"
                          onClick={() => setMainProductImage(index)}
                          disabled={productSaving || primaryImageIndex === index}
                        >
                          {primaryImageIndex === index ? "Main photo" : "Set as main"}
                        </button>
                        <button
                          type="button"
                          onClick={() => removeProductImage(image.id)}
                          disabled={productSaving}
                          aria-label="Remove photo"
                        >
                          <X size={15} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <p className="admin-photo-note">
                Product photos are uploaded to secure store cloud storage.
              </p>
            </div>

            <label>
              Product name
              <input
                required
                value={newProduct.name}
                disabled={productSaving}
                onChange={(event) => setNewProduct({ ...newProduct, name: event.target.value })}
                placeholder="e.g. Everyday Runner"
              />
            </label>

            <label>
              Product description
              <textarea
                rows={4}
                value={newProduct.description}
                disabled={productSaving}
                onChange={(event) => setNewProduct({ ...newProduct, description: event.target.value })}
                placeholder="Describe the sneaker, its style, comfort and features..."
              />
            </label>

            <label>
              Category
              <select
                value={newProduct.category}
                disabled={productSaving}
                onChange={(event) => setNewProduct({ ...newProduct, category: event.target.value })}
              >
                <option>Everyday Sneakers</option>
                <option>Running & Lifestyle</option>
                <option>Casual Sneakers</option>
                <option>Streetwear</option>
              </select>
            </label>

            <div className="admin-form-row">
              <label>
                Price (KSh)
                <input
                  required
                  type="number"
                  min="1"
                  value={newProduct.price}
                  disabled={productSaving}
                  onChange={(event) => setNewProduct({ ...newProduct, price: event.target.value })}
                  placeholder="2800"
                />
              </label>
              <div className="admin-size-stock">
                <span className="admin-size-stock-title">Stock by shoe size</span>
                <div className="admin-size-stock-grid">
                  {Object.entries(newProduct.sizeStock).map(([size, quantity]) => (
                    <label key={size}>
                      Size {size}
                      <input
                        type="number"
                        min="0"
                        value={quantity}
                        disabled={productSaving}
                        onChange={(event) =>
                          setNewProduct({
                            ...newProduct,
                            sizeStock: {
                              ...newProduct.sizeStock,
                              [size]: event.target.value,
                            },
                          })
                        }
                        placeholder="0"
                      />
                    </label>
                  ))}
                </div>
                <span className="admin-size-stock-total">
                  Total stock: {Object.values(newProduct.sizeStock).reduce(
                    (sum, quantity) => sum + (Number(quantity) || 0), 0
                  )} pairs
                </span>
              </div>
            </div>

            <p className="admin-form-note">Products are saved as drafts. Publish a product when it is ready for customers.</p>

            <div className="admin-form-actions">
              <button type="button" onClick={closeProductEditor} disabled={productSaving}>Cancel</button>
              <button type="submit" className="admin-primary-button" disabled={productSaving || readingPhotos}>
                {readingPhotos ? "Reading photos..." : productSaving ? "Saving..." : editingProductId !== null ? "Save changes" : "Add draft product"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}


function AdminApp() {
  const [session, setSession] = useState(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [roleChecking, setRoleChecking] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [recoveryMode, setRecoveryMode] = useState(false);
  const [forgotPasswordMode, setForgotPasswordMode] = useState(false);
  const [recoveryEmailSent, setRecoveryEmailSent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [authError, setAuthError] = useState("");

  useEffect(() => {
    let active = true;

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, currentSession) => {
      if (!active) return;

      if (event === "PASSWORD_RECOVERY") {
        setRecoveryMode(true);
        setAuthError("");
      }

      setSession(currentSession);
      if (!currentSession?.user?.id) {
        setIsAdmin(false);
        setRoleChecking(false);
      }
      setAuthChecking(false);
    });

    supabase.auth.getSession().then(({ data, error }) => {
      if (!active) return;

      if (error) {
        setAuthError(error.message);
      }

      setSession(data?.session || null);
      if (!data?.session?.user?.id) {
        setIsAdmin(false);
        setRoleChecking(false);
      }
      setAuthChecking(false);
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (recoveryMode) {
      return;
    }

    if (!session?.user?.id) return;

    let active = true;

    async function verifyAdmin() {
      setRoleChecking(true);
      setAuthError("");

      const { data, error } = await supabase
        .from("admin_users")
        .select("user_id, role")
        .eq("user_id", session.user.id)
        .eq("role", "admin")
        .maybeSingle();

      if (!active) return;

      if (error || !data) {
        setIsAdmin(false);
        setAuthError(
          error
            ? "Could not verify admin access: " + error.message
            : "This account is not authorised to manage this store."
        );
        await supabase.auth.signOut();
      } else {
        setIsAdmin(true);
      }

      setRoleChecking(false);
    }

    verifyAdmin();

    return () => {
      active = false;
    };
  }, [session?.user?.id, recoveryMode]);

  async function handleLogin(event) {
    event.preventDefault();
    setSubmitting(true);
    setAuthError("");

    const { error } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });

    if (error) {
      setAuthError(error.message);
    }

    setSubmitting(false);
  }

  async function handleForgotPassword(event) {
    event.preventDefault();
    setAuthError("");

    if (!email.trim()) {
      setAuthError("Enter your account email address first.");
      return;
    }

    setSubmitting(true);

    const { error } = await supabase.auth.resetPasswordForEmail(
      email.trim(),
      {
        redirectTo: "https://sneakershub-254.vercel.app/admin",
      }
    );

    if (error) {
      setAuthError(error.message);
    } else {
      setRecoveryEmailSent(true);
    }

    setSubmitting(false);
  }

  async function handlePasswordUpdate(event) {
    event.preventDefault();
    setAuthError("");

    if (newPassword.length < 8) {
      setAuthError("Your password must contain at least 8 characters.");
      return;
    }

    if (newPassword !== confirmPassword) {
      setAuthError("The passwords do not match.");
      return;
    }

    setSubmitting(true);

    const { error } = await supabase.auth.updateUser({
      password: newPassword,
    });

    if (error) {
      setAuthError(error.message);
      setSubmitting(false);
      return;
    }

    setPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setRecoveryMode(false);
    setAuthError("");
    setSubmitting(false);
  }

  async function handleSignOut() {
    const { error } = await supabase.auth.signOut();

    if (error) {
      setAuthError(error.message);
    }

    setSession(null);
    setIsAdmin(false);
  }

  if (!recoveryMode && (authChecking || (session && (roleChecking || !isAdmin) && !authError))) {
    return (
      <div className="admin-auth-screen">
        <div className="admin-auth-card">
          <p>Checking store access...</p>
        </div>
      </div>
    );
  }

  if (forgotPasswordMode) {
    return (
      <div className="admin-auth-screen">
        <div className="admin-auth-card">
          <div className="admin-auth-brand">SNEAKERSHUB 254</div>
          <h1>Reset your password</h1>
          <p>Enter your administrator email address and we'll send you a password reset link.</p>

          {recoveryEmailSent ? (
            <>
              <p>Check your inbox for a password reset link. If an account exists for that address, an email will arrive shortly.</p>
              <button
                type="button"
                className="admin-auth-text-button"
                onClick={() => {
                  setForgotPasswordMode(false);
                  setRecoveryEmailSent(false);
                  setAuthError("");
                }}
              >
                Back to sign in
              </button>
            </>
          ) : (
            <form onSubmit={handleForgotPassword}>
              <label>
                Email address
                <input
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="you@example.com"
                  autoComplete="username"
                  required
                />
              </label>

              {authError && <div className="admin-auth-error">{authError}</div>}

              <button type="submit" disabled={submitting}>
                {submitting ? "Sending link..." : "Send reset link"}
              </button>

              <button
                type="button"
                className="admin-auth-text-button"
                onClick={() => {
                  setForgotPasswordMode(false);
                  setAuthError("");
                }}
              >
                Back to sign in
              </button>
            </form>
          )}
        </div>
      </div>
    );
  }

  if (recoveryMode && session) {
    return (
      <div className="admin-auth-screen">
        <div className="admin-auth-card">
          <div className="admin-auth-brand">SNEAKERSHUB 254</div>
          <h1>Set a new password</h1>
          <p>Choose a new password for your store administrator account.</p>

          <form onSubmit={handlePasswordUpdate}>
            <label>
              New password
              <input
                type="password"
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
                placeholder="At least 8 characters"
                autoComplete="new-password"
                minLength={8}
                required
              />
            </label>

            <label>
              Confirm new password
              <input
                type="password"
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
                placeholder="Enter the password again"
                autoComplete="new-password"
                minLength={8}
                required
              />
            </label>

            {authError && <div className="admin-auth-error">{authError}</div>}

            <button type="submit" disabled={submitting}>
              {submitting ? "Updating password..." : "Save new password"}
            </button>
          </form>

          <span className="admin-auth-footer">
            Keep your new password private.
          </span>
        </div>
      </div>
    );
  }

  if (session && isAdmin) {
    return <AdminDashboard session={session} onSignOut={handleSignOut} />;
  }

  return (
    <div className="admin-auth-screen">
      <div className="admin-auth-card">
        <div className="admin-auth-brand">SNEAKERSHUB 254</div>
        <h1>Store management</h1>
        <p>Sign in with your authorised store administrator account.</p>

        <form onSubmit={handleLogin}>
          <label>
            Email address
            <input
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="you@example.com"
              autoComplete="username"
              required
            />
          </label>

          <label>
            Password
            <input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="Enter your password"
              autoComplete="current-password"
              required
            />
          </label>

          {authError && <div className="admin-auth-error">{authError}</div>}

          <button type="submit" disabled={submitting}>
            {submitting ? "Signing in..." : "Sign in"}
          </button>

          <button
            type="button"
            className="admin-auth-text-button"
            onClick={() => {
              setForgotPasswordMode(true);
              setRecoveryEmailSent(false);
              setAuthError("");
            }}
          >
            Forgot password?
          </button>
        </form>

        <span className="admin-auth-footer">
          Authorised access only
        </span>
      </div>
    </div>
  );
}

function ProductTable({ products, onEdit, editDisabled, onToggleStatus, onDelete }) {
  return (
    <div className="admin-table-wrap">
      <table className="admin-product-table">
        <thead>
          <tr>
            <th>Product</th>
            <th>Category</th>
            <th>Price</th>
            <th>Total stock</th>
            <th>Size inventory</th>
            <th>Status</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          {products.map((product) => (
            <tr key={product.id}>
              <td><strong>{product.name}</strong></td>
              <td>{product.category}</td>
              <td>{money(product.price)}</td>
              <td>{product.stock} pairs</td>
              <td>
                <div className="admin-size-summary">
                  {product.sizes && product.sizes.length > 0
                    ? product.sizes.map(({ size, stock }) => (
                        <span key={size}> {size}: {stock} </span>
                      ))
                    : <span className="admin-no-sizes">Size breakdown not assigned</span>}
                </div>
              </td>
              <td>
                <span className={`admin-status ${product.status === "Published" ? "published" : "draft"}`}>
                  {product.status}
                </span>
              </td>
              <td>
                <div className="admin-product-actions">
                  <button type="button" onClick={() => onEdit(product)} disabled={editDisabled}>Edit</button>
                  <button type="button" onClick={() => onToggleStatus(product.id)}>
                    {product.status === "Published" ? "Unpublish" : "Publish"}
                  </button>
                  <button
                    type="button"
                    className="admin-delete-action"
                    onClick={() => onDelete(product.id)}
                  >
                    Delete
                  </button>
                </div>
              </td>
            </tr>
          ))}
          {products.length === 0 && (
            <tr><td colSpan="7" className="admin-empty">No products found.</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

export default AdminApp;
