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

export async function saveCloudProduct(productData, existingProduct = null) {
  if (!productData.name?.trim()) {
    throw new Error("Product name is required.");
  }

  if (!Number.isFinite(Number(productData.price)) || Number(productData.price) <= 0) {
    throw new Error("Enter a valid product price.");
  }

  const images = productData.images || [];

  if (images.length > MAX_IMAGES) {
    throw new Error("A maximum of five product photos is allowed.");
  }

  for (const image of images) {
    if (!image.file) continue;

    if (!ALLOWED_TYPES[image.file.type]) {
      throw new Error("Only JPG, PNG and WebP photos are supported.");
    }

    if (image.file.size > MAX_FILE_SIZE) {
      throw new Error("Each photo must be 5 MB or smaller.");
    }
  }

  const sizes = productData.sizes || [];

  for (const item of sizes) {
    if (
      !Number.isInteger(Number(item.stock)) ||
      Number(item.stock) < 0
    ) {
      throw new Error("Invalid stock quantity.");
    }
  }

  let productId = existingProduct?.id ?? null;
  let createdProduct = false;
  let databaseSaveSucceeded = false;
  const uploadedPaths = [];

  try {
    if (!productId) {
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
        const path = `${productId}/${crypto.randomUUID()}.${extension}`;

        const { error } = await supabase.storage
          .from(BUCKET)
          .upload(path, image.file, {
            contentType: image.file.type,
            upsert: false,
          });

        if (error) throw error;

        uploadedPaths.push(path);
        imagePaths.push(path);
      } else if (image.path) {
        imagePaths.push(image.path);
      }
    }

    const primaryIndex = imagePaths.length > 0
      ? Math.min(
          Number(productData.primaryImageIndex) || 0,
          imagePaths.length - 1
        )
      : 0;

    const { error: saveError } = await supabase.rpc(
      "save_store_product",
      {
        p_product_id: productId,
        p_name: productData.name.trim(),
        p_description: productData.description?.trim() || "",
        p_category: productData.category,
        p_price: Number(productData.price),
        p_image_paths: imagePaths,
        p_primary_image_index: primaryIndex,
        p_sizes: sizes.map((item) => ({
          size: String(item.size),
          stock: Number(item.stock),
        })),
      }
    );

    if (saveError) throw saveError;

    databaseSaveSucceeded = true;

    const { data: savedSizeRows, error: savedSizesError } = await supabase
      .from("product_sizes")
      .select("size, stock, reserved_stock")
      .eq("product_id", productId);

    if (savedSizesError) throw savedSizesError;

    const savedSizes = (savedSizeRows || []).map((item) => {
      const physicalStock = Number(item.stock);
      const reservedStock = Number(item.reserved_stock);

      return {
        size: item.size,
        stock: physicalStock,
        reservedStock,
        availableStock: Math.max(0, physicalStock - reservedStock),
      };
    });

    const previousPaths = existingProduct?.images
      ?.map((image) => image.path)
      .filter(Boolean) || [];

    const removedPaths = previousPaths.filter(
      (path) => !imagePaths.includes(path)
    );

    if (removedPaths.length > 0) {
      const { error: cleanupError } = await supabase.storage
        .from(BUCKET)
        .remove(removedPaths);

      if (cleanupError) {
        console.error("Could not remove old product photos:", cleanupError);
      }
    }

    const savedImages = await Promise.all(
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

    return savedProduct;
  } catch (error) {
    if (!databaseSaveSucceeded) {
      if (uploadedPaths.length > 0) {
        const { error: cleanupError } = await supabase.storage
          .from(BUCKET)
          .remove(uploadedPaths);

        if (cleanupError) {
          console.error("Could not clean up uploaded product photos:", cleanupError);
        }
      }

      if (createdProduct && productId) {
        const { error: deleteError } = await supabase
          .from("products")
          .delete()
          .eq("id", productId);

        if (deleteError) {
          console.error("Could not clean up the new product:", deleteError);
        }
      }
    }

    throw error;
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
