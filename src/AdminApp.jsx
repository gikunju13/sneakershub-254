import { useState, useEffect } from "react";
import { getCloudProducts, saveCloudProduct, updateCloudProductStatus, deleteCloudProduct } from "./lib/cloudProducts";
import { supabase } from "./lib/supabase";
import {
  LayoutDashboard,
  Package,
  ShoppingCart,
  Users,
  Settings,
  Search,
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

function AdminDashboard({ onSignOut }) {
  const [products, setProducts] = useState([]);
  const [productsLoading, setProductsLoading] = useState(true);
  const [productSaving, setProductSaving] = useState(false);
  const [activePage, setActivePage] = useState("Overview");
  const [showForm, setShowForm] = useState(false);
  const [editingProductId, setEditingProductId] = useState(null);
  const [productImages, setProductImages] = useState([]);
  const [primaryImageIndex, setPrimaryImageIndex] = useState(0);
  const [mobileMenu, setMobileMenu] = useState(false);
  const [search, setSearch] = useState("");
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
          alert("Could not load products from the cloud. Please refresh and try again.");
        }
      } finally {
        if (active) {
          setProductsLoading(false);
        }
      }
    }

    loadCloudCatalogue();

    return () => {
      active = false;
    };
  }, []);

  function handleImageUpload(event) {
    const files = Array.from(event.target.files || []);
    const allowedTypes = ["image/jpeg", "image/png", "image/webp"];
    const remainingSlots = 5 - productImages.length;

    if (remainingSlots <= 0) {
      alert("You can upload a maximum of 5 photos.");
      event.target.value = "";
      return;
    }

    const acceptedFiles = files.slice(0, remainingSlots);
    const validImages = [];

    acceptedFiles.forEach((file) => {
      if (!allowedTypes.includes(file.type)) {
        alert(`${file.name} is not a supported image. Use JPG, PNG or WebP.`);
        return;
      }

      if (file.size > 5 * 1024 * 1024) {
        alert(`${file.name} exceeds the 5 MB limit.`);
        return;
      }

      validImages.push({
        id: `${file.name}-${file.lastModified}-${Math.random()}`,
        file,
        preview: URL.createObjectURL(file),
      });
    });

    setProductImages((current) => [...current, ...validImages]);
    event.target.value = "";
  }

  function moveProductImage(index, direction) {
    const targetIndex = index + direction;

    if (targetIndex < 0 || targetIndex >= productImages.length) return;

    setProductImages((current) => {
      const updated = [...current];
      [updated[index], updated[targetIndex]] = [
        updated[targetIndex],
        updated[index],
      ];
      return updated;
    });

    setPrimaryImageIndex((current) => {
      if (current === index) return targetIndex;
      if (current === targetIndex) return index;
      return current;
    });
  }

  function removeProductImage(imageId) {
    setProductImages((current) => {
      const imageIndex = current.findIndex((image) => image.id === imageId);
      const updated = current.filter((image) => image.id !== imageId);

      if (imageIndex === primaryImageIndex) {
        setPrimaryImageIndex(0);
      } else if (imageIndex < primaryImageIndex) {
        setPrimaryImageIndex((index) => Math.max(0, index - 1));
      }

      return updated;
    });
  }

  const filteredProducts = products.filter((product) =>
    product.name.toLowerCase().includes(search.toLowerCase())
  );

  async function addProduct(event) {
    event.preventDefault();
    if (productSaving) return;

    const availableSizes = Object.entries(newProduct.sizeStock)
      .filter(([, quantity]) => quantity !== "" && Number(quantity) > 0)
      .map(([size, quantity]) => ({
        size,
        stock: Number(quantity),
      }));

    if (!newProduct.name.trim() || !newProduct.price || availableSizes.length === 0) {
      return;
    }

    const totalStock = availableSizes.reduce(
      (sum, item) => sum + item.stock,
      0
    );

    const existingProduct = products.find(
      (product) => product.id === editingProductId
    );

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

    setProductSaving(true);

    try {
      const savedProduct = await saveCloudProduct(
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
    } catch (error) {
      console.error("Could not save cloud product:", error);
      alert(error.message || "The product could not be saved. Please try again.");
      return;
    } finally {
      setProductSaving(false);
    }

    setEditingProductId(null);
    setProductImages([]);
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

    setShowForm(false);
    setActivePage("Products");
  }

  function openEdit(product) {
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
    setProductImages(product.images || []);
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
    } catch (error) {
      console.error("Could not update product status:", error);
      alert("Could not update the product status.");
    }
  }

  async function deleteProduct(productId) {
    const confirmed = window.confirm(
      "Are you sure you want to delete this product?"
    );

    if (!confirmed) return;

    try {
      await deleteCloudProduct(productId);
      setProducts((current) =>
        current.filter((product) => product.id !== productId)
      );
    } catch (error) {
      console.error("Could not delete product:", error);
      alert("Could not delete the product.");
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

      <aside className={`admin-sidebar ${mobileMenu ? "admin-sidebar-open" : ""}`}>
        <div className="admin-brand">
          <span>sneakers<span>Hub</span><small>254</small></span>
          <button className="admin-mobile-close" onClick={() => setMobileMenu(false)}>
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
          <button className="admin-menu-button" onClick={() => setMobileMenu(true)}>
            <Menu size={22} />
          </button>
          <div className="admin-breadcrumb">Store / <strong>{activePage}</strong></div>
          <div className="admin-top-actions">
            <span className="admin-demo-label">DEMO MODE</span>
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
              <button className="admin-primary-button" onClick={() => setShowForm(true)}>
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
                <div className="admin-stat-card">
                  <span>Published products</span>
                  <Package size={20} />
                  <strong>{publishedCount}</strong>
                  <small>Visible in your storefront</small>
                </div>
                <div className="admin-stat-card">
                  <span>Total stock</span>
                  <TrendingUp size={20} />
                  <strong>{totalStock}</strong>
                  <small>Pairs across your catalogue</small>
                </div>
                <div className="admin-stat-card">
                  <span>Draft products</span>
                  <ShoppingCart size={20} />
                  <strong>{draftCount}</strong>
                  <small>Not visible to customers</small>
                </div>
                <div className="admin-stat-card">
                  <span>Out of stock</span>
                  <Wallet size={20} />
                  <strong>{outOfStockCount}</strong>
                  <small>Products needing restock</small>
                </div>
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
                  onToggleStatus={toggleProductStatus}
                  onDelete={deleteProduct}
                />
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
                onToggleStatus={toggleProductStatus}
                onDelete={deleteProduct}
              />
            </section>
          )}

          {activePage !== "Overview" && activePage !== "Products" && (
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

      {showForm && (
        <div className="admin-form-backdrop" onClick={() => !productSaving && setShowForm(false)}>
          <form className="admin-product-form" onSubmit={addProduct} onClick={(event) => event.stopPropagation()}>
            <div className="admin-form-heading">
              <div>
                <span className="admin-eyebrow">CATALOGUE MANAGEMENT</span>
                <h2>{editingProductId !== null ? "Edit product" : "Add a product"}</h2>
              </div>
              <button type="button" onClick={() => setShowForm(false)} disabled={productSaving}><X size={21} /></button>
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
                    disabled={productImages.length >= 5}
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
                      {primaryImageIndex === index && (
                        <span className="admin-primary-photo-label">Main photo</span>
                      )}
                      <div className="admin-photo-actions">
                        <button
                          type="button"
                          onClick={() => moveProductImage(index, -1)}
                          disabled={index === 0}
                          aria-label="Move photo left"
                        >
                          <ChevronLeft size={15} />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveProductImage(index, 1)}
                          disabled={index === productImages.length - 1}
                          aria-label="Move photo right"
                        >
                          <ChevronRight size={15} />
                        </button>
                        <button
                          type="button"
                          onClick={() => setPrimaryImageIndex(index)}
                          disabled={primaryImageIndex === index}
                        >
                          {primaryImageIndex === index ? "Main photo" : "Set as main"}
                        </button>
                        <button
                          type="button"
                          onClick={() => removeProductImage(image.id)}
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
                onChange={(event) => setNewProduct({ ...newProduct, name: event.target.value })}
                placeholder="e.g. Everyday Runner"
              />
            </label>

            <label>
              Product description
              <textarea
                rows={4}
                value={newProduct.description}
                onChange={(event) => setNewProduct({ ...newProduct, description: event.target.value })}
                placeholder="Describe the sneaker, its style, comfort and features..."
              />
            </label>

            <label>
              Category
              <select
                value={newProduct.category}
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
              <button type="button" onClick={() => setShowForm(false)} disabled={productSaving}>Cancel</button>
              <button type="submit" className="admin-primary-button" disabled={productSaving}>
                {productSaving ? "Saving..." : editingProductId !== null ? "Save changes" : "Add draft product"}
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
      setAuthChecking(false);
    });

    supabase.auth.getSession().then(({ data, error }) => {
      if (!active) return;

      if (error) {
        setAuthError(error.message);
      }

      setSession(data?.session || null);
      setAuthChecking(false);
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (recoveryMode) {
      setRoleChecking(false);
      return;
    }

    if (!session?.user?.id) {
      setIsAdmin(false);
      setRoleChecking(false);
      return;
    }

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
    return <AdminDashboard onSignOut={handleSignOut} />;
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

function ProductTable({ products, onEdit, onToggleStatus, onDelete }) {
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
                  <button type="button" onClick={() => onEdit(product)}>Edit</button>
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
