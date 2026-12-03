import { useState, useEffect } from "react";
import { getCloudProducts } from "./lib/cloudProducts";
import { getCachedProducts, cacheProducts } from "./lib/productStore";

import {
  Search,
  ShoppingBag,
  Menu,
  ArrowRight,
  ArrowUpRight,
  Truck,
  ShieldCheck,
  RefreshCw,
  ChevronRight,
  Heart,
} from "lucide-react";
import "./App.css";

const fallbackProducts = [];

const formatPrice = (price) =>
  `KSh ${price.toLocaleString("en-KE")}`;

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

  const [productRouteId, setProductRouteId] = useState(() => {
    const match = window.location.pathname.match(/^\/product\/(\d+)\/?$/);
    return match ? match[1] : null;
  });
  const [selectedGalleryImage, setSelectedGalleryImage] = useState(0);
  const [selectedSize, setSelectedSize] = useState("");
  const [selectedQuantity, setSelectedQuantity] = useState(1);
  const [cart, setCart] = useState([]);
  const [wishlist, setWishlist] = useState([]);
  const [cartOpen, setCartOpen] = useState(false);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [orderPlaced, setOrderPlaced] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("all");
  const [priceRange, setPriceRange] = useState("all");

  const selectedProduct = products.find(
    (product) => String(product.id) === productRouteId
  );

  useEffect(() => {
    const handleHistoryChange = () => {
      const match = window.location.pathname.match(/^\/product\/(\d+)\/?$/);
      setProductRouteId(match ? match[1] : null);
    };

    window.addEventListener("popstate", handleHistoryChange);
    return () => window.removeEventListener("popstate", handleHistoryChange);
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

  return (
    <div className="store">
      <div className="announcement">
        <p>FRESH STEPS. EVERY DAY. &nbsp; | &nbsp; WELCOME TO SNEAKERSHUB 254</p>
      </div>

      <header className="navbar">
        <a href="#" className="brand">
          sneakers<span>Hub</span><small>254</small>
        </a>

        <nav className="nav-links">
          <a href="#home">Home</a>
          <a href="#shop">Shop all</a>
          <a href="#categories">Collections</a>
          <a href="#about">About us</a>
        </nav>

        <div className="nav-actions">
          <button aria-label="Search"><Search size={20} /></button>
          <button aria-label={`Shopping bag (${cart.length} items)`} onClick={() => setCartOpen(true)}><ShoppingBag size={20} /><span className="cart-count">{cart.reduce((total, item) => total + item.quantity, 0)}</span></button>
          <button className="mobile-menu" aria-label="Menu"><Menu size={22} /></button>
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
                  <span>{selectedProduct.sizes?.filter((item) => Number(item.stock) > 0).length || 0} sizes available</span>
                </div>

                <div className="size-options">
                  {(selectedProduct.sizes || []).map((item) => (
                    <button
                      key={item.size}
                      type="button"
                      className={String(selectedSize) === String(item.size) ? "selected" : ""}
                      disabled={Number(item.stock) <= 0}
                      onClick={() => {
                        setSelectedSize(String(item.size));
                        setSelectedQuantity(1);
                      }}
                      aria-label={`Size ${item.size}, ${item.stock} in stock`}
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
                      )?.stock || 0);
                      setSelectedQuantity((quantity) => Math.min(sizeStock, quantity + 1));
                    }}
                    disabled={!selectedSize || selectedQuantity >= Number(selectedProduct.sizes?.find(
                      (item) => String(item.size) === String(selectedSize)
                    )?.stock || 0)}
                    aria-label="Increase quantity"
                  >+</button>
                </div>

                <div className="product-delivery-note">
                  <Truck size={18} />
                  <span>Delivery available across Kenya. Charges confirmed at checkout.</span>
                </div>

                <button
                  className="primary-button product-page-add"
                  disabled={!selectedSize}
                  onClick={() => {
                    const sizeStock = Number(selectedProduct.sizes?.find(
                      (item) => String(item.size) === String(selectedSize)
                    )?.stock || 0);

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
          <div><Truck size={21} /><span>Delivery across Kenya</span></div>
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

      {cartOpen && (
        <div className="cart-drawer-overlay" onClick={() => setCartOpen(false)}>
          <aside className="cart-drawer" onClick={(event) => event.stopPropagation()}>
            <div className="cart-header">
              <h2>Your shopping bag ({cart.reduce((total, item) => total + item.quantity, 0)})</h2>
              <button onClick={() => setCartOpen(false)} aria-label="Close shopping bag">×</button>
            </div>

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
                  {cart.map((item, index) => (
                    <div className="cart-item" key={`${item.id}-${item.size}-${index}`}>
                      <img src={item.image} alt={item.name} />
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
                            onClick={() => setCart((items) => items.map((entry, i) =>
                              i === index ? { ...entry, quantity: entry.quantity + 1 } : entry
                            ))}
                          >+</button>
                        </div>
                        <button className="cart-remove" onClick={() => setCart((items) => items.filter((_, i) => i !== index))}>Remove</button>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="cart-footer">
                  <div className="cart-subtotal">
                    <span>Subtotal</span>
                    <strong>{formatPrice(cart.reduce((total, item) => total + item.price * item.quantity, 0))}</strong>
                  </div>
                  <p>Delivery charges are calculated at checkout.</p>
                  <button className="primary-button cart-checkout" onClick={() => {
                    setCartOpen(false);
                    setCheckoutOpen(true);
                    setOrderPlaced(false);
                  }}>Continue to checkout</button>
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
                <p>This is a demo confirmation. No payment has been made.</p>
                <button className="primary-button" onClick={() => {
                  setCart([]);
                  setCheckoutOpen(false);
                  setOrderPlaced(false);
                }}>Return to store</button>
              </div>
            ) : (
              <>
                <h1>Checkout</h1>
                <div className="checkout-layout">
                  <form className="checkout-form" onSubmit={(event) => {
                    event.preventDefault();
                    setOrderPlaced(true);
                  }}>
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
                      <p className="demo-payment-note">Demo only. No M-Pesa payment request will be sent.</p>
                    </section>

                    <button className="primary-button place-order" type="submit">Place demo order</button>
                  </form>

                  <aside className="checkout-summary">
                    <h2>Your order</h2>
                    {cart.map((item, index) => (
                      <div className="checkout-summary-item" key={`${item.id}-${item.size}-${index}`}>
                        <img src={item.image} alt={item.name} />
                        <div><strong>{item.name}</strong><span>Size {item.size} · Qty {item.quantity}</span></div>
                        <strong>{formatPrice(item.price * item.quantity)}</strong>
                      </div>
                    ))}
                    <div className="checkout-total">
                      <span>Subtotal</span>
                      <strong>{formatPrice(cart.reduce((total, item) => total + item.price * item.quantity, 0))}</strong>
                    </div>
                    <p>Delivery fee will be confirmed before a real order is paid.</p>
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
