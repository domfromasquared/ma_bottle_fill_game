// Local-only play log (a ring buffer in localStorage). It never leaves the device unless
// the player exports it. bankInference.js reads this format, so event names are fixed.
const KEY = "ma_telemetry_v1", MAX = 1000;
let buf = null, dirty = false, timer = null;
export const telemetryOff = () => localStorage.getItem("maTelemetryOff") === "1";
function load() { if (buf) return buf; try { const a = JSON.parse(localStorage.getItem(KEY) || "[]"); buf = Array.isArray(a) ? a : []; } catch { buf = []; } return buf; }
export function flushTelemetry() { clearTimeout(timer); timer = null; if (!dirty) return; dirty = false; try { localStorage.setItem(KEY, JSON.stringify(buf)); } catch { /* storage full */ } }
export function log(eventType, data) {
  if (telemetryOff()) return; const now = Date.now(), b = load(); b.push({ t: now, ts: now, eventType, ...data });
  if (b.length > MAX) b.splice(0, b.length - MAX); dirty = true; timer ||= setTimeout(flushTelemetry, 2000);
}
export function exportTelemetry() {
  const url = URL.createObjectURL(new Blob([JSON.stringify(load(), null, 2)], { type: "application/json" })), a = document.createElement("a");
  a.href = url; a.download = `ma_telemetry_${new Date().toISOString().replace(/[:.]/g, "-")}.json`; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2500);
}
window.addEventListener("pagehide", flushTelemetry);
document.addEventListener("visibilitychange", () => { if (document.hidden) flushTelemetry(); });
window.maExportTelemetry = exportTelemetry;
window.loadBankProfiler = () => import("./bankInference.js");
