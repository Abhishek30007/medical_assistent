// Native capability bridge. Uses Capacitor plugins when running inside the
// native shell (Android/iOS), and falls back to web APIs in the browser/PWA.

const Cap = () => window.Capacitor;
const isNative = () => !!Cap()?.isNativePlatform?.();
const pluginCache = {};
// Native plugins are reachable through the bridge's Plugins map; registerPlugin covers newer runtimes.
const plugin = (name) => {
  if (!isNative()) return null;
  if (!pluginCache[name]) pluginCache[name] = Cap().Plugins?.[name] || Cap().registerPlugin?.(name) || null;
  return pluginCache[name];
};

// ---------- Notifications ----------
export async function askNotificationPermission() {
  if (isNative() && plugin('LocalNotifications')) {
    const r = await plugin('LocalNotifications').requestPermissions();
    return r.display === 'granted';
  }
  if (!('Notification' in window)) return false;
  if (Notification.permission === 'granted') return true;
  return (await Notification.requestPermission()) === 'granted';
}

export async function notify(title, body, tag) {
  if (isNative() && plugin('LocalNotifications')) {
    await plugin('LocalNotifications').schedule({ notifications: [{ id: Math.floor(Math.random() * 1e6), title, body, channelId: 'doses' }] });
    return true;
  }
  if (!('Notification' in window) || Notification.permission !== 'granted') return false;
  const reg = await navigator.serviceWorker?.getRegistration();
  if (reg) reg.showNotification(title, { body, tag, icon: 'icons/icon.svg', badge: 'icons/icon.svg', requireInteraction: true });
  else new Notification(title, { body, tag });
  return true;
}

// Schedules the day's doses as OS-level local notifications (native shell only).
export async function scheduleNativeReminders(doses) {
  const LN = plugin('LocalNotifications');
  if (!isNative() || !LN) return false;
  const pending = await LN.getPending();
  if (pending.notifications?.length) await LN.cancel({ notifications: pending.notifications.map((n) => ({ id: n.id })) });
  const now = new Date();
  // One daily repeating reminder per dose, firing even when the app is closed or the phone is idle.
  const notifications = doses.map((d, i) => {
    const [h, m] = d.time.split(':').map(Number);
    return {
      id: 1000 + i, title: `Time for ${d.name}`, body: `${d.mealText || ''} Tap to open MedPay and mark it taken.`.trim(),
      schedule: { on: { hour: h, minute: m }, repeats: true, allowWhileIdle: true },
      extra: { key: d.key }, channelId: 'doses',
    };
  });
  if (notifications.length) await LN.schedule({ notifications });
  return true;
}

// Sets up the Android notification channel and opens the Home screen when a reminder is tapped.
export async function initNativeNotifications(onTap) {
  const LN = plugin('LocalNotifications');
  if (!isNative() || !LN) return;
  try { await LN.createChannel({ id: 'doses', name: 'Medicine reminders', description: 'Dose, missed-dose and refill alerts', importance: 5, vibration: true, visibility: 1 }); } catch { /* iOS has no channels */ }
  LN.addListener?.('localNotificationActionPerformed', (e) => onTap?.(e.notification?.extra?.key));
}

// ---------- Biometrics (caregiver lock) ----------
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function biometricAvailable() {
  if (isNative() && plugin('NativeBiometric')) {
    try { const r = await plugin('NativeBiometric').isAvailable(); return !!r?.isAvailable; } catch { return false; }
  }
  return !!(window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable?.().catch(() => false));
}

export async function enrollBiometric(userName) {
  if (isNative() && plugin('NativeBiometric')) {
    await plugin('NativeBiometric').verifyIdentity({ reason: 'Enable caregiver lock', title: 'MedPay' });
    return { kind: 'native' };
  }
  const cred = await navigator.credentials.create({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rp: { name: 'MedPay' },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: userName || 'medpay-user', displayName: userName || 'MedPay user' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required' },
      timeout: 60000,
    },
  });
  return { kind: 'webauthn', id: b64(cred.rawId) };
}

export async function verifyBiometric(saved) {
  if (!saved) return true;
  if (saved.kind === 'pin') {
    const pin = prompt('Enter caregiver PIN');
    return pin === saved.pin;
  }
  if (saved.kind === 'native' && plugin('NativeBiometric')) {
    try { await plugin('NativeBiometric').verifyIdentity({ reason: 'Unlock caregiver settings', title: 'MedPay' }); return true; } catch { return false; }
  }
  try {
    await navigator.credentials.get({ publicKey: { challenge: crypto.getRandomValues(new Uint8Array(32)), allowCredentials: [{ type: 'public-key', id: unb64(saved.id) }], userVerification: 'required', timeout: 60000 } });
    return true;
  } catch { return false; }
}

// ---------- Voice ----------
export function speechSupported() { return !!(window.SpeechRecognition || window.webkitSpeechRecognition); }

export function listen(lang = 'en-IN') {
  return new Promise((resolve, reject) => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return reject(new Error('Speech recognition not supported'));
    const r = new SR();
    r.lang = lang; r.interimResults = false; r.maxAlternatives = 1;
    r.onresult = (e) => resolve(e.results[0][0].transcript);
    r.onerror = (e) => reject(new Error(e.error));
    r.onend = () => resolve('');
    r.start();
  });
}

export function speak(text, lang = 'en-IN') {
  if (!('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang; u.rate = 0.9;
  speechSynthesis.cancel(); speechSynthesis.speak(u);
}

// ---------- Camera ----------
export async function openCamera(video) {
  const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
  video.srcObject = stream; await video.play();
  return () => stream.getTracks().forEach((t) => t.stop());
}

export const online = () => navigator.onLine;
export { isNative };

// ---------- HTTP for official sources ----------
// DailyMed sends no CORS header, so browsers block it. Inside the phone app we use Capacitor's
// native HTTP client (not subject to CORS); in the browser we fall back to fetch.
export function httpFetch() {
  const H = plugin('CapacitorHttp');
  if (!H) return globalThis.fetch?.bind(globalThis);
  return async (url, opts = {}) => {
    const r = await H.request({ url, method: 'GET', headers: opts.headers || {}, responseType: 'text', connectTimeout: 12000, readTimeout: 12000 });
    const body = typeof r.data === 'string' ? r.data : JSON.stringify(r.data ?? '');
    return { ok: r.status >= 200 && r.status < 300, status: r.status, text: async () => body };
  };
}
