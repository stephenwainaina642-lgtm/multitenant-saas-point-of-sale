// Builds a clearly marked SAMPLE eatery ("Demo Shop Eatery ...") for presentations: a Kenyan menu, tables, add-ons and a few weeks of
// table orders (open, send to the kitchen, bill). Uses only the normal API. Delete the demo business from the platform console afterwards.
//
// Step 1  create it:    node scripts/seed-eatery-demo.mjs https://<api>/api create
//         It prints a sign-in. In the platform console, approve "Demo Shop Eatery ..." (Tables & orders comes with a restaurant).
// Step 2  fill it:      node scripts/seed-eatery-demo.mjs https://<api>/api fill <email> <password>
// Step 3  spread the orders over 30 days (optional):  psql "$DATABASE_URL" -v biz=<business id printed by step 2> -f scripts/spread-demo-dates.sql
const base = (process.argv[2] || "").replace(/\/$/, "");
const mode = process.argv[3];
if (!base.startsWith("http") || !["create", "fill"].includes(mode)) { console.error("Usage: node scripts/seed-eatery-demo.mjs https://<api>/api create | fill <email> <password>"); process.exit(1); }

const rnd = (a, b) => Math.floor(Math.random() * (b - a + 1)) + a;
const pick = (arr) => arr[rnd(0, arr.length - 1)];
const code = () => Array.from({ length: 10 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ0123456789"[rnd(0, 33)]).join("");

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
  must(await call("POST", "/auth/register", null, null, { name: "Demo Owner", email, password, businessName: "Demo Shop Eatery " + stamp, businessType: "restaurant", acceptTerms: true }), "Sign-up");
  console.log(`\nDemo eatery created.\n  email:    ${email}\n  password: ${password}\n\nNext, in the platform console: approve "Demo Shop Eatery ${stamp}". Then run:\n  node scripts/seed-eatery-demo.mjs ${base} fill ${email} ${password}\n`);
  process.exit(0);
}

const [email, password] = [process.argv[4], process.argv[5]];
if (!email || !password) { console.error("Give the email and password printed by the create step."); process.exit(1); }
const login = must(await call("POST", "/auth/login", null, null, { email, password }), "Sign-in");
const token = login.token, entry = login.businesses?.[0];
if (!entry || !/^Demo Shop/.test(entry.name)) { console.error("This account is not a Demo Shop business. Stopping so no real data is touched."); process.exit(1); }
const businessId = entry.id;
console.log(`Filling ${entry.name} ...`);
const probe = await call("GET", "/hotel/tables", token, businessId);
if (probe.status >= 300) { console.error("\nCould not open Tables & orders (" + probe.status + "). Is the business approved yet?", JSON.stringify(probe.json)); process.exit(2); }
if ((probe.json.data ?? []).length > 0) { console.error("\nThis business already has tables, so it looks filled already. Stopping so nothing is doubled."); process.exit(3); }

// Categories: the restaurant starter set (ignore "already added").
await call("POST", "/categories/starter", token, businessId, {});
const cats = {};
for (const c of must(await call("GET", "/categories", token, businessId), "Categories") ?? []) cats[c.name] = c.id;
const category = async (name) => cats[name] ?? (cats[name] = must(await call("POST", "/categories", token, businessId, { name }), `Category ${name}`).id);

// [name, category, price, cost, unit, stock or null for made-to-order]
const MENU = [
  ["Mandazi & Tea", "Breakfast", 100, 35, "plate", null], ["Eggs on Toast", "Breakfast", 180, 70, "plate", null], ["Pancakes", "Breakfast", 150, 50, "plate", null],
  ["Chapati & Beans", "Breakfast", 120, 45, "plate", null], ["Full Breakfast", "Breakfast", 450, 190, "plate", null], ["Uji", "Breakfast", 60, 15, "cup", null],
  ["Samosa (2)", "Starters", 100, 40, "portion", null], ["Chicken Wings (6)", "Starters", 350, 170, "portion", null], ["Soup of the Day", "Starters", 200, 70, "cup", null],
  ["Ugali & Beef Stew", "Mains", 350, 140, "plate", null], ["Ugali Fry (Beef)", "Mains", 300, 120, "plate", null], ["Ugali & Tilapia", "Mains", 650, 300, "plate", null],
  ["Pilau Beef", "Mains", 350, 130, "plate", null], ["Chicken Biryani", "Mains", 450, 190, "plate", null], ["Nyama Choma (half kg)", "Mains", 700, 380, "portion", null],
  ["Chips & Chicken", "Mains", 450, 200, "plate", null], ["Chips Masala", "Mains", 250, 90, "plate", null], ["Beef Burger & Chips", "Mains", 500, 210, "plate", null],
  ["Rice & Beans", "Mains", 250, 80, "plate", null], ["Githeri Special", "Mains", 220, 70, "plate", null], ["Matoke & Beef", "Mains", 330, 130, "plate", null],
  ["Kachumbari", "Sides", 80, 25, "portion", null], ["Sukuma Wiki", "Sides", 80, 25, "portion", null], ["Extra Chapati", "Sides", 30, 10, "piece", null], ["Extra Ugali", "Sides", 60, 20, "portion", null], ["Fried Egg", "Sides", 50, 20, "piece", null],
  ["Fruit Salad", "Desserts", 200, 80, "portion", null], ["Ice Cream Scoop", "Desserts", 120, 50, "portion", null],
  ["Tea (Chai)", "Hot Drinks", 60, 15, "cup", null], ["Masala Tea", "Hot Drinks", 80, 20, "cup", null], ["Coffee", "Hot Drinks", 120, 30, "cup", null], ["Cappuccino", "Hot Drinks", 180, 50, "cup", null], ["Hot Chocolate", "Hot Drinks", 150, 45, "cup", null],
  ["Soda 300ml", "Soft Drinks", 80, 45, "bottle", 144], ["Bottled Water 500ml", "Soft Drinks", 60, 25, "bottle", 96], ["Passion Juice", "Soft Drinks", 150, 50, "glass", null], ["Mango Juice", "Soft Drinks", 150, 50, "glass", null], ["Dawa", "Soft Drinks", 150, 40, "glass", null], ["Milkshake", "Soft Drinks", 250, 90, "glass", null],
  ["Tusker Lager 500ml", "Beer, Wine & Spirits", 250, 170, "bottle", 72], ["Balozi Lager 500ml", "Beer, Wine & Spirits", 230, 160, "bottle", 48], ["House Red Wine (glass)", "Beer, Wine & Spirits", 350, 150, "glass", null],
];
const menu = {};
for (const [i, [name, cat, price, cost, unit, stock]] of MENU.entries()) {
  const d = must(await call("POST", "/products", token, businessId, {
    name, sku: `DEMO-EAT-${i + 1}`, costPrice: cost, sellingPrice: price, unitOfMeasure: unit, taxClass: "standard", categoryId: await category(cat),
    ...(stock === null ? { tracksStock: false, stockQuantity: 0, minimumStock: 0 } : { stockQuantity: stock, minimumStock: 12 }),
  }), `Menu item ${name}`);
  menu[name] = { id: d.id, price, made: stock === null };
}
console.log(`  ${MENU.length} menu items`);

for (const [name, price] of [["Extra egg", 50], ["Extra chapati", 30], ["Extra sauce", 20], ["Takeaway pack", 20], ["Extra chilli", 0]]) await call("POST", "/hotel/addons", token, businessId, { name, price });
const addons = (await call("GET", "/hotel/addons", token, businessId)).json.data ?? [];
const tables = [];
for (const [name, seats] of [["T1", 2], ["T2", 4], ["T3", 4], ["T4", 4], ["T5", 4], ["T6", 6], ["T7", 6], ["Counter", 1], ["Takeaway", 1]]) tables.push(must(await call("POST", "/hotel/tables", token, businessId, { name, seats }), `Table ${name}`));
console.log(`  ${tables.length} tables, ${addons.length} add-ons`);

for (const n of ["Wanjiku Kamau", "Otieno Odhiambo", "Amina Yusuf", "Mwangi Contractors"]) await call("POST", "/customers", token, businessId, { name: n });

const names = Object.keys(menu);
const mains = names.filter((n) => MENU.find((m) => m[0] === n)[1] === "Mains");
const drinks = names.filter((n) => ["Hot Drinks", "Soft Drinks"].includes(MENU.find((m) => m[0] === n)[1]));
const extras = names.filter((n) => ["Starters", "Sides", "Desserts", "Breakfast"].includes(MENU.find((m) => m[0] === n)[1]));
const notes = ["no onions", "extra spicy", "less salt", "well done", "no chilli", "plenty of soup"];
let made = 0, failed = 0;
for (let i = 0; i < 70; i++) {
  const t = pick(tables);
  const o = await call("POST", `/hotel/tables/${t.id}/orders`, token, businessId, { ...(Math.random() < 0.3 && { guestName: pick(["Mr. Kamau", "Madam Achieng", "Family of 4", "Office group", "Pastor Joseph", "Daniel"]) }), covers: rnd(1, 4) });
  if (o.status >= 300) { failed++; if (failed < 4) console.error("  order failed:", o.status, JSON.stringify(o.json)); continue; }
  const id = o.json.data.id;
  const lines = new Set([pick(mains), pick(drinks), ...(Math.random() < 0.5 ? [pick(extras)] : []), ...(Math.random() < 0.35 ? [pick(mains)] : [])]);
  for (const n of lines) {
    const r = await call("POST", `/hotel/orders/${id}/items`, token, businessId, { productId: menu[n].id, quantity: rnd(1, 2), ...(Math.random() < 0.2 && { note: pick(notes) }), ...(Math.random() < 0.15 && addons.length && { addonIds: [pick(addons).id] }) });
    if (r.status >= 300 && failed < 4) console.error("  item failed:", r.status, JSON.stringify(r.json));
  }
  await call("POST", `/hotel/orders/${id}/send`, token, businessId, {});
  const full = (await call("GET", `/hotel/orders/${id}`, token, businessId)).json.data;
  const method = pick(["cash", "mpesa", "mpesa", "mpesa", "card"]);
  const bill = await call("POST", `/hotel/orders/${id}/bill`, token, businessId, { amountPaid: Number(full.estimatedTotal), paymentMethod: method, ...(method === "mpesa" && { paymentReference: code() }) });
  if (bill.status < 300) made++; else { failed++; if (failed < 4) console.error("  bill failed:", bill.status, JSON.stringify(bill.json)); }
}
// A few orders left open, so the Tables screen shows a busy floor.
for (const t of tables.slice(1, 4)) {
  const o = await call("POST", `/hotel/tables/${t.id}/orders`, token, businessId, { covers: rnd(2, 4) });
  if (o.status >= 300) continue;
  for (const n of [pick(mains), pick(drinks)]) await call("POST", `/hotel/orders/${o.json.data.id}/items`, token, businessId, { productId: menu[n].id, quantity: rnd(1, 2) });
  await call("POST", `/hotel/orders/${o.json.data.id}/send`, token, businessId, {});
}
console.log(`  ${made} paid orders (${failed} failed), 3 tables still open`);
console.log(`\nDone. Business id: ${businessId}\nOptional, spread the orders over 30 days:\n  psql "$DATABASE_URL" -v biz=${businessId} -f scripts/spread-demo-dates.sql`);
