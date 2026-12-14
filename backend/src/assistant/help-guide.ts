/**
 * The how-to guide behind the in-app assistant. Plain steps for each area of the system, matched to a question by keywords.
 * It works with no AI at all; when an AI is switched on it reads these same topics and explains them in the person's own words.
 * Only topics for features this business has switched on are offered.
 */
export type Topic = { id: string; title: string; area: string; module?: string; words: string; steps: string[]; tip?: string };

export const TOPICS: Topic[] = [
  { id: "sell", title: "Make a sale at the till", area: "Point of Sale", words: "sell sale till checkout cashier new sale ring up customer buy scan barcode receipt pay payment",
    steps: ["Open Point of Sale from the menu.", "Tap a product to add it, or search by name, or tap the camera to scan a barcode. Tap again to add more.", "Check the cart on the right. To change a quantity, edit the number in the cart.", "Pick how the customer pays: Cash, M-Pesa, Card or Bank. For M-Pesa, type the M-Pesa code.", "Optionally tap Add a customer, so the sale is saved in their history or goes on their account.", "Tap Complete sale. The receipt opens: print it, or send it on WhatsApp."],
    tip: "Dishes and services that keep no stock show Made to order, and always sell." },
  { id: "credit-sale", title: "Sell on credit (customer pays later)", area: "Point of Sale", words: "credit later debt owe account partial balance pay later on account",
    steps: ["In Point of Sale add the products.", "Tap Add a customer and choose who is buying. A credit sale always needs a customer.", "Type the amount they pay now in Amount received. Leave it at 0 if they pay nothing today.", "Tap Complete sale. The unpaid amount is added to what the customer owes.", "Later, record their payment from Customers, or see who owes you in Credit control."] },
  { id: "park", title: "Park a sale and serve another customer", area: "Point of Sale", words: "park hold pause wait resume set aside suspend",
    steps: ["Fill the cart as normal.", "Tap Park in the cart. The sale is set aside.", "Serve the next customer.", "Find the sale under Parked sales (the yellow list) and tap Resume when the first customer returns."],
    tip: "Parked sales stay on that till's browser. They don't reserve stock." },
  { id: "weight", title: "Sell by weight or volume", area: "Point of Sale", words: "weight kg kilo gram litre decimal loose scale 0.5 half",
    steps: ["In Products, set the product's unit to kg, g, l or ml.", "At the till, tap the product. The quantity becomes a box where you type a decimal such as 0.75.", "Complete the sale. Stock reduces by exactly that amount."] },
  { id: "void", title: "Cancel a sale (void) or refund", area: "Sales", words: "void cancel refund reverse wrong mistake return undo delete sale credit note",
    steps: ["Open Sales and find the sale in Sales history, using its receipt number.", "Open it to see Sale details, then tap Void sale. To fix only the quantities, tap Edit quantities instead.", "Give a reason and say how the money goes back, for example cash.", "Stock goes back and the sale is marked voided. It stays on record with the reason, so it can't quietly vanish."],
    tip: "Only roles with the permission can void. Ask the owner or manager." },
  { id: "tables", title: "Take an order at a table and bill it", area: "Tables & Orders", module: "tables", words: "table order waiter kitchen bill restaurant eatery dine meal send kitchen ticket guests",
    steps: ["Open Tables & Orders and tap a free table (green dot).", "Optionally type the guest's name and number of guests, then tap Open order.", "Tap menu dishes to add them. To add extras like extra egg, tap the add-on first. Type a kitchen note such as no onions before tapping the dish.", "Tap Send to kitchen. A kitchen ticket prints.", "When they are ready to pay, tap Bill, choose Cash, M-Pesa or Card, and tap Confirm payment and print. The receipt opens.", "The table turns green again."],
    tip: "On a phone, the green bar at the bottom shows the running total. Tap View order." },
  { id: "split-bill", title: "Split a bill between guests", area: "Tables & Orders", module: "tables", words: "split separate bill guests share each pay separately part",
    steps: ["Open the table and tap Bill.", "Tick the items for one guest. Use All or None to change the selection.", "Choose how that guest pays and tap Confirm payment.", "That guest gets their own receipt. The rest stay on the table until billed."] },
  { id: "takeaway", title: "Takeaway and packed food", area: "Tables & Orders", module: "tables", words: "takeaway take away packed wrap parcel carry go pack container to go",
    steps: ["Add tables named Takeaway 1, Takeaway 2 and so on under Add or remove tables, so each customer has their own bill.", "Open a Takeaway table and add the dishes. For each packed dish, tap the Takeaway pack add-on first so the pack is charged.", "Send to kitchen, then Bill as usual.", "The receipt prints TAKEAWAY at the top, and the dashboard shows Takeaway today."],
    tip: "Any table with takeaway in its name is counted as takeaway. Create the Takeaway pack add-on under Menu extras and charges with your price." },
  { id: "menu", title: "Add dishes and drinks to the menu", area: "Products", words: "menu dish drink add product new item made to order price category food",
    steps: ["Open Products and use the Add a product form.", "Type the name, selling price and category.", "For dishes that are cooked to order, tick Made to order so they never show as sold out.", "For bottled sodas, water or beer, leave it unticked and enter the stock quantity.", "Save. The item appears in the till and in Tables & Orders."] },
  { id: "import", title: "Load many products from a CSV or Excel file", area: "Products", words: "import csv excel upload bulk many products file spreadsheet load menu price list",
    steps: ["Open Products and use Import products.", "Pick your file. It needs columns such as name, selling price, cost price, stock and category.", "Tick Skip products that already exist if some are already loaded.", "Check the preview. Fix any rows marked with a problem.", "Confirm the import."],
    tip: "Upload the file straight from where you saved it. Opening it in a spreadsheet app first can change long barcodes into 2E+12." },
  { id: "stock-add", title: "Receive stock or correct a stock count", area: "Inventory", words: "stock receive restock add inventory count adjust correct damaged lost opening quantity delivery",
    steps: ["Open Inventory and find Record a stock movement.", "Choose the product, and the type: stock in (a delivery), stock out (damaged or lost) or an adjustment to the count you made.", "Enter the quantity and a note.", "Save. The change is recorded in Movement history with your name."],
    tip: "To receive from a supplier with their invoice, use Purchases instead." },
  { id: "purchase", title: "Buy from a supplier (purchases)", area: "Purchases", module: "purchasing", words: "purchase supplier buy order receive invoice pay supplier bill",
    steps: ["Add the supplier under Suppliers if they are new.", "Open Purchases and use Record a purchase.", "Choose the supplier, add the products and quantities with their buying prices.", "Save to receive the stock, and record any payment you made.", "Pay the remaining balance later from the same purchase."] },
  { id: "customers", title: "Add customers and see what they owe", area: "Customers", words: "customer add client phone owe balance statement history pin",
    steps: ["Open Customers and tap + New customer.", "Type the name and phone number. Add the KRA PIN if they need it on receipts.", "Open a customer to see their purchases, payments and balance."] },
  { id: "employees", title: "Add staff and give them access", area: "Employees", module: "employees", words: "employee staff cashier waiter manager role permission invite pin login access user",
    steps: ["Open Employees and choose Send a sign-in link.", "Pick a role: Cashier, Manager or a custom role.", "Copy the link and the PIN. Send the link to them, and give them the PIN separately.", "Sign-in links shows pending invites. Reset password is on each employee. To change what a role can do, edit the role's permissions."],
    tip: "Give cashiers only what they need. Voiding, discounts and reports can be limited to managers." },
  { id: "reports", title: "See reports, profit and best sellers", area: "Reports", words: "report profit sales best seller summary total revenue month week analytics margin",
    steps: ["Open Reports.", "Choose the dates.", "Read the summary: sales, expenses, profit, best sellers, sales by category and payment method.", "The dashboard also shows Best sellers for the last 30 days."] },
  { id: "z-report", title: "Close the day with a Z report", area: "Reports", words: "z report x report end of day close day closing cash up till summary eTIMS kra",
    steps: ["Open Reports and scroll to the bottom, to KRA reports.", "X report shows the sales since the last close and changes nothing. Print it any time.", "Close day (Z report) closes the day, numbers the report and saves it.", "Earlier Z reports can be reopened and printed from the list under it."] },
  { id: "shifts", title: "Open a shift and cash up", area: "Shifts", module: "shifts", words: "shift cash up float opening closing counted till drawer cashier difference",
    steps: ["Open Shifts and under Start your shift, enter the opening float and tap Open shift.", "Sell during the shift as normal.", "At the end, tap Close shift, count the cash and enter it. The Cash-up summary shows the difference.", "Print the cash-up, with lines for the cashier and manager to sign."] },
  { id: "expenses", title: "Record an expense", area: "Expenses", module: "expenses", words: "expense spend cost rent salary electricity pay out money out bill",
    steps: ["Open Expenses and use Record an expense.", "Pick the category, the amount, the date and a note.", "Save. It reduces the profit shown in Reports."] },
  { id: "mpesa", title: "Record and see M-Pesa payments", area: "M-PESA Statement", module: "mpesa", words: "mpesa m-pesa statement till paybill code stk prompt payment safaricom",
    steps: ["At the till or when billing a table, choose M-Pesa and type the M-Pesa code from the customer's message.", "Open M-PESA Statement to see the payments received.", "Live payment notifications need your till or paybill registered with Safaricom (C2B). Ask support if the Live statement shows an error."] },
  { id: "settings", title: "Set your business name, address and receipt details", area: "Settings", words: "settings business details name address phone email kra pin receipt logo vat tax paper printer",
    steps: ["Open Settings.", "Fill in the business name, address, phone, email and KRA PIN. They print at the top of every receipt.", "Choose the receipt paper size for this device, 80 mm or 58 mm.", "Save."],
    tip: "Logos are not shown on receipts yet." },
  { id: "quote", title: "Make a quotation or an invoice", area: "Quotations / Invoices", module: "documents", words: "quote quotation invoice proposal estimate send customer pdf print",
    steps: ["Open Quotations or Invoices and choose New.", "Choose the customer and add the items and prices.", "Save, then print it or send it to the customer.", "A quotation can be turned into a sale when the customer accepts."] },
  { id: "layby", title: "Lay-by: reserve an item and pay in parts", area: "Lay-by", module: "layby", words: "layby lay-by reserve deposit instalment hold item pay in parts",
    steps: ["Open Lay-by and start a new one.", "Choose the customer and the items. Stock is reserved at once.", "Record the deposit and later instalments.", "When fully paid, complete it and hand over the goods."] },
  { id: "loyalty", title: "Loyalty points", area: "Customers", module: "loyalty", words: "loyalty points reward redeem discount earn customer",
    steps: ["Choose a customer at the till. They earn 1 point for every KSh 100 paid.", "Each point is worth KSh 1 off. At the till, choose to use points before completing the sale.", "Points used and earned print on the receipt."] },
  { id: "offers", title: "Offers and promotions", area: "Offers", module: "supermarket", words: "offer promotion multibuy bulk price discount 3 for percent off special deal",
    steps: ["Open Offers and use New offer.", "Pick the product and the type: multi-buy (3 for KSh 500), bulk price, or percent off.", "Set the start and end dates if needed.", "Tap Save offer. The till applies the best offer by itself and shows what the customer saved."] },
  { id: "stocktake", title: "Count shelves (stock-take)", area: "Stock-take", module: "supermarket", words: "stocktake stock take count shelves audit scan difference approve variance",
    steps: ["Open Stock-take and tap Start a stock-take.", "Scan each product with the phone camera, or search for it, enter the quantity you counted and tap Save count.", "Review the differences and their value at cost.", "Approve to correct the stock. Nothing changes until you approve, and approving cannot be undone. Cancel stock-take throws the count away."] },
  { id: "expiry", title: "Track expiry dates", area: "Expiry", module: "supermarket", words: "expiry expire date batch expired shelf life write off best before",
    steps: ["Open Expiry. When a delivery arrives, use Record a delivery: choose the product, the quantity and its expiry date, and tap Save.", "The list shows what has expired or will expire soon.", "Tap Write off on expired items to remove them from stock."] },
  { id: "packs", title: "Sell cartons and packs", area: "Products", module: "supermarket", words: "carton pack case dozen crate bulk single unit wholesale",
    steps: ["Open Offers and find Cartons and packs. Choose the product, name the pack, say how many units it holds (for example 24) and its price, and tap Save pack.", "At the till, a button for the carton appears under the product. Tap it to add the whole carton.", "Stock is still counted in single units."] },
  { id: "labels", title: "Print shelf price tags and barcodes", area: "Labels", module: "supermarket", words: "label tag shelf price barcode print sticker",
    steps: ["Open Labels.", "Search for products and set how many labels each needs, or choose Select shown.", "Choose a size: small shelf tag, medium label, or A4 sheet.", "Print."] },
  { id: "returns", title: "Return goods to a supplier", area: "Returns", module: "supermarket", words: "return supplier damaged expired wrong item credit send back",
    steps: ["Open Returns and choose the supplier and the reason.", "Search for the products and enter the quantities. The cost fills in from the buying price.", "Save. The stock leaves, and the value comes off what you owe the supplier."] },
  { id: "credit-control", title: "Chase customer debts (ageing and statements)", area: "Credit control", module: "credit", words: "ageing aging debt overdue statement reminder chase owe terms days whatsapp",
    steps: ["Open Credit control to see who owes you, grouped by how late the debt is.", "Set payment terms on a customer, for example 30 days.", "Open a customer to see a statement you can print.", "Tap the WhatsApp button to send a payment reminder."] },
  { id: "price-levels", title: "Different prices for contractors and wholesale", area: "Price levels", module: "pricelevels", words: "price level contractor wholesale special price discount margin floor minimum",
    steps: ["Open Price levels and create a level, such as Contractor with 5% off.", "Set special prices per product if needed.", "Put a customer on a level. At the till their prices apply by themselves.", "Set a minimum margin so staff cannot sell below your lowest profit."] },
  { id: "units", title: "Sell one product in several units", area: "Selling units", module: "units", words: "units half bag kilo per kg split piece cement unit conversion",
    steps: ["Open Selling units and choose the product, such as Cement 50 kg.", "Add a unit, for example half bag, and how much of the product it uses.", "Set its price.", "At the till, tap the unit to sell it. All units share one stock count."] },
  { id: "tots", title: "Sell tots from a bottle", area: "Wines & spirits", module: "liquor", words: "tot tots bottle open pour spirits bar shot variance",
    steps: ["Make two products: the bottle (with stock) and the tot (price per tot, stock 0).", "In Wines & spirits, open Tots, choose the bottle and the tot, enter how many tots a bottle holds (for example 30), and tap Link.", "When the counter runs out, tap Open bottle. One bottle leaves stock and the tots are added.", "Sell the tot product at the till. The Tots tab shows tots opened, sold and any missing."] },
  { id: "age-check", title: "Age check, selling hours and licence", area: "Wines & spirits", module: "liquor", words: "age check licence license hours alcohol 18 id minor selling hours expiry",
    steps: ["In Wines & spirits, mark which products are alcohol.", "Set the legal age and the selling hours, and choose Off, Warn or Block.", "Enter the licence number and its expiry date. The till warns 30 days before expiry.", "At the till, the cashier ticks that the customer's age was confirmed."],
    tip: "Check the current legal age and hours with your county." },
  { id: "empties", title: "Crates, bottles and deposits (empties)", area: "Wines & spirits", module: "liquor", words: "empties empty crate bottle deposit return refund",
    steps: ["In Wines & spirits, open Empties and set up each type with its deposit.", "When a customer returns empties at the till, enter the number returned. The deposit comes off the bill.", "Empties build up in stock to return to the distributor."] },
  { id: "sites", title: "Building sites, delivery notes and quotations", area: "Hardware", module: "hardware", words: "hardware site contractor delivery note deliver building project credit limit",
    steps: ["Open Hardware and add the customer's building sites, each with a credit limit.", "At the till, choose the customer and the site for the sale.", "To deliver, open Delivery notes, choose a completed sale, and add where to deliver, the driver and the charge.", "Print the delivery note. It shows what to collect on delivery and has signature lines."] },
  { id: "beauty", title: "Stylists, services and appointments", area: "Beauty", module: "beauty", words: "salon beauty stylist service appointment booking commission tip client hair",
    steps: ["Open Beauty and add stylists with their commission rates.", "Add services with a price and duration.", "Book appointments by day, stylist and time. Use Arrived, Done, No-show or Cancel.", "At the till, choose Served by and add the tip.", "The Commission report shows what to pay each stylist."] },
  { id: "memberships", title: "Memberships and visit passes", area: "Memberships", module: "memberships", words: "membership gym pass visits plan monthly member check-in freeze renew",
    steps: ["Open Memberships, then Plans, and add a plan: monthly, or a pack of visits.", "Sell the plan at the till to a named customer. The membership starts at once.", "At the door, open the Check-in tab, type a name or phone number, and tap Check in. Green means they can enter.", "In Members you can freeze, add days or cancel."] },
  { id: "rooms", title: "Guest rooms: check-in and charge to room", area: "Rooms", module: "rooms", words: "room guest check in check out stay charge folio deposit hotel accommodation booking",
    steps: ["Open Rooms and check a guest in with their room and deposit.", "Meals can be charged to the room when billing a table, by choosing Charge to room.", "At check-out, open the folio, settle the balance and check them out."] },
  { id: "branches", title: "Several branches", area: "Branches", module: "branches", words: "branch shop location transfer stock between outlet",
    steps: ["Open Branches and add each branch.", "Use the branch switcher on the left to work in one branch.", "To move stock between branches, create a transfer.", "Reports can be viewed per branch."] },
  { id: "payroll", title: "Run payroll", area: "Payroll", module: "payroll", words: "payroll salary wages pay staff payslip paye nssf",
    steps: ["Open Payroll and prepare a draft for the month.", "Review each employee's pay and deductions.", "Salaries are paid only by the owner, on this screen, with the owner's PIN."] },
  { id: "pharmacy", title: "Pharmacy and SHA claims", area: "Pharmacy", module: "pharmacy", words: "pharmacy sha dispensing prescription drug claim patient social health",
    steps: ["At the till, tick the dispensing option and enter the prescription details.", "For SHA, enter the patient's member number and the amount SHA covers.", "Claims waiting to be submitted show on the dashboard."] },
  { id: "dashboard", title: "Read the dashboard", area: "Dashboard", words: "dashboard home overview cards today numbers highlights what is",
    steps: ["The top four cards show revenue, orders, stock and unpaid sales.", "Your business today shows cards for the features you use. Red and amber cards need attention first, and tapping a card opens its screen.", "Best sellers shows your top items for the last 30 days.", "Sales overview shows the week's takings."] },
  { id: "offline", title: "Selling when the internet is down", area: "Point of Sale", words: "offline internet down no network sync waiting queue connection",
    steps: ["Keep selling. The till saves sales on the device.", "The badge shows how many are waiting to sync.", "When the internet returns, they send by themselves. Don't sign out until the badge is clear."],
    tip: "Offers, price levels and some checks apply only when online." },
  { id: "install", title: "Put nexaPOS on a phone or computer", area: "Setup", words: "install app phone home screen computer download windows add to home install",
    steps: ["On a phone, open the site in Chrome or Safari, then choose Add to Home Screen.", "On Windows, use the installer from your nexaPOS contact.", "Sign in with your email and password."] },
];

