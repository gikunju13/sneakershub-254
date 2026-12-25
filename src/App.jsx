import { useState, useEffect, useRef } from "react";
import { getCloudProducts, getCloudProductStock } from "./lib/cloudProducts";
import { getCachedProducts, cacheProducts } from "./lib/productStore";
import OrderTracking from "./components/OrderTracking";

import {
  Search,
  ShoppingBag,
  Menu,
  X,
  ArrowRight,
  ArrowUpRight,
  Truck,
  ShieldCheck,
  RefreshCw,
  ChevronRight,
  Heart,
  MessageCircle,
} from "lucide-react";
import "./App.css";

const fallbackProducts = [];

const formatPrice = (price) =>
  `KSh ${price.toLocaleString("en-KE")}`;

const WHATSAPP_NUMBER = "254792541321";

// Built only from the server's saved order, never from the browser cart.
function buildWhatsAppOrderMessage(order) {
  const items = order.items.map((item) =>
    `• ${item.product_name}\n  Size: ${item.size} | Qty: ${item.quantity}\n  Unit price: ${formatPrice(Number(item.unit_price))} | Line total: ${formatPrice(Number(item.line_total))}`
  ).join("\n\n");

  return [
    `Hello SneakersHub 254, I've placed order ${order.order_number}:`,
    "",
    items,
    "",
    `Subtotal: ${formatPrice(Number(order.subtotal))}`,
    "",
    `Name: ${order.customer_name}`,
    `Phone: ${order.customer_phone}`,
    ...(order.customer_email ? [`Email: ${order.customer_email}`] : []),
    `Delivery: ${order.delivery_address}, ${order.town}, ${order.county}`,
    ...(order.delivery_instructions
      ? [`Delivery instructions: ${order.delivery_instructions}`]
      : []),
    `Stock reserved until: ${new Date(order.reservation_expires_at).toLocaleString("en-KE", { timeZone: "Africa/Nairobi" })}`,
    "",
    "Please confirm the full amount, including any delivery charges. I will pay once you have confirmed."
  ].join("\n");
}
const SAVED_CART_KEY = "sneakershub.cart.v1";
const SAVED_WISHLIST_KEY = "sneakershub.wishlist.v1";

function readSavedWishlist() {
  try {
    const saved = JSON.parse(window.localStorage.getItem(SAVED_WISHLIST_KEY) || "[]");
    if (!Array.isArray(saved)) return [];

    return saved.filter((id) =>
      typeof id === "string" || typeof id === "number"
    );
  } catch {
    return [];
  }
}

function readSavedCart() {
  try {
    const saved = JSON.parse(window.localStorage.getItem(SAVED_CART_KEY) || "[]");
    if (!Array.isArray(saved)) return [];

    return saved.filter((item) =>
      item &&
      (typeof item.id === "string" || typeof item.id === "number") &&
      typeof item.name === "string" &&
      typeof item.price === "number" &&
      Number.isFinite(item.price) &&
      typeof item.size === "string" &&
      Number.isInteger(item.quantity) &&
      item.quantity > 0
    );
  } catch {
    return [];
  }
}

const SAVED_TRACKING_ORDERS_KEY = "sneakershub.saved-tracking-orders.v1";

function readSavedTrackingOrders() {
  try {
    const saved = JSON.parse(
      window.localStorage.getItem(SAVED_TRACKING_ORDERS_KEY) || "[]"
    );
    if (!Array.isArray(saved)) return [];
    return saved.filter((entry) =>
      entry &&
      typeof entry.order_number === "string" &&
      entry.order_number.trim().length > 0 &&
      typeof entry.tracking_path === "string" &&
      /^\/#\/track\/[A-Za-z0-9_-]{43}$/.test(entry.tracking_path)
    ).slice(0, 10);
  } catch {
    return [];
  }
}

function saveTrackingOrder(orderNumber, trackingPath) {
  if (
    typeof orderNumber !== "string" ||
    !orderNumber.trim() ||
    typeof trackingPath !== "string" ||
    !/^\/#\/track\/[A-Za-z0-9_-]{43}$/.test(trackingPath)
  ) return false;

  try {
    const existing = readSavedTrackingOrders();
    const updated = [
      {
        order_number: orderNumber.trim(),
        tracking_path: trackingPath,
        saved_at: new Date().toISOString(),
      },
      ...existing.filter((entry) => entry.order_number !== orderNumber.trim()),
    ].slice(0, 10);

    window.localStorage.setItem(SAVED_TRACKING_ORDERS_KEY, JSON.stringify(updated));
    return true;
  } catch {
    return false;
  }
}

function checkoutErrorMessage(result, status) {
  switch (result?.code) {
    case "INVALID_CHECKOUT_REQUEST":
      return "Your checkout request could not be validated. Refresh the page and try again.";
    case "INVALID_IDEMPOTENCY_KEY":
      return "Your checkout session could not be validated. Refresh the page and try again.";
    case "IDEMPOTENCY_KEY_REUSED":
    case "IDEMPOTENCY_KEY_REVOKED":
      return "This checkout session has already been used or is no longer valid. Please contact the store before placing another order.";
    case "SECURITY_VERIFICATION_REQUIRED":
      return "Complete the security verification before placing your order.";
    case "INVALID_PHONE":
      return "Enter a valid Kenyan phone number, such as 0712345678 or 254712345678.";
    case "INVALID_EMAIL":
      return "Check your email address and enter it in a valid format.";
    case "INVALID_DELIVERY_INSTRUCTIONS":
      return "Your delivery instructions are too long or invalid. Shorten them and try again.";
    case "INVALID_CART_ITEM":
      return "One of the items in your bag has invalid size or quantity details. Review your bag.";
    case "DUPLICATE_CART_ITEMS":
      return "Your bag contains the same product and size more than once. Review your bag.";
    case "INSUFFICIENT_STOCK": {
      const product = typeof result.product === "string" ? result.product : "This product";
      const size = typeof result.size === "string" ? result.size : "selected";
      return `${product}, size ${size}: there isn't enough available stock for your requested quantity. Reduce the quantity or remove this item from your bag.`;
    }
    case "ITEM_UNAVAILABLE":
      return "A product or selected size is no longer available. Remove it from your bag or choose another size.";
    case "INVALID_CUSTOMER_DETAILS":
      return "Some required delivery details are missing. Check your name, phone number and delivery address.";
    case "INVALID_CART":
      return "Your shopping bag needs attention. Review the products, sizes and quantities before trying again.";
    case "INVALID_QUANTITY":
      return "The requested quantity is too large. Update the quantity and try again.";
    case "ORDER_REJECTED":
      return "We couldn't reserve the items in your bag. Review your products and sizes, then try again.";
    default:
      if (status === 403) {
        return "Security verification failed or expired. Please complete the check again.";
      }
      if (status === 503) {
        return "Secure checkout is temporarily unavailable. Please try again shortly.";
      }
      if (status === 400) {
        return "We couldn't validate your checkout details. Check your delivery information and shopping bag.";
      }
      return "We couldn't submit your order right now. Your shopping bag is unchanged. Please try again shortly.";
  }
}

