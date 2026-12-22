const SCAN_INTERVAL_MS = 180;

export function createQrScanner({ video, onDecode, onError }) {
  let stream = null;
  let timer = null;
  let running = false;
  let canvas = null;
  let ctx = null;
  let barcodeDetector = null;

  function stop() {
    running = false;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (stream) {
      for (const track of stream.getTracks()) {
        try { track.stop(); } catch { /* Already stopped. */ }
      }
      stream = null;
    }
    if (video) {
      try { video.pause(); } catch { /* Already paused. */ }
      video.srcObject = null;
    }
  }

  async function initDetector() {
    if (typeof globalThis.BarcodeDetector === 'function') {
      try {
        const formats = typeof globalThis.BarcodeDetector.getSupportedFormats === 'function'
          ? await globalThis.BarcodeDetector.getSupportedFormats()
          : ['qr_code'];
        if (formats.includes('qr_code')) {
          return new globalThis.BarcodeDetector({ formats: ['qr_code'] });
        }
      } catch {
        // Fall through to jsQR.
      }
    }
    return null;
  }

  async function scanFrame() {
    if (!running || !video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
      if (running) timer = setTimeout(() => { void scanFrame(); }, SCAN_INTERVAL_MS);
      return;
    }

    try {
      if (barcodeDetector) {
        const codes = await barcodeDetector.detect(video);
        const value = codes?.[0]?.rawValue;
        if (value && running) {
          stop();
          onDecode?.(value);
          return;
        }
      } else if (typeof globalThis.jsQR === 'function') {
        if (!canvas) {
          canvas = document.createElement('canvas');
          ctx = canvas.getContext('2d', { willReadFrequently: true });
        }
        const width = Math.min(video.videoWidth, 960);
        const scale = width / video.videoWidth;
        const height = Math.max(1, Math.round(video.videoHeight * scale));
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
        }
        ctx.drawImage(video, 0, 0, width, height);
        const imageData = ctx.getImageData(0, 0, width, height);
        const result = globalThis.jsQR(imageData.data, imageData.width, imageData.height, {
          inversionAttempts: 'dontInvert',
        });
        if (result?.data && running) {
          stop();
          onDecode?.(result.data);
          return;
        }
      }
    } catch {
      // Ignore single-frame decode errors and keep scanning.
    }

    if (running) {
      timer = setTimeout(() => { void scanFrame(); }, SCAN_INTERVAL_MS);
    }
  }

  async function start() {
    stop();
    if (!navigator.mediaDevices?.getUserMedia) {
      const error = new Error('CAMERA_UNAVAILABLE');
      onError?.(error);
      throw error;
    }
    barcodeDetector = await initDetector();
    if (!barcodeDetector && typeof globalThis.jsQR !== 'function') {
      const error = new Error('QR_DECODER_UNAVAILABLE');
      onError?.(error);
      throw error;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
    } catch (error) {
      onError?.(error);
      throw error;
    }
    running = true;
    video.srcObject = stream;
    video.setAttribute('playsinline', '');
    video.muted = true;
    try { await video.play(); } catch { /* Autoplay policy fallback. */ }
    timer = setTimeout(() => { void scanFrame(); }, SCAN_INTERVAL_MS);
  }

  return {
    start,
    stop,
    isRunning: () => running,
  };
}