const STOP = new Set(["how", "do", "i", "to", "the", "a", "an", "my", "can", "you", "me", "is", "it", "of", "in", "on", "for", "and", "or", "what", "where", "when", "does", "should", "want", "need", "please", "tell", "show", "explain", "use", "using", "make", "get", "with", "this", "that", "about", "system", "app"]);
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, " ").replace(/\s+/g, " ").trim();
const stem = (w: string) => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/, "") : w);
const wordsOf = (s: string) => norm(s).split(" ").filter((w) => w.length > 1 && !STOP.has(w)).map(stem);

export type Found = { topic: Topic; score: number };

/** The best matching topics for a question, only for features this business has. */
export function findTopics(question: string, modules: Set<string>, limit = 3): Found[] {
  const q = wordsOf(question);
  if (q.length === 0) return [];
  const have = TOPICS.filter((t) => !t.module || modules.has(t.module));
  const scored = have.map((t) => {
    const hay = new Set(wordsOf(`${t.words} ${t.title} ${t.area}`));
    let score = 0;
    for (const w of q) {
      if (hay.has(w)) score += 2;
      else if ([...hay].some((h) => h.length > 3 && w.length > 3 && (h.startsWith(w) || w.startsWith(h)))) score += 1;
    }
    if (norm(t.title).includes(norm(question).slice(0, 20)) && norm(question).length > 6) score += 3;
    return { topic: t, score };
  }).filter((f) => f.score >= 2).sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

export const topicList = (modules: Set<string>) => TOPICS.filter((t) => !t.module || modules.has(t.module)).map((t) => ({ id: t.id, title: t.title, area: t.area }));

/** A readable answer from one topic, with numbered steps. */
export function formatTopic(t: Topic): string {
  return [`${t.title}`, ...t.steps.map((s, i) => `${i + 1}. ${s}`), ...(t.tip ? [`Tip: ${t.tip}`] : [])].join("\n");
}

export const looksLikeHowTo = (q: string) => /\b(how(?! (much|many|often|well|long ago|did|do we|are we|is my|are my))|where|steps?|guide|explain|teach|show me|set ?up|what is|what does|help|procedure|way to|can i|can you|should i)\b/i.test(q);