const CHECKOUT_IDEMPOTENCY_STORAGE_KEY =
  "sneakershub.checkout.idempotency.v1";

const WHATSAPP_IDEMPOTENCY_STORAGE_KEY =
  "sneakershub.whatsapp-checkout.idempotency.v1";

function getCheckoutIdempotencyToken(storageKey = CHECKOUT_IDEMPOTENCY_STORAGE_KEY) {
  try {
    const existing = window.sessionStorage.getItem(
      storageKey
    );

    if (existing !== null) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(existing)) {
        throw new Error("CHECKOUT_SESSION_INVALID");
      }

      return existing;
    }

    if (!window.crypto?.getRandomValues) {
      throw new Error("CHECKOUT_SESSION_UNAVAILABLE");
    }

    const bytes = window.crypto.getRandomValues(new Uint8Array(32));
    const token = btoa(String.fromCharCode(...bytes))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");

    window.sessionStorage.setItem(
      storageKey,
      token
    );

    if (
      window.sessionStorage.getItem(storageKey) !==
      token
    ) {
      throw new Error("CHECKOUT_SESSION_UNAVAILABLE");
    }

    return token;
  } catch (error) {
    if (
      error.message === "CHECKOUT_SESSION_INVALID" ||
      error.message === "CHECKOUT_SESSION_UNAVAILABLE"
    ) {
      throw error;
    }

    throw new Error("CHECKOUT_SESSION_UNAVAILABLE");
  }
}

