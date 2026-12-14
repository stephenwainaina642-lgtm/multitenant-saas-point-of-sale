// Builds a clearly marked SAMPLE shop ("Demo Shop Hardware / Spirits / Salon ...") for presentations. Uses only the normal API.
// Nothing here touches real clients; delete the demo business from the platform console when you are done.
//
// Step 1  create it:  node scripts/seed-shop-demo.mjs https://<api>/api create hardware|spirits|salon
//         It prints a sign-in. In the platform console: approve it and tick the pack in its Package box
//         (Hardware pack, Wines & spirits pack or Beauty pack).
// Step 2  fill it:    node scripts/seed-shop-demo.mjs https://<api>/api fill <email> <password>
// Step 3  spread the sales over 30 days (optional):  psql "$DATABASE_URL" -v biz=<business id printed by step 2> -f scripts/spread-demo-dates.sql
const base = (process.argv[2] || "").replace(/\/$/, "");
const mode = process.argv[3];
const KINDS = { hardware: { label: "Hardware", type: "retail", module: "Hardware pack" }, spirits: { label: "Spirits", type: "retail", module: "Wines & spirits pack" }, salon: { label: "Salon", type: "retail", module: "Beauty pack" } };
if (!base.startsWith("http") || !["create", "fill"].includes(mode)) { console.error("Usage: node scripts/seed-shop-demo.mjs https://<api>/api create hardware|spirits|salon  |  fill <email> <password>"); process.exit(1); }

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
  const kind = KINDS[process.argv[4]];
  if (!kind) { console.error("Say which shop: hardware, spirits or salon."); process.exit(1); }
  const stamp = Date.now().toString(36);
  const email = `demo-${stamp}@example.com`, password = "Demo-Pass-" + stamp.toUpperCase() + "9";
  const name = `Demo Shop ${kind.label} ${stamp}`;
  must(await call("POST", "/auth/register", null, null, { name: "Demo Owner", email, password, businessName: name, businessType: kind.type, acceptTerms: true }), "Sign-up");
  console.log(`\nDemo shop created.\n  email:    ${email}\n  password: ${password}\n\nNext, in the platform console: approve "${name}", open its Package box, tick "${kind.module}" and save. Then run:\n  node scripts/seed-shop-demo.mjs ${base} fill ${email} ${password}`);
  process.exit(0);
}

const [email, password] = [process.argv[4], process.argv[5]];
if (!email || !password) { console.error("Give the email and password printed by the create step."); process.exit(1); }
const login = must(await call("POST", "/auth/login", null, null, { email, password }), "Sign-in");
const token = login.token, entry = login.businesses?.[0];
if (!entry || !/^Demo Shop (Hardware|Spirits|Salon)/.test(entry.name)) { console.error("This account is not a Demo Shop business. Stopping so no real data is touched."); process.exit(1); }
const businessId = entry.id;
const kind = /Hardware/.test(entry.name) ? "hardware" : /Spirits/.test(entry.name) ? "spirits" : "salon";
console.log(`Filling ${entry.name} ...`);
const probeUrl = { hardware: "/hardware/sites", spirits: "/liquor/tots", salon: "/beauty/stylists" }[kind];
const probe = await call("GET", probeUrl, token, businessId);
if (probe.status === 403) { console.error(`\nThe ${KINDS[kind].module} is not switched on for this business yet. In the platform console, open the business, click Package, tick it and save. Then run this again.`); process.exit(2); }
if (probe.status >= 300) { console.error("\nCould not reach the business (" + probe.status + "). Is it approved yet?", JSON.stringify(probe.json)); process.exit(2); }
if ((probe.json.data ?? []).length > 0) { console.error("\nThis business already has data, so it looks filled already. Stopping so nothing is doubled."); process.exit(3); }

