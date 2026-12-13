import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { mpesaCodeError, normalizeMpesaCode } from "./mpesa";
import { ApiError, apiRequest } from "./api/client";
import { can } from "./permissions";
import { notify } from "./toast";
import { enqueueSale, setSyncedHandler } from "./salesOutbox";
import { readOfflineCache, saveOfflineCache } from "./offlineCache";
import { hasModule } from "./modules";
import ReceiptModal, { type ReceiptData } from "./ReceiptModal";
import { Banknote, Camera, CreditCard, Globe, Landmark, Minus, PauseCircle, Play, Plus, Printer, ReceiptText, RefreshCw, Search, ShoppingBag, Smartphone, Trash2 } from "lucide-react";
import { checkName, checkPhone, cleanName, cleanPhone, PHONE_PROPS } from "./validation";
import { money, plainAmount } from "./money";
import { centsToNumber, computeVat, type VatSettings } from "./vatMath";
import PesapalCheckoutPanel, { type PesapalRequest } from "./integrations/PesapalCheckoutPanel";
import MpesaStkPanel, { type StkMode, type StkRequest } from "./integrations/MpesaStkPanel";
import "./integrations/integrations.css";
import { newId } from "./newId";
import { applyOffers, levelExtraCents, packOffers, type Offer, type Pack } from "./promotions";
import "./pos-premium.css";
import BarcodeScanner, { type ScanFeedback } from "./BarcodeScanner";
import { DispensingForm, emptyDispensing, loadRxProducts } from "./PharmacyWorkspace";

type Product = {
  id: string;
  name: string;
  sku: string | null;
  barcode?: string | null;
  sellingPrice: number | string;
  stockQuantity: number | string;
  unitOfMeasure: string;
  categoryId?: string | null;
  categoryName?: string | null;
  isActive: boolean;
  taxClass?: string;
  isAlcohol?: boolean;
  /** false for dishes, drinks made on order, services and memberships: no stock to run out of. */
  tracksStock?: boolean;
};

const NO_STOCK_LIMIT = 1_000_000;

type CartItem = {
  product: Product;
  quantity: number;
};



/** Sold by weight or volume (kg, litres...): the till accepts decimals like 0.750. Pieces stay whole numbers. */
export function isWeighed(unit: string | null | undefined): boolean {
  return /^\s*(kg|kgs|kilo|kilos|kilogram|kilograms|g|gm|gram|grams|l|ltr|litre|litres|liter|liters|ml|m|metre|metres|meter|meters)\s*$/i.test(unit ?? "");
}
const round3 = (n: number) => Math.round(n * 1000) / 1000;

type ParkedSale = { id: string; at: number; customerId: string; notes: string; discount: string; lines: { productId: string; quantity: number }[] };

type PosCustomer = { id: string; name: string; phone: string | null; taxNumber?: string | null; shaMemberNo?: string | null; creditLimit?: string; balance?: string };

