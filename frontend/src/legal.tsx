import type { ReactNode } from "react";

/** Keep in step with TERMS_VERSION in backend/src/lib/terms.ts. */
export const TERMS_VERSION = "2026-12-04";
/** Edit these when the business is registered or the contact details change. */
const OPERATOR = "nexaPOS, operated by Stephen Wainaina";
const CONTACT_PHONE = "0718 456 448";
const CONTACT_PLACE = "Kenya";

type Section = { title: string; body: ReactNode };

const TERMS: Section[] = [
  { title: "1. Who we are and what this covers", body: <p>These Terms are between you (the business or person who creates an account) and {OPERATOR} ("nexaPOS", "we"). They cover the nexaPOS point-of-sale service on the web and the offline shop-server version (together, "the Service"). By ticking the box when you create an account, or by using the Service, you agree to them.</p> },
  { title: "2. Your account", body: <ul><li>You must give true details and keep your password and your staff PINs private. What is done with your login is treated as done by you.</li><li>The person who creates the business is its owner. The owner decides which team members get which permissions, including who can open Settings.</li><li>You are responsible for the people you add, and for telling us if you think an account was used without permission.</li></ul> },
  { title: "3. Packages, licence and payment", body: <ul><li>We give you a non-exclusive, non-transferable right to use the Service for your own business, in line with your package: number of branches, team members and the optional modules you have (for example lay-by, loyalty points, tables, rooms, KRA eTIMS).</li><li>Prices are in Kenya shillings and are shown to you before you pay. Subscriptions are paid in advance for the period you choose. Training or set-up fees, where they apply, are shown separately.</li><li>If a subscription ends without payment, the business moves to a read-only state: you can still view and export your data, but cannot make new changes until you renew.</li><li>You may not copy, resell, sub-license or reverse-engineer the Service, or share one licence between unrelated businesses.</li></ul> },
  { title: "4. Your data stays yours", body: <p>The sales, stock, customer and other records you put into the Service belong to you. You can view and export them at any time, including while a subscription is expired. We use them only to run the Service for you, as described in our Privacy Policy. You promise that you have the right to put them in, including the details of your customers.</p> },
  { title: "5. Tax, receipts and KRA eTIMS", body: <ul><li>The Service can calculate VAT and send receipts and credit notes to the Kenya Revenue Authority (KRA) eTIMS when you switch that module on. You stay responsible for your own tax registration, tax rates, tax classes and returns. Check the figures you set up.</li><li>KRA's own rules apply to receipts it has signed: they cannot be edited, and a sale is cancelled with a credit note. If KRA cannot be reached, a sale is kept as pending and sent when the connection returns.</li><li>The KRA eTIMS connection works only when your KRA registration and device details are valid. We are not responsible for decisions or delays by KRA.</li></ul> },
  { title: "6. Payments you take through the Service", body: <p>Where you connect M-Pesa, Pesapal or another payment provider, money moves between your customer, the provider and you under the provider's own terms. We do not hold your customers' money. You are responsible for keeping your provider credentials safe and for confirming payments.</p> },
  { title: "7. Offline use and backups", body: <ul><li>The Service can keep working without internet. Sales made offline are saved on the device and sent when it is online again. Keep the device charged and do not clear the browser's data before they are sent.</li><li>The offline shop-server version stores your data on your own computer. You are responsible for that computer, for keeping regular backups, and for safeguarding the recovery code shown at set-up.</li></ul> },
  { title: "8. Acceptable use", body: <p>Do not use the Service to break the law, to record sales you did not make, to avoid tax, to send spam, to attack or overload the Service, or to look at another business's data. We may suspend an account that does, after warning you where we reasonably can.</p> },
  { title: "9. Availability and changes", body: <p>We work to keep the Service available and safe, but we cannot promise it will never be interrupted or free of mistakes. We may improve, change or retire features, and will give notice of changes that matter to you. We may update these Terms; the date at the top shows the version, and we will ask you to accept a new version where the change is important.</p> },
  { title: "10. Our responsibility", body: <p>The Service is provided "as is" to the extent the law allows. We are not responsible for losses that come from your setup choices, wrong tax settings, hardware or internet failures, loss of a device, third-party providers (including KRA, M-Pesa and Pesapal), or events outside our control. Where we are responsible, our total liability for any claim is limited to what you paid us for the Service in the three months before the claim. Nothing here limits any right you have under Kenyan law that cannot be limited.</p> },
  { title: "11. Ending the agreement", body: <p>You may stop using the Service at any time; export your data first. We may end or suspend the Service for a business that seriously or repeatedly breaks these Terms, or that has not paid. After an account has ended we keep data only for as long as the Privacy Policy and the law allow, then delete it.</p> },
  { title: "12. Law and disputes", body: <p>These Terms are governed by the laws of Kenya. We will first try to settle any dispute by talking to you. If that fails, the courts of Kenya have jurisdiction.</p> },
  { title: "13. Contact", body: <p>Questions about these Terms: {CONTACT_PHONE} ({CONTACT_PLACE}).</p> },
];

const PRIVACY: Section[] = [
  { title: "1. About this policy", body: <p>This explains what personal information {OPERATOR} ("nexaPOS", "we") handles when you use the Service, why, and your rights under the Kenya Data Protection Act, 2019. For the information you put in about your own customers, you are the data controller and we act as your processor, using it only to run the Service for you.</p> },
  { title: "2. What we collect", body: <ul><li><strong>Account details:</strong> your name, email, phone (if given), password (stored only as a one-way hash), staff PINs (also hashed), and the date you accepted these terms.</li><li><strong>Business records you enter:</strong> sales, products, stock, expenses, customers (name, phone, email, KRA PIN, loyalty points, balances), suppliers, employees and their roles.</li><li><strong>Payment and tax connections:</strong> provider and KRA eTIMS settings. Secret keys are stored encrypted. We do not store card numbers.</li><li><strong>Technical data:</strong> sign-in times, branch, device type and error logs, used to keep the Service secure and working.</li></ul> },
  { title: "3. Why we use it", body: <><ul><li>To provide the Service you asked for: accounts, sales, receipts, reports, backups, sync between devices.</li><li>To keep it secure and prevent fraud or misuse.</li><li>To bill your subscription and give support.</li><li>To meet legal duties, such as sending signed receipts to KRA when you switch eTIMS on.</li></ul><p>We do not sell personal information and we do not use your business or customer data for advertising.</p></> },
  { title: "4. Who we share it with", body: <ul><li><strong>KRA</strong>, when you use eTIMS: the sale, item, tax and customer PIN details needed for signed receipts and stock reporting.</li><li><strong>Service providers</strong> that help us run the Service, such as hosting and database providers (for example Supabase, Render and Vercel), email delivery, and the payment providers you connect (for example Safaricom M-Pesa and Pesapal). They may handle data outside Kenya; we choose providers with sound security practices.</li><li><strong>Authorities</strong>, where the law requires it.</li></ul> },
  { title: "5. How long we keep it", body: <p>We keep your records while your account is active and for the time needed to meet tax and legal record-keeping duties. When an account is closed we delete or anonymise its data after a reasonable period unless the law requires us to keep it. Backups are overwritten on a regular cycle.</p> },
  { title: "6. How we protect it", body: <p>Data is sent over encrypted connections, passwords and PINs are hashed, integration secrets are encrypted, and each business can see only its own data. No system is perfectly secure; you help by keeping passwords private, using staff PINs and permissions, and signing out of shared devices.</p> },
  { title: "7. Your rights", body: <p>You may ask to see, correct, export or delete the personal information we hold about you, to object to or restrict certain uses, and to withdraw consent where we rely on it. Business owners can export their records from the app. To use a right, contact us below. If you are not satisfied, you may complain to the Office of the Data Protection Commissioner (ODPC) of Kenya.</p> },
  { title: "8. Your customers' information", body: <p>If you record your customers' details (including loyalty and lay-by records), you must have a lawful reason to do so, tell them how you use it, and keep it accurate. Ask us if a customer asks you to delete their information and you need help doing it.</p> },
  { title: "9. Cookies and local storage", body: <p>We use browser storage only to keep you signed in, remember device settings (such as receipt paper size) and hold sales made offline until they are sent. We do not use advertising trackers.</p> },
  { title: "10. Changes and contact", body: <p>We will update this policy as the Service changes; the date above shows the version, and important changes will be shown in the app. Questions or requests: {CONTACT_PHONE} ({CONTACT_PLACE}).</p> },
];

/** The Terms of Service and Privacy Policy as a plain public page (opened from /#terms and /#privacy). */
export function LegalPage({ kind }: { kind: "terms" | "privacy" }) {
  const sections = kind === "terms" ? TERMS : PRIVACY;
  return (
    <main style={{ maxWidth: 760, margin: "0 auto", padding: "32px 20px 64px", lineHeight: 1.65, color: "#1a1d21", background: "#fff", minHeight: "100vh", fontSize: 15 }}>
      <nav style={{ display: "flex", gap: 16, fontSize: 14, marginBottom: 24 }}>
        <a href="/">← Back to nexaPOS</a>
        <a href="/#terms" style={{ fontWeight: kind === "terms" ? 700 : 400 }}>Terms of Service</a>
        <a href="/#privacy" style={{ fontWeight: kind === "privacy" ? 700 : 400 }}>Privacy Policy</a>
      </nav>
      <h1 style={{ marginBottom: 4 }}>{kind === "terms" ? "Terms of Service" : "Privacy Policy"}</h1>
      <p style={{ color: "#555", marginTop: 0 }}>Version {TERMS_VERSION}</p>
      {sections.map((s) => (
        <section key={s.title} style={{ marginTop: 22 }}>
          <h2 style={{ fontSize: 18, marginBottom: 6 }}>{s.title}</h2>
          {s.body}
        </section>
      ))}
    </main>
  );
}

/** "Terms · Privacy" links that open the pages in a new tab. */
export function LegalLinks() {
  return (
    <>
      <a href="/#terms" target="_blank" rel="noreferrer">Terms of Service</a> and <a href="/#privacy" target="_blank" rel="noreferrer">Privacy Policy</a>
    </>
  );
}
