// Strict proctoring, the browser's side: the student shares the entire screen, and the first tab switch,
// screenshot shortcut, window over the exam, stopped share or extra display is reported once, with pictures.
//
// A web page cannot see other programs. It notices them only when they take the focus, or afterwards in the
// picture of the shared screen. Programs that do neither stay invisible to it.
(function () {
  'use strict';

  const SETTLE_MS = 1200;       // entering fullscreen moves the focus about
  const FOCUS_GRACE_MS = 400;   // a shorter loss of focus is the browser's own doing
  const AFTER_MS = 700;         // the second picture shows what came after
  const SHORTCUT_MS = 2000;
  const MAX_WIDTH = 1600;
  const IS_MAC = /Mac/i.test(navigator.platform || '');
  const CLIPBOARD = navigator.clipboard && navigator.clipboard.addEventListener ? navigator.clipboard : null;

  let stream = null, video = null;
  let armed = false, settling = null, focusTimer = null, leaving = false, shortcutAt = -Infinity;
  let report = null;

  const track = () => (stream && stream.getVideoTracks()[0]) || null;
  const sharing = () => !!track() && track().readyState === 'live';
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

  // Why this browser cannot take a strict exam, or ''.
  function unsupported() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      return 'This exam needs a computer with Chrome or Edge: this browser cannot share the screen.';
    }
    if (window.screen.isExtended) return 'Disconnect the second display, then try again.';
    return '';
  }

  // Asks for the entire screen. Resolves to '' or to what the student has to do.
  async function share() {
    const problem = unsupported();
    if (problem) return problem;
    release();
    let asked;
    try {
      asked = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: 'monitor', frameRate: { max: 5 } }, audio: false,
        monitorTypeSurfaces: 'include', selfBrowserSurface: 'exclude', surfaceSwitching: 'exclude'
      });
    } catch (error) {
      return 'The screen was not shared. Choose “Entire screen”, then Share.';
    }
    const surface = asked.getVideoTracks()[0].getSettings().displaySurface;
    if (surface !== 'monitor') {
      asked.getTracks().forEach(item => item.stop());
      return surface ? 'Share your entire screen, not a window or a tab.'
        : 'This browser does not say what is shared. Use Chrome or Edge.';
    }
    stream = asked;
    video = document.createElement('video');
    video.muted = true;
    video.srcObject = stream;
    video.play().catch(() => {});
    track().addEventListener('ended', () => trip('screen_share_stopped', [picture()]));
    return '';
  }

  // The shared screen now, as a JPEG; null when it cannot be read.
  async function picture() {
    try {
      let source = null;
      if (sharing() && window.ImageCapture) {
        source = await Promise.race([new ImageCapture(track()).grabFrame().catch(() => null), wait(800)]);
      }
      source = source || video;
      const width = source && (source.width || source.videoWidth), height = source && (source.height || source.videoHeight);
      if (!width || !height) return null;
      const scale = Math.min(1, MAX_WIDTH / width);
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
      if (source.close) source.close();
      return await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.75));
    } catch (error) {
      return null;
    }
  }

  const pictures = () => [picture(), wait(AFTER_MS).then(picture)];

  function trip(kind, shots) {
    if (!armed) return;
    const tell = report;
    disarm();
    tell(kind, Promise.all(shots));
  }

  function onHidden() {
    if (!document.hidden) return;
    const shots = pictures();
    // A reload also hides the page, but then nothing is left to run this.
    setTimeout(() => trip('tab_switch', shots), 150);
  }

  function onBlur() {
    if (leaving || document.hidden) return;
    clearTimeout(focusTimer);
    const shots = pictures();
    focusTimer = setTimeout(() => {
      if (document.hidden || document.hasFocus()) return;
      trip(performance.now() - shortcutAt < SHORTCUT_MS ? 'screenshot' : 'focus_lost', shots);
    }, FOCUS_GRACE_MS);
  }

  // Keys that take a picture or record the screen: Win+Shift+S / R, the Game Bar (Win+G, Win+Alt+R), Cmd+Shift+3-5.
  function takesPicture(event) {
    if (event.key === 'PrintScreen' || event.code === 'PrintScreen') return true;
    if (!event.metaKey) return false;
    if (IS_MAC) return event.shiftKey && /^Digit[345]$/.test(event.code || '');
    return (event.shiftKey && /^Key[SR]$/.test(event.code || '')) || event.code === 'KeyG' || (event.altKey && event.code === 'KeyR');
  }

  function onKey(event) {
    // Without the keyboard lock, Windows often keeps the last key of Win+Shift+S; the focus then goes to its snipping tool.
    if (event.metaKey && event.shiftKey) shortcutAt = performance.now();
    if (takesPicture(event)) {
      event.preventDefault();
      trip('screenshot', pictures());
    } else if (event.type === 'keydown' && event.code === 'Tab' && (event.altKey || event.metaKey)) {
      event.preventDefault();
      trip('tab_switch', pictures());
    } else if (!IS_MAC && (event.metaKey || ((event.ctrlKey && !event.altKey) && /^(?:Key[TNWP]|Tab)$/.test(event.code || '')))) {
      event.preventDefault();   // the Start menu, new tabs and windows, printing: these do nothing during the exam
    }
  }

  // Any tool that copies its screenshot puts an image on the clipboard. Browsers without this event skip the check.
  function onClipboard(event) {
    if (Array.from(event.types || []).some(type => /^image\//.test(type))) trip('screenshot', pictures());
  }
  // "Copy image" on a question's picture must not look like a screenshot.
  const onMenu = event => { if (event.target.closest && event.target.closest('img, canvas, svg')) event.preventDefault(); };

  // Keeps Alt+Tab, the Windows key and the like inside the page while it is fullscreen. Chrome and Edge only;
  // leaving fullscreen then needs Esc to be held. Must follow a click.
  function lockKeys() {
    if (navigator.keyboard && navigator.keyboard.lock) navigator.keyboard.lock().catch(() => {});
  }

  // The browser's "leave this page?" question takes the focus. No timer runs while it is open.
  function onLeaving() {
    leaving = true;
    setTimeout(() => {
      leaving = false;
      if (armed && !document.hasFocus()) onBlur();
    }, 1000);
  }
  const onDisplay = () => { if (window.screen.isExtended) trip('extra_display', pictures()); };

  const LISTENERS = [[document, 'visibilitychange', onHidden], [window, 'blur', onBlur],
    [window, 'keydown', onKey], [window, 'keyup', onKey], [document, 'contextmenu', onMenu], [window, 'beforeunload', onLeaving]];

  function arm(onViolation) {
    if (armed || settling || !sharing()) return;
    report = onViolation;
    settling = setTimeout(() => {
      settling = null;
      armed = true;
      leaving = false;
      LISTENERS.forEach(([target, name, handler]) => target.addEventListener(name, handler, true));
      if (window.screen.addEventListener) window.screen.addEventListener('change', onDisplay);
      if (CLIPBOARD) CLIPBOARD.addEventListener('clipboardchange', onClipboard);
      if (!sharing()) trip('screen_share_stopped', [picture()]);
      else if (document.hidden) onHidden();
      else if (!document.hasFocus()) onBlur();
    }, SETTLE_MS);
  }

  function disarm() {
    clearTimeout(settling);
    clearTimeout(focusTimer);
    settling = null;
    armed = false;
    report = null;
    LISTENERS.forEach(([target, name, handler]) => target.removeEventListener(name, handler, true));
    if (window.screen.removeEventListener) window.screen.removeEventListener('change', onDisplay);
    if (CLIPBOARD) CLIPBOARD.removeEventListener('clipboardchange', onClipboard);
  }

  // Ends the share (the exam is over, or the student left it).
  function release() {
    disarm();
    if (stream) stream.getTracks().forEach(item => item.stop());
    if (video) video.srcObject = null;
    stream = video = null;
    if (navigator.keyboard && navigator.keyboard.unlock) navigator.keyboard.unlock();
  }

  window.ExamGuard = { unsupported, share, sharing, lockKeys, arm, release, get armed() { return armed || !!settling; } };
})();