const cats = {};
const category = async (name) => cats[name] ??= must(await call("POST", "/categories", token, businessId, { name }), `Category ${name}`).id;
async function addProducts(prefix, list) {
  const out = {};
  for (const [i, [name, cat, cost, price, stock, unit]] of list.entries()) {
    const d = must(await call("POST", "/products", token, businessId, { name, sku: `${prefix}-${i + 1}`, costPrice: cost, sellingPrice: price, stockQuantity: stock, minimumStock: Math.max(3, Math.round(stock / 6)), unitOfMeasure: unit ?? "piece", taxClass: "standard", categoryId: await category(cat) }), `Product ${name}`);
    out[name] = { id: d.id, price, name };
  }
  console.log(`  ${list.length} products`);
  return out;
}
async function sell(sets, n, extra = () => ({})) {
  let made = 0, failed = 0;
  for (let i = 0; i < n; i++) {
    const lines = sets();
    const items = lines.map(([p, q]) => ({ productId: p.id, quantity: q, unitPrice: p.price }));
    const total = lines.reduce((s, [p, q]) => s + p.price * q, 0);
    const method = pick(["cash", "mpesa", "mpesa", "card"]);
    const x = extra();
    const r = await call("POST", "/sales", token, businessId, { items, paymentMethod: method, amountPaid: x.credit ? Math.round(total * 0.4) : total, ...(method === "mpesa" && { paymentReference: code() }), ...(x.body ?? {}) });
    if (r.status < 300) { made++; x.after?.(r.json.data); } else { failed++; if (failed < 4) console.error("  sale failed:", r.status, JSON.stringify(r.json)); }
  }
  console.log(`  ${made} sales (${failed} failed)`);
}

