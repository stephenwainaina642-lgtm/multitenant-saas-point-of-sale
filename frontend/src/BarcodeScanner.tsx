import { Camera, Flashlight, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

/** What the screen using the scanner tells us about a scanned code, shown under the camera. */
export type ScanFeedback = { ok: boolean; text: string } | void;

type Detector = { detect: (v: HTMLVideoElement) => Promise<{ rawValue: string }[]> };
const FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "itf", "qr_code"];

function beep(ok: boolean) {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = ok ? 1100 : 300;
    gain.gain.value = 0.08;
    osc.connect(gain); gain.connect(ctx.destination);
    osc.start(); osc.stop(ctx.currentTime + (ok ? 0.09 : 0.25));
    osc.onended = () => void ctx.close();
  } catch { /* no sound on this device */ }
  try { navigator.vibrate?.(ok ? 40 : [60, 40, 60]); } catch { /* no vibration */ }
}

/**
 * Uses the phone or laptop camera as a barcode scanner. It reads the codes on packs and shelves (EAN, UPC, Code 128, QR).
 * `continuous` keeps the camera open after each scan, for ringing up several items in a row.
 * Camera access needs the secure (https) site, and the person's permission; typing the code is always possible.
 */
export default function BarcodeScanner({ onScan, onClose, continuous = false, title = "Scan a barcode" }: {
  onScan: (code: string) => ScanFeedback | Promise<ScanFeedback>;
  onClose: () => void;
  continuous?: boolean;
  title?: string;
}) {
  const video = useRef<HTMLVideoElement | null>(null);
  const [problem, setProblem] = useState("");
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [torch, setTorch] = useState<boolean | null>(null); // null = this camera has no torch
  const [typed, setTyped] = useState("");
  const track = useRef<MediaStreamTrack | null>(null);
  const handler = useRef(onScan);
  handler.current = onScan;
  const closer = useRef(onClose);
  closer.current = onClose;

  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | null = null;
    let raf = 0;
    let stopZxing: (() => void) | null = null;
    let last = { code: "", at: 0 };

    async function got(code: string) {
      const now = Date.now();
      if (code === last.code && now - last.at < 1800) return; // the same pack held in front of the camera
      last = { code, at: now };
      const fb = (await handler.current(code)) || { ok: true, text: code };
      beep(fb.ok);
      setFeedback(fb);
      if (!continuous && fb.ok) closer.current();
    }

    async function start() {
      if (!navigator.mediaDevices?.getUserMedia) { setProblem("This browser cannot open the camera here. Type the code instead."); return; }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      } catch (e) {
        const denied = e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "SecurityError");
        setProblem(denied ? "Camera permission was refused. Allow the camera for this site in your browser settings, or type the code." : "No camera could be opened. Type the code instead.");
        return;
      }
      if (stopped) { stream.getTracks().forEach((t) => t.stop()); return; }
      const v = video.current!;
      v.srcObject = stream;
      v.setAttribute("playsinline", "true");
      await v.play().catch(() => undefined);
      track.current = stream.getVideoTracks()[0] ?? null;
      try { if ((track.current?.getCapabilities?.() as { torch?: boolean } | undefined)?.torch) setTorch(false); } catch { /* no torch */ }

      const NativeDetector = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector;
      if (NativeDetector) {
        const detector = new NativeDetector({ formats: FORMATS });
        let busy = false, lastTick = 0;
        const tick = async (t: number) => {
          if (stopped) return;
          if (!busy && t - lastTick > 140 && v.readyState >= 2) {
            busy = true; lastTick = t;
            try { const found = await detector.detect(v); if (found[0]?.rawValue) await got(found[0].rawValue); } catch { /* frame not ready */ }
            busy = false;
          }
          raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
      } else {
        // Safari and Firefox have no built-in reader: load the reader library only when it is needed.
        const { BrowserMultiFormatReader } = await import("@zxing/browser");
        const reader = new BrowserMultiFormatReader(undefined, { delayBetweenScanAttempts: 140 });
        const controls = await reader.decodeFromVideoElement(v, (result) => { if (result) void got(result.getText()); });
        stopZxing = () => controls.stop();
      }
    }
    void start();
    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
      stopZxing?.();
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [continuous]);

  async function toggleTorch() {
    try {
      await track.current?.applyConstraints({ advanced: [{ torch: !torch } as MediaTrackConstraintSet] });
      setTorch(!torch);
    } catch { setTorch(null); }
  }

  return (
    <div role="dialog" aria-modal="true" aria-label={title} style={{ position: "fixed", inset: 0, zIndex: 2000, background: "rgba(8,20,14,.92)", display: "grid", gridTemplateRows: "auto 1fr auto", color: "#fff" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 16px" }}>
        <strong style={{ display: "flex", alignItems: "center", gap: 8 }}><Camera size={18} aria-hidden="true" /> {title}</strong>
        <div style={{ display: "flex", gap: 8 }}>
          {torch !== null && <button type="button" onClick={() => void toggleTorch()} aria-pressed={torch} aria-label="Torch" className="pos-secondary-button"><Flashlight size={16} aria-hidden="true" /></button>}
          <button type="button" onClick={onClose} aria-label="Close scanner" className="pos-secondary-button"><X size={16} aria-hidden="true" /> {continuous ? "Done" : "Close"}</button>
        </div>
      </div>
      <div style={{ position: "relative", display: "grid", placeItems: "center", overflow: "hidden" }}>
        {problem ? (
          <p style={{ maxWidth: 320, textAlign: "center", padding: 16, lineHeight: 1.5 }}>{problem}</p>
        ) : (
          <>
            <video ref={video} muted playsInline style={{ width: "100%", height: "100%", objectFit: "cover" }} />
            <div aria-hidden="true" style={{ position: "absolute", width: "min(78%, 360px)", height: 120, border: "2px solid #4ade80", borderRadius: 12, boxShadow: "0 0 0 100vmax rgba(0,0,0,.38)" }} />
          </>
        )}
      </div>
      <div style={{ padding: 16, display: "grid", gap: 10 }}>
        <div aria-live="polite" style={{ minHeight: 24, textAlign: "center", fontWeight: 600, color: feedback ? (feedback.ok ? "#86efac" : "#fca5a5") : "#cbd5d0" }}>
          {feedback ? feedback.text : continuous ? "Point the camera at a barcode. Keep scanning; press Done when finished." : "Point the camera at a barcode."}
        </div>
        <form onSubmit={(e) => { e.preventDefault(); const c = typed.trim(); if (c) { setTyped(""); void (async () => { const fb = (await handler.current(c)) || { ok: true, text: c }; setFeedback(fb); beep(fb.ok); if (!continuous && fb.ok) closer.current(); })(); } }} style={{ display: "flex", gap: 8 }}>
          <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Or type the code" aria-label="Type the barcode" inputMode="text" style={{ flex: 1, minWidth: 0 }} />
          <button type="submit" className="pos-primary-button">Use</button>
        </form>
      </div>
    </div>
  );
}
