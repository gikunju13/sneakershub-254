import { supabase } from "./supabase";

const BUCKET = "product-images";
const SIGNED_URL_SECONDS = 3600;
const MAX_IMAGES = 5;
const MAX_FILE_SIZE = 5 * 1024 * 1024;

const ALLOWED_TYPES = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

function createUniqueImageId() {
  const cryptoApi = globalThis.crypto;

  if (typeof cryptoApi?.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }

  if (typeof cryptoApi?.getRandomValues === "function") {
    const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (byte) =>
      byte.toString(16).padStart(2, "0")
    ).join("");
  }

  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

function mapProduct(product, sizes, images) {
  const primaryIndex = product.primary_image_index || 0;
  const mainImage = images[primaryIndex] || images[0];

  return {
    id: product.id,
    name: product.name,
    description: product.description || "",
    category: product.category,
    price: Number(product.price),
    status: product.status,
    sizes,
    stock: sizes.reduce((total, item) => total + item.stock, 0),
    availableStock: sizes.reduce((total, item) => total + item.availableStock, 0),
    images,
    primaryImageIndex: primaryIndex,
    image: mainImage?.preview || "/sneaker-placeholder.svg",
  };
}

export async function getCloudProducts() {
  const { data: products, error } = await supabase
    .from("products")
    .select("*")
    .order("created_at", { ascending: false });

  if (error) throw error;
  if (!products?.length) return [];

  const productIds = products.map((product) => product.id);

  const { data: sizeRows, error: sizeError } = await supabase
    .from("product_sizes")
    .select("product_id, size, stock, reserved_stock")
    .in("product_id", productIds);

  if (sizeError) throw sizeError;

  return Promise.all(
    products.map(async (product) => {
      const productSizes = (sizeRows || [])
        .filter((item) => item.product_id === product.id)
        .map(({ size, stock, reserved_stock }) => {
          const physicalStock = Number(stock);
          const reservedStock = Number(reserved_stock);

          return {
            size,
            stock: physicalStock,
            reservedStock,
            availableStock: Math.max(0, physicalStock - reservedStock),
          };
        });

      const imagePaths = product.image_paths || [];

      const images = await Promise.all(
        imagePaths.map(async (path) => {
          const { data, error: imageError } = await supabase.storage
            .from(BUCKET)
            .createSignedUrl(path, SIGNED_URL_SECONDS);

          if (imageError) {
            console.error("Could not create product image URL:", imageError);
            return {
              id: path,
              path,
              preview: "/sneaker-placeholder.svg",
            };
          }

          return {
            id: path,
            path,
            preview: data.signedUrl,
          };
        })
      );

      return mapProduct(product, productSizes, images);
    })
  );
}

export async function getCloudProductStock(productIds) {
  const ids = [...new Set((productIds || []).filter((id) => id != null))];

  if (ids.length === 0) return [];

  const { data, error } = await supabase
    .from("product_sizes")
    .select("product_id, size, stock, reserved_stock")
    .in("product_id", ids);

  if (error) throw error;

  return data || [];
}

const NETWORK_ERROR = /failed to fetch|networkerror|load failed|network request failed/i;

async function uploadProductPhoto(path, file) {
  const send = () => supabase.storage.from(BUCKET).upload(path, file, {
    contentType: file.type,
    upsert: false,
  });

  let { error } = await send();

  if (error && NETWORK_ERROR.test(error.message)) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    ({ error } = await send());

    // The first attempt reached storage even though its response was lost.
    if (error && String(error.statusCode) === "409") return;

    if (error && NETWORK_ERROR.test(error.message)) {
      throw new Error(`Photo storage could not be reached after two attempts. Check your connection, pause any ad or data blocker, then try again. (${error.message})`);
    }
  }

  if (error) throw error;
}

function createProductSaveError(stage, error) {
  const detail = error?.message || String(error || "Unknown error");
  const wrapped = new Error(`${stage}: ${detail}`);
  wrapped.stage = stage;
  wrapped.code = error?.code;
  wrapped.status = error?.status;
  wrapped.statusCode = error?.statusCode;
  wrapped.details = error?.details;
  wrapped.hint = error?.hint;
  wrapped.cause = error;
  return wrapped;
}