function App() {
  const [products, setProducts] = useState(fallbackProducts);

  useEffect(() => {
    let active = true;

    async function loadProducts() {
      try {
        const cachedProducts = await getCachedProducts();

        if (active && cachedProducts.length > 0) {
          setProducts(cachedProducts);
        }
      } catch (error) {
        console.error("Could not load cached products:", error);
      }

      try {
        const cloudProducts = await getCloudProducts();
        const publishedProducts = cloudProducts.filter(
          (product) => product.status === "Published"
        );

        if (!active) return;

        setProducts(publishedProducts);

        try {
          await cacheProducts(publishedProducts);
        } catch (cacheError) {
          console.error("Could not update product cache:", cacheError);
        }
      } catch (error) {
        console.error("Could not load storefront products:", error);
      }
    }

    loadProducts();

    return () => {
      active = false;
    };
  }, []);

  const productIdsKey = products.map((product) => String(product.id)).join(",");

  useEffect(() => {
    const productIds = productIdsKey ? productIdsKey.split(",") : [];

    if (productIds.length === 0) return undefined;

    let active = true;
    let refreshing = false;

    async function refreshStock() {
      if (
        !active ||
        document.visibilityState !== "visible" ||
        refreshing
      ) {
        return;
      }

      refreshing = true;

      try {
        const rows = await getCloudProductStock(productIds);

        if (!active) return;

        const rowsByProduct = new Map();

        for (const row of rows) {
          const key = String(row.product_id);

          if (!rowsByProduct.has(key)) {
            rowsByProduct.set(key, []);
          }

          rowsByProduct.get(key).push(row);
        }

        setProducts((currentProducts) => {
          let changed = false;

          const nextProducts = currentProducts.map((product) => {
            if (!rowsByProduct.has(String(product.id))) {
              return product;
            }

            const nextSizes = rowsByProduct.get(String(product.id))
              .map(({ size, stock, reserved_stock }) => {
                const physicalStock = Number(stock);
                const reservedStock = Number(reserved_stock);

                return {
                  size,
                  stock: physicalStock,
                  reservedStock,
                  availableStock: Math.max(
                    0,
                    physicalStock - reservedStock
                  ),
                };
              });

            const currentSizes = product.sizes || [];

            const sizesChanged =
              currentSizes.length !== nextSizes.length ||
              nextSizes.some((nextSize) => {
                const currentSize = currentSizes.find(
                  (item) => String(item.size) === String(nextSize.size)
                );

                return (
                  !currentSize ||
                  Number(currentSize.stock) !== nextSize.stock ||
                  Number(currentSize.reservedStock) !== nextSize.reservedStock ||
                  Number(currentSize.availableStock ?? currentSize.stock) !==
                    nextSize.availableStock
                );
              });

            if (!sizesChanged) return product;

            changed = true;

            return {
              ...product,
              sizes: nextSizes,
              stock: nextSizes.reduce(
                (total, item) => total + item.stock,
                0
              ),
              availableStock: nextSizes.reduce(
                (total, item) => total + item.availableStock,
                0
              ),
            };
          });

          return changed ? nextProducts : currentProducts;
        });
      } catch (error) {
        console.error("Could not refresh storefront stock:", error);
      } finally {
        refreshing = false;
      }
    }

    const intervalId = window.setInterval(refreshStock, 60_000);

    document.addEventListener("visibilitychange", refreshStock);
    refreshStock();

    return () => {
      active = false;
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", refreshStock);
    };
  }, [productIdsKey]);

  const [productRouteId, setProductRouteId] = useState(() => {
    const match = window.location.pathname.match(/^\/product\/(\d+)\/?$/);
    return match ? match[1] : null;
  });
  const [trackingToken, setTrackingToken] = useState(() => {
    const match = window.location.hash.match(/^#\/track\/([A-Za-z0-9_-]{43})\/?$/);
    return match ? match[1] : null;
  });
  const [savedTrackingOrders, setSavedTrackingOrders] = useState(readSavedTrackingOrders);
  const [trackingPickerOpen, setTrackingPickerOpen] = useState(false);
  const [trackingStorageWarning, setTrackingStorageWarning] = useState(false);

  function openTrackingOrder(trackingPath) {
    const match = typeof trackingPath === "string"
      ? trackingPath.match(/^\/#\/track\/([A-Za-z0-9_-]{43})$/)
      : null;
    if (!match) return;
    window.history.pushState({}, "", trackingPath);
    setTrackingToken(match[1]);
    setTrackingPickerOpen(false);
    setCartOpen(false);
    setCheckoutOpen(false);
    setProductRouteId(null);
    window.scrollTo(0, 0);
  }

  function openTrackingPicker() {
    setSavedTrackingOrders(readSavedTrackingOrders());
    setTrackingPickerOpen(true);
  }
  const [selectedGalleryImage, setSelectedGalleryImage] = useState(0);
  const [selectedSize, setSelectedSize] = useState("");
  const [selectedQuantity, setSelectedQuantity] = useState(1);
  const [cart, setCart] = useState(readSavedCart);
  useEffect(() => {
    try {
      window.localStorage.setItem(SAVED_CART_KEY, JSON.stringify(cart));
    } catch (error) {
      console.error("Could not save shopping cart:", error);
    }
  }, [cart]);

  const [wishlist, setWishlist] = useState(readSavedWishlist);
  useEffect(() => {
    try {
      window.localStorage.setItem(SAVED_WISHLIST_KEY, JSON.stringify(wishlist));
    } catch (error) {
      console.error("Could not save wishlist:", error);
    }
  }, [wishlist]);
  const [cartOpen, setCartOpen] = useState(false);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [orderPlaced, setOrderPlaced] = useState(false);
  const [checkoutChannel, setCheckoutChannel] = useState("website");
  const [orderResult, setOrderResult] = useState(null);
  const [checkoutSubmitting, setCheckoutSubmitting] = useState(false);
  const [checkoutError, setCheckoutError] = useState("");
  const [turnstileToken, setTurnstileToken] = useState("");
  const turnstileContainerRef = useRef(null);
  const turnstileWidgetIdRef = useRef(null);
  const keepCheckoutErrorRef = useRef(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const searchInputRef = useRef(null);
  const mobileNavRef = useRef(null);
  const searchFocusPendingRef = useRef(false);

  useEffect(() => {
    if (!mobileMenuOpen) return undefined;

    const handlePointerDown = (event) => {
      if (
        mobileNavRef.current &&
        !mobileNavRef.current.contains(event.target)
      ) {
        setMobileMenuOpen(false);
      }
    };

    const handleKeyDown = (event) => {
      if (event.key === "Escape") setMobileMenuOpen(false);
    };

    document.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [mobileMenuOpen]);

  useEffect(() => {
    if (productRouteId || !searchFocusPendingRef.current) return;

    searchFocusPendingRef.current = false;
    window.requestAnimationFrame(() => {
      searchInputRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
      searchInputRef.current?.focus({ preventScroll: true });
    });
  }, [productRouteId]);

  const focusProductSearch = () => {
    setMobileMenuOpen(false);

    if (productRouteId) {
      searchFocusPendingRef.current = true;
      closeProduct();
      return;
    }

    searchInputRef.current?.scrollIntoView({
      behavior: "smooth",
      block: "center",
    });
    searchInputRef.current?.focus({ preventScroll: true });
  };
  const [selectedCategory, setSelectedCategory] = useState("all");
  const [priceRange, setPriceRange] = useState("all");

  useEffect(() => {
    if (!checkoutOpen || orderPlaced) return;

    let cancelled = false;
    let script = null;
    let loadHandler = null;

    const renderWidget = () => {
      if (cancelled || !window.turnstile || !turnstileContainerRef.current) return;

      const siteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY;
      if (!siteKey) {
        setCheckoutError("Secure checkout is temporarily unavailable. Please try again later.");
        return;
      }

      setTurnstileToken("");
      turnstileWidgetIdRef.current = window.turnstile.render(turnstileContainerRef.current, {
        sitekey: siteKey,
        callback: (token) => {
          setTurnstileToken(token);
          // Some errors must stay visible after the replacement token arrives.
          if (keepCheckoutErrorRef.current) keepCheckoutErrorRef.current = false;
          else setCheckoutError("");
        },
        "expired-callback": () => {
          setTurnstileToken("");
          setCheckoutError("Security verification expired. Please complete the check again.");
        },
        "error-callback": () => {
          setTurnstileToken("");
          setCheckoutError("Security verification could not be completed. Please try again.");
        },
      });
    };

    const scriptUrl = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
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
        if (!cancelled) setCheckoutError("Secure checkout could not load. Check your connection and refresh the page.");
      };
      document.head.appendChild(script);
    }

    return () => {
      cancelled = true;
      if (script && loadHandler) script.removeEventListener("load", loadHandler);
      if (turnstileWidgetIdRef.current !== null && window.turnstile) {
        window.turnstile.remove(turnstileWidgetIdRef.current);
        turnstileWidgetIdRef.current = null;
      }
    };
  }, [checkoutOpen, orderPlaced]);

  const selectedProduct = products.find(
    (product) => String(product.id) === productRouteId
  );

  useEffect(() => {
    const handleHistoryChange = () => {
      const productMatch = window.location.pathname.match(/^\/product\/(\d+)\/?$/);
      const trackingMatch = window.location.hash.match(/^#\/track\/([A-Za-z0-9_-]{43})\/?$/);
      setProductRouteId(productMatch ? productMatch[1] : null);
      setTrackingToken(trackingMatch ? trackingMatch[1] : null);
    };

    window.addEventListener("popstate", handleHistoryChange);
    window.addEventListener("hashchange", handleHistoryChange);
    return () => {
      window.removeEventListener("popstate", handleHistoryChange);
      window.removeEventListener("hashchange", handleHistoryChange);
    };
  }, []);

  const openProduct = (product) => {
    window.history.pushState({}, "", `/product/${product.id}`);
    setProductRouteId(String(product.id));
    setSelectedGalleryImage(Number(product.primaryImageIndex) || 0);
    setSelectedSize("");
    setSelectedQuantity(1);
    window.scrollTo(0, 0);
  };

  const closeProduct = () => {
    window.history.pushState({}, "", "/");
    setProductRouteId(null);
    window.scrollTo(0, 0);
  };

  const toggleWishlist = (productId) => {
    setWishlist((current) =>
      current.includes(productId)
        ? current.filter((id) => id !== productId)
        : [...current, productId]
    );
  };

  // Saved cart links expire after an hour, so prefer the freshly loaded product photo.
  const cartImage = (item) =>
    products.find((product) => String(product.id) === String(item.id))?.image || item.image;

  const handleCheckoutSubmit = async (event) => {
    event.preventDefault();
    setCheckoutError("");
    keepCheckoutErrorRef.current = false;

    if (checkoutSubmitting) return;

    if (cart.length === 0) {
      setCheckoutError("Your shopping bag is empty.");
      return;
    }

    const unavailableItem = cart.find((item) => {
      const currentProduct = products.find(
        (product) => String(product.id) === String(item.id)
      );
      const currentSize = currentProduct?.sizes?.find(
        (sizeItem) => String(sizeItem.size) === String(item.size)
      );
      const availableStock = Math.max(
        0,
        Number(currentSize?.availableStock ?? currentSize?.stock ?? 0)
      );

      return !currentSize || availableStock < item.quantity;
    });

    const isWhatsApp = checkoutChannel === "whatsapp";

    // The WhatsApp endpoint checks stock itself and must be able to return an earlier order on retry.
    if (unavailableItem && !isWhatsApp) {
      const currentProduct = products.find(
        (product) => String(product.id) === String(unavailableItem.id)
      );
      const currentSize = currentProduct?.sizes?.find(
        (sizeItem) => String(sizeItem.size) === String(unavailableItem.size)
      );
      const availableStock = Math.max(
        0,
        Number(currentSize?.availableStock ?? currentSize?.stock ?? 0)
      );

      setCheckoutError(
        !currentSize || availableStock === 0
          ? `${unavailableItem.name} in size ${unavailableItem.size} is currently unavailable. Please remove it from your bag.`
          : `Only ${availableStock} of ${unavailableItem.name} in size ${unavailableItem.size} are currently available. Please update your bag.`
      );
      return;
    }

    if (!turnstileToken) {
      setCheckoutError("Please complete the security verification.");
      return;
    }

    // A submitted token cannot be reused.
    const resetTurnstile = (keepError = isWhatsApp) => {
      if (window.turnstile && turnstileWidgetIdRef.current !== null) {
        keepCheckoutErrorRef.current = keepError;
        window.turnstile.reset(turnstileWidgetIdRef.current);
        setTurnstileToken("");
      }
    };

    setCheckoutSubmitting(true);

    try {
      const formData = new FormData(event.currentTarget);
      const idempotencyKey = isWhatsApp
        ? WHATSAPP_IDEMPOTENCY_STORAGE_KEY
        : CHECKOUT_IDEMPOTENCY_STORAGE_KEY;
      const idempotencyToken = getCheckoutIdempotencyToken(idempotencyKey);

      const payload = {
        idempotency_token: idempotencyToken,
        customer_name: formData.get("fullName"),
        customer_phone: formData.get("phone"),
        customer_email: formData.get("email") || null,
        county: formData.get("county"),
        town: formData.get("town"),
        delivery_address: formData.get("address"),
        delivery_instructions: formData.get("instructions") || null,
        turnstile_token: turnstileToken,
        items: cart.map((item) => ({
          product_id: Number(item.id),
          size: String(item.size),
          quantity: Number(item.quantity),
        })),
      };

      const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
      const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

      if (!supabaseUrl || !publishableKey) {
        throw new Error("CHECKOUT_NOT_CONFIGURED");
      }

      const response = await fetch(
        `${supabaseUrl}/functions/v1/${isWhatsApp ? "create-customer-whatsapp-order" : "create-order"}`,
        {
          method: "POST",
          headers: {
            apikey: publishableKey,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
        }
      );

      const result = await response.json().catch(() => null);

      if (!response.ok) {
        setCheckoutError(checkoutErrorMessage(result, response.status));
        resetTurnstile();

        return;
      }

      const validOrderNumber =
        typeof result?.order?.order_number === "string" &&
        result.order.order_number.trim().length > 0;

      const validTrackingPath =
        typeof result?.tracking_path === "string" &&
        /^\/#\/track\/[A-Za-z0-9_-]{43}$/.test(result.tracking_path);

      if (
        result?.success !== true ||
        !result.order ||
        !validOrderNumber ||
        !validTrackingPath
      ) {
        setCheckoutError(
          "We received an unexpected checkout response. Please contact the store before trying again to avoid placing a duplicate order."
        );
        resetTurnstile(true);
        return;
      }

      const rememberTracking = () => {
        const saved = saveTrackingOrder(result.order.order_number, result.tracking_path);
        setSavedTrackingOrders(readSavedTrackingOrders());
        return saved;
      };

      if (isWhatsApp) {
        const { order } = result;
        const hasDetails =
          Array.isArray(order.items) &&
          order.items.length > 0 &&
          order.items.every((item) => item.product_name && Number.isFinite(Number(item.line_total))) &&
          Number.isFinite(Number(order.subtotal)) &&
          Boolean(order.reservation_expires_at);

        if (!hasDetails) {
          setCheckoutError("We received an incomplete order response. Please contact the store before trying again.");
          resetTurnstile();
          return;
        }

        // An identical retry can return an order the store has already started processing.
        if (["pending", "paid"].includes(order.payment_status) || order.reservation_status === "consumed") {
          const saved = rememberTracking();
          setCheckoutError(`Order ${order.order_number} is already being processed. ${saved ? "Its tracking link is saved in this browser. " : ""}Please contact the store instead of ordering again.`);
          resetTurnstile();
          return;
        }

        // An identical retry can return an order whose reservation has since ended.
        if (order.reservation_status !== "reserved" || new Date(order.reservation_expires_at) <= new Date()) {
          const saved = rememberTracking();
          if (!saved) setTrackingStorageWarning(true);

          window.sessionStorage.removeItem(idempotencyKey);
          setCheckoutError(`Your earlier order ${order.order_number} no longer has reserved stock. Submit again to place a new order.${saved ? "" : ` We couldn't save its tracking link, so copy it now: ${window.location.origin}${result.tracking_path}`}`);
          resetTurnstile();
          return;
        }
      }

      try {
        window.sessionStorage.removeItem(idempotencyKey);
      } catch (storageError) {
        console.error("Could not clear completed checkout session:", storageError);
      }

      setTrackingStorageWarning(!rememberTracking());

      setOrderResult({
        ...result.order,
        tracking_path: result.tracking_path,
        channel: checkoutChannel,
      });
      setOrderPlaced(true);
      if (isWhatsApp) setCart([]);
    } catch (error) {
      console.error("Checkout submission failed:", error);

      setCheckoutError(
        error.message === "CHECKOUT_NOT_CONFIGURED"
          ? "Secure checkout is not available right now. Please try again later."
          : error.message === "CHECKOUT_SESSION_INVALID"
            ? "Your saved checkout session is invalid. Please contact the store before trying again."
            : error.message === "CHECKOUT_SESSION_UNAVAILABLE"
              ? "Secure checkout could not save your session in this browser. Please enable session storage and try again."
              : "We couldn't connect to checkout. Check your internet connection and try again. Your shopping bag is unchanged."
      );

      resetTurnstile();
    } finally {
      setCheckoutSubmitting(false);
    }
  };

  const filteredProducts = products.filter((product) => {
    const matchesSearch =
      product.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      product.category.toLowerCase().includes(searchTerm.toLowerCase());

    const matchesCategory =
      selectedCategory === "all" ||
      product.category === selectedCategory;

    const matchesPrice =
      priceRange === "all" ||
      (priceRange === "under3000" && product.price < 3000) ||
      (priceRange === "3000to3500" &&
        product.price >= 3000 &&
        product.price <= 3500);

    return matchesSearch && matchesCategory && matchesPrice;
  });

  if (trackingToken) {
    return (
      <OrderTracking
        token={trackingToken}
        onBack={() => {
          window.history.pushState({}, "", "/");
          setTrackingToken(null);
          setProductRouteId(null);
          window.scrollTo(0, 0);
        }}
      />
    );
  }

  return (
    <div className="store">
      <div className="announcement">
        <p>FRESH STEPS. EVERY DAY. &nbsp; | &nbsp; WELCOME TO SNEAKERSHUB 254</p>
      </div>

      <header className="navbar" ref={mobileNavRef}>
        <a
          href="#home"
          className="brand"
          onClick={(event) => {
            setMobileMenuOpen(false);
            if (productRouteId) {
              event.preventDefault();
              closeProduct();
            }
          }}
        >
          sneakers<span>Hub</span><small>254</small>
        </a>

        <nav
          id="storefront-navigation"
          className={`nav-links ${mobileMenuOpen ? "nav-links-open" : ""}`}
          aria-label="Main navigation"
        >
          <a href="#home" onClick={() => setMobileMenuOpen(false)}>Home</a>
          <a href="#shop" onClick={() => setMobileMenuOpen(false)}>Shop all</a>
          <a href="#categories" onClick={() => setMobileMenuOpen(false)}>Collections</a>
          <a href="#about" onClick={() => setMobileMenuOpen(false)}>About us</a>
        </nav>

        <div className="nav-actions">
          <button
            type="button"
            aria-label="Search products"
            onClick={focusProductSearch}
          >
            <Search size={20} />
          </button>
          <button
            type="button"
            aria-label={`Shopping bag (${cart.length} items)`}
            onClick={() => setCartOpen(true)}
          >
            <ShoppingBag size={20} />
            <span className="cart-count">
              {cart.reduce((total, item) => total + item.quantity, 0)}
            </span>
          </button>
          <button
            type="button"
            className="mobile-menu"
            aria-label={mobileMenuOpen ? "Close menu" : "Open menu"}
            aria-expanded={mobileMenuOpen}
            aria-controls="storefront-navigation"
            onClick={() => setMobileMenuOpen((open) => !open)}
          >
            {mobileMenuOpen ? <X size={22} /> : <Menu size={22} />}
          </button>
        </div>
      </header>

      <main>
        {selectedProduct ? (
          <section className="product-page">
            <button className="product-back-link" onClick={closeProduct}>
              <ArrowRight size={16} /> Back to shopping
            </button>

            <div className="product-page-layout">
              <div className="product-page-gallery">
                {(() => {
                  const galleryImages = selectedProduct.images?.length
                    ? selectedProduct.images
                    : [{ preview: selectedProduct.image }];

                  const activeImage = galleryImages[
                    Math.min(selectedGalleryImage, galleryImages.length - 1)
                  ] || galleryImages[0];

                  return (
                    <>
                      <div className="product-page-image">
                        <img
                          src={activeImage.preview || selectedProduct.image}
                          alt={`${selectedProduct.name} view ${selectedGalleryImage + 1}`}
                        />
                        {galleryImages.length > 1 && (
                          <span className="gallery-image-count">
                            {selectedGalleryImage + 1} / {galleryImages.length}
                          </span>
                        )}
                      </div>

                      {galleryImages.length > 1 && (
                        <div className="product-gallery-thumbnails">
                          {galleryImages.map((image, index) => (
                            <button
                              type="button"
                              key={image.id || index}
                              className={`product-gallery-thumbnail ${
                                selectedGalleryImage === index ? "active" : ""
                              }`}
                              onClick={() => setSelectedGalleryImage(index)}
                              aria-label={`Show product photo ${index + 1}`}
                              aria-pressed={selectedGalleryImage === index}
                            >
                              <img
                                src={image.preview || selectedProduct.image}
                                alt=""
                              />
                            </button>
                          ))}
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>

              <div className="product-page-info">
                <span className="eyebrow">{selectedProduct.category}</span>
                <h1>{selectedProduct.name}</h1>
                <strong className="product-page-price">{formatPrice(selectedProduct.price)}</strong>
                <p className="product-page-description">
                  {selectedProduct.description || "A versatile pair for everyday outfits, casual outings and comfortable everyday style."}
                </p>

                <div className="product-page-size-heading">
                  <span>Select your shoe size</span>
                  <span>{selectedProduct.sizes?.filter((item) => Number(item.availableStock ?? item.stock) > 0).length || 0} sizes available</span>
                </div>

                <div className="size-options">
                  {(selectedProduct.sizes || []).map((item) => (
                    <button
                      key={item.size}
                      type="button"
                      className={String(selectedSize) === String(item.size) ? "selected" : ""}
                      disabled={Number(item.availableStock ?? item.stock) <= 0}
                      onClick={() => {
                        setSelectedSize(String(item.size));
                        setSelectedQuantity(1);
                      }}
                      aria-label={`Size ${item.size}, ${item.availableStock ?? item.stock} available`}
                    >
                      {item.size}
                    </button>
                  ))}
                </div>

                {(!selectedProduct.sizes || selectedProduct.sizes.length === 0) && (
                  <p className="product-stock-note">Sizes are currently unavailable. Please contact us for assistance.</p>
                )}

                <p className="quantity-label">Quantity</p>
                <div className="quantity-selector">
                  <button
                    type="button"
                    onClick={() => setSelectedQuantity((quantity) => Math.max(1, quantity - 1))}
                    disabled={selectedQuantity <= 1}
                    aria-label="Decrease quantity"
                  >−</button>
                  <span>{selectedQuantity}</span>
                  <button
                    type="button"
                    onClick={() => {
                      const sizeStock = Number(selectedProduct.sizes?.find(
                        (item) => String(item.size) === String(selectedSize)
                      )?.availableStock ?? selectedProduct.sizes?.find((item) => String(item.size) === String(selectedSize))?.stock ?? 0);
                      setSelectedQuantity((quantity) => Math.min(sizeStock, quantity + 1));
                    }}
                    disabled={!selectedSize || selectedQuantity >= Number(selectedProduct.sizes?.find(
                      (item) => String(item.size) === String(selectedSize)
                    )?.availableStock ?? selectedProduct.sizes?.find((item) => String(item.size) === String(selectedSize))?.stock ?? 0)}
                    aria-label="Increase quantity"
                  >+</button>
                </div>

                <div className="product-delivery-note">
                  <Truck size={18} />
                  <span>Free delivery within Naivasha. Outside Naivasha, delivery charges depend on your location.</span>
                </div>

                <button
                  className="primary-button product-page-add"
                  disabled={!selectedSize}
                  onClick={() => {
                    const sizeStock = Number(selectedProduct.sizes?.find(
                      (item) => String(item.size) === String(selectedSize)
                    )?.availableStock ?? selectedProduct.sizes?.find((item) => String(item.size) === String(selectedSize))?.stock ?? 0);

                    if (!selectedSize || selectedQuantity > sizeStock || sizeStock <= 0) return;

                    setCart((currentCart) => {
                      const existing = currentCart.find(
                        (item) => item.id === selectedProduct.id && String(item.size) === String(selectedSize)
                      );

                      if (existing) {
                        return currentCart.map((item) =>
                          item.id === selectedProduct.id && String(item.size) === String(selectedSize)
                            ? { ...item, quantity: Math.min(sizeStock, item.quantity + selectedQuantity) }
                            : item
                        );
                      }

                      return [...currentCart, {
                        ...selectedProduct,
                        size: selectedSize,
                        quantity: selectedQuantity
                      }];
                    });

                    setCartOpen(true);
                    setSelectedSize("");
                    setSelectedQuantity(1);
                  }}
                >
                  Add to bag <ShoppingBag size={18} />
                </button>
                {!selectedSize && <small className="product-size-hint">Please select an available size first.</small>}
              </div>
            </div>
          </section>
        ) : (
          <>
        <section className="hero" id="home">
          <div className="hero-content">
            <span className="eyebrow">THE EVERYDAY SNEAKER EDITION</span>
            <h1>Good shoes.<br />Better <span>moves.</span></h1>
            <p>
              Find your next favourite pair. Everyday sneakers,
              fresh styles and prices that make sense.
            </p>
            <a href="#shop" className="primary-button">
              Explore collection <ArrowRight size={18} />
            </a>
            <div className="hero-note">
              <span className="note-line"></span>
              <span>YOUR STYLE. YOUR PACE.</span>
            </div>
          </div>

          <div className="hero-image">
            <img
              src="https://images.unsplash.com/photo-1552346154-21d32810aba3?w=1400&q=90"
              alt="Featured modern sneaker"
            />
            <div className="hero-image-label">
              <span>NEW SEASON</span>
              <strong>Find your stride.</strong>
            </div>
            <div className="hero-index">01 / 04</div>
          </div>
        </section>

        <section className="benefits">
          <div><Truck size={21} /><span>Free delivery within Naivasha</span></div>
          <div><ShieldCheck size={21} /><span>Secure shopping</span></div>
          <div><RefreshCw size={21} /><span>Customer support</span></div>
        </section>

        <section className="shop-section" id="shop">
          <div className="section-heading">
            <div>
              <span className="eyebrow">HANDPICKED FOR YOU</span>
              <h2>Fresh off the shelf.</h2>
              <p>Good-looking sneakers without the heavy price tag.</p>
            </div>
            <a href="#categories" className="text-link">
              View all products <ArrowUpRight size={17} />
            </a>
          </div>

          <div className="shop-filters">
            <div className="search-field">
              <Search size={18} />
              <input
                ref={searchInputRef}
                type="search"
                placeholder="Search sneakers..."
                value={searchTerm}
                onChange={(event) => setSearchTerm(event.target.value)}
              />
            </div>

            <select
              value={selectedCategory}
              onChange={(event) => setSelectedCategory(event.target.value)}
              aria-label="Filter by category"
            >
              <option value="all">All categories</option>
              <option value="Everyday Sneakers">Everyday sneakers</option>
              <option value="Running & Lifestyle">Running & lifestyle</option>
              <option value="Casual Sneakers">Casual sneakers</option>
              <option value="Streetwear">Streetwear</option>
            </select>

            <select
              value={priceRange}
              onChange={(event) => setPriceRange(event.target.value)}
              aria-label="Filter by price"
            >
              <option value="all">All prices</option>
              <option value="under3000">Under KSh 3,000</option>
              <option value="3000to3500">KSh 3,000 - 3,500</option>
            </select>

            <button
              className="clear-filters"
              onClick={() => {
                setSearchTerm("");
                setSelectedCategory("all");
                setPriceRange("all");
              }}
            >
              Clear filters
            </button>
          </div>

          <p className="results-count">
            Showing {filteredProducts.length} of {products.length} products
          </p>

          {filteredProducts.length > 0 ? (
            <div className="product-grid">
              {filteredProducts.map((product) => (
              <article
                className="product-card"
                key={product.id}
                onClick={() => openProduct(product)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    openProduct(product);
                  }
                }}
                role="link"
                tabIndex={0}
                aria-label={`View ${product.name}`}
              >
                <div className="product-image">
                  <img src={product.image} alt={product.name} />
                  {product.tag && <span className="product-tag">{product.tag}</span>}
                  <button
                    className={`wishlist ${wishlist.includes(product.id) ? "active" : ""}`}
                    aria-label={wishlist.includes(product.id) ? "Remove from wishlist" : "Add to wishlist"}
                    aria-pressed={wishlist.includes(product.id)}
                    onClick={(event) => { event.stopPropagation(); toggleWishlist(product.id); }}
                    type="button"
                  >
                    <Heart
                      size={19}
                      fill={wishlist.includes(product.id) ? "currentColor" : "none"}
                    />
                  </button>
                  <button className="quick-add" onClick={(event) => { event.stopPropagation(); openProduct(product); }}>View details <ArrowUpRight size={15} /></button>
                </div>
                <div className="product-details">
                  <div>
                    <h3>{product.name}</h3>
                    <p>{product.category}</p>
                  </div>
                  <strong>{formatPrice(product.price)}</strong>
                </div>
              </article>
              ))}
            </div>
          ) : (
            <div className="no-products">
              <h3>No sneakers found.</h3>
              <p>Try changing your search or filters.</p>
            </div>
          )}
        </section>

        <section className="category-section" id="categories">
          <div className="section-heading">
            <div>
              <span className="eyebrow">FIND YOUR FIT</span>
              <h2>Made for your moves.</h2>
            </div>
          </div>

          <div className="category-grid">
            <a href="#shop" className="category-card category-one">
              <img src="https://images.unsplash.com/photo-1460353581641-37baddab0fa2?w=900&q=85" alt="Casual sneakers" />
              <div><span>01 / EVERYDAY</span><h3>Everyday classics</h3><span className="category-arrow"><ArrowUpRight /></span></div>
            </a>
            <a href="#shop" className="category-card category-two">
              <img src="https://images.unsplash.com/photo-1552346154-21d32810aba3?w=900&q=85" alt="Sport sneakers" />
              <div><span>02 / ACTIVE</span><h3>Sport & lifestyle</h3><span className="category-arrow"><ArrowUpRight /></span></div>
            </a>
          </div>
        </section>

        <section className="about-strip" id="about">
          <span className="eyebrow">SNEAKERS FOR EVERYDAY LIFE</span>
          <h2>Style shouldn't<br />break the bank.</h2>
          <p>
            At SneakersHub 254, we believe looking good should feel good
            too. Discover styles for your everyday life, at prices you'll love.
          </p>
          <a href="#shop" className="text-link">
            Find your pair <ChevronRight size={18} />
          </a>
        </section>
          </>
        )}
      </main>

      <footer className="footer">
        <div className="footer-top">
          <a href="#" className="brand footer-brand">
            sneakers<span>Hub</span><small>254</small>
          </a>
          <p>Fresh steps. Everyday style. Made for Kenya.</p>
         <a href="#" aria-label="Instagram">Instagram</a>
        </div>
        <div className="footer-bottom">
          <span>© 2026 SneakersHub 254. All rights reserved.</span>
          <a href="/admin" className="footer-admin-link">Store Admin</a>
          <span>Made for sneaker lovers in Kenya 🇰🇪</span>
        </div>
      </footer>

      {trackingPickerOpen && (
        <div className="tracking-picker-overlay" onClick={() => setTrackingPickerOpen(false)}>
          <section
            className="tracking-picker"
            role="dialog"
            aria-modal="true"
            aria-labelledby="tracking-picker-title"
            onClick={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              className="tracking-picker-dismiss"
              onClick={() => setTrackingPickerOpen(false)}
              aria-label="Close tracking window"
            >×</button>
            <span className="eyebrow">SNEAKERSHUB 254</span>
            <h2 id="tracking-picker-title">Track your order</h2>
            {savedTrackingOrders.length > 0 ? (
              <>
                <p>Select an order saved on this browser.</p>
                <div className="tracking-order-list">
                  {savedTrackingOrders.map((order) => (
                    <button
                      type="button"
                      className="tracking-order-option"
                      key={order.order_number}
                      onClick={() => openTrackingOrder(order.tracking_path)}
                    >
                      <span>
                        <strong>{order.order_number}</strong>
                        <small>Saved {order.saved_at ? new Date(order.saved_at).toLocaleDateString("en-KE") : "previously"}</small>
                      </span>
                      <span aria-hidden="true">→</span>
                    </button>
                  ))}
                </div>
                <p className="tracking-picker-note">These private links are stored only in this browser.</p>
              </>
            ) : (
              <div className="tracking-empty">
                <p>No saved tracking links on this browser yet.</p>
                <p>
                  If you placed your order on another device, use the original
                  tracking link from your order confirmation. If you no longer
                  have it, contact the store and provide your order number.
                </p>
              </div>
            )}
            <button type="button" className="tracking-picker-close" onClick={() => setTrackingPickerOpen(false)}>
              Close
            </button>
          </section>
        </div>
      )}

      {cartOpen && (
        <div className="cart-drawer-overlay" onClick={() => setCartOpen(false)}>
          <aside className="cart-drawer" onClick={(event) => event.stopPropagation()}>
            <div className="cart-header">
              <h2>Your shopping bag ({cart.reduce((total, item) => total + item.quantity, 0)})</h2>
              <button onClick={() => setCartOpen(false)} aria-label="Close shopping bag">×</button>
            </div>

            <button type="button" className="cart-track-order-link" onClick={openTrackingPicker}>
              Already ordered? Track your order
            </button>

            {cart.length === 0 ? (
              <div className="cart-empty">
                <ShoppingBag size={38} />
                <h3>Your bag is empty</h3>
                <p>Find a pair that moves with you.</p>
                <button className="primary-button" onClick={() => setCartOpen(false)}>Continue shopping</button>
              </div>
            ) : (
              <>
                <div className="cart-items">
                  {cart.map((item, index) => {
                    const currentProduct = products.find(
                      (product) => String(product.id) === String(item.id)
                    );
                    const currentSize = currentProduct?.sizes?.find(
                      (sizeItem) => String(sizeItem.size) === String(item.size)
                    );
                    const availableStock = Math.max(
                      0,
                      Number(currentSize?.availableStock ?? currentSize?.stock ?? 0)
                    );
                    const atStockLimit = item.quantity >= availableStock;

                    return (
                      <div className="cart-item" key={`${item.id}-${item.size}-${index}`}>
                        <img src={cartImage(item)} alt={item.name} />
                        <div className="cart-item-info">
                          <h3>{item.name}</h3>
                          <p>Size: {item.size}</p>
                          <strong>{formatPrice(item.price)}</strong>
                          <div className="cart-quantity">
                            <button
                              aria-label="Decrease quantity"
                              onClick={() => setCart((items) => items.map((entry, i) =>
                                i === index ? { ...entry, quantity: Math.max(1, entry.quantity - 1) } : entry
                              ))}
                            >−</button>
                            <span>{item.quantity}</span>
                            <button
                              aria-label="Increase quantity"
                              disabled={atStockLimit}
                              onClick={() => setCart((items) => items.map((entry, i) =>
                                i === index
                                  ? { ...entry, quantity: Math.min(availableStock, entry.quantity + 1) }
                                  : entry
                              ))}
                            >+</button>
                          </div>
                          {item.quantity > availableStock ? (
                            <small className="cart-stock-message">
                              Only {availableStock} available for this size. Reduce the quantity or remove this item.
                            </small>
                          ) : atStockLimit ? (
                            <small className="cart-stock-message">
                              Maximum available quantity reached.
                            </small>
                          ) : null}
                          <button className="cart-remove" onClick={() => setCart((items) => items.filter((_, i) => i !== index))}>Remove</button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="cart-footer">
                  <div className="cart-subtotal">
                    <span>Subtotal</span>
                    <strong>{formatPrice(cart.reduce((total, item) => total + item.price * item.quantity, 0))}</strong>
                  </div>
                  <p>Outside Naivasha, we'll confirm your delivery fee before payment.</p>
                  <button
                    type="button"
                    className="primary-button cart-checkout cart-whatsapp"
                    onClick={() => {
                      setCheckoutChannel("whatsapp");
                      setCartOpen(false);
                      setCheckoutOpen(true);
                      setOrderPlaced(false);
                    }}
                  >
                    <MessageCircle size={18} />
                    Order via WhatsApp
                  </button>
                  <button className="primary-button cart-checkout cart-checkout-secondary" onClick={() => {
                    setCheckoutChannel("website");
                    setCartOpen(false);
                    setCheckoutOpen(true);
                    setOrderPlaced(false);
                  }}>Continue to website checkout</button>
                </div>
              </>
            )}
          </aside>
        </div>
      )}

      {checkoutOpen && (
        <div className="checkout-overlay">
          <div className="checkout-page">
            <div className="checkout-heading">
              <a href="#" className="brand">sneakers<span>Hub</span><small>254</small></a>
              <button onClick={() => setCheckoutOpen(false)}>Continue shopping</button>
            </div>

            {orderPlaced ? (
              <div className="order-confirmation">
                <div className="confirmation-mark">✓</div>
                <h1>Order received!</h1>
                <p>Your order number is <strong>{orderResult?.order_number}</strong>.</p>
                <p>Your order is awaiting delivery confirmation. No payment has been made.</p>
                {orderResult?.channel === "whatsapp" && (
                  <a
                    className="primary-button cart-whatsapp"
                    href={`https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(buildWhatsAppOrderMessage(orderResult))}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <MessageCircle size={18} />
                    Send order on WhatsApp
                  </a>
                )}
                {orderResult?.tracking_path && (
                  <a className="primary-button" href={orderResult.tracking_path}>
                    Track your order
                  </a>
                )}
                {trackingStorageWarning && (
                  <p className="tracking-storage-warning">
                    Keep your tracking link above. This browser could not save it
                    automatically, so use the link above to track this order later.
                  </p>
                )}
                <button className="primary-button" onClick={() => {
                  setCart([]);
                  setCheckoutOpen(false);
                  setOrderPlaced(false);
                  setOrderResult(null);
                }}>Return to store</button>
              </div>
            ) : (
              <>
                <h1>Checkout</h1>
                <div className="checkout-layout">
                  <form className="checkout-form" onSubmit={handleCheckoutSubmit}>
                    <section>
                      <h2>Contact information</h2>
                      <label>Full name<input name="fullName" type="text" placeholder="Your full name" required /></label>
                      <label>Phone number<input name="phone" type="tel" placeholder="07XX XXX XXX" pattern="^(\+?254|0)?[17][0-9]{8}$" required /></label>
                      <label>Email address (optional)<input name="email" type="email" placeholder="you@example.com" /></label>
                    </section>

                    <section>
                      <h2>Delivery address</h2>
                      <label>County<input name="county" type="text" placeholder="e.g. Nairobi" required /></label>
                      <label>Town / Area<input name="town" type="text" placeholder="e.g. Westlands" required /></label>
                      <label>Street, building or delivery details<textarea name="address" placeholder="Where should we deliver your order?" required /></label>
                      <label>Delivery instructions (optional)<textarea name="instructions" placeholder="Landmarks or additional directions" /></label>
                    </section>

                    <section>
                      <h2>Payment method</h2>
                      <div className="payment-choice">
                        <input type="radio" name="payment" value="mpesa" defaultChecked id="mpesa" />
                        <label htmlFor="mpesa"><strong>M-Pesa</strong><span>Mobile money payment</span></label>
                      </div>
                      <p className="demo-payment-note"><strong>Manual M-Pesa payment:</strong> After placing your order, you can track your order and find the M-Pesa payment details in the cart under Track Orders. Follow the payment instructions there and submit your M-Pesa transaction code for confirmation.</p>
                    </section>

                    <section className="security-verification">
                      <h2>Security verification</h2>
                      <div ref={turnstileContainerRef} />
                    </section>

                    {checkoutError && (
                      <p className="checkout-error" role="alert">{checkoutError}</p>
                    )}
                    <button
                      className="primary-button place-order"
                      type="submit"
                      disabled={checkoutSubmitting}
                    >
                      {checkoutSubmitting ? "Submitting order..." : checkoutChannel === "whatsapp" ? "Save order and continue to WhatsApp" : "Place order"}
                    </button>
                  </form>

                  <aside className="checkout-summary">
                    <h2>Your order</h2>
                    {cart.map((item, index) => (
                      <div className="checkout-summary-item" key={`${item.id}-${item.size}-${index}`}>
                        <img src={cartImage(item)} alt={item.name} />
                        <div><strong>{item.name}</strong><span>Size {item.size} · Qty {item.quantity}</span></div>
                        <strong>{formatPrice(item.price * item.quantity)}</strong>
                      </div>
                    ))}
                    <div className="checkout-total">
                      <span>Subtotal</span>
                      <strong>{formatPrice(cart.reduce((total, item) => total + item.price * item.quantity, 0))}</strong>
                    </div>
                    <p>Free delivery within Naivasha. Outside Naivasha, we'll confirm the delivery fee based on your location before payment.</p>
                  </aside>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
