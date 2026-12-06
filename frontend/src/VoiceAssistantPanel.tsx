import { Copy, Mic } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "./api/client";
import AskNexa from "./AskNexa";
import { useNotify } from "./useNotify";

type Key = { id: string; label: string; hint: string; createdAt: string; lastUsedAt: string | null; revoked: boolean; canAct?: boolean };

/** Lets the owner's phone assistant ask the shop's numbers by voice (read-only), using a private key. */
export default function VoiceAssistantPanel() {
  const token = sessionStorage.getItem("pos_token") ?? "";
  const businessId = sessionStorage.getItem("pos_business_id") ?? "";
  const url = `${window.location.origin}/api/assistant/voice`;
  const [keys, setKeys] = useState<Key[]>([]);
  const [usage, setUsage] = useState<{ today: number; limit: number } | null>(null);
  const [label, setLabel] = useState("My phone");
  const [canAct, setCanAct] = useState(false);
  const [fresh, setFresh] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useNotify(error, message);

  const load = useCallback(async () => {
    try { const d = (await apiRequest<{ keys: Key[]; usage: { today: number; limit: number } }>("/assistant/keys", { token, businessId } as never)).data; setKeys(d?.keys ?? []); setUsage(d?.usage ?? null); } catch (e) { setError(e instanceof Error ? e.message : "Could not load keys."); }
  }, [token, businessId]);
  useEffect(() => { void load(); }, [load]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(""); setMessage("");
    try {
      const r = await apiRequest<{ key: string }>("/assistant/keys", { method: "POST", token, businessId, body: { label, canAct } } as never);
      setFresh(r.data?.key ?? null);
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not create the key."); } finally { setBusy(false); }
  }
  async function revoke(id: string) {
    if (!window.confirm("Revoke this key? The phone using it will stop working.")) return;
    setError(""); setMessage("");
    try { await apiRequest(`/assistant/keys/${id}`, { method: "DELETE", token, businessId } as never); setMessage("Key revoked."); await load(); } catch (err) { setError(err instanceof Error ? err.message : "Could not revoke the key."); }
  }
  async function copy(text: string, what: string) {
    try { await navigator.clipboard.writeText(text); setMessage(`${what} copied.`); } catch { setError("Could not copy. Select the text and copy it by hand."); }
  }

  const mono: React.CSSProperties = { fontFamily: "ui-monospace, Menlo, Consolas, monospace", fontSize: 13, wordBreak: "break-all", background: "#f4f7f5", padding: "8px 10px", borderRadius: 8 };
  const active = keys.filter((k) => !k.revoked);

  return (
    <>
      <article className="panel" style={{ padding: 24, display: "grid", gap: 14 }}>
        <div className="panel-heading"><div><h2><Mic size={18} aria-hidden="true" style={{ verticalAlign: "-3px" }} /> Voice assistant</h2><p>Talk to your shop by voice, back and forth: ask any question in your own words, and with actions allowed, record sales and move stock. It answers out loud.</p></div></div>

        <form onSubmit={(e) => void create(e)} style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} required aria-label="Name for this key" placeholder="Name, e.g. My iPhone" style={{ flex: "1 1 180px", minWidth: 0 }} />
          <button type="submit" className="button-primary" disabled={busy}>{busy ? "Creating..." : "Create a voice key"}</button>
          <label style={{ flex: "1 1 100%", display: "flex", gap: 8, alignItems: "flex-start", fontSize: 14, lineHeight: 1.5 }}>
            <input type="checkbox" checked={canAct} onChange={(e) => setCanAct(e.target.checked)} style={{ marginTop: 3 }} />
            <span><strong>Allow actions.</strong> Let this key record sales and move stock by voice. It always reads the action back and saves only after you say yes, and only what your role allows.</span>
          </label>
        </form>

        {fresh && (
          <div style={{ border: "1px solid #f3c98b", background: "#fffaf0", borderRadius: 10, padding: 12, display: "grid", gap: 8 }}>
            <strong>Copy this key now. It will not be shown again.</strong>
            <div style={mono}>{fresh}</div>
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" className="button-primary" onClick={() => void copy(fresh, "Key")}><Copy size={14} aria-hidden="true" /> Copy key</button>
              <button type="button" className="button-secondary" onClick={() => setFresh(null)}>I have saved it</button>
            </div>
            <span style={{ fontSize: 12, color: "#64746b" }}>Anyone with this key can ask your shop's sales and stock numbers. It cannot change anything. If a phone is lost, revoke its key below.</span>
          </div>
        )}

        {usage && <p style={{ fontSize: 13, color: usage.today >= usage.limit ? "#b91c1c" : "#5b6b62" }}>AI questions today: {usage.today} of {usage.limit}.{usage.today >= usage.limit ? " The basic assistant answers until tomorrow." : ""}</p>}
        {keys.length > 0 && (
          <div className="table-scroll"><table>
            <thead><tr><th>Name</th><th>Key ends</th><th>Last used</th><th></th></tr></thead>
            <tbody>{keys.map((k) => (
              <tr key={k.id} style={{ opacity: k.revoked ? 0.5 : 1 }}>
                <td>{k.label}{k.canAct ? " (can act)" : ""}{k.revoked ? " (revoked)" : ""}</td><td>…{k.hint}</td>
                <td>{k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleString("en-KE") : "never"}</td>
                <td>{!k.revoked && <button type="button" className="button-secondary" onClick={() => void revoke(k.id)}>Revoke</button>}</td>
              </tr>))}</tbody>
          </table></div>
        )}

        <details open={active.length > 0}>
          <summary style={{ cursor: "pointer", fontWeight: 600 }}>Set up Siri on an iPhone (about 3 minutes)</summary>
          <ol style={{ lineHeight: 1.7, paddingLeft: 20 }}>
            <li>Open the <strong>Shortcuts</strong> app, tap <strong>+</strong>, and name the shortcut <strong>Ask nexaPOS</strong>. This name is what you say to Siri.</li>
            <li>Add the action <strong>Dictate Text</strong>.</li>
            <li>Add <strong>Get Contents of URL</strong>. Set the URL to:<div style={mono}>{url}</div>
              <button type="button" className="button-secondary" style={{ marginTop: 6 }} onClick={() => void copy(url, "Address")}>Copy address</button></li>
            <li>Tap <strong>Show More</strong> on that action: Method <strong>POST</strong>. Under Headers add <strong>X-Voice-Key</strong> with your voice key as its value. Set Request Body to <strong>JSON</strong>, add a Text field named <strong>question</strong>, and choose <strong>Dictated Text</strong> as its value.</li>
            <li>Add <strong>Get Dictionary Value</strong>: get the value for key <strong>speech</strong> from <strong>Contents of URL</strong>.</li>
            <li>Add <strong>Speak Text</strong> and choose <strong>Dictionary Value</strong>.</li>
            <li>Say: <strong>"Hey Siri, Ask nexaPOS"</strong>, then ask your question when Siri listens.</li>
          </ol>
          <p style={{ fontSize: 13, color: "#64746b" }}>The first question after a quiet spell can take up to a minute while the server wakes up, and Siri may give up. Ask again right away and it answers quickly.</p>
        </details>
        <details>
          <summary style={{ cursor: "pointer", fontWeight: 600 }}>Android</summary>
          <ol style={{ fontSize: 14, lineHeight: 1.7, paddingLeft: 20, margin: "8px 0" }}>
            <li>Create a voice key above.</li>
            <li>Send the <strong>Android setup link</strong> to your phone (copy it, then message it to yourself) and open it in <strong>Chrome</strong>. The link holds your key, so keep it private.</li>
            <li>In Chrome tap the menu (three dots), then <strong>Install app</strong> or <strong>Add to Home screen</strong>.</li>
            <li>Say <strong>"Hey Google, open Ask nexaPOS"</strong>, or tap its icon, and talk. It listens again after each answer. Say <strong>stop</strong> or tap the circle to end. Try: "Sell two Unga for cash", then "yes". Tap <strong>Kiswahili</strong> on that page to talk in Kiswahili. Ask "how is my day" for a summary. To void a sale it asks you to say "confirm void".</li>
          </ol>
          {fresh ? <button type="button" className="button-secondary" onClick={() => void copy(`${window.location.origin}/voice.html#key=${fresh}`, "Android setup link")}><Copy size={14} aria-hidden="true" /> Copy Android setup link</button> : <p style={{ fontSize: 13, color: "#5b6b62" }}>The setup link appears right after you create a key.</p>}
          <p style={{ fontSize: 13, lineHeight: 1.6, color: "#5b6b62" }}>The first question after a quiet spell can take up to a minute while the server wakes. If your phone will not speak on its own, tap the screen once and it reads the answer. Not yet tested on a real Android phone. Cortana no longer exists.</p>
        </details>
      </article>

      <details className="panel" style={{ padding: 24 }}>
        <summary style={{ cursor: "pointer", fontWeight: 600 }}>Try the questions here first</summary>
        <div style={{ marginTop: 12 }}><AskNexa /></div>
      </details>
    </>
  );
}