if (kind === "hardware") {
  const P = await addProducts("DEMO-HW", [
    ["Bamburi Cement 50kg", "Cement & Building", 690, 780, 400, "bag"], ["Savannah Cement 50kg", "Cement & Building", 670, 760, 300, "bag"], ["River Sand (tonne)", "Cement & Building", 1800, 2300, 40, "tonne"],
    ["Ballast (tonne)", "Cement & Building", 2000, 2600, 40, "tonne"], ["Building Blocks 6 inch", "Cement & Building", 55, 75, 2000, "piece"], ["Y12 Steel Bar 12m", "Steel", 1250, 1500, 220, "piece"],
    ["Y10 Steel Bar 12m", "Steel", 850, 1050, 260, "piece"], ["Binding Wire 1kg", "Steel", 190, 260, 120, "kg"], ["BRC Mesh A142", "Steel", 4600, 5400, 35, "sheet"],
    ["Iron Sheet Gauge 30 3m", "Roofing", 820, 980, 300, "sheet"], ["Iron Sheet Gauge 28 3m", "Roofing", 1100, 1300, 180, "sheet"], ["Roofing Nails 3 inch (kg)", "Roofing", 170, 240, 90, "kg"],
    ["Cypress Timber 2x4 12ft", "Timber", 560, 720, 200, "piece"], ["Cypress Timber 2x2 12ft", "Timber", 300, 400, 260, "piece"], ["Plywood 4x8 18mm", "Timber", 2700, 3300, 45, "sheet"],
    ["Crown Paint White 20L", "Paint", 5200, 6300, 25, "tin"], ["Crown Paint Cream 4L", "Paint", 1250, 1550, 60, "tin"], ["Paint Brush 4 inch", "Paint", 140, 220, 80, "piece"],
    ["PVC Pipe 4 inch 6m", "Plumbing", 1450, 1800, 70, "piece"], ["PVC Pipe 1/2 inch 6m", "Plumbing", 330, 450, 120, "piece"], ["Gate Valve 1/2 inch", "Plumbing", 260, 380, 60, "piece"],
    ["Kitchen Tap Chrome", "Plumbing", 650, 950, 40, "piece"], ["Twin Cable 2.5mm 100m", "Electrical", 4800, 5900, 30, "roll"], ["Socket Switch Double", "Electrical", 300, 450, 90, "piece"],
    ["LED Bulb 12W", "Electrical", 150, 250, 150, "piece"], ["Padlock 50mm", "Hardware", 280, 420, 70, "piece"], ["Door Hinge 4 inch (pair)", "Hardware", 120, 190, 100, "pair"],
    ["Hammer 16oz", "Tools", 420, 650, 40, "piece"], ["Spirit Level 24 inch", "Tools", 600, 900, 25, "piece"], ["Wheelbarrow", "Tools", 3300, 4200, 14, "piece"],
  ]);
  const custs = {};
  for (const [name, phone, limit, sites] of [["Mwangi Contractors", "0722111001", 150000, ["Kitengela Flats", "Syokimau Maisonettes"]], ["Karanja Builders", "0722111002", 80000, ["Ruiru Bungalow"]], ["Achieng Construction", "0722111003", 120000, ["Rongai Apartments", "Kiserian Villa"]], ["Mama Njeri", "0722111004", 20000, []]]) {
    const c = must(await call("POST", "/customers", token, businessId, { name, phone, creditLimit: limit }), `Customer ${name}`);
    custs[name] = { id: c.id, sites: [] };
    for (const s of sites) custs[name].sites.push(must(await call("POST", "/hardware/sites", token, businessId, { customerId: c.id, name: s, address: `${s}, Nairobi`, contactName: "Site foreman", contactPhone: "0733000" + rnd(100, 999), creditLimit: 150000 }), `Site ${s}`).id);
  }
  console.log("  4 customers, 5 building sites");
  const names = Object.keys(P), bulky = ["Bamburi Cement 50kg", "Savannah Cement 50kg", "Building Blocks 6 inch", "Y12 Steel Bar 12m", "Iron Sheet Gauge 30 3m", "Cypress Timber 2x4 12ft"];
  const sold = [];
  await sell(() => {
    const lines = new Map();
    for (let k = rnd(1, 3); k > 0; k--) { const n = Math.random() < 0.5 ? pick(bulky) : pick(names); lines.set(n, [P[n], bulky.includes(n) ? rnd(5, 40) : rnd(1, 6)]); }
    return [...lines.values()];
  }, 60, () => {
    const pro = Math.random() < 0.4, c = pro ? pick(Object.values(custs).filter((x) => x.sites.length)) : null;
    return { credit: pro && Math.random() < 0.6, body: c ? { customerId: c.id, siteId: pick(c.sites) } : {}, after: (s) => { if (pro) sold.push(s.id); } };
  });
  let notes = 0;
  for (const id of sold.slice(0, 8)) if ((await call("POST", "/hardware/deliveries", token, businessId, { saleId: id, deliverTo: pick(["Kitengela Flats", "Ruiru Bungalow", "Rongai Apartments"]), driver: pick(["Peter Mutua", "John Kioko"]), vehicle: pick(["KDD 214F", "KCB 880L"]), deliveryCharge: pick([0, 500, 1200]) })).status < 300) notes++;
  console.log(`  ${notes} delivery notes`);
} else if (kind === "spirits") {
  const P = await addProducts("DEMO-WS", [
    ["Tusker Lager 500ml", "Beer", 170, 250, 240, "bottle"], ["Guinness 500ml", "Beer", 190, 280, 120, "bottle"], ["Heineken 330ml", "Beer", 190, 300, 120, "bottle"], ["Balozi Lager 500ml", "Beer", 160, 230, 144, "bottle"],
    ["Smirnoff Vodka 750ml", "Spirits", 1300, 1800, 30, "bottle"], ["Johnnie Walker Red 750ml", "Spirits", 2200, 2900, 24, "bottle"], ["Jameson 750ml", "Spirits", 2600, 3500, 20, "bottle"],
    ["Gilbeys Gin 750ml", "Spirits", 1100, 1500, 24, "bottle"], ["Kenya Cane 750ml", "Spirits", 900, 1300, 30, "bottle"], ["Captain Morgan 750ml", "Spirits", 1700, 2300, 18, "bottle"],
    ["Four Cousins Red 750ml", "Wine", 850, 1300, 36, "bottle"], ["Nederburg Cabernet 750ml", "Wine", 1300, 1900, 24, "bottle"],
    ["Coca-Cola 500ml", "Mixers & Soft", 45, 80, 200, "bottle"], ["Soda Water 500ml", "Mixers & Soft", 45, 80, 120, "bottle"], ["Redbull 250ml", "Mixers & Soft", 150, 230, 60, "can"],
    ["Smirnoff Vodka 25ml tot", "Tots", 43, 100, 0, "tot"], ["Johnnie Walker Red 25ml tot", "Tots", 73, 150, 0, "tot"], ["Jameson 25ml tot", "Tots", 87, 180, 0, "tot"],
  ]);
  must(await call("PUT", "/liquor/products", token, businessId, { productIds: Object.values(P).filter((p) => !/Coca|Soda|Redbull/.test(p.name)).map((p) => p.id), isAlcohol: true }), "Mark alcohol");
  const links = [];
  for (const [b, t] of [["Smirnoff Vodka 750ml", "Smirnoff Vodka 25ml tot"], ["Johnnie Walker Red 750ml", "Johnnie Walker Red 25ml tot"], ["Jameson 750ml", "Jameson 25ml tot"]]) {
    const l = must(await call("POST", "/liquor/tots", token, businessId, { bottleProductId: P[b].id, totProductId: P[t].id, totsPerBottle: 30 }), `Link ${b}`);
    links.push(l.id); must(await call("POST", `/liquor/tots/${l.id}/open`, token, businessId, { bottles: 2 }), `Open ${b}`);
  }
  console.log("  3 bottles linked to tots, 2 bottles opened each");
  const names = Object.keys(P).filter((n) => !/tot$/.test(n)), tots = Object.keys(P).filter((n) => /tot$/.test(n));
  await sell(() => {
    const lines = new Map();
    for (let k = rnd(1, 3); k > 0; k--) { const n = pick(names); lines.set(n, [P[n], /Lager|Guinness|Heineken|Coca|Soda/.test(n) ? rnd(1, 6) : 1]); }
    if (Math.random() < 0.35) { const n = pick(tots); lines.set(n, [P[n], rnd(1, 4)]); }
    return [...lines.values()];
  }, 70, () => ({ body: { ageConfirmed: true } }));
} else {
  const P = await addProducts("DEMO-SL", [
    ["Shampoo 400ml", "Hair care", 380, 650, 24, "bottle"], ["Conditioner 400ml", "Hair care", 400, 700, 20, "bottle"], ["Hair Oil 100ml", "Hair care", 220, 450, 30, "bottle"],
    ["Relaxer Kit", "Hair care", 450, 800, 16, "kit"], ["Braiding Hair (pack)", "Hair care", 120, 250, 80, "pack"], ["Nail Polish", "Nails", 150, 300, 40, "bottle"], ["Face Cream 50ml", "Skin care", 500, 950, 18, "jar"],
  ]);
  const S = {};
  for (const [name, cat, price, mins] of [["Haircut & Blow-dry", "Hair", 800, 45], ["Braids (box)", "Hair", 2500, 240], ["Cornrows", "Hair", 1200, 90], ["Relaxer & Style", "Hair", 2000, 120], ["Wash & Set", "Hair", 700, 60], ["Gel Manicure", "Nails", 1200, 60], ["Pedicure", "Nails", 1000, 60], ["Facial", "Skin", 1800, 60], ["Massage (60 min)", "Spa", 3000, 60], ["Makeup", "Makeup", 2500, 60]]) {
    const s = must(await call("POST", "/beauty/services", token, businessId, { name, category: cat, price, durationMinutes: mins }), `Service ${name}`);
    S[name] = { id: s.id, productId: s.productId ?? s.id, price, name, mins };
  }
  const sty = [];
  for (const [name, a, b] of [["Faith", 40, 10], ["Mercy", 35, 10], ["Brian", 30, 8]]) sty.push(must(await call("POST", "/beauty/stylists", token, businessId, { name, phone: "0711000" + rnd(100, 999), serviceCommissionPercent: a, productCommissionPercent: b }), `Stylist ${name}`));
  const clients = [];
  for (const [name, phone] of [["Wanjiru Mwangi", "0722300111"], ["Akinyi Otieno", "0722300112"], ["Amina Hassan", "0722300113"], ["Grace Wambui", "0722300114"], ["Joy Chebet", "0722300115"], ["Naomi Kariuki", "0722300116"]]) clients.push(must(await call("POST", "/customers", token, businessId, { name, phone }), `Client ${name}`));
  console.log(`  ${Object.keys(S).length} services, ${sty.length} stylists, ${clients.length} clients`);
  const sNames = Object.keys(S), pNames = Object.keys(P);
  await sell(() => {
    const lines = new Map();
    for (let k = rnd(1, 2); k > 0; k--) { const n = pick(sNames); lines.set(n, [{ id: S[n].productId, price: S[n].price }, 1]); }
    if (Math.random() < 0.3) { const n = pick(pNames); lines.set(n, [P[n], 1]); }
    return [...lines.values()];
  }, 60, () => ({ body: { stylistId: pick(sty).id, tip: pick([0, 0, 50, 100, 200]), ...(Math.random() < 0.5 && { customerId: pick(clients).id }) } }));
  let booked = 0;
  for (let i = 0; i < 8; i++) {
    const at = new Date(Date.now() + (i % 3) * 864e5); at.setHours(9 + i, 0, 0, 0);
    const c = pick(clients), s = S[pick(sNames)];
    if ((await call("POST", "/beauty/appointments", token, businessId, { clientName: c.name, clientPhone: "0722300111", customerId: c.id, stylistId: sty[i % 3].id, serviceId: s.id, startsAt: at.toISOString() })).status < 300) booked++;
  }
  console.log(`  ${booked} appointments booked`);
}
console.log(`\nDone. Business id: ${businessId}\nOptional, spread sales over 30 days:\n  psql "$DATABASE_URL" -v biz=${businessId} -f scripts/spread-demo-dates.sql`);