export default function PointOfSaleWorkspace() {
  const [customers, setCustomers] = useState<PosCustomer[]>([]);
  const [customerId, setCustomerId] = useState("");
  const [customerSearch, setCustomerSearch] = useState("");
  const [addingCustomer, setAddingCustomer] = useState(false);
  const [newCustomer, setNewCustomer] = useState({ name: "", phone: "" });
  const [customerBusy, setCustomerBusy] = useState(false);
  const [products, setProducts] = useState<Product[]>([]);
  const [cart, setCart] = useState<CartItem[]>([]);
  // Offers running today (multi-buy, price breaks). A copy is kept on this device so they still apply offline.
  const [packs, setPacks] = useState<Pack[]>(() => { if (!hasModule("supermarket")) return []; try { return JSON.parse(localStorage.getItem(`pos_packs_${sessionStorage.getItem("pos_business_id") ?? ""}`) ?? "[]") as Pack[]; } catch { return []; } });
  const [offers, setOffers] = useState<Offer[]>(() => { if (!hasModule("supermarket")) return []; try { return JSON.parse(localStorage.getItem(`pos_offers_${sessionStorage.getItem("pos_business_id") ?? ""}`) ?? "[]") as Offer[]; } catch { return []; } });
  const parkKey = `pos_parked_${sessionStorage.getItem("pos_business_id") ?? ""}`;
  const [parked, setParked] = useState<ParkedSale[]>(() => { try { return JSON.parse(localStorage.getItem(parkKey) ?? "[]") as ParkedSale[]; } catch { return []; } });
  const saveParked = (list: ParkedSale[]) => { setParked(list); try { localStorage.setItem(parkKey, JSON.stringify(list)); } catch { /* storage blocked: parked sales last until the page closes */ } };
  const [selectedProductId, setSelectedProductId] = useState("");
  const [productSearch, setProductSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
 const [discount, setDiscount] = useState("0");
  const [tax, setTax] = useState("0");
  const [amountPaid, setAmountPaid] = useState("0");
  const [amountPaidManuallyEdited, setAmountPaidManuallyEdited] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState("cash");
  const [mpesaCode, setMpesaCode] = useState("");
  // "Send request to phone": only offered when the business has M-PESA enabled and this till is online.
  const [mpesaOn, setMpesaOn] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  const [stkMode, setStkMode] = useState<StkMode>("phone");
  const [stkRequest, setStkRequest] = useState<StkRequest | null>(null);
  // Pesapal hosted checkout: same rule as M-PESA, only offered when enabled (and registered) and this till is online.
  const [pesapalOn, setPesapalOn] = useState(false);
  const [pspRequest, setPspRequest] = useState<PesapalRequest | null>(null);
  const [notes, setNotes] = useState("");
  const [disp, setDisp] = useState(emptyDispensing);
  const [scanning, setScanning] = useState(false);
  const [shaOn, setShaOn] = useState(false);
  const [shaCover, setShaCover] = useState("");
  const [rxMap, setRxMap] = useState<Map<string, boolean>>(new Map());
  const [loyalty, setLoyalty] = useState<{ enabled: boolean; spendPerPoint: number; pointValue: number } | null>(null);
  const [customerPoints, setCustomerPoints] = useState(0);
  const [levelPrices, setLevelPrices] = useState<Record<string, string>>({});
  const [levelName, setLevelName] = useState("");
  // Wines & spirits pack: the rules for alcohol on this sale.
  const [liquor, setLiquor] = useState<{ ageCheck: boolean; minAge: number; hoursMode: string; openTime: string; closeTime: string; insideHours: boolean; licenceDaysLeft: number | null } | null>(null);
  const [ageConfirmed, setAgeConfirmed] = useState(false);
  const [sites, setSites] = useState<{ id: string; name: string; creditLimit: string; owed: string }[]>([]);
  const [siteId, setSiteId] = useState("");
  const [stylists, setStylists] = useState<{ id: string; name: string }[]>([]);
  const [emptyTypes, setEmptyTypes] = useState<{ id: string; name: string; depositAmount: string }[]>([]);
  const [emptiesBack, setEmptiesBack] = useState<Record<string, string>>({});
  const [stylistId, setStylistId] = useState("");
  const [tip, setTip] = useState("");
  const hasAlcohol = cart.some((c) => c.product.isAlcohol);
  useEffect(() => { if (!hasAlcohol) setAgeConfirmed(false); }, [hasAlcohol]);
  const outsideHours = !!liquor && liquor.hoursMode !== "off" && !liquor.insideHours;
  const hoursBlocked = outsideHours && liquor!.hoursMode === "block" && !can("liquor.override_hours");
  const [redeemInput, setRedeemInput] = useState("");
  const [layby, setLayby] = useState(false);
  const [laybyDue, setLaybyDue] = useState("");
  const [moreOpen, setMoreOpen] = useState(false);
  const [customerOpen, setCustomerOpen] = useState(false);
  const payRef = useRef<HTMLFormElement | null>(null);
  const [payVisible, setPayVisible] = useState(false);
  const [channel, setChannel] = useState("walk_in");
  const [loading, setLoading] = useState(true);
  const saving = false; // saving happens in the background now (salesOutbox); the till never waits
  // VAT is worked out by the server, so the cashier sees exactly what will be recorded.
  const [vat, setVat] = useState<VatSettings | null>(null);
  const [vatPreview, setVatPreview] = useState<{ tax: number; total: number } | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const lastKeyRef = useRef<string | null>(null);
  // Messages are floating toasts, not elements in the page. An empty string means "clear", so old call sites still read naturally.
  const setError = (text: string) => { if (text) notify.error(text); };
  const setMessage = (text: string) => { if (text) notify.success(text); };
  const [lastReceipt, setLastReceipt] = useState<ReceiptData | null>(null);
  const [showReceipt, setShowReceipt] = useState(false);
  const searchRef = useRef<HTMLInputElement | null>(null);

  const token = sessionStorage.getItem("pos_token") ?? "";
  const businessId = sessionStorage.getItem("pos_business_id") ?? "";

  const loadProducts = useCallback(async () => {
    if (!token || !businessId) {
      setError("Your login or selected business is missing. Please sign in again.");
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const response = await apiRequest<Product[]>("/products", {
        token,
        businessId,
      });
      // Show what THIS branch holds, not the business-wide total.
      const held = new Map<string, number>();
      try {
        const stock = await apiRequest<{ branchId: string; productId: string; quantity: number | string }[]>("/branches/stock?current=1", { token, businessId });
        for (const row of stock.data ?? []) held.set(row.productId, (held.get(row.productId) ?? 0) + Number(row.quantity));
      } catch {
        /* older server: fall back to the product totals */
        for (const p of response.data ?? []) held.set(p.id, Number(p.stockQuantity));
      }
      const fresh = (response.data ?? []).filter((product) => product.isActive).map((p) => ({ ...p, stockQuantity: p.tracksStock === false ? NO_STOCK_LIMIT : held.get(p.id) ?? 0 }));
      setProducts(fresh);
      saveOfflineCache(businessId, { products: fresh });
      setSelectedProductId((current) =>
        current || (response.data ?? []).find((product) => product.isActive)?.id || ""
      );
      setError("");
    } catch (err) {
      // No connection (not a refusal from the server): carry on with the copy saved on this device.
      const saved = !(err instanceof ApiError) ? readOfflineCache<Product, PosCustomer>(businessId) : null;
      if (saved?.products) {
        setProducts(saved.products);
        setSelectedProductId((current) => current || saved.products?.[0]?.id || "");
        notify.info(`You're offline. Showing the prices and stock saved on this device (${new Date(saved.savedAt).toLocaleString()}). Sales are kept and sent when you're back online.`);
      } else {
        setError(err instanceof Error ? err.message : "Could not load products.");
      }
    } finally {
      setLoading(false);
    }
  }, [token, businessId]);

  useEffect(() => {
    const token = sessionStorage.getItem("pos_token"), biz = sessionStorage.getItem("pos_business_id");
    if (!hasModule("supermarket")) { setOffers([]); setPacks([]); return; }
    if (!token || !biz || !navigator.onLine) return;
    apiRequest<Offer[]>("/promotions/active", { token, businessId: biz })
      .then((r) => { const list = r.data ?? []; setOffers(list); try { localStorage.setItem(`pos_offers_${biz}`, JSON.stringify(list)); } catch { /* storage blocked */ } })
      .catch(() => { /* keep the copy saved on this device */ });
    apiRequest<Pack[]>("/packs/active", { token, businessId: biz })
      .then((r) => { const list = r.data ?? []; setPacks(list); try { localStorage.setItem(`pos_packs_${biz}`, JSON.stringify(list)); } catch { /* storage blocked */ } })
      .catch(() => { /* keep the copy saved on this device */ });
  }, []);

  useEffect(() => {
    void loadProducts();
  }, [loadProducts]);

  const subtotal = useMemo(
    () =>
      cart.reduce(
        (sum, item) =>
          sum + Number(item.product.sellingPrice) * item.quantity,
        0
      ),
    [cart]
  );

  const loadCustomers = useCallback(async () => {
    if (!token || !businessId || !can("customers.view")) return;
    try {
      const response = await apiRequest<PosCustomer[]>("/customers", { token, businessId });
      setCustomers(response.data ?? []);
      saveOfflineCache(businessId, { customers: response.data ?? [] });
    } catch (err) {
      // Offline: use the saved names; walk-in customers always work.
      const saved = !(err instanceof ApiError) ? readOfflineCache<Product, PosCustomer>(businessId) : null;
      if (saved?.customers) setCustomers(saved.customers);
    }
  }, [token, businessId]);
  useEffect(() => { void loadCustomers(); }, [loadCustomers]);
  // Choosing a customer while SHA is ticked fills in their saved name and SHA number (only into empty boxes).
  useEffect(() => {
    if (!shaOn || !customerId) return;
    const c = customers.find((x) => x.id === customerId);
    if (!c) return;
    setDisp((d) => ({ ...d, patientName: d.patientName || c.name, shaMemberNo: d.shaMemberNo || c.shaMemberNo || "" }));
  }, [shaOn, customerId, customers]);
  // Pharmacy: which items need a prescription. Kept on this device so the till still asks when offline.
  useEffect(() => {
    if (!hasModule("pharmacy")) return;
    const key = `pos_rx_${businessId}`;
    loadRxProducts(token, businessId)
      .then((m) => { setRxMap(m); try { localStorage.setItem(key, JSON.stringify([...m])); } catch { /* storage unavailable */ } })
      .catch(() => { try { setRxMap(new Map(JSON.parse(localStorage.getItem(key) || "[]"))); } catch { /* none saved */ } });
  }, [token, businessId]);

  async function addCustomer() {
    const name = newCustomer.name.trim();
    const problem = checkName(name, "Customer name") ?? checkPhone(newCustomer.phone);
    if (problem) { setError(problem); return; }
    setCustomerBusy(true);
    setError("");
    try {
      const response = await apiRequest<PosCustomer>("/customers", {
        method: "POST", token, businessId,
        body: { name, ...(newCustomer.phone.trim() && { phone: newCustomer.phone.trim() }) },
      });
      await loadCustomers();
      if (response.data) setCustomerId(response.data.id);
      setNewCustomer({ name: "", phone: "" });
      setAddingCustomer(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add the customer.");
    } finally {
      setCustomerBusy(false);
    }
  }

  useEffect(() => {
    const up = () => setOnline(true), down = () => setOnline(false);
    window.addEventListener("online", up); window.addEventListener("offline", down);
    return () => { window.removeEventListener("online", up); window.removeEventListener("offline", down); };
  }, []);
  useEffect(() => {
    if (!token || !businessId) return;
    apiRequest<{ enabled: boolean }>("/integrations/mpesa/status", { token, businessId })
      .then((r) => setMpesaOn(r.data?.enabled === true))
      .catch(() => setMpesaOn(false)); // no permission or offline: the manual code path is always there
  }, [token, businessId]);

  useEffect(() => {
    if (!token || !businessId) return;
    apiRequest<{ enabled: boolean }>("/integrations/pesapal/status", { token, businessId })
      .then((r) => setPesapalOn(r.data?.enabled === true))
      .catch(() => setPesapalOn(false));
  }, [token, businessId]);

  // When the server confirms a queued sale: show its real receipt number, and refresh stock from the server
  // (once things settle, so a busy till does not reload the catalogue after every single sale).
  useEffect(() => {
    let refresh: ReturnType<typeof setTimeout> | null = null;
    setSyncedHandler((queued, sale) => {
      if (queued.key === lastKeyRef.current) {
        setLastReceipt((current) => (current ? { ...current, receiptNumber: sale.receiptNumber, saleId: sale.id, loyalty: sale.loyalty ?? null } : current));
      }
      if (queued.attempts > 0) notify.success(`Sale ${sale.receiptNumber} saved`);
      if (refresh) clearTimeout(refresh);
      refresh = setTimeout(() => { void loadProducts(); void loadCustomers(); }, 1500);
    });
    return () => { setSyncedHandler(null); if (refresh) clearTimeout(refresh); };
  }, [loadProducts, loadCustomers]);

  const pspLocked = pspRequest?.status === "pending" || pspRequest?.status === "paid";
  const usePsp = pesapalOn && online && paymentMethod === "pesapal";
  useEffect(() => {
    if (pspRequest?.status === "paid") { setAmountPaidManuallyEdited(true); setAmountPaid(plainAmount(Number(pspRequest.amount))); }
  }, [pspRequest?.status, pspRequest?.amount]);
  const stkLocked = stkRequest?.status === "pending" || stkRequest?.status === "paid" || pspLocked;
  const useStk = mpesaOn && online && paymentMethod === "mpesa" && stkMode === "phone";
  useEffect(() => {
    if (stkRequest?.status === "paid") { setAmountPaidManuallyEdited(true); setAmountPaid(plainAmount(Number(stkRequest.amount))); }
  }, [stkRequest?.status, stkRequest?.amount]);

  useEffect(() => {
    if (!hasModule("liquor") || !navigator.onLine) return;
    apiRequest<NonNullable<typeof liquor>>("/liquor/settings", { token, businessId }).then((r) => setLiquor(r.data ?? null)).catch(() => undefined);
  }, [token, businessId, hasAlcohol]);
  useEffect(() => {
    if (!hasModule("liquor") || !navigator.onLine) return;
    apiRequest<{ id: string; name: string; depositAmount: string }[]>("/liquor/empties", { token, businessId }).then((r) => setEmptyTypes(r.data ?? [])).catch(() => undefined);
  }, [token, businessId]);
  const emptiesList = emptyTypes.map((e) => ({ id: e.id, qty: Math.floor(Number(emptiesBack[e.id] ?? 0)) })).filter((e) => e.qty > 0);
  const emptiesCredit = emptiesList.reduce((n, e) => n + e.qty * Number(emptyTypes.find((t) => t.id === e.id)?.depositAmount ?? 0), 0);
  useEffect(() => {
    if (!hasModule("beauty") || !navigator.onLine) return;
    apiRequest<{ id: string; name: string }[]>("/beauty/stylists", { token, businessId }).then((r) => setStylists(r.data ?? [])).catch(() => undefined);
  }, [token, businessId]);
  useEffect(() => {
    setSites([]); setSiteId("");
    if (!hasModule("hardware") || !customerId || !navigator.onLine) return;
    let active = true;
    apiRequest<{ id: string; name: string; creditLimit: string; owed: string }[]>(`/hardware/sites?customerId=${customerId}`, { token, businessId })
      .then((r) => { if (active) setSites(r.data ?? []); }).catch(() => undefined);
    return () => { active = false; };
  }, [customerId, token, businessId]);
  useEffect(() => {
    setLevelPrices({}); setLevelName("");
    if (!hasModule("pricelevels") || !customerId || !navigator.onLine) return;
    let active = true;
    apiRequest<{ level: { name: string } | null; prices: Record<string, string> }>(`/price-levels/for-customer/${customerId}`, { token, businessId })
      .then((r) => { if (active && r.data?.level) { setLevelPrices(r.data.prices); setLevelName(r.data.level.name); } })
      .catch(() => undefined);
    return () => { active = false; };
  }, [customerId, token, businessId]);

  const manualDiscount = Number(discount);
  // Loyalty points being spent count as extra discount on screen; the server applies the same rule when it saves the sale.
  const pointsToUse = loyalty?.enabled && customerId && online ? Math.max(0, Math.floor(Number(redeemInput) || 0)) : 0;
  const lineOffers = useMemo(() => applyOffers(cart, [...offers, ...packOffers(packs)]), [cart, offers, packs]);
  const offerTotal = Math.round(lineOffers.reduce((s, o) => s + Math.round(o.amount * 100), 0)) / 100;
  // Price levels: what the chosen customer's level takes off (per product the better of level price and offer).
  const levelExtra = useMemo(() => Number(levelExtraCents(cart, levelPrices, lineOffers)) / 100, [cart, levelPrices, lineOffers]);
  const discountValue = manualDiscount + offerTotal + levelExtra + emptiesCredit + pointsToUse * (loyalty?.pointValue ?? 0);
  const vatOn = vat?.registered === true;
  // Offline, VAT is worked out here with the same integer maths as the server (see vatMath.ts); online the server's
  // preview is used. The server recalculates when the sale arrives either way.
  const offlineVat = useMemo(() => {
    if (!vatOn || online || !vat || cart.length === 0) return null;
    try {
      const r = computeVat(cart.map((c) => ({ quantity: c.quantity, unitPrice: Number(c.product.sellingPrice), taxClass: c.product.taxClass ?? "standard" })), Number.isFinite(discountValue) ? discountValue : 0, vat);
      return { tax: centsToNumber(r.tax), total: centsToNumber(r.total) };
    } catch { return null; }
  }, [vatOn, online, vat, cart, discountValue]);
  const shownVat = online ? vatPreview : offlineVat;
  const taxValue = vatOn ? (shownVat?.tax ?? 0) : Number(tax);
  const total = vatOn ? (shownVat?.total ?? subtotal - discountValue) : subtotal - discountValue + taxValue;

  useEffect(() => {
    const token = sessionStorage.getItem("pos_token");
    const businessId = sessionStorage.getItem("pos_business_id");
    if (!token || !businessId) return;
    apiRequest<{ vatRegistered: boolean; vatRate: string; pricesIncludeVat?: boolean }>("/businesses/current", { token, businessId })
      .then((r) => {
        if (!r.data) return;
        const v: VatSettings = { registered: r.data.vatRegistered, rate: r.data.vatRate, inclusive: r.data.vatRegistered && r.data.pricesIncludeVat === true };
        setVat(v);
        saveOfflineCache(businessId, { vat: v });
        if (!v.registered) return;
        // Extra rates (reduced rates etc.) are needed to work VAT out offline; keep them with the VAT settings.
        apiRequest<{ code: string; rate: string; builtIn: boolean }[]>("/tax-rates", { token, businessId })
          .then((t) => {
            const withRates: VatSettings = { ...v, custom: Object.fromEntries((t.data ?? []).filter((x) => !x.builtIn).map((x) => [x.code, x.rate])) };
            setVat(withRates);
            saveOfflineCache(businessId, { vat: withRates });
          })
          .catch(() => { /* keep the settings without extra rates; the server preview still works online */ });
      })
      .catch((err) => {
        const saved = !(err instanceof ApiError) ? readOfflineCache<Product, PosCustomer>(businessId) : null;
        if (saved?.vat) setVat(saved.vat);
      });
  }, []);

  useEffect(() => {
    const token = sessionStorage.getItem("pos_token") || "";
    const businessId = sessionStorage.getItem("pos_business_id") || "";
    apiRequest<{ enabled: boolean; spendPerPoint: number; pointValue: number }>("/loyalty", { token, businessId })
      .then((r) => setLoyalty(r.data ?? null))
      .catch(() => setLoyalty(null));
  }, []);

  useEffect(() => {
    setRedeemInput("");
    setCustomerPoints(0);
    if (!loyalty?.enabled || !customerId || !navigator.onLine) return;
    const token = sessionStorage.getItem("pos_token") || "";
    const businessId = sessionStorage.getItem("pos_business_id") || "";
    let active = true;
    apiRequest<{ points: number }>(`/loyalty/customers/${customerId}`, { token, businessId })
      .then((r) => { if (active) setCustomerPoints(r.data?.points ?? 0); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [customerId, loyalty?.enabled]);

  useEffect(() => {
    if (!vatOn) return;
    if (cart.length === 0) { setVatPreview(null); return; }
    const token = sessionStorage.getItem("pos_token") || "";
    const businessId = sessionStorage.getItem("pos_business_id") || "";
    let active = true;
    setPreviewing(true);
    const timer = setTimeout(() => {
      apiRequest<{ tax: string; total: string }>("/sales/preview", {
        method: "POST", token, businessId,
        body: {
          discount: Number.isFinite(discountValue) && discountValue >= 0 ? discountValue : 0,
          items: cart.map((item) => ({ productId: item.product.id, quantity: item.quantity, unitPrice: Number(item.product.sellingPrice) })),
        },
      })
        .then((r) => { if (active && r.data) setVatPreview({ tax: Number(r.data.tax), total: Number(r.data.total) }); })
        .catch((err) => { if (active) { setVatPreview(null); setError(err instanceof Error ? err.message : "Could not work out VAT."); } })
        .finally(() => { if (active) setPreviewing(false); });
    }, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [vatOn, cart, discountValue]);

  useEffect(() => {
    if (!amountPaidManuallyEdited) {
      const sha = shaOn ? Math.min(Math.max(0, Number(shaCover) || 0), total) : 0;
      setAmountPaid(total - sha > 0 ? plainAmount(total - sha) : "0");
    }
  }, [total, amountPaidManuallyEdited, shaOn, shaCover]);

  /** A barcode scanner types the code and presses Enter: add that exact product to the cart. */
  /** Put `units` singles of a product in the cart at once (a carton or dozen). */
  function addUnits(productId: string, units: number) {
    const product = products.find((p) => p.id === productId);
    if (!product) return false;
    const stock = Number(product.stockQuantity);
    const have = cart.find((c) => c.product.id === productId)?.quantity ?? 0;
    if (have + units > stock) { setError(`Only ${stock} ${product.unitOfMeasure} of ${product.name} are available.`); return false; }
    setCart((current) => current.some((c) => c.product.id === productId)
      ? current.map((c) => (c.product.id === productId ? { ...c, quantity: round3(c.quantity + units) } : c))
      : [...current, { product, quantity: round3(units) }]);
    return true;
  }

  function scanCode(raw: string): ScanFeedback {
    const code = raw.trim().toLowerCase();
    if (!code) return;
    const pack = packs.find((k) => (k.barcode ?? "").toLowerCase() === code);
    if (pack) {
      setProductSearch("");
      return addUnits(pack.productId, Number(pack.units)) ? { ok: true, text: `Added ${pack.name} of ${pack.productName ?? "product"}` } : { ok: false, text: "Not enough stock for that pack" };
    }
    const product =
      products.find((item) => (item.barcode ?? "").toLowerCase() === code) ??
      products.find((item) => (item.sku ?? "").toLowerCase() === code);
    if (!product) {
      setMessage("");
      setError(`No active product has the barcode or SKU "${raw.trim()}".`);
      return { ok: false, text: `No product with code ${raw.trim()}` };
    }
    setProductSearch("");
    addProduct(product.id);
    return { ok: true, text: `Added ${product.name}` };
  }

  function addProduct(productId: string = selectedProductId) {
    setError("");
    setMessage("");

    const product = products.find((item) => item.id === productId);
    if (!product) {
      setError("Select a product first.");
      return;
    }

    const stock = Number(product.stockQuantity);
    if (stock <= 0) {
      setError(`${product.name} is out of stock.`);
      return;
    }

    const existing = cart.find((item) => item.product.id === product.id);
    if (existing && existing.quantity + 1 > stock) {
      setError(`Only ${stock} ${product.unitOfMeasure} of ${product.name} are available.`);
      return;
    }

    setCart((current) => {
      const found = current.find((item) => item.product.id === product.id);
      if (found) {
        return current.map((item) =>
          item.product.id === product.id
            ? { ...item, quantity: item.quantity + 1 }
            : item
        );
      }
      return [...current, { product, quantity: 1 }];
    });
  }

  function changeQuantity(productId: string, value: string) {
    if (value.trim() === "") return;

    const quantity = Number(value);
    const item = cart.find((entry) => entry.product.id === productId);

    const weighed = !!item && isWeighed(item.product.unitOfMeasure);
    if (!item || !Number.isFinite(quantity) || quantity < (weighed ? 0.001 : 1)) return;

    if (!weighed && !Number.isInteger(quantity)) {
      setError("Quantity must be a whole number for this product.");
      return;
    }

    if (quantity > Number(item.product.stockQuantity)) {
      setError(`Only ${Number(item.product.stockQuantity)} ${item.product.unitOfMeasure} of ${item.product.name} are available.`);
      return;
    }

    setCart((current) =>
      current.map((entry) =>
        entry.product.id === productId
          ? { ...entry, quantity: round3(quantity) }
          : entry
      )
    );
    setError("");
  }

  function removeProduct(productId: string) {
    setCart((current) =>
      current.filter((item) => item.product.id !== productId)
    );
  }

  async function completeSale(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");

    if (!token || !businessId) {
      setError("Your login or selected business is missing. Please sign in again.");
      return;
    }

    if (!navigator.onLine) {
      if (vatOn && !offlineVat) {
        setError("VAT could not be worked out on this device. Check the cart and discount, or reconnect.");
        return;
      }
      if (paymentMethod === "pesapal") {
        setError("Card / online checkout needs a connection. Choose cash or M-PESA (enter the code), or reconnect.");
        return;
      }
    }

    if (cart.length === 0) {
      setError("Add at least one product to the cart.");
      return;
    }

    if (
      !Number.isFinite(discountValue) ||
      discountValue < 0 ||
      !Number.isFinite(taxValue) ||
      taxValue < 0 ||
      !Number.isFinite(total) ||
      total < 0
    ) {
      setError("Check the discount and tax amounts. The sale total cannot be negative.");
      return;
    }

    const sha = shaOn ? Number(shaCover) || 0 : 0;
    if (shaOn) {
      if (!(sha > 0) || sha > total) { setError("Enter how much SHA covers: more than zero and not more than the total."); return; }
      if (!disp.shaMemberNo.trim() || !disp.patientName.trim()) { setError("Enter the patient's name and SHA member number."); return; }
    }
    const paid = Number(amountPaid);
    if (
      amountPaid.trim() === "" ||
      !Number.isFinite(paid) ||
      paid < 0 ||
      paid > total - sha
    ) {
      setError(sha > 0 ? "The patient's share must be between zero and the total less SHA's part." : "Amount paid must be between zero and the sale total.");
      return;
    }

    if (layby) {
      if (!customerId) { setError("Choose the customer for the lay-by."); return; }
      if (!(paid > 0 && paid < total)) { setError("A lay-by needs a deposit that is more than zero and less than the total."); return; }
      if (!navigator.onLine) { setError("Lay-by needs an internet connection. Take it as a normal sale, or wait until you are back online."); return; }
    }

    if (paid + sha < total && !customerId) {
      setError("This sale is not fully paid. Choose the customer who owes the balance (or add them) before completing it.");
      return;
    }

    if (paid > 0 && !paymentMethod.trim()) {
      setError("Select a payment method.");
      return;
    }

    const pspPaid = usePsp && pspRequest?.status === "paid" ? pspRequest : null;
    if (paid > 0 && paymentMethod === "pesapal") {
      if (!pspPaid) {
        setError(pspRequest?.status === "pending" ? "Still waiting for the customer to pay on the Pesapal page." : "Create the Pesapal payment link and wait for it to be confirmed.");
        return;
      }
      if (Math.round(Number(pspPaid.amount) * 100) !== Math.round(paid * 100)) {
        setError(`The confirmed Pesapal payment is ${money(Number(pspPaid.amount))}. Amount paid must be exactly that.`);
        return;
      }
    }
    const stkPaid = useStk && stkRequest?.status === "paid" ? stkRequest : null;
    if (paid > 0 && paymentMethod === "mpesa" && useStk) {
      if (!stkPaid) {
        setError(stkRequest?.status === "pending" ? "Still waiting for the customer to pay on their phone." : "Send the M-PESA request and wait for it to be confirmed, or enter the code manually.");
        return;
      }
      if (Math.round(Number(stkPaid.amount) * 100) !== Math.round(paid * 100)) {
        setError(`The confirmed M-PESA payment is ${money(Number(stkPaid.amount))}. Amount paid must be exactly that.`);
        return;
      }
    } else if (paid > 0 && paymentMethod === "mpesa") {
      const problem = mpesaCodeError(mpesaCode);
      if (problem) {
        setError(problem);
        return;
      }
    }

    for (const item of cart) {
      if (
        !Number.isFinite(item.quantity) ||
        item.quantity <= 0 ||
        item.quantity > Number(item.product.stockQuantity)
      ) {
        setError(`Check the quantity for ${item.product.name}. Available stock may have changed.`);
        return;
      }
    }

    const rxLines = cart.filter((c) => rxMap.has(c.product.id));
    if (rxLines.length > 0) {
      if (!disp.patientName.trim() || !(disp.prescriber.trim() || disp.prescriptionRef.trim())) { setError("Enter the patient's name and the prescriber or prescription number."); return; }
      if (rxLines.some((c) => rxMap.get(c.product.id)) && !disp.patientIdNo.trim()) { setError("A controlled drug needs the patient's ID number."); return; }
    }

    // Wines & spirits: the age check and the selling hours, before anything is saved.
    if (hasAlcohol && liquor) {
      if (hoursBlocked) { setError(`Alcohol cannot be sold outside your selling hours (${liquor.openTime} to ${liquor.closeTime}). Ask a manager.`); return; }
      if (liquor.ageCheck && !ageConfirmed) { setError(`Confirm the customer is ${liquor.minAge} or older before selling alcohol.`); return; }
    }

    // Price levels: tell the cashier now if a price is under the minimum margin (the server would refuse it later).
    if (hasModule("pricelevels") && navigator.onLine && !can("sales.below_margin")) {
      try {
        await apiRequest("/price-levels/check", { method: "POST", token, businessId, body: { items: cart.map((c) => ({ productId: c.product.id, quantity: c.quantity, unitPrice: Number(c.product.sellingPrice) })), discount: Math.round((manualDiscount + offerTotal + levelExtra + pointsToUse * (loyalty?.pointValue ?? 0)) * 100) / 100 } });
      } catch (err) { setError(err instanceof Error ? err.message : "A price is below the minimum margin."); return; }
    }

    // Save on this device first; the server gets it in the background. Nothing here waits on the network,
    // so the till is free for the next customer straight away, even on a slow or dropped connection.
    const payload = {
      discount: Math.round((manualDiscount + offerTotal + levelExtra) * 100) / 100,
      ...(pointsToUse > 0 && { redeemPoints: pointsToUse }),
      ...(hasAlcohol && ageConfirmed && { ageConfirmed: true }),
      ...(siteId && navigator.onLine && { siteId }),
      ...(emptiesList.length > 0 && navigator.onLine && { empties: emptiesList }),
      ...(stylistId && navigator.onLine && { stylistId, ...(Number(tip) > 0 && { tip: Number(tip) }) }),
      ...(layby && { layby: true, ...(laybyDue && { laybyDueDate: laybyDue }) }),
      tax: vatOn ? 0 : taxValue,
      amountPaid: paid + sha,
      paymentMethod,
      channel,
      ...(customerId && { customerId }),
      ...(pspPaid
        ? { pesapalPaymentRequestId: pspPaid.id }
        : stkPaid
        ? { mpesaPaymentRequestId: stkPaid.id }
        : paid > 0 && paymentMethod === "mpesa" && { paymentReference: normalizeMpesaCode(mpesaCode) }),
      notes: [notes.trim(), lineOffers.length ? `Offers: ${lineOffers.map((o) => `${o.name} -${o.amount}`).join("; ")}` : ""].filter(Boolean).join(" | "),
      ...((rxLines.length > 0 || sha > 0) && { dispensing: disp }),
      ...(sha > 0 && { shaCover: sha }),
      items: cart.map((item) => ({
        productId: item.product.id,
        quantity: item.quantity,
        unitPrice: Number(item.product.sellingPrice),
      })),
    };
    const customer = customers.find((c) => c.id === customerId);
    const receipt: ReceiptData = {
      receiptNumber: null,
      date: new Date(),
      customerName: customer?.name ?? null,
      customerPhone: customer?.phone ?? null,
      customerTaxPin: customer?.taxNumber ?? null,
      servedBy: sessionStorage.getItem("pos_user_name") || null,
      items: cart.map((item) => ({
        name: item.product.name, sku: item.product.sku, quantity: item.quantity, unit: item.product.unitOfMeasure,
        unitPrice: Number(item.product.sellingPrice), total: Number(item.product.sellingPrice) * item.quantity,
      })),
      subtotal, discount: discountValue, tax: taxValue, pricesIncludeVat: vat?.inclusive, total,
      amountPaid: paid + sha, balanceDue: Math.max(0, total - paid - sha),
      paymentMethod: paid > 0 ? paymentMethod : undefined,
      paymentReference: pspPaid ? pspPaid.confirmationCode : stkPaid ? stkPaid.mpesaReceipt : paid > 0 && paymentMethod === "mpesa" ? normalizeMpesaCode(mpesaCode) : null,
      ...(sha > 0 && { shaCover: sha, shaMemberNo: disp.shaMemberNo.trim().toUpperCase() }),
      notes: notes.trim() || null,
    };
    const key = newId();
    // Rung up with no connection: tell the server when it really happened, so it records the sale even if
    // another till sold the same stock in the meantime (the difference is flagged for the manager to review).
    if (!navigator.onLine) (payload as Record<string, unknown>).offlineSoldAt = new Date().toISOString();
    enqueueSale({
      key, businessId, branchId: sessionStorage.getItem(`pos_branch_${businessId}`),
      userName: sessionStorage.getItem("pos_user_name"), payload, receipt,
    });
    lastKeyRef.current = key;
    setLastReceipt(receipt);

    // Stock on screen drops at once so the same units cannot be sold twice from this till.
    const sold = new Map(cart.map((item) => [item.product.id, item.quantity]));
    setProducts((current) => current.map((p) => (sold.has(p.id) ? { ...p, stockQuantity: Number(p.stockQuantity) - sold.get(p.id)! } : p)));
    setCart([]);
    setStylistId(""); setTip(""); setEmptiesBack({});
    setProductSearch("");
    searchRef.current?.focus();
    setDiscount("0");
    setTax("0");
    setNotes("");
    setDisp(emptyDispensing);
    setShaOn(false);
    setShaCover("");
    setMpesaCode("");
    setStkRequest(null);
    setPspRequest(null);
    setCustomerId("");
    setLayby(false);
    setLaybyDue("");
    setAmountPaidManuallyEdited(false);
    searchRef.current?.focus();
  }

  /** Put the current sale aside (a customer forgot their wallet, or the next one is waiting) and start fresh. */
  function parkSale() {
    if (cart.length === 0) return;
    const entry: ParkedSale = { id: newId(), at: Date.now(), customerId, notes, discount, lines: cart.map((c) => ({ productId: c.product.id, quantity: c.quantity })) };
    saveParked([entry, ...parked]);
    setStylistId(""); setTip(""); setEmptiesBack({});
    setCart([]); setCustomerId(""); setNotes(""); setDiscount("0"); setTax("0"); setAmountPaidManuallyEdited(false);
    notify.success("Sale parked. Resume it from Parked sales.");
    searchRef.current?.focus();
  }

  function resumeSale(entry: ParkedSale) {
    if (cart.length > 0) { setError("Park or finish the current sale first."); return; }
    const lines: CartItem[] = [];
    let dropped = 0;
    for (const l of entry.lines) {
      const product = products.find((p) => p.id === l.productId);
      if (!product || Number(product.stockQuantity) <= 0) { dropped += 1; continue; }
      lines.push({ product, quantity: Math.min(l.quantity, Number(product.stockQuantity)) });
    }
    setCart(lines); setCustomerId(entry.customerId); setNotes(entry.notes); setDiscount(entry.discount);
    saveParked(parked.filter((p) => p.id !== entry.id));
    if (dropped) notify.error(`${dropped} item${dropped > 1 ? "s" : ""} could not be restored (out of stock or removed).`);
  }

  const cartCount = round3(cart.reduce((n, item) => n + item.quantity, 0));
  const [shown, setShown] = useState(12); // a short first page keeps the screen calm; "Show more" adds the rest
  const MAX_RESULTS = productSearch.trim() || categoryFilter ? 30 : shown;
  const matches = useMemo(() => {
    const words = productSearch.toLowerCase().trim().split(/\s+/).filter(Boolean);
    return products
      .filter((p) => !categoryFilter || p.categoryId === categoryFilter)
      .filter((p) => {
        const hay = `${p.name} ${p.sku ?? ""} ${p.barcode ?? ""} ${p.categoryName ?? ""}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      });
  }, [products, productSearch, categoryFilter]);

  function addFromSearch(productId: string) {
    addProduct(productId);
    // Keep the search box ready on a PC with a scanner, but do not pop the keyboard up on a phone.
    if (!window.matchMedia?.("(pointer: coarse)").matches) searchRef.current?.focus();
  }

  const posCategories = useMemo(() => {
    const seen = new Map<string, string>();
    for (const product of products) {
      if (product.categoryId && product.categoryName) seen.set(product.categoryId, product.categoryName);
    }
    return [...seen.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [products]);

  // The floating Pay bar is only useful while the payment section is out of sight.
  useEffect(() => {
    const el = payRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const watcher = new IntersectionObserver(([entry]) => setPayVisible(entry?.isIntersecting ?? false), { threshold: 0.35 });
    watcher.observe(el);
    return () => watcher.disconnect();
  }, [cart.length > 0]);

  const owes = Number(amountPaid) < total && cart.length > 0;
  const inCart = (id: string) => cart.find((c) => c.product.id === id)?.quantity ?? 0;
  const methods: { id: string; label: string; icon: ReactNode }[] = [
    { id: "cash", label: "Cash", icon: <Banknote size={20} /> },
    { id: "mpesa", label: "M-Pesa", icon: <Smartphone size={20} /> },
    ...(pesapalOn && online ? [{ id: "pesapal", label: "Card / M-Pesa online", icon: <Globe size={20} /> }] : []),
    { id: "card", label: "Card", icon: <CreditCard size={20} /> },
    { id: "bank_transfer", label: "Bank", icon: <Landmark size={20} /> },
  ];

  return (
    <section className="pos-workspace pos-premium">
      <div className="pos-topline">
        <h2>New sale</h2>
        <button type="button" className="pos-icon-button" onClick={() => void loadProducts()} disabled={loading || saving} aria-label="Refresh products" title="Refresh products">
          <RefreshCw size={18} />
        </button>
      </div>

      {lastReceipt && (
        <div className="pos-last-sale">
          <span><ReceiptText size={16} /> Last sale {lastReceipt.receiptNumber ?? "(saving…)"}</span>
          <div>
            <button type="button" className="pos-secondary-button" onClick={() => setShowReceipt(true)}>Receipt</button>
            <button type="button" className="pos-secondary-button" onClick={() => { setShowReceipt(true); setTimeout(() => window.print(), 250); }}><Printer size={14} /> Print</button>
          </div>
        </div>
      )}
      {showReceipt && lastReceipt && <ReceiptModal receipt={lastReceipt} onClose={() => setShowReceipt(false)} />}

      <div className="pos-checkout-grid">
        <section className="pos-checkout-panel pos-shelf">
          {loading ? (
            <p className="inventory-muted">Loading products...</p>
          ) : products.length === 0 ? (
            <p className="inventory-muted">No active products found. Add a product in Products first.</p>
          ) : (
            <>
              <div className="pos-search-box">
                <Search size={18} aria-hidden="true" />
                <input
                  id="pos-product-search"
                  ref={searchRef}
                  type="search"
                  autoComplete="off"
                  placeholder="Search or scan a product"
                  aria-label="Find a product"
                  value={productSearch}
                  onChange={(event) => setProductSearch(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    const code = productSearch.trim().toLowerCase();
                    const exact = products.find((p) => (p.barcode ?? "").toLowerCase() === code || (p.sku ?? "").toLowerCase() === code);
                    if (exact) { scanCode(productSearch); return; }
                    if (matches[0]) addFromSearch(matches[0].id);
                    else setError(`No product matches "${productSearch.trim()}".`);
                  }}
                  style={{ paddingRight: 56 }}
                />
                <button type="button" onClick={() => setScanning(true)} aria-label="Scan barcodes with the camera" title="Scan with the camera"
                  style={{ position: "absolute", right: 6, top: "50%", transform: "translateY(-50%)", zIndex: 2, width: 42, height: 42, minHeight: 0, padding: 0, display: "grid", placeItems: "center", border: "1px solid #cfe3d6", borderRadius: 10, background: "#eef7f1", color: "#14532d", cursor: "pointer" }}>
                  <Camera size={20} aria-hidden="true" />
                </button>
              </div>
              {scanning && <BarcodeScanner continuous title="Scan items" onScan={scanCode} onClose={() => setScanning(false)} />}

              {posCategories.length > 0 && (
                <div className="pos-chips" role="tablist" aria-label="Categories">
                  <button type="button" role="tab" aria-selected={categoryFilter === ""} className={categoryFilter === "" ? "pos-chip active" : "pos-chip"} onClick={() => { setCategoryFilter(""); }}>All</button>
                  {posCategories.map(([id, label]) => (
                    <button key={id} type="button" role="tab" aria-selected={categoryFilter === id} className={categoryFilter === id ? "pos-chip active" : "pos-chip"} onClick={() => setCategoryFilter(id)}>{label}</button>
                  ))}
                </div>
              )}

              <ul className="pos-tiles" aria-label="Matching products">
                {matches.slice(0, MAX_RESULTS).map((product) => {
                  const stock = Number(product.stockQuantity);
                  const qty = inCart(product.id);
                  return (
                    <li key={product.id}>
                      <button type="button" className={qty > 0 ? "pos-tile in-cart" : "pos-tile"} disabled={saving || stock <= 0} onClick={() => addFromSearch(product.id)}>
                        {qty > 0 && <span className="pos-tile-badge">{qty}</span>}
                        <span className="pos-tile-name">{product.name}</span>
                        <span className="pos-tile-stock">{product.tracksStock === false ? "Made to order" : stock <= 0 ? "Sold out" : stock <= 2 ? `Only ${stock} left` : `${stock} in stock`}</span>
                        <strong className="pos-tile-price">{money(Number(product.sellingPrice))}</strong>
                      </button>
                      {stock > 0 && packs.filter((k) => k.productId === product.id).map((k) => (
                        <button key={k.id} type="button" className="pos-pack-btn" onClick={() => addUnits(product.id, Number(k.units))}>+ {k.name} · {money(Number(k.price))}</button>
                      ))}
                    </li>
                  );
                })}
              </ul>
              {matches.length === 0 && <p className="inventory-muted pos-no-results">No product matches "{productSearch.trim()}".</p>}
              {matches.length > MAX_RESULTS && (
                productSearch.trim() || categoryFilter
                  ? <p className="inventory-muted pos-no-results">Showing {MAX_RESULTS} of {matches.length}. Type more to narrow it down.</p>
                  : <button type="button" className="pos-more" onClick={() => setShown((n) => n + 24)}>Show more ({matches.length - MAX_RESULTS} more)</button>
              )}
            </>
          )}
        </section>

        <aside className="pos-side">
          <section className="pos-checkout-panel pos-cart">
            <h3><ShoppingBag size={18} /> Cart {cart.length > 0 && <span className="pos-count">{cartCount}</span>}
              {cart.length > 0 && <button type="button" className="pos-park-btn" onClick={parkSale} title="Put this sale aside and serve the next customer"><PauseCircle size={16} /> Park</button>}
            </h3>
            {parked.length > 0 && (
              <div className="pos-parked" aria-label="Parked sales">
                <strong>Parked sales ({parked.length})</strong>
                {parked.map((p) => (
                  <div className="pos-parked-row" key={p.id}>
                    <span>{new Date(p.at).toLocaleTimeString("en-KE", { hour: "2-digit", minute: "2-digit" })} · {p.lines.length} item{p.lines.length > 1 ? "s" : ""}{p.customerId && customers.find((c) => c.id === p.customerId) ? ` · ${customers.find((c) => c.id === p.customerId)!.name}` : ""}</span>
                    <button type="button" onClick={() => resumeSale(p)}><Play size={14} /> Resume</button>
                    <button type="button" onClick={() => saveParked(parked.filter((x) => x.id !== p.id))} aria-label="Discard parked sale"><Trash2 size={14} /></button>
                  </div>
                ))}
              </div>
            )}
            {cart.length === 0 ? (
              <p className="pos-empty">Tap a product to add it.</p>
            ) : (
              <div className="pos-cart-list">
                {cart.map((item) => (
                  <div className="pos-cart-item" key={item.product.id}>
                    <div className="pos-cart-item-info">
                      <strong>{item.product.name}</strong>
                      <span>{money(Number(item.product.sellingPrice))} each</span>
                      {lineOffers.filter((o) => o.offerId && [...offers, ...packOffers(packs)].find((x) => x.id === o.offerId)?.productId === item.product.id).map((o) => <span className="pos-offer-tag" key={o.offerId}>{o.name} · saves {money(o.amount)}</span>)}
                    </div>
                    {isWeighed(item.product.unitOfMeasure) ? (
                      <label className="pos-weigh">
                        <input key={`${item.product.id}-${item.quantity}`} type="number" inputMode="decimal" step="0.001" min="0.001" defaultValue={item.quantity} aria-label={`Quantity of ${item.product.name} in ${item.product.unitOfMeasure}`}
                          onBlur={(e) => changeQuantity(item.product.id, e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); (e.target as HTMLInputElement).blur(); } }} />
                        <span>{item.product.unitOfMeasure}</span>
                      </label>
                    ) : (
                    <div className="pos-stepper">
                      <button type="button" onClick={() => item.quantity <= 1 ? removeProduct(item.product.id) : changeQuantity(item.product.id, String(item.quantity - 1))} aria-label={`One less ${item.product.name}`} disabled={saving}><Minus size={16} /></button>
                      <span aria-live="polite">{item.quantity}</span>
                      <button type="button" onClick={() => changeQuantity(item.product.id, String(item.quantity + 1))} aria-label={`One more ${item.product.name}`} disabled={saving}><Plus size={16} /></button>
                    </div>
                    )}
                    <strong className="pos-line-total">{money(Number(item.product.sellingPrice) * item.quantity)}</strong>
                    <button type="button" className="pos-remove-button" onClick={() => removeProduct(item.product.id)} aria-label={`Remove ${item.product.name}`} disabled={saving}><Trash2 size={16} /></button>
                  </div>
                ))}
              </div>
            )}
          </section>

          <form ref={payRef} id="pos-payment" className="pos-checkout-panel pos-payment-panel" onSubmit={completeSale}>
            <div className="pos-grand-total"><span>Total to pay</span><strong>{money(total)}</strong></div>
            {(Number(discount) > 0 || offerTotal > 0 || levelExtra > 0 || emptiesCredit > 0 || taxValue > 0) && (
              <p className="pos-subline">Items {money(subtotal)}{offerTotal > 0 ? ` · Offers -${money(offerTotal)}` : ""}{levelExtra > 0 ? ` · ${levelName} prices -${money(levelExtra)}` : ""}{emptiesCredit > 0 ? ` · Empties -${money(emptiesCredit)}` : ""}{Number(discount) > 0 ? ` · Discount ${money(Number(discount))}` : ""}{taxValue > 0 ? ` · ${vatOn ? "VAT" : "Tax"} ${money(taxValue)}` : ""}</p>
            )}

            <div className="pos-methods" role="radiogroup" aria-label="How is the customer paying?">
              {methods.map((m) => (
                <button key={m.id} type="button" role="radio" aria-checked={paymentMethod === m.id} disabled={stkLocked} className={paymentMethod === m.id ? "pos-method active" : "pos-method"} onClick={() => setPaymentMethod(m.id)}>
                  {m.icon}<span>{m.label}</span>
                </button>
              ))}
            </div>

            {paymentMethod === "mpesa" && Number(amountPaid) > 0 && mpesaOn && online && (
              <MpesaStkPanel token={token} businessId={businessId} amount={Number(amountPaid)} mode={stkMode} request={stkRequest} onMode={setStkMode} onRequest={setStkRequest} />
            )}

            {paymentMethod === "pesapal" && usePsp && Number(amountPaid) > 0 && (
              <PesapalCheckoutPanel token={token} businessId={businessId} amount={Number(amountPaid)} request={pspRequest} onRequest={setPspRequest} />
            )}

            {paymentMethod === "mpesa" && Number(amountPaid) > 0 && !useStk && (
              <label className="inventory-field">
                M-Pesa code (from the message)
                <input value={mpesaCode} onChange={(event) => setMpesaCode(event.target.value.toUpperCase())} maxLength={14} placeholder="e.g. QGH7XK2LMN" autoComplete="off" />
              </label>
            )}

            <label className="inventory-field pos-paid">
              Amount received (KSh)
              <div className="pos-paid-row">
                <input type="number" inputMode="decimal" min="0" step="0.01" max={Math.max(0, total)} value={amountPaid} disabled={stkLocked} title={stkLocked ? "Locked while an M-PESA request is in progress" : undefined} onChange={(event) => { setAmountPaidManuallyEdited(true); setAmountPaid(event.target.value); }} required />
                <button type="button" className="pos-chip" disabled={stkLocked || total <= 0} onClick={() => { setAmountPaidManuallyEdited(true); setAmountPaid(String(total)); }}>Full amount</button>
              </div>
            </label>

            <details className="pos-fold" open={customerOpen || owes} onToggle={(e) => setCustomerOpen((e.currentTarget as HTMLDetailsElement).open)}>
              <summary>{customerId ? `Customer: ${customers.find((c) => c.id === customerId)?.name ?? "selected"}` : owes ? "Who owes the balance? (choose a customer)" : "Add a customer"}</summary>
              <div className="inventory-field">
                {can("customers.view") ? (
                  <>
                    <input type="search" value={customerSearch} onChange={(event) => setCustomerSearch(event.target.value)} placeholder="Search by name or phone" aria-label="Search customers" />
                    <select value={customerId} onChange={(event) => setCustomerId(event.target.value)} aria-label="Customer">
                      <option value="">Walk-in customer</option>
                      {customers
                        .filter((c) => c.id === customerId || `${c.name} ${c.phone ?? ""}`.toLowerCase().includes(customerSearch.trim().toLowerCase()))
                        .map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}{c.phone ? ` · ${c.phone}` : ""}{Number(c.balance) > 0 ? ` · owes ${money(Number(c.balance))}` : ""}
                          </option>
                        ))}
                    </select>
                    {can("customers.manage") && !addingCustomer && (
                      <button type="button" className="pos-secondary-button" onClick={() => setAddingCustomer(true)}>+ New customer</button>
                    )}
                    {addingCustomer && (
                      <div style={{ display: "grid", gap: 6 }}>
                        <input value={newCustomer.name} onChange={(event) => setNewCustomer({ ...newCustomer, name: cleanName(event.target.value) })} placeholder="Customer name" maxLength={255} />
                        <input value={newCustomer.phone} onChange={(event) => setNewCustomer({ ...newCustomer, phone: cleanPhone(event.target.value) })} {...PHONE_PROPS} placeholder="Phone, 10 digits (optional)" />
                        <div style={{ display: "flex", gap: 6 }}>
                          <button type="button" className="pos-primary-button" disabled={customerBusy} onClick={addCustomer}>{customerBusy ? "Saving..." : "Save customer"}</button>
                          <button type="button" className="pos-secondary-button" onClick={() => setAddingCustomer(false)}>Cancel</button>
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  <small className="inventory-muted">You do not have permission to choose customers.</small>
                )}
                {customerId && loyalty?.enabled && online && (
                  <div className="pos-loyalty" style={{ display: "grid", gap: 4 }}>
                    <small>
                      {customerPoints} point{customerPoints === 1 ? "" : "s"}
                      {customerPoints > 0 ? ` (worth ${money(customerPoints * loyalty.pointValue)})` : ""}
                      {" · earns 1 point per "}{money(loyalty.spendPerPoint)} paid
                    </small>
                    {customerPoints > 0 && (
                      <label className="inventory-field">
                        Use points
                        <input type="number" inputMode="numeric" min="0" step="1"
                          max={Math.min(customerPoints, Math.max(0, Math.floor((subtotal - manualDiscount - offerTotal - levelExtra) / loyalty.pointValue)))}
                          value={redeemInput}
                          onChange={(event) => {
                            const cap = Math.min(customerPoints, Math.max(0, Math.floor((subtotal - manualDiscount - offerTotal - levelExtra) / loyalty.pointValue)));
                            const n = Math.floor(Number(event.target.value) || 0);
                            setRedeemInput(event.target.value === "" ? "" : String(Math.min(Math.max(n, 0), cap)));
                          }} />
                      </label>
                    )}
                  </div>
                )}
                {customerId && online && hasModule("layby") && (
                  <div style={{ display: "grid", gap: 4 }}>
                    <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <input type="checkbox" checked={layby} onChange={(e) => setLayby(e.target.checked)} /> Lay-by (hold goods until fully paid)
                    </label>
                    {layby && (
                      <label className="inventory-field">
                        Pay off by (optional)
                        <input type="date" value={laybyDue} onChange={(e) => setLaybyDue(e.target.value)} />
                      </label>
                    )}
                  </div>
                )}
                {customerId && owes && <small className="pos-owed">{money(total - Number(amountPaid))} will be recorded as owed by this customer.</small>}
              </div>
            </details>

            {hasModule("pharmacy") && cart.length > 0 && (
              <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 14 }}>
                <input type="checkbox" checked={shaOn} onChange={(e) => { setShaOn(e.target.checked); setAmountPaidManuallyEdited(false); }} /> Patient covered by SHA
              </label>
            )}
            {(shaOn || cart.some((c) => rxMap.has(c.product.id))) && <DispensingForm value={disp} onChange={setDisp} controlled={cart.some((c) => rxMap.get(c.product.id))} />}
            {shaOn && (
              <label className="inventory-field">
                SHA pays (KSh)
                <input type="number" inputMode="decimal" min="0" step="0.01" max={Math.max(0, total)} value={shaCover} onChange={(e) => { setShaCover(e.target.value); setAmountPaidManuallyEdited(false); }} placeholder="Amount SHA will pay" />
                <small>The patient pays {money(Math.max(0, total - (Number(shaCover) || 0)))}. SHA's part is tracked under Pharmacy → SHA claims until SHA pays.</small>
              </label>
            )}

            <details className="pos-fold" open={moreOpen} onToggle={(e) => setMoreOpen((e.currentTarget as HTMLDetailsElement).open)}>
              <summary>More options (discount, notes)</summary>
              <label className="inventory-field">
                Discount (KSh)
                <input type="number" inputMode="decimal" min="0" step="0.01" value={discount} onChange={(event) => setDiscount(event.target.value)} />
              </label>
              {vatOn ? (
                <div className="pos-total-row"><span>{vat?.inclusive ? `VAT included (${Number(vat?.rate)}%)` : `VAT (${Number(vat?.rate)}%)`}</span><strong>{money(taxValue)}</strong></div>
              ) : (
                <label className="inventory-field">
                  Tax (KSh)
                  <input type="number" inputMode="decimal" min="0" step="0.01" value={tax} onChange={(event) => setTax(event.target.value)} />
                </label>
              )}
              <label className="inventory-field">
                Sale type
                <select value={channel} onChange={(event) => setChannel(event.target.value)} aria-label="Sale type">
                  <option value="walk_in">In the shop</option>
                  <option value="online">Online</option>
                  <option value="phone">Phone order</option>
                  <option value="delivery">Delivery</option>
                  <option value="other">Other</option>
                </select>
              </label>
              <label className="inventory-field">
                Note
                <textarea value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={1000} placeholder="Anything to remember about this sale" />
              </label>
            </details>

            {emptyTypes.length > 0 && (
              <details className="lq-pos-empties" open={emptiesCredit > 0}>
                <summary>Empties returned{emptiesCredit > 0 ? `: ${money(emptiesCredit)} off` : ""}</summary>
                <div className="lq-pos-empties-grid">
                  {emptyTypes.map((e) => (
                    <label key={e.id}><span>{e.name} <small>({money(e.depositAmount)} each)</small></span>
                      <input type="number" min="0" step="1" inputMode="numeric" value={emptiesBack[e.id] ?? ""} onChange={(ev) => setEmptiesBack({ ...emptiesBack, [e.id]: ev.target.value })} />
                    </label>
                  ))}
                </div>
              </details>
            )}

            {stylists.length > 0 && (
              <div className="bt-pos-stylist">
                <label><span>Served by</span>
                  <select value={stylistId} onChange={(e) => { setStylistId(e.target.value); if (!e.target.value) setTip(""); }}>
                    <option value="">No stylist</option>
                    {stylists.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                  </select>
                </label>
                {stylistId && <label><span>Tip (KSh)</span><input type="number" min="0" step="1" inputMode="numeric" value={tip} onChange={(e) => setTip(e.target.value)} /></label>}
              </div>
            )}

            {sites.length > 0 && (
              <label className="hw-pos-site">
                <span>Building site (optional)</span>
                <select value={siteId} onChange={(e) => setSiteId(e.target.value)}>
                  <option value="">No site</option>
                  {sites.map((x) => <option key={x.id} value={x.id}>{x.name}{Number(x.creditLimit) ? ` · owes ${money(x.owed)} of ${money(x.creditLimit)}` : ""}</option>)}
                </select>
              </label>
            )}

            {hasAlcohol && liquor && (
              <div className="pos-liquor" role="group" aria-label="Alcohol on this sale">
                {liquor.ageCheck && (
                  <label className="pos-liquor-check"><input type="checkbox" checked={ageConfirmed} onChange={(e) => setAgeConfirmed(e.target.checked)} /> I have checked the customer's ID: they are {liquor.minAge} or older</label>
                )}
                {outsideHours && <p className={hoursBlocked ? "pos-liquor-bad" : "pos-liquor-warn"}>{hoursBlocked ? "Alcohol sales are closed" : "Outside your selling hours"} ({liquor.openTime} to {liquor.closeTime}).{hoursBlocked ? " A manager must approve this sale." : ""}</p>}
              </div>
            )}
            {liquor && liquor.licenceDaysLeft !== null && liquor.licenceDaysLeft <= 30 && (
              <p className="pos-liquor-warn">{liquor.licenceDaysLeft < 0 ? "Your liquor licence has expired." : `Your liquor licence expires in ${liquor.licenceDaysLeft} day${liquor.licenceDaysLeft === 1 ? "" : "s"}.`} Renew it with your county.</p>
            )}

            <button className="pos-primary-button pos-complete-button" type="submit" disabled={saving || loading || previewing || cart.length === 0}>
              {saving ? "Saving…" : cart.length === 0 ? "Add a product to start" : `Complete sale · ${money(total)}`}
            </button>
          </form>
        </aside>
      </div>

      {cart.length > 0 && !payVisible && (
        <div className="pos-dock" role="region" aria-label="Sale total">
          <div><span>{cartCount} item{cartCount === 1 ? "" : "s"}</span><strong>{money(total)}</strong></div>
          <button type="button" onClick={() => payRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}>Pay</button>
        </div>
      )}
    </section>
  );
}
