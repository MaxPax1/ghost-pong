// Vibration. Android: navigator.vibrate. iPhone Safari has no vibration API; on iOS 18+
// toggling a native <input switch> produces a system haptic tick, so we use that
// (unofficial, best effort; it may do nothing on some iOS versions).

let label = null;

export function initHaptics() {
  if (navigator.vibrate) return;
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.setAttribute('switch', '');
  input.id = 'gp-haptic';
  const l = document.createElement('label');
  l.htmlFor = 'gp-haptic';
  l.style.cssText = 'position:fixed;left:-200px;top:0;width:1px;height:1px;opacity:0;pointer-events:none;';
  l.appendChild(input);
  document.body.appendChild(l);
  label = l;
}

export function haptic(ms = 20) {
  try {
    if (navigator.vibrate) navigator.vibrate(ms);
    else if (label) label.click();
  } catch { /* ignore */ }
}
