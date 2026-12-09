// Builds a clearly marked SAMPLE supermarket ("Demo Shop Supermarket ...") for presentations. Uses only the normal API.
// Nothing here touches real clients; delete the demo business from the platform console when you are done.
//
// Step 1  create the demo business:   node scripts/seed-supermarket-demo.mjs https://<api>/api create
//         It prints a sign-in. In the platform console: approve it and tick "Supermarket pack" in its Package box.
// Step 2  fill it with sample data:   node scripts/seed-supermarket-demo.mjs https://<api>/api fill <email> <password>
//         Fills products, cartons, offers, expiry dates, an open stock-take and about 150 sales.
// Step 3  spread the sales over 30 days (optional, makes reports and charts look alive):
//         psql "$DATABASE_URL" -v biz=<business id printed by step 2> -f scripts/spread-demo-dates.sql
const base = (process.argv[2] || "").replace(/\/$/, "");
const mode = process.argv[3];
if (!base.startsWith("http") || !["create", "fill"].includes(mode)) { console.error("Usage: node scripts/seed-supermarket-demo.mjs https://<api>/api create | fill <email> <password>"); process.exit(1); }

const rnd = (a, b) => Math.floor(Math.random() * (b - a + 1)) + a;
const pick = (arr) => arr[rnd(0, arr.length - 1)];
const code = () => Array.from({ length: 10 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ0123456789"[rnd(0, 33)]).join("");
const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

async function call(method, path, token, businessId, body) {
  const res = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", "x-auth-mode": "bearer", ...(token && { authorization: `Bearer ${token}` }), ...(businessId && { "x-business-id": businessId }) },
    ...(body && { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}
const must = (r, what) => { if (r.status >= 300) { console.error(`${what} failed:`, r.status, JSON.stringify(r.json)); process.exit(1); } return r.json.data; };

if (mode === "create") {
  const stamp = Date.now().toString(36);
  const email = `demo-${stamp}@example.com`, password = "Demo-Pass-" + stamp.toUpperCase() + "9";
  const reg = await call("POST", "/auth/register", null, null, { name: "Demo Owner", email, password, businessName: "Demo Shop Supermarket " + stamp, businessType: "retail", acceptTerms: true });
  must(reg, "Sign-up");
  console.log(`\nDemo business created.\n  email:    ${email}\n  password: ${password}\n\nNext, in the platform console: approve "Demo Shop Supermarket ${stamp}", open its Package box and tick "Supermarket pack".\nThen run:  node scripts/seed-supermarket-demo.mjs ${base} fill ${email} ${password}`);
  process.exit(0);
}

const [email, password] = [process.argv[4], process.argv[5]];
if (!email || !password) { console.error("Give the email and password printed by the create step."); process.exit(1); }
const login = must(await call("POST", "/auth/login", null, null, { email, password }), "Sign-in");
const token = login.token, bizEntry = login.businesses?.[0];
if (!bizEntry || !/^Demo Shop/.test(bizEntry.name)) { console.error("This account is not a Demo Shop business. Stopping so no real data is touched."); process.exit(1); }
const businessId = bizEntry.id;
console.log(`Filling ${bizEntry.name} ...`);
// The Supermarket pack must be ticked first, so nothing is half-created.
const probe = await call("GET", "/promotions", token, businessId);
if (probe.status === 403) { console.error("\nThe Supermarket pack is not switched on for this business yet. In the platform console, open the business, click Package, tick Supermarket pack and save. Then run this step again. Nothing was created."); process.exit(2); }
if (probe.status >= 300) { console.error("\nCould not reach the business (" + probe.status + "). Is it approved yet?", JSON.stringify(probe.json)); process.exit(2); }


// [name, cost, price, stock, unit, barcode?]  stock is sized so a few items end up low after the sales.
const catalog = [
  ["Maize Flour 2kg", 150, 195, 400, "pc", "6161100100011"], ["Wheat Flour 2kg", 170, 215, 300, "pc", "6161100100028"], ["Sugar 1kg", 140, 180, 500, "pc", "6161100100035"],
  ["Cooking Oil 1L", 280, 360, 250, "pc", "6161100100042"], ["Cooking Oil 5L", 1250, 1550, 60, "pc", "6161100100059"], ["Rice 2kg", 300, 380, 220, "pc", "6161100100066"],
  ["Spaghetti 500g", 70, 100, 260, "pc", "6161100100073"], ["Salt 500g", 25, 40, 300, "pc", "6161100100080"], ["Tea Leaves 250g", 110, 150, 240, "pc", "6161100100097"],
  ["Ketepa Tea Bags 100s", 190, 250, 120, "pc", "6161100100103"], ["Instant Coffee 100g", 260, 340, 90, "pc", "6161100100110"], ["Milk 500ml", 55, 70, 90, "pc", "6161100100127"],
  ["Milk 1L", 100, 125, 70, "pc", "6161100100134"], ["Yoghurt 500ml", 85, 120, 60, "pc", "6161100100141"], ["Bread 400g", 50, 65, 80, "pc", "6161100100158"],
  ["Eggs Tray 30", 360, 450, 70, "pc", "6161100100165"], ["Butter 250g", 190, 250, 50, "pc", "6161100100172"], ["Soda 300ml", 40, 60, 480, "pc", "6161100100189"],
  ["Soda 2L", 120, 170, 120, "pc", "6161100100196"], ["Bottled Water 500ml", 18, 30, 600, "pc", "6161100100202"], ["Bottled Water 1.5L", 45, 70, 300, "pc", "6161100100219"],
  ["Fruit Juice 1L", 130, 180, 80, "pc", "6161100100226"], ["Soap Bar 800g", 120, 170, 150, "pc", "6161100100233"], ["Laundry Powder 1kg", 210, 280, 100, "pc", "6161100100240"],
  ["Toothpaste 100ml", 120, 170, 130, "pc", "6161100100257"], ["Toilet Paper 10s", 280, 380, 90, "pc", "6161100100264"], ["Body Lotion 400ml", 260, 350, 90, "pc", "6161100100271"],
  ["Sanitary Pads 10s", 90, 130, 140, "pc", "6161100100288"], ["Baby Diapers 30s", 780, 990, 45, "pc", "6161100100295"], ["Biscuits 200g", 55, 80, 200, "pc", "6161100100301"],
  ["Chocolate Bar", 70, 100, 150, "pc", "6161100100318"], ["Airtime Voucher 100", 94, 100, 1000, "pc", null],
  ["Tomatoes (loose)", 70, 120, 60, "kg", null], ["Onions (loose)", 80, 130, 55, "kg", null], ["Potatoes (loose)", 55, 90, 80, "kg", null], ["Carrots (loose)", 60, 100, 40, "kg", null],
  ["Bananas (loose)", 90, 140, 35, "kg", null], ["Rice (loose)", 140, 180, 90, "kg", null], ["Sugar (loose)", 130, 170, 100, "kg", null], ["Beef (fresh)", 520, 700, 25, "kg", null],
];
const products = {};
for (const [i, [name, costPrice, sellingPrice, stockQuantity, unit, barcode]] of catalog.entries()) {
  const d = must(await call("POST", "/products", token, businessId, { name, sku: `DEMO-SM-${i + 1}`, costPrice, sellingPrice, stockQuantity, minimumStock: unit === "kg" ? 10 : 25, unitOfMeasure: unit, taxClass: "standard", ...(barcode && { barcode }) }), `Product ${name}`);
  products[name] = { id: d.id, price: sellingPrice, unit };
}
console.log(`  ${catalog.length} products`);

for (const n of ["Wanjiku Kamau", "Otieno Odhiambo", "Amina Yusuf", "Kiprop Chebet", "Mwangi Contractors", "Njeri Mwangi", "Hassan Ali", "Grace Wambui"]) await call("POST", "/customers", token, businessId, { name: n });

const P = (n) => products[n].id;
for (const [product, name, units, price, barcode] of [["Soda 300ml", "Carton of 24", 24, 1250, "6161100199991"], ["Bottled Water 500ml", "Carton of 24", 24, 600, "6161100199992"], ["Maize Flour 2kg", "Bale of 12", 12, 2150, "6161100199993"], ["Milk 500ml", "Tray of 12", 12, 780, null], ["Spaghetti 500g", "Bale of 20", 20, 1850, null]])
  must(await call("POST", "/packs", token, businessId, { productId: P(product), name, units, price, ...(barcode && { barcode }) }), `Pack ${product}`);
must(await call("POST", "/promotions", token, businessId, { productId: P("Sugar 1kg"), kind: "multibuy", minQty: 3, value: 500, name: "Sugar 3 for KSh 500" }), "Offer 1");
must(await call("POST", "/promotions", token, businessId, { productId: P("Rice 2kg"), kind: "break", minQty: 5, value: 350, name: "Rice bulk price from 5" }), "Offer 2");
must(await call("POST", "/promotions", token, businessId, { productId: P("Tea Leaves 250g"), kind: "percent", minQty: 1, value: 10, name: "Tea 10% off this week", startsOn: day(-2), endsOn: day(5) }), "Offer 3");
must(await call("POST", "/promotions", token, businessId, { productId: P("Cooking Oil 1L"), kind: "multibuy", minQty: 2, value: 680, name: "Cooking oil 2 for KSh 680" }), "Offer 4");
console.log("  5 packs, 4 offers");

// Expiry: stock already exists, so record dates only. Some expired, some soon, some fine.
for (const [product, batchNo, offset, quantity] of [["Milk 500ml", "MK-2411", -3, 14], ["Milk 500ml", "MK-2412", 6, 40], ["Milk 1L", "ML-2412", 9, 30], ["Yoghurt 500ml", "YG-2411", -1, 8], ["Yoghurt 500ml", "YG-2412", 12, 40],
  ["Bread 400g", "BR-1208", 2, 30], ["Eggs Tray 30", "EG-2412", 15, 25], ["Butter 250g", "BT-2501", 40, 30], ["Fruit Juice 1L", "FJ-2503", 120, 60], ["Biscuits 200g", "BS-2506", 200, 150]])
  must(await call("POST", "/expiry", token, businessId, { productId: P(product), batchNo, expiryDate: day(offset), quantity }), `Expiry ${product}`);
console.log("  expiry dates recorded");

// Sales: realistic baskets, loose items by weight, mixed payment methods.
const names = Object.keys(products), loose = names.filter((n) => products[n].unit === "kg"), packed = names.filter((n) => products[n].unit !== "kg");
const stockLeft = Object.fromEntries(catalog.map(([n,,,q]) => [n, q]));
const nameById = Object.fromEntries(Object.entries(products).map(([n, p]) => [p.id, n]));
let made = 0, failed = 0;
for (let i = 0; i < 150; i++) {
  const lines = [];
  for (let k = rnd(2, 6); k > 0; k--) { const n = pick(packed); lines.push({ productId: products[n].id, quantity: rnd(1, n.includes("Soda") || n.includes("Water") ? 6 : 3), unitPrice: products[n].price }); }
  if (Math.random() < 0.4) { const n = pick(loose); lines.push({ productId: products[n].id, quantity: Math.round((0.25 + Math.random() * 2.5) * 4) / 4, unitPrice: products[n].price }); }
  const seen = new Set(), items = lines.filter((l) => !seen.has(l.productId) && seen.add(l.productId));
  const total = Math.round(items.reduce((s, l) => s + l.quantity * l.unitPrice, 0) * 100) / 100;
  const method = pick(["cash", "mpesa", "mpesa", "mpesa", "card"]);
  const r = await call("POST", "/sales", token, businessId, { items, paymentMethod: method, amountPaid: total, ...(method === "mpesa" && { paymentReference: code() }) });
  if (r.status === 201) { made++; for (const l of items) stockLeft[nameById[l.productId]] -= l.quantity; } else { failed++; if (failed < 4) console.error("  sale failed:", r.status, JSON.stringify(r.json)); }
}
console.log(`  ${made} sales (${failed} failed)`);

// An open stock-take with a few differences, ready to show and approve live.
const st = must(await call("POST", "/stocktakes", token, businessId, { name: "Month-end count (sample)" }), "Stock-take");
for (const [name, delta] of [["Sugar 1kg", -4], ["Cooking Oil 1L", -2], ["Soda 300ml", 6], ["Toothpaste 100ml", -3], ["Bread 400g", 0]]) {
  await call("PUT", `/stocktakes/${st.id}/count`, token, businessId, { productId: P(name), counted: Math.max(0, stockLeft[name] + delta) });
}
console.log("  open stock-take with sample counts");
console.log(`\nDone. Business id: ${businessId}\nOptional, spread sales over 30 days:\n  psql "$DATABASE_URL" -v biz=${businessId} -f scripts/spread-demo-dates.sql`);
