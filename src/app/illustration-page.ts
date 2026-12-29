/** The image uses the browser's native pinch and pan in its own viewport. */
export const ILLUSTRATION_HTML = `<!doctype html>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src file: data:; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=10, viewport-fit=cover">
<style>
  html, body, button { margin: 0; width: 100%; height: 100%; background: black; }
  body { overflow: hidden; }
  button { display: flex; align-items: center; justify-content: center; padding: 0; border: 0; color: white; font: 1rem system-ui; touch-action: manipulation; }
  img { display: block; flex: none; width: 100%; user-select: none; -webkit-touch-callout: none; }
</style>
<button aria-label="Close illustration"><img alt="" draggable="false"></button>`;

/** The reader supplies an isolated image source and a single opaque colour for the preview. */
export function illustrationScript(src: string, background = '#ffffff'): string {
  return `(function () {
    const button = document.querySelector('button');
    const image = button.querySelector('img');
    const scale = () => window.visualViewport ? window.visualViewport.scale : 1;
    let start = null;
    let closing = false;
    let suppressClickUntil = 0;
    function close() {
      if (closing) return;
      closing = true;
      window.ReactNativeWebView.postMessage('close');
    }
    button.addEventListener('click', () => { if (Date.now() >= suppressClickUntil) close(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
    button.addEventListener('touchstart', e => {
      if (e.touches.length !== 1) {
        start = null;
        return;
      }
      suppressClickUntil = 0;
      const touch = e.touches[0];
      start = { x: touch.clientX, y: touch.clientY, fit: scale() <= 1.01 };
    }, { passive: true });
    button.addEventListener('touchmove', e => {
      if (start && start.fit && e.touches.length === 1 && scale() <= 1.01 &&
          e.touches[0].clientY - start.y > 10) e.preventDefault();
    }, { passive: false });
    button.addEventListener('touchcancel', () => { start = null; });
    button.addEventListener('touchend', e => {
      if (!start) { suppressClickUntil = Date.now() + 350; return; }
      const touch = e.changedTouches[0];
      const dx = Math.abs(touch.clientX - start.x), dy = touch.clientY - start.y;
      if (start.fit && scale() <= 1.01 && dy > 50 && dy > dx) close();
      if (Math.max(dx, Math.abs(dy)) > 10) suppressClickUntil = Date.now() + 350;
      start = null;
    }, { passive: true });
    // Let the browser size one side from the other. For a viewBox-only SVG,
    // naturalWidth and naturalHeight round the ratio to whole pixels.
    function fit() {
      image.style.width = '100%';
      image.style.height = 'auto';
      if (image.getBoundingClientRect().height > button.clientHeight) {
        image.style.width = 'auto';
        image.style.height = '100%';
      }
    }
    image.onload = () => {
      fit();
      new ResizeObserver(fit).observe(button);
      image.style.backgroundColor = ${JSON.stringify(background)};
      window.ReactNativeWebView.postMessage('ready');
    };
    image.onerror = () => { button.textContent = 'This illustration could not be opened.'; };
    image.src = ${JSON.stringify(src)};
  })(); true;`;
}

/** Only image data or a resource inside this Document's extracted publication. */
export function illustrationSource(source: string, root: string): string | null {
  // Keep the viewer and PNG renderer on the same image type for padded data URLs (#1001).
  const imageType = /^data:[\t\n\f\r ]*(image\/[\w.+-]+)[\t\n\f\r ]*(?=[;,])/i.exec(source);
  if (imageType) {
    const prefix = 'data:' + imageType[1];
    return prefix === imageType[0] ? source : prefix + source.slice(imageType[0].length);
  }
  try {
    const image = new URL(source);
    const directory = new URL(root + '/publication/');
    if (image.protocol !== 'file:' || image.host !== directory.host) return null;
    const path = decodeURIComponent(image.pathname);
    if (path.includes('\\') || path.split('/').some(part => part === '..' || part === '.')) return null;
    return path.startsWith(decodeURIComponent(directory.pathname)) ? image.href : null;
  } catch {
    return null;
  }
}

/** Decode independently of the zoomed viewport. A data URI also keeps a
 * publication file from tainting the export canvas under WebKit's file origin. */
export function illustrationPngScript(dataUri: string, request: number): string {
  return `(async function () {
    const canvas = document.createElement('canvas');
    const reply = value => window.ReactNativeWebView.postMessage('png ${request} ' + value);
    try {
      const image = new Image();
      image.src = ${JSON.stringify(dataUri)};
      await image.decode();
      const width = image.naturalWidth, height = image.naturalHeight;
      if (!width || !height) throw new Error('Empty image');
      const edge = Math.max(width, height);
      const vector = /^data:image\\/svg\\+xml[;,]/i.test(image.src);
      const scale = vector ? 4096 / edge : Math.min(1, 4096 / edge);
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
      const png = canvas.toDataURL('image/png');
      reply(png.startsWith('data:image/png;base64,') ? png.slice(22) : '');
    } catch { reply(''); }
    finally { canvas.width = canvas.height = 0; }
  })(); true;`;
}
