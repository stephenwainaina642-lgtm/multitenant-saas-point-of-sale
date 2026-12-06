/**
 * Phones in Chrome's "Desktop site" mode get the desktop layout shrunk to fit, which looks tiny.
 * Detect it (a small touch screen showing a wide page) and offer a dismissible hint. Plain DOM so it also covers the sign-in screen.
 */
export function installDesktopSiteHint() {
  try {
    const small = Math.min(screen.width, screen.height) <= 600;
    const touch = navigator.maxTouchPoints > 0;
    if (!small || !touch || window.innerWidth <= 900) return;
    if (sessionStorage.getItem("desktop_hint_dismissed") === "1") return;
    const bar = document.createElement("div");
    bar.setAttribute("role", "note");
    bar.style.cssText = "position:fixed;left:0;right:0;bottom:0;z-index:99999;background:#fff7e0;color:#5c4100;border-top:2px solid #e8c766;padding:14px 16px;font:600 22px/1.35 system-ui,sans-serif;display:flex;gap:14px;align-items:center";
    const text = document.createElement("span");
    text.style.flex = "1";
    text.textContent = "You are viewing the desktop version, so everything looks small. In Chrome tap the ⋮ menu and untick “Desktop site”.";
    const close = document.createElement("button");
    close.textContent = "OK";
    close.style.cssText = "border:0;border-radius:10px;background:#176b4d;color:#fff;font:700 22px system-ui;padding:10px 22px";
    close.onclick = () => { bar.remove(); try { sessionStorage.setItem("desktop_hint_dismissed", "1"); } catch { /* storage unavailable */ } };
    bar.append(text, close);
    document.body.appendChild(bar);
  } catch { /* never block the app */ }
}
