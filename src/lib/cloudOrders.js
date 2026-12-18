import { supabase } from "./supabase";

export async function getCloudOrders() {
  const { data: orders, error: ordersError } = await supabase
    .from("orders")
    .select(`
      id,
      order_number,
      source,
      customer_name,
      customer_phone,
      customer_email,
      county,
      town,
      delivery_address,
      delivery_instructions,
      subtotal,
      delivery_fee,
      delivery_fee_set_at,
      delivery_fee_set_by,
      total,
      status,
      payment_status,
      reservation_status,
      reservation_expires_at,
      dispatched_at,
      dispatched_by,
      delivery_method,
      delivery_location,
      delivery_contact_name,
      delivery_contact_phone,
      delivery_arrangement_notes,
      delivery_arrangement_updated_at,
      delivery_arrangement_updated_by,
      delivered_at,
      delivered_by,
      created_at,
      updated_at
    `)
    .order("created_at", { ascending: false });

  if (ordersError) throw ordersError;
  if (!orders?.length) return [];

  const orderIds = orders.map((order) => order.id);

  const { data: items, error: itemsError } = await supabase
    .from("order_items")
    .select(`
      order_id,
      product_id,
      product_name,
      product_size,
      quantity,
      unit_price
    `)
    .in("order_id", orderIds);

  if (itemsError) throw itemsError;

  const { data: payments, error: paymentsError } = await supabase
    .from("payments")
    .select(`
      id,
      order_id,
      provider,
      payment_method,
      amount,
      currency,
      status,
      provider_reference,
      phone_number,
      created_at,
      updated_at,
      reviewed_at,
      reviewed_by
    `)
    .in("order_id", orderIds)
    .order("created_at", { ascending: false });

  if (paymentsError) throw paymentsError;

  return orders.map((order) => ({
    ...order,
    subtotal: Number(order.subtotal || 0),
    delivery_fee: order.delivery_fee === null
      ? null
      : Number(order.delivery_fee),
    total: order.total === null
      ? null
      : Number(order.total),
    items: (items || [])
      .filter((item) => item.order_id === order.id)
      .map((item) => ({
        ...item,
        quantity: Number(item.quantity),
        unit_price: Number(item.unit_price),
      })),
    payments: (payments || [])
      .filter((payment) => payment.order_id === order.id)
      .map((payment) => ({
        ...payment,
        amount: Number(payment.amount),
      })),
  }));
}


export async function setCloudOrderDeliveryFee(orderId, deliveryFee) {
  const { data, error } = await supabase.rpc("set_order_delivery_fee", {
    p_order_id: orderId,
    p_delivery_fee: deliveryFee,
  });

  if (error) throw error;

  return data?.[0] ?? null;
}


export async function verifyCloudManualMpesaPayment(paymentId) {
  const { data, error } = await supabase.rpc("verify_manual_mpesa_payment", {
    p_payment_id: paymentId,
  });

  if (error) throw error;
  return data ?? null;
}

export async function rejectCloudManualMpesaPayment(paymentId) {
  const { data, error } = await supabase.rpc("reject_manual_mpesa_payment", {
    p_payment_id: paymentId,
  });

  if (error) throw error;
  return data ?? null;
}

export async function dispatchCloudOrder(orderId) {
  const { data, error } = await supabase.rpc("dispatch_order", {
    p_order_id: orderId,
  });

  if (error) throw error;
  return data ?? null;
}

export async function saveCloudOrderDeliveryArrangement(orderId, arrangement) {
  const { data, error } = await supabase.rpc(
    "save_order_delivery_arrangement",
    {
      p_order_id: orderId,
      p_delivery_method: arrangement.delivery_method,
      p_delivery_location: arrangement.delivery_location,
      p_delivery_contact_name: arrangement.delivery_contact_name,
      p_delivery_contact_phone: arrangement.delivery_contact_phone,
      p_delivery_arrangement_notes: arrangement.delivery_arrangement_notes,
    }
  );

  if (error) throw error;
  return data ?? null;
}

export async function markCloudOrderDelivered(orderId) {
  const { data, error } = await supabase.rpc("mark_order_delivered", {
    p_order_id: orderId,
  });

  if (error) throw error;
  return data ?? null;
}

export async function createWhatsAppCloudOrder(accessToken, payload) {
  if (!accessToken) {
    throw new Error("Your admin session has expired. Please sign in again.");
  }

  const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
  const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

  if (!supabaseUrl || !publishableKey) {
    throw new Error("Supabase configuration is missing.");
  }

  const response = await fetch(
    `${supabaseUrl}/functions/v1/create-whatsapp-order`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: publishableKey,
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(payload),
    }
  );

  const result = await response.json().catch(() => null);

  if (!response.ok) {
    const error = new Error(
      result?.error || "The WhatsApp order could not be created."
    );
    error.code = result?.code || "WHATSAPP_ORDER_FAILED";
    error.status = response.status;
    throw error;
  }

  if (!result?.success || !result?.order || !result?.tracking_path) {
    throw new Error("The server returned an incomplete order response.");
  }

  return result;
}

export async function recordWhatsAppCloudPayment(accessToken, payload) {
  if (!accessToken) {
    throw new Error("Your admin session has expired. Please sign in again.");
  }

  const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
  const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

  if (!supabaseUrl || !publishableKey) {
    throw new Error("Supabase configuration is missing.");
  }

  const response = await fetch(
    `${supabaseUrl}/functions/v1/record-whatsapp-payment`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: publishableKey,
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(payload),
    }
  );

  const result = await response.json().catch(() => null);

  if (!response.ok) {
    const error = new Error(
      result?.error || "The WhatsApp payment could not be recorded."
    );
    error.code = result?.code || "WHATSAPP_PAYMENT_RECORD_FAILED";
    error.status = response.status;
    throw error;
  }

  if (!result?.success || !result?.payment) {
    throw new Error("The server returned an incomplete payment response.");
  }

  return result;
}