export async function saveCloudProduct(productData, existingProduct = null) {
  if (!productData.name?.trim()) throw new Error("Product name is required.");
  if (!Number.isFinite(Number(productData.price)) || Number(productData.price) <= 0) {
    throw new Error("Enter a valid product price.");
  }

  const images = productData.images || [];
  if (images.length > MAX_IMAGES) throw new Error("A maximum of five product photos is allowed.");

  for (const image of images) {
    if (!image.file) continue;
    if (!ALLOWED_TYPES[image.file.type]) throw new Error("Only JPG, PNG and WebP photos are supported.");
    if (image.file.size > MAX_FILE_SIZE) throw new Error("Each photo must be 5 MB or smaller.");
  }

  const sizes = productData.sizes || [];
  for (const item of sizes) {
    if (!Number.isInteger(Number(item.stock)) || Number(item.stock) < 0) {
      throw new Error("Invalid stock quantity.");
    }
  }

  let productId = existingProduct?.id ?? null;
  let createdProduct = false;
  let databaseSaveSucceeded = false;
  let stage = "Preparing product save";
  const uploadedPaths = [];
  const warnings = [];

  try {
    if (productId) {
      stage = "Checking the product still exists";
      const { data, error } = await supabase
        .from("products")
        .select("id")
        .eq("id", productId)
        .maybeSingle();

      if (error) throw error;
      if (!data) {
        throw new Error("This product no longer exists or is not available to your account. Nothing was saved. Reload the admin page to get the latest product list.");
      }
    }

    if (!productId) {
      stage = "Creating product record";
      const { data, error } = await supabase
        .from("products")
        .insert({
          name: productData.name.trim(),
          description: productData.description?.trim() || "",
          category: productData.category,
          price: Number(productData.price),
          status: "Draft",
          image_paths: [],
          primary_image_index: 0,
        })
        .select("id")
        .single();

      if (error) throw error;
      productId = data.id;
      createdProduct = true;
    }

    const imagePaths = [];

    for (const image of images) {
      if (image.file) {
        const extension = ALLOWED_TYPES[image.file.type];
        const path = `${productId}/${createUniqueImageId()}.${extension}`;
        stage = `Uploading photo "${image.file.name || "selected photo"}"`;

        await uploadProductPhoto(path, image.file);
        uploadedPaths.push(path);
        imagePaths.push(path);
      } else if (image.path) {
        imagePaths.push(image.path);
      }
    }

    const primaryIndex = imagePaths.length
      ? Math.min(Number(productData.primaryImageIndex) || 0, imagePaths.length - 1)
      : 0;

    stage = "Saving product details and size stock";
    const { error: saveError } = await supabase.rpc("save_store_product", {
      p_product_id: productId,
      p_name: productData.name.trim(),
      p_description: productData.description?.trim() || "",
      p_category: productData.category,
      p_price: Number(productData.price),
      p_image_paths: imagePaths,
      p_primary_image_index: primaryIndex,
      p_sizes: sizes.map((item) => ({ size: String(item.size), stock: Number(item.stock) })),
    });

    if (saveError) throw saveError;
    databaseSaveSucceeded = true;

    let savedSizes;
    stage = "Refreshing saved inventory";

    try {
      const { data, error } = await supabase
        .from("product_sizes")
        .select("size, stock, reserved_stock")
        .eq("product_id", productId);

      if (error) throw error;

      savedSizes = (data || []).map((item) => {
        const stock = Number(item.stock);
        const reservedStock = Number(item.reserved_stock);
        return {
          size: item.size,
          stock,
          reservedStock,
          availableStock: Math.max(0, stock - reservedStock),
        };
      });
    } catch (error) {
      console.error("Product saved, but inventory refresh failed:", error);
      warnings.push(`The product was saved, but live inventory could not be refreshed. Displayed reserved and available stock figures may be outdated. Reload the admin inventory before relying on them. ${error.message || error}`);

      savedSizes = sizes.map((item) => {
        const stock = Number(item.stock);
        const reservedStock = Number(
          existingProduct?.sizes?.find((saved) => String(saved.size) === String(item.size))?.reservedStock ?? 0
        );
        return {
          size: String(item.size),
          stock,
          reservedStock,
          availableStock: Math.max(0, stock - reservedStock),
        };
      });
    }

    const previousPaths = existingProduct?.images?.map((image) => image.path).filter(Boolean) || [];
    const removedPaths = previousPaths.filter((path) => !imagePaths.includes(path));

    if (removedPaths.length) {
      try {
        const { error } = await supabase.storage.from(BUCKET).remove(removedPaths);
        if (error) throw error;
      } catch (error) {
        console.error("Product saved, but old photos could not be removed:", error);
        warnings.push(`The product was saved, but ${removedPaths.length} old photo(s) could not be removed. ${error.message || error}`);
      }
    }

    const savedImages = await Promise.all(imagePaths.map(async (path) => {
      try {
        const { data, error } = await supabase.storage
          .from(BUCKET)
          .createSignedUrl(path, SIGNED_URL_SECONDS);

        if (error) throw error;
        if (!data?.signedUrl) throw new Error("No signed preview URL was returned.");

        return { id: path, path, preview: data.signedUrl };
      } catch (error) {
        console.error("Product saved, but photo preview could not be created:", error);
        warnings.push(`A product photo preview could not be loaded. ${error.message || error}`);
        return { id: path, path, preview: "/sneaker-placeholder.svg" };
      }
    }));

    const savedProduct = mapProduct(
      {
        id: productId,
        name: productData.name.trim(),
        description: productData.description?.trim() || "",
        category: productData.category,
        price: Number(productData.price),
        status: existingProduct?.status || "Draft",
        primary_image_index: primaryIndex,
      },
      savedSizes,
      savedImages
    );

    return { product: savedProduct, warnings };
  } catch (error) {
    const cleanupProblems = [];

    if (!databaseSaveSucceeded) {
      if (uploadedPaths.length) {
        try {
          const { error: cleanupError } = await supabase.storage.from(BUCKET).remove(uploadedPaths);
          if (cleanupError) throw cleanupError;
        } catch (cleanupError) {
          console.error("Uploaded photo cleanup failed:", cleanupError);
          cleanupProblems.push(`Uploaded photo cleanup failed: ${cleanupError.message || cleanupError}`);
        }
      }

      if (createdProduct && productId) {
        try {
          const { error: deleteError } = await supabase.from("products").delete().eq("id", productId);
          if (deleteError) throw deleteError;
        } catch (deleteError) {
          console.error("Draft product cleanup failed:", deleteError);
          cleanupProblems.push(`Draft product cleanup failed: ${deleteError.message || deleteError}`);
        }
      }
    }

    const wrapped = createProductSaveError(stage, error);
    if (cleanupProblems.length) wrapped.message += ` Cleanup warning: ${cleanupProblems.join("; ")}`;
    throw wrapped;
  }
}

export async function updateCloudProductStatus(productId, status) {
  if (!["Draft", "Published"].includes(status)) {
    throw new Error("Invalid product status.");
  }

  const { error } = await supabase
    .from("products")
    .update({
      status,
      updated_at: new Date().toISOString(),
    })
    .eq("id", productId);

  if (error) throw error;
}

export async function deleteCloudProduct(productId) {
  const { data: product, error: fetchError } = await supabase
    .from("products")
    .select("image_paths")
    .eq("id", productId)
    .single();

  if (fetchError) throw fetchError;

  const { error } = await supabase
    .from("products")
    .delete()
    .eq("id", productId);

  if (error) throw error;

  const imagePaths = product.image_paths || [];

  if (imagePaths.length > 0) {
    const { error: storageError } = await supabase.storage
      .from(BUCKET)
      .remove(imagePaths);

    if (storageError) {
      console.error("Product deleted, but some photos remain:", storageError);
    }
  }
}
