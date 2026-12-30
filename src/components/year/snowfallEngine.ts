// The snowfall simulation, shared by the worker (OffscreenCanvas, off the main thread) and the
// main-thread fallback. It only needs a 2D context and a frame scheduler, so it runs the same in both.

export interface SnowfallConfig {
  count: number;
  minSize: number;
  maxSize: number;
  speed: number;
  wind: number;
  color: string;
  opacity: number;
  drift: boolean;
  intensity: number;
}

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface SnowfallHost {
  ctx: Ctx2D;
  requestFrame: (cb: (time: number) => void) => number;
  cancelFrame: (id: number) => void;
  now: () => number;
}

export interface SnowfallHandle {
  resize: (width: number, height: number) => void;
  stop: () => void;
}

export function startSnowfall(host: SnowfallHost, cfg: SnowfallConfig, initialWidth: number, initialHeight: number): SnowfallHandle {
  const { ctx } = host;
  const { count, minSize, maxSize, speed, wind, color, opacity, drift, intensity } = cfg;
  let width = initialWidth;
  let height = initialHeight;

  // Yoğunluk: 0–100 arası, count ile çarpılır
  const clampedIntensity = Math.max(0, Math.min(100, intensity));
  const effectiveCount = Math.max(0, Math.round(count * (clampedIntensity / 100)));

  const flakes = Array.from({ length: effectiveCount }).map(() => ({
    x: Math.random() * width,
    // hepsi ekranın ÜSTÜNDEN başlasın
    y: Math.random() * -height,
    r: Math.random() * (maxSize - minSize) + minSize,
    dx: drift ? Math.random() * 0.4 - 0.25 : 0,
    dy: Math.random() * 1 + 0.5
  }));

  let frameId = 0;
  let windTimerId: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  // ❄ Fade-in
  let currentOpacity = 0;
  const FADE_IN_SPEED = 0.005;

  // 🌬 Daha gerçekçi rüzgar
  let currentWind = wind; // o anki kullanılan rüzgar
  let targetWind = wind; // gust hedef rüzgar
  const WIND_SMOOTHNESS = 0.015; // hedefe yaklaşma hızı
  const GUST_RANGE = 1.0; // wind etrafında +/- ne kadar oynasın

  const scheduleNextGust = () => {
    const delay = 2000 + Math.random() * 5000; // 2–7 sn arası
    windTimerId = setTimeout(() => {
      // yeni rüzgar hedefi: base wind +- GUST_RANGE/2
      const offset = (Math.random() - 0.5) * GUST_RANGE;
      targetWind = wind + offset;
      scheduleNextGust();
    }, delay);
  };
  scheduleNextGust();

  // delta-time için son frame zamanı
  let lastTime = host.now();

  const draw = (time: number) => {
    if (stopped) return;
    // geçen süre (ms); çok uzun arkaplanda kaldıysa uçmasın diye 200 ms ile sınırla
    const dt = Math.min(Math.max(time - lastTime, 0), 200);
    lastTime = time;
    // 16.67ms ≈ 60fps
    const dtFactor = dt / 16.67;

    ctx.clearRect(0, 0, width, height);

    if (currentOpacity < opacity) {
      currentOpacity = Math.min(opacity, currentOpacity + FADE_IN_SPEED * dtFactor);
    }
    ctx.fillStyle = color;
    ctx.globalAlpha = currentOpacity;

    // Rüzgar hedefe yumuşak yaklaşsın (dt'ye göre ölçekli)
    currentWind += (targetWind - currentWind) * (WIND_SMOOTHNESS * dtFactor);
    // Hafif sinüsoidal “breeze” (-0.3 ile 0.3 arası)
    const breeze = Math.sin(time * 0.0003) * 0.3;
    const windForFrame = currentWind + breeze;

    // Tüm taneler tek path'te: her tane için ayrı fill yerine tek fill.
    ctx.beginPath();
    for (const f of flakes) {
      ctx.moveTo(f.x + f.r, f.y);
      ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);

      // rüzgar + drift + düşüş (dtFactor ile ölçekli)
      f.x += (f.dx + windForFrame * 0.5) * dtFactor;
      f.y += f.dy * speed * dtFactor;

      // ekran dışına çıkınca tekrar yukarıdan getir
      if (f.y > height + 5) {
        f.y = -10;
        f.x = Math.random() * width;
      }
      if (f.x > width + 5) f.x = -5;
      if (f.x < -5) f.x = width + 5;
    }
    ctx.fill();

    frameId = host.requestFrame(draw);
  };
  frameId = host.requestFrame(draw);

  return {
    resize(w, h) {
      width = w;
      height = h;
    },
    stop() {
      stopped = true;
      host.cancelFrame(frameId);
      if (windTimerId !== null) clearTimeout(windTimerId);
    }
  };
}
