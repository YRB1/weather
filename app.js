'use strict';

// ── Constants ──────────────────────────────────────────────────────────────
const QUICK_CITIES  = ['London', 'New York', 'Tokyo', 'Paris', 'Sydney', 'Dubai'];
const RECENT_KEY    = 'recentCities';
const REFRESH_MS    = 10 * 60 * 1000; // 10 minutes

const WMO = {
   0: { d: 'Clear Sky',          i: '☀️',  t: 'sunny'  },
   1: { d: 'Mainly Clear',       i: '🌤️', t: 'sunny'  },
   2: { d: 'Partly Cloudy',      i: '⛅',  t: 'cloudy' },
   3: { d: 'Overcast',           i: '☁️',  t: 'cloudy' },
  45: { d: 'Fog',                i: '🌫️', t: 'cloudy' },
  48: { d: 'Icy Fog',            i: '🌫️', t: 'cloudy' },
  51: { d: 'Light Drizzle',      i: '🌦️', t: 'rainy'  },
  53: { d: 'Drizzle',            i: '🌦️', t: 'rainy'  },
  55: { d: 'Heavy Drizzle',      i: '🌧️', t: 'rainy'  },
  61: { d: 'Light Rain',         i: '🌧️', t: 'rainy'  },
  63: { d: 'Rain',               i: '🌧️', t: 'rainy'  },
  65: { d: 'Heavy Rain',         i: '🌧️', t: 'rainy'  },
  71: { d: 'Light Snow',         i: '🌨️', t: 'snowy'  },
  73: { d: 'Snow',               i: '❄️',  t: 'snowy'  },
  75: { d: 'Heavy Snow',         i: '❄️',  t: 'snowy'  },
  77: { d: 'Snow Grains',        i: '🌨️', t: 'snowy'  },
  80: { d: 'Light Showers',      i: '🌦️', t: 'rainy'  },
  81: { d: 'Showers',            i: '🌧️', t: 'rainy'  },
  82: { d: 'Heavy Showers',      i: '🌧️', t: 'rainy'  },
  85: { d: 'Snow Showers',       i: '🌨️', t: 'snowy'  },
  86: { d: 'Heavy Snow Showers', i: '❄️',  t: 'snowy'  },
  95: { d: 'Thunderstorm',       i: '⛈️', t: 'stormy' },
  96: { d: 'Thunderstorm',       i: '⛈️', t: 'stormy' },
  99: { d: 'Severe Storm',       i: '⛈️', t: 'stormy' },
};

const COMPASS = ['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW'];

// ── State ──────────────────────────────────────────────────────────────────
let unit          = localStorage.getItem('unit') || 'C';
let colorMode     = localStorage.getItem('colorMode') || 'dark';
let lastData      = null;
let clockInterval = null;
let refreshTimer  = null;
let acAbort       = null;
let acIndex       = -1;
let acResults     = [];

// ── Utility ────────────────────────────────────────────────────────────────
const $  = id => document.getElementById(id);
const el = (tag, cls) => { const e = document.createElement(tag); if (cls) e.className = cls; return e; };

function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function wmo(code) { return WMO[code] ?? { d: 'Unknown', i: '🌡️', t: 'default' }; }

function windDir(deg) { return COMPASS[Math.round((deg ?? 0) / 22.5) % 16]; }

function uvLabel(uv) {
  if (uv <= 2)  return 'Low';
  if (uv <= 5)  return 'Moderate';
  if (uv <= 7)  return 'High';
  if (uv <= 10) return 'Very High';
  return 'Extreme';
}

function comfortLevel(tempC) {
  if (tempC < 0)   return 'cold';
  if (tempC < 10)  return 'cool';
  if (tempC < 23)  return 'ok';
  if (tempC < 30)  return 'warm';
  if (tempC < 36)  return 'hot';
  return 'vhot';
}

/** Magnus-formula dew point (°C) from temperature and relative humidity */
function dewPoint(tempC, rh) {
  const a = 17.625, b = 243.04;
  const g = Math.log(Math.max(rh, 1) / 100) + (a * tempC) / (b + tempC);
  return (b * g) / (a - g);
}

/** Recent city helpers */
function getRecent() {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY)) ?? []; }
  catch { return []; }
}

function saveRecent(city) {
  const list = [city, ...getRecent().filter(c => c.toLowerCase() !== city.toLowerCase())].slice(0, 4);
  localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  renderRecentCities();
}

function renderRecentCities() {
  const wrap = $('recentCities');
  if (!wrap) return;
  const list = getRecent();
  wrap.innerHTML = '';
  if (!list.length) return;

  const label = el('span', 'recent-label');
  label.textContent = 'Recent';
  wrap.appendChild(label);

  list.forEach(city => {
    const pill = el('span', 'recent-pill');

    const name = el('span');
    name.textContent = city;
    name.style.cursor = 'pointer';
    name.addEventListener('click', () => { searchInput.value = city; doSearch(); });

    const x = el('button', 'recent-pill-x');
    x.textContent = '\u00d7';
    x.setAttribute('aria-label', 'Remove ' + city);
    x.addEventListener('click', e => {
      e.stopPropagation();
      const updated = getRecent().filter(c => c !== city);
      localStorage.setItem(RECENT_KEY, JSON.stringify(updated));
      renderRecentCities();
    });

    pill.appendChild(name);
    pill.appendChild(x);
    wrap.appendChild(pill);
  });
}

/** Build sparkline SVG from hourly temp array */
function buildSparklineSVG(hours) {
  const dark     = colorMode !== 'light';
  const lineClr  = dark ? 'rgba(255,255,255,0.55)' : 'rgba(25,40,90,0.45)';
  const fillClr  = dark ? 'rgba(255,255,255,0.18)' : 'rgba(25,40,90,0.08)';
  const lblHi    = dark ? 'rgba(255,255,255,0.72)'  : 'rgba(20,35,80,0.78)';
  const lblLo    = dark ? 'rgba(255,255,255,0.45)'  : 'rgba(20,35,80,0.48)';

  const temps = hours.map(h => h.tempC);
  if (temps.length < 2) return '';
  const lo = Math.min(...temps);
  const hi = Math.max(...temps);
  const range = hi - lo || 1;
  const W = 300, H = 44, padX = 6, padY = 6;
  const n = temps.length;

  const px = i  => padX + (i / (n - 1)) * (W - padX * 2);
  const py = t  => (H - padY) - ((t - lo) / range) * (H - padY * 2);
  const pts = temps.map((t, i) => [px(i), py(t)]);

  // Smooth cubic bezier through points
  let linePath = `M ${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) {
    const cp = ((pts[i - 1][0] + pts[i][0]) / 2).toFixed(1);
    linePath += ` C ${cp},${pts[i - 1][1].toFixed(1)} ${cp},${pts[i][1].toFixed(1)} ${pts[i][0].toFixed(1)},${pts[i][1].toFixed(1)}`;
  }
  const fillPath = linePath + ` L ${pts[n-1][0].toFixed(1)},${H} L ${pts[0][0].toFixed(1)},${H} Z`;

  // Temp labels at min and max point
  const maxIdx = temps.indexOf(hi);
  const minIdx = temps.indexOf(lo);
  const labelTop    = `<text x="${pts[maxIdx][0].toFixed(1)}" y="${(pts[maxIdx][1] - 4).toFixed(1)}" text-anchor="middle" font-size="7" fill="${lblHi}" font-family="inherit">${toDisplay(hi)}°</text>`;
  const labelBottom = `<text x="${pts[minIdx][0].toFixed(1)}" y="${(pts[minIdx][1] + 10).toFixed(1)}" text-anchor="middle" font-size="7" fill="${lblLo}" font-family="inherit">${toDisplay(lo)}°</text>`;

  return `<svg class="sparkline" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="spFill" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%"   stop-color="${fillClr}"/>
        <stop offset="100%" stop-color="rgba(255,255,255,0)"/>
      </linearGradient>
    </defs>
    <path d="${fillPath}" fill="url(#spFill)"/>
    <path d="${linePath}" fill="none" stroke="${lineClr}" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>
    ${labelTop}
    ${labelBottom}
  </svg>`;
}

function toDisplay(c) {
  return unit === 'F' ? Math.round(c * 9 / 5 + 32) : Math.round(c);
}
function unitChar() { return unit === 'F' ? '°F' : '°C'; }

function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

function shortDay(isoDate) {
  return new Date(isoDate + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short' });
}

/** Format a local-timezone ISO string like "2026-04-05T06:14" → "6:14 AM" */
function fmtSunTime(isoLocal) {
  if (!isoLocal) return '—';
  const t = (isoLocal.split('T')[1] ?? '00:00').slice(0, 5);
  let [h, m] = t.split(':').map(Number);
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${h}:${String(m).padStart(2, '0')} ${ampm}`;
}

/**
 * Convert local ISO (no 'Z') to UTC ms, given the timezone offset in seconds east of UTC.
 * local = UTC + offset  →  UTC = local - offset
 */
function localISOToUTC(isoLocal, tzOffset) {
  const [datePart, timePart = '00:00'] = isoLocal.split('T');
  const [Y, M, D] = datePart.split('-').map(Number);
  const [h, m]    = timePart.slice(0, 5).split(':').map(Number);
  return Date.UTC(Y, M - 1, D, h, m) - tzOffset * 1000;
}

// ── Particle background ────────────────────────────────────────────────────
class Particles {
  constructor(canvas) {
    this.c     = canvas;
    this.ctx   = canvas.getContext('2d');
    this.pts   = [];
    this.theme = null;
    this.raf   = null;
    this.tick  = 0;
    // lightning state
    this.bolt      = null;
    this.boltTimer = 0;
    this._resize();
    window.addEventListener('resize', () => this._resize());
  }

  _resize() {
    this.c.width  = window.innerWidth;
    this.c.height = window.innerHeight;
    // re-seed sun centre to top-right quadrant
    this._sunX = this.c.width  * 0.78;
    this._sunY = this.c.height * 0.14;
  }

  setTheme(theme) {
    if (this.theme === theme) return;
    this.theme = theme;
    cancelAnimationFrame(this.raf);
    this.pts  = [];
    this.bolt = null;
    this.ctx.clearRect(0, 0, this.c.width, this.c.height);

    switch (theme) {
      case 'sunny':   this._initSun();    break;
      case 'rainy':   this._initRain(110, false); break;
      case 'stormy':  this._initRain(200, true);  break;
      case 'snowy':   this._initSnow(70);  break;
      case 'cloudy':  this._initWind(55);  break;
      case 'night':   this._initStars(90); break;
      default: return;
    }
    this._loop();
  }

  // ── Initialisers ──────────────────────────────────────────────────────────

  _initRain(n, stormy) {
    const W = this.c.width, H = this.c.height;
    for (let i = 0; i < n; i++) {
      this.pts.push({
        type: 'rain',
        x:    Math.random() * (W + 200) - 100,
        y:    Math.random() * H,
        len:  Math.random() * 18 + (stormy ? 14 : 8),
        spd:  Math.random() * 10 + (stormy ? 16 : 10),
        op:   Math.random() * 0.28 + (stormy ? 0.15 : 0.08),
        slant: stormy ? 0.38 : 0.18,
      });
    }
    if (stormy) this.boltTimer = Math.random() * 120 + 60;
  }

  _initSnow(n) {
    const W = this.c.width, H = this.c.height;
    for (let i = 0; i < n; i++) {
      const big = Math.random() < 0.22; // ~22 % are drawn as 6-armed snowflakes
      this.pts.push({
        type:  'snow',
        x:     Math.random() * W,
        y:     Math.random() * H,
        r:     big ? Math.random() * 5 + 4 : Math.random() * 3 + 1,
        spd:   Math.random() * 1.4 + 0.4,
        drift: (Math.random() - 0.5) * 0.7,
        wobble: Math.random() * Math.PI * 2,
        wSpd:  Math.random() * 0.025 + 0.008,
        rot:   Math.random() * Math.PI * 2,
        rSpd:  (Math.random() - 0.5) * 0.012,
        op:    Math.random() * 0.5 + 0.3,
        big,
      });
    }
  }

  _initWind(n) {
    const W = this.c.width, H = this.c.height;
    for (let i = 0; i < n; i++) {
      this.pts.push({
        type: 'wind',
        x:    Math.random() * W * 1.4 - W * 0.2,
        y:    Math.random() * H,
        len:  Math.random() * 90 + 30,
        spd:  Math.random() * 5 + 2.5,
        op:   Math.random() * 0.18 + 0.04,
        wave: Math.random() * Math.PI * 2,
        wAmp: Math.random() * 14 + 4,
        wSpd: Math.random() * 0.04 + 0.01,
      });
    }
  }

  _initStars(n) {
    const W = this.c.width, H = this.c.height;
    for (let i = 0; i < n; i++) {
      this.pts.push({
        type:   'star',
        x:      Math.random() * W,
        y:      Math.random() * H,
        r:      Math.random() * 1.6 + 0.3,
        phase:  Math.random() * Math.PI * 2,
        spd:    Math.random() * 0.02 + 0.006,
        maxOp:  Math.random() * 0.75 + 0.2,
      });
    }
  }

  _initSun() {
    const W = this.c.width, H = this.c.height;
    // floating dust / light motes
    for (let i = 0; i < 38; i++) {
      this.pts.push({
        type:  'dust',
        x:     Math.random() * W,
        y:     Math.random() * H,
        r:     Math.random() * 2 + 0.5,
        vy:    -(Math.random() * 0.4 + 0.12), // drift upward
        vx:    (Math.random() - 0.5) * 0.3,
        phase: Math.random() * Math.PI * 2,
        spd:   Math.random() * 0.025 + 0.01,
        maxOp: Math.random() * 0.22 + 0.06,
      });
    }
  }

  // ── Lightning ──────────────────────────────────────────────────────────────

  _newBolt() {
    const W = this.c.width, H = this.c.height;
    const x0 = Math.random() * W;
    const segs = [];
    let x = x0, y = 0;
    while (y < H * 0.8) {
      const ny = y + Math.random() * 60 + 30;
      const nx = x + (Math.random() - 0.5) * 100;
      segs.push([x, y, nx, ny]);
      x = nx; y = ny;
    }
    return { segs, life: 10, maxLife: 10, x0 };
  }

  _drawBolt(ctx) {
    if (!this.bolt) return;
    const alpha = (this.bolt.life / this.bolt.maxLife) * 0.82;
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = '#fff';
    ctx.lineWidth   = 1.8;
    ctx.shadowColor = '#c8b4ff';
    ctx.shadowBlur  = 22;
    ctx.beginPath();
    for (const [x1, y1, x2, y2] of this.bolt.segs) {
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
    }
    ctx.stroke();
    ctx.shadowBlur  = 0;
    ctx.globalAlpha = 1;
    this.bolt.life--;
    if (this.bolt.life <= 0) this.bolt = null;
  }

  // ── Sun drawing (static radial, drawn every frame) ─────────────────────────

  _drawSun(ctx) {
    const cx  = this._sunX ?? this.c.width  * 0.78;
    const cy  = this._sunY ?? this.c.height * 0.14;
    const now = this.tick * 0.006;

    // Outer glow
    const glow = ctx.createRadialGradient(cx, cy, 10, cx, cy, 340);
    glow.addColorStop(0,   'rgba(255, 230, 80, 0.22)');
    glow.addColorStop(0.4, 'rgba(255, 180, 30, 0.08)');
    glow.addColorStop(1,   'rgba(255, 140,  0, 0)');
    ctx.globalAlpha = 1;
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(cx, cy, 340, 0, Math.PI * 2);
    ctx.fill();

    // Rotating rays (8 long, 8 short interleaved)
    const rayCount = 16;
    for (let i = 0; i < rayCount; i++) {
      const angle     = (i / rayCount) * Math.PI * 2 + now;
      const isLong    = i % 2 === 0;
      const innerR    = 46;
      const outerR    = isLong ? 130 : 85;
      const rayAlpha  = isLong ? 0.35 : 0.2;
      const xA = cx + Math.cos(angle) * innerR;
      const yA = cy + Math.sin(angle) * innerR;
      const xB = cx + Math.cos(angle) * outerR;
      const yB = cy + Math.sin(angle) * outerR;

      const grad = ctx.createLinearGradient(xA, yA, xB, yB);
      grad.addColorStop(0, `rgba(255,230,80,${rayAlpha})`);
      grad.addColorStop(1, 'rgba(255,200,40,0)');

      ctx.globalAlpha = 1;
      ctx.strokeStyle = grad;
      ctx.lineWidth   = isLong ? 2.5 : 1.5;
      ctx.beginPath();
      ctx.moveTo(xA, yA);
      ctx.lineTo(xB, yB);
      ctx.stroke();
    }

    // Sun disc
    const disc = ctx.createRadialGradient(cx - 8, cy - 8, 4, cx, cy, 44);
    disc.addColorStop(0,   'rgba(255, 255, 200, 0.96)');
    disc.addColorStop(0.5, 'rgba(255, 220, 60,  0.88)');
    disc.addColorStop(1,   'rgba(255, 160, 20,  0.72)');
    ctx.globalAlpha = 1;
    ctx.fillStyle   = disc;
    ctx.beginPath();
    ctx.arc(cx, cy, 44, 0, Math.PI * 2);
    ctx.fill();

    // Corona pulse
    const pulse = 0.6 + 0.4 * Math.sin(this.tick * 0.04);
    ctx.globalAlpha = 0.14 * pulse;
    ctx.fillStyle   = 'rgba(255,230,80,1)';
    ctx.beginPath();
    ctx.arc(cx, cy, 60, 0, Math.PI * 2);
    ctx.fill();

    ctx.globalAlpha = 1;
  }

  // ── Main loop ──────────────────────────────────────────────────────────────

  _loop() {
    this.raf = requestAnimationFrame(() => this._loop());
    this.tick++;
    const ctx = this.ctx, W = this.c.width, H = this.c.height;
    ctx.clearRect(0, 0, W, H);

    // Draw static sun disc + rays first (behind particles)
    if (this.theme === 'sunny') this._drawSun(ctx);

    for (const p of this.pts) {

      // ── Rain ──────────────────────────────────────────────────────────────
      if (p.type === 'rain') {
        ctx.globalAlpha = p.op;
        const grad = ctx.createLinearGradient(p.x, p.y, p.x - p.len * p.slant, p.y + p.len);
        grad.addColorStop(0,   'rgba(174,214,241,0)');
        grad.addColorStop(0.4, 'rgba(200,230,255,1)');
        grad.addColorStop(1,   'rgba(140,190,230,0.6)');
        ctx.strokeStyle = grad;
        ctx.lineWidth   = 0.9;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - p.len * p.slant, p.y + p.len);
        ctx.stroke();
        p.y += p.spd;
        p.x -= p.spd * p.slant;
        if (p.y > H + p.len) { p.y = -p.len; p.x = Math.random() * (W + 200) - 100; }

      // ── Snow ──────────────────────────────────────────────────────────────
      } else if (p.type === 'snow') {
        p.wobble += p.wSpd;
        p.rot    += p.rSpd;
        p.x      += p.drift + Math.sin(p.wobble) * 0.4;
        p.y      += p.spd;
        if (p.y > H + 10) { p.y = -10; p.x = Math.random() * (W + 60) - 30; }

        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.globalAlpha = p.op;

        if (p.big) {
          // 6-armed snowflake
          ctx.strokeStyle = 'rgba(220,240,255,1)';
          ctx.lineWidth   = 1.2;
          for (let arm = 0; arm < 6; arm++) {
            const a = (arm / 6) * Math.PI * 2;
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(Math.cos(a) * p.r, Math.sin(a) * p.r);
            // two small branches
            const br = p.r * 0.45;
            const ba = 0.55;
            ctx.moveTo(Math.cos(a) * br, Math.sin(a) * br);
            ctx.lineTo(Math.cos(a + ba) * (br * 0.55) + Math.cos(a) * br,
                       Math.sin(a + ba) * (br * 0.55) + Math.sin(a) * br);
            ctx.moveTo(Math.cos(a) * br, Math.sin(a) * br);
            ctx.lineTo(Math.cos(a - ba) * (br * 0.55) + Math.cos(a) * br,
                       Math.sin(a - ba) * (br * 0.55) + Math.sin(a) * br);
            ctx.stroke();
          }
          // centre dot
          ctx.fillStyle = 'rgba(255,255,255,0.85)';
          ctx.beginPath();
          ctx.arc(0, 0, 1.2, 0, Math.PI * 2);
          ctx.fill();
        } else {
          // small soft dot
          const g = ctx.createRadialGradient(0, 0, 0, 0, 0, p.r);
          g.addColorStop(0,   'rgba(255,255,255,0.9)');
          g.addColorStop(0.6, 'rgba(220,240,255,0.5)');
          g.addColorStop(1,   'rgba(200,225,255,0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(0, 0, p.r, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();

      // ── Wind ──────────────────────────────────────────────────────────────
      } else if (p.type === 'wind') {
        p.wave += p.wSpd;
        p.x    += p.spd;
        const yOff = Math.sin(p.wave) * p.wAmp;
        if (p.x > W + p.len) { p.x = -p.len - Math.random() * 150; p.y = Math.random() * H; }

        const grad = ctx.createLinearGradient(p.x, p.y + yOff, p.x + p.len, p.y + yOff);
        grad.addColorStop(0,   'rgba(255,255,255,0)');
        grad.addColorStop(0.3, `rgba(255,255,255,${p.op})`);
        grad.addColorStop(0.7, `rgba(255,255,255,${p.op})`);
        grad.addColorStop(1,   'rgba(255,255,255,0)');

        ctx.globalAlpha = 1;
        ctx.strokeStyle = grad;
        ctx.lineWidth   = Math.random() < 0.15 ? 1.5 : 0.8;
        ctx.beginPath();
        // slight curve using quadraticCurveTo
        const midX = p.x + p.len * 0.5;
        const midY = p.y + yOff + Math.sin(p.wave * 2) * 5;
        ctx.moveTo(p.x, p.y + yOff);
        ctx.quadraticCurveTo(midX, midY, p.x + p.len, p.y + yOff);
        ctx.stroke();

      // ── Stars (night) ─────────────────────────────────────────────────────
      } else if (p.type === 'star') {
        p.phase += p.spd;
        const a = ((Math.sin(p.phase) + 1) / 2) * p.maxOp;
        const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 2.2);
        g.addColorStop(0,   `rgba(255,255,255,${a})`);
        g.addColorStop(0.5, `rgba(220,235,255,${a * 0.4})`);
        g.addColorStop(1,   'rgba(200,220,255,0)');
        ctx.globalAlpha = 1;
        ctx.fillStyle   = g;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r * 2.2, 0, Math.PI * 2);
        ctx.fill();

      // ── Dust (sunny floating motes) ───────────────────────────────────────
      } else if (p.type === 'dust') {
        p.phase += p.spd;
        p.x     += p.vx;
        p.y     += p.vy;
        if (p.y < -10) { p.y = H + 10; p.x = Math.random() * W; }
        const a = ((Math.sin(p.phase) + 1) / 2) * p.maxOp;
        ctx.globalAlpha = a;
        ctx.fillStyle   = 'rgba(255,230,100,1)';
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Lightning on top (stormy)
    if (this.theme === 'stormy') {
      if (this.bolt) {
        this._drawBolt(ctx);
      } else {
        this.boltTimer--;
        if (this.boltTimer <= 0) {
          this.bolt      = this._newBolt();
          this.boltTimer = Math.random() * 200 + 80;
        }
      }
    }

    ctx.globalAlpha = 1;
  }
}

// ── API ────────────────────────────────────────────────────────────────────
async function apiGeocode(query, count, signal) {
  const url = 'https://geocoding-api.open-meteo.com/v1/search?name='
    + encodeURIComponent(query) + '&count=' + count + '&language=en&format=json';
  const res = await fetch(url, signal ? { signal } : {});
  if (!res.ok) throw new Error('Geocoding unavailable.');
  return (await res.json()).results ?? [];
}

async function apiWeather(lat, lon) {
  const p = new URLSearchParams({
    latitude:  lat,
    longitude: lon,
    current:   'temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m,wind_direction_10m,visibility,surface_pressure,is_day',
    hourly:    'temperature_2m,weather_code,precipitation_probability',
    daily:     'weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,uv_index_max,precipitation_sum',
    timezone:  'auto',
    forecast_days: 6,
  });
  const res = await fetch('https://api.open-meteo.com/v1/forecast?' + p);
  if (!res.ok) throw new Error('Weather API unavailable.');
  return res.json();
}

// ── Autocomplete ───────────────────────────────────────────────────────────
const searchInput = $('searchInput');
const suggestBox  = $('suggestions');

function hideSuggestions() {
  suggestBox.classList.add('hidden');
  suggestBox.innerHTML = '';
  acIndex = -1;
  acResults = [];
}

function showSuggestions(results) {
  acResults = results;
  acIndex = -1;
  suggestBox.innerHTML = '';
  if (!results.length) { hideSuggestions(); return; }

  results.forEach((r, i) => {
    const li = el('li');

    const nameSpan = el('span', 'sug-name');
    nameSpan.textContent = r.name;
    li.appendChild(nameSpan);

    if (r.admin1) {
      const adminSpan = el('span', 'sug-admin');
      adminSpan.textContent = r.admin1;
      li.appendChild(adminSpan);
    }
    if (r.country_code) {
      const cc = el('span', 'sug-country');
      cc.textContent = r.country_code;
      li.appendChild(cc);
    }

    li.addEventListener('mousedown', e => { e.preventDefault(); pickSuggestion(i); });
    suggestBox.appendChild(li);
  });

  suggestBox.classList.remove('hidden');
}

function pickSuggestion(i) {
  const r = acResults[i];
  searchInput.value = r.name;
  hideSuggestions();
  saveRecent(r.name);
  localStorage.setItem('lastCity', r.name);
  loadWeatherAt(r.latitude, r.longitude, r.name, r.country_code ?? '');
}

const doAC = debounce(async val => {
  if (val.length < 2) { hideSuggestions(); return; }
  if (acAbort) acAbort.abort();
  acAbort = new AbortController();
  try {
    const results = await apiGeocode(val, 5, acAbort.signal);
    showSuggestions(results);
  } catch (e) {
    if (e.name !== 'AbortError') hideSuggestions();
  }
}, 280);

searchInput.addEventListener('input', () => doAC(searchInput.value.trim()));

searchInput.addEventListener('keydown', e => {
  const items = suggestBox.querySelectorAll('li');
  if (!items.length) {
    if (e.key === 'Enter') { hideSuggestions(); doSearch(); }
    return;
  }
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    acIndex = (acIndex + 1) % items.length;
    items.forEach((li, i) => li.classList.toggle('ac-active', i === acIndex));
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    acIndex = (acIndex - 1 + items.length) % items.length;
    items.forEach((li, i) => li.classList.toggle('ac-active', i === acIndex));
  } else if (e.key === 'Enter') {
    if (acIndex >= 0) pickSuggestion(acIndex);
    else { hideSuggestions(); doSearch(); }
  } else if (e.key === 'Escape') {
    hideSuggestions();
  }
});

document.addEventListener('click', e => {
  if (!e.target.closest('.input-wrap')) hideSuggestions();
});

// ── Weather fetch + render ─────────────────────────────────────────────────
async function doSearch() {
  const city = searchInput.value.trim();
  if (!city) return;
  showLoading();
  try {
    const results = await apiGeocode(city, 1, null);
    if (!results.length) throw new Error(`City not found: "${city}"`);
    const r = results[0];
    localStorage.setItem('lastCity', r.name);
    saveRecent(r.name);
    await loadWeatherAt(r.latitude, r.longitude, r.name, r.country_code ?? '');
  } catch (e) {
    showError(e.message);
  }
}

async function loadWeatherAt(lat, lon, name, countryCode) {
  showLoading();
  try {
    const raw = await apiWeather(lat, lon);
    buildAndRender(raw, lat, lon, name, countryCode);
  } catch (e) {
    showError(e.message);
  }
}

function buildAndRender(raw, lat, lon, name, countryCode) {
  const cur    = raw.current;
  const daily  = raw.daily;
  const hourly = raw.hourly;
  const tzOff  = raw.utc_offset_seconds ?? 0;

  const w     = wmo(cur.weather_code);
  const isDay = cur.is_day === 1;
  const theme = isDay ? w.t : 'night';

  // --- Hourly: find current hour slot ---
  const curTime = cur.time; // "2026-04-05T14:00" in local tz
  let hIdx = hourly.time.indexOf(curTime);
  if (hIdx < 0) hIdx = 0;

  const hours = [];
  for (let i = 0; i < 9; i++) {
    const idx = hIdx + i;
    if (idx >= hourly.time.length) break;
    const hw  = wmo(hourly.weather_code[idx]);
    const hr  = parseInt(hourly.time[idx].slice(11, 13), 10);
    let label;
    if (i === 0)      label = 'Now';
    else if (hr === 0) label = '12 AM';
    else if (hr < 12) label = hr + ' AM';
    else if (hr === 12) label = '12 PM';
    else               label = (hr - 12) + ' PM';

    hours.push({
      label,
      icon:   hw.i,
      tempC:  hourly.temperature_2m[idx],
      prec:   hourly.precipitation_probability[idx] ?? 0,
      isNow:  i === 0,
    });
  }

  // --- 5-day forecast (skip today = index 0) ---
  const forecast = Array.from({ length: 5 }, (_, k) => {
    const i  = k + 1;
    const fw = wmo(daily.weather_code[i]);
    return {
      day:  shortDay(daily.time[i]),
      icon: fw.i,
      maxC: daily.temperature_2m_max[i],
      minC: daily.temperature_2m_min[i],
      prec: daily.precipitation_sum[i] ?? 0,
    };
  });

  // --- Sunrise / Sunset ---
  const sunriseStr = daily.sunrise[0] ?? '';
  const sunsetStr  = daily.sunset[0]  ?? '';
  const sunriseUTC = sunriseStr ? localISOToUTC(sunriseStr, tzOff) : 0;
  const sunsetUTC  = sunsetStr  ? localISOToUTC(sunsetStr,  tzOff) : 0;
  const daylightPct = sunsetUTC > sunriseUTC
    ? Math.max(0, Math.min(100, Math.round((Date.now() - sunriseUTC) / (sunsetUTC - sunriseUTC) * 100)))
    : 50;

  const tempC   = cur.temperature_2m;
  const humidity = cur.relative_humidity_2m;

  lastData = {
    name,
    country:    countryCode.toUpperCase(),
    lat,
    lon,
    tempC,
    feelsC:     cur.apparent_temperature,
    humidity,
    dewPointC:  dewPoint(tempC, humidity),
    pressureHpa: Math.round(cur.surface_pressure ?? 1013),
    windKph:    cur.wind_speed_10m,
    windDeg:    cur.wind_direction_10m ?? 0,
    visM:       cur.visibility ?? 0,
    desc:       w.d,
    icon:       w.i,
    theme,
    todayMaxC:  daily.temperature_2m_max[0],
    todayMinC:  daily.temperature_2m_min[0],
    uvMax:      daily.uv_index_max[0] ?? 0,
    sunrise:    fmtSunTime(sunriseStr),
    sunset:     fmtSunTime(sunsetStr),
    daylightPct,
    hours,
    forecast,
    tzOffset:   tzOff,
  };

  render(lastData, true);
}

// ── Animated temperature counter ───────────────────────────────────────────
function animateTempCounter(target) {
  const numEl = $('tempNum');
  if (!numEl) return;
  const dur = 480, t0 = performance.now();
  numEl.textContent = 0;
  const step = ts => {
    const p    = Math.min((ts - t0) / dur, 1);
    const ease = 1 - (1 - p) ** 3;
    numEl.textContent = Math.round(target * ease);
    if (p < 1) requestAnimationFrame(step);
    else numEl.textContent = target;
  };
  requestAnimationFrame(step);
}

// ── Render ─────────────────────────────────────────────────────────────────
const THEME_COLORS = {
  default: '#203a43', sunny: '#c45000', night: '#0d1b2a',
  cloudy:  '#374151', rainy: '#1e3c72', snowy: '#4a7fb5', stormy: '#2d1b69',
};

function render(d, animate = false) {
  document.body.className = 'theme-' + d.theme + (colorMode === 'light' ? ' light' : '');
  particles.setTheme(d.theme);
  // Update browser chrome colour on Android
  const metaTc = document.getElementById('metaThemeColor');
  if (metaTc) metaTc.content = colorMode === 'light' ? '#f0f4f8' : (THEME_COLORS[d.theme] ?? '#203a43');

  const dateStr  = new Date().toLocaleDateString('en-US', { weekday: 'long', day: 'numeric', month: 'long' });
  const cityLine = esc(d.name) + (d.country ? ', ' + esc(d.country) : '');

  const windSpd  = unit === 'F'
    ? Math.round(d.windKph * 0.621371) + ' mph'
    : Math.round(d.windKph) + ' km/h';
  const windLine = windDir(d.windDeg) + ' ' + windSpd;

  const visKm       = Math.min(50, Math.round(d.visM / 1000));
  const dewDisplay  = toDisplay(d.dewPointC) + unitChar();
  const pressLabel  = d.pressureHpa < 1000 ? 'Low' : d.pressureHpa > 1020 ? 'High' : 'Normal';

  // Sparkline
  const sparkSVG = buildSparklineSVG(d.hours);

  // Hourly
  const hourlyHTML = d.hours.map(h => `
    <div class="hourly-item${h.isNow ? ' now' : ''}">
      <div class="hr-time">${h.label}</div>
      <div class="hr-icon">${h.icon}</div>
      <div class="hr-temp">${toDisplay(h.tempC)}°</div>
      <div class="hr-prec">${h.prec > 0 ? h.prec + '%' : ''}</div>
    </div>`).join('');

  // Daily
  const dailyHTML = d.forecast.map(f => `
    <div class="daily-card">
      <div class="dc-day">${esc(f.day)}</div>
      <div class="dc-icon">${f.icon}</div>
      <div class="dc-hi">${toDisplay(f.maxC)}°</div>
      <div class="dc-lo">${toDisplay(f.minC)}°</div>
      <div class="dc-prec">${f.prec > 0 ? '💧' + (Math.round(f.prec * 10) / 10) + 'mm' : ''}</div>
    </div>`).join('');

  $('output').innerHTML = `
    <div class="weather-content">
      <div class="hero">
        <div>
          <h1 class="city-name">${cityLine}</h1>
          <div class="city-meta">
            <span class="city-date">${dateStr}</span>
            <span class="meta-sep">·</span>
            <span id="cityTime">—</span>
          </div>
        </div>
        <div class="hero-weather">
          <div>
            <div class="temp-display"><span id="tempNum">${toDisplay(d.tempC)}</span><sup>${unitChar()}</sup></div>
            <div class="weather-desc">${esc(d.desc)}</div>
            <div class="feels-like">Feels like <span class="comfort-temp" data-comfort="${comfortLevel(d.feelsC)}">${toDisplay(d.feelsC)}${unitChar()}</span></div>
            <div class="hi-lo">
              <span class="hi">↑${toDisplay(d.todayMaxC)}°</span>
              <span class="lo">↓${toDisplay(d.todayMinC)}°</span>
            </div>
          </div>
          <div class="hero-icon">${d.icon}</div>
        </div>
      </div>

      <div class="stats-grid">
        <div class="stat-card">
          <div class="stat-icon">💧</div>
          <div class="stat-val">${d.humidity}%</div>
          <div class="stat-lbl">Humidity</div>
        </div>
        <div class="stat-card">
          <div class="stat-icon">💨</div>
          <div class="stat-val">${windLine}</div>
          <div class="stat-lbl">Wind</div>
        </div>
        <div class="stat-card">
          <div class="stat-icon">☀️</div>
          <div class="stat-val">${Math.round(d.uvMax)}</div>
          <div class="uv-bar-track"><div class="uv-bar-fill" style="width:${Math.min(100, d.uvMax / 11 * 100).toFixed(1)}%"></div></div>
          <div class="stat-lbl">${uvLabel(d.uvMax)} UV</div>
        </div>
        <div class="stat-card">
          <div class="stat-icon">👁️</div>
          <div class="stat-val">${visKm} km</div>
          <div class="stat-lbl">Visibility</div>
        </div>
        <div class="stat-card">
          <div class="stat-icon">🌡️</div>
          <div class="stat-val">${dewDisplay}</div>
          <div class="stat-lbl">Dew Point</div>
        </div>
        <div class="stat-card">
          <div class="stat-icon">⬆️</div>
          <div class="stat-val">${d.pressureHpa}</div>
          <div class="stat-lbl">${pressLabel} hPa</div>
        </div>
      </div>

      <div class="sun-bar-wrap">
        <div class="sun-bar-times">
          <span>🌅 ${esc(d.sunrise)}</span>
          <span>🌇 ${esc(d.sunset)}</span>
        </div>
        <div class="sun-bar-track">
          <div class="sun-bar-fill" style="width:${d.daylightPct}%"></div>
          <div class="sun-bar-dot"  style="left:${d.daylightPct}%"></div>
        </div>
      </div>

      <div class="section">
        <span class="section-title">Hourly</span>
        <div class="sparkline-wrap">${sparkSVG}</div>
        <div class="hourly-scroll">${hourlyHTML}</div>
      </div>

      <div class="section">
        <span class="section-title">5-Day Forecast</span>
        <div class="daily-grid">${dailyHTML}</div>
      </div>
    </div>`;

  startClock(d.tzOffset);
  if (animate) animateTempCounter(toDisplay(d.tempC));

  // Schedule auto-refresh
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    if (lastData) loadWeatherAt(lastData.lat, lastData.lon, lastData.name, lastData.country.toUpperCase());
  }, REFRESH_MS);
}

// ── Local time clock ───────────────────────────────────────────────────────
function startClock(tzOffset) {
  clearInterval(clockInterval);
  const tick = () => {
    const el = $('cityTime');
    if (!el) { clearInterval(clockInterval); return; }
    const d = new Date(Date.now() + tzOffset * 1000);
    let h = d.getUTCHours(), m = d.getUTCMinutes();
    const ap = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    el.textContent = `${h}:${String(m).padStart(2, '0')} ${ap}`;
  };
  tick();
  clockInterval = setInterval(tick, 1000);
}

// ── UI helpers ─────────────────────────────────────────────────────────────
function showLoading() {
  $('output').innerHTML = `
    <div class="skeleton-body">
      <div class="sk-hero-wrap">
        <div class="sk-line sk-city-line"></div>
        <div class="sk-line sk-meta-line"></div>
        <div class="sk-temp-row">
          <div>
            <div class="sk-big-num"></div>
            <div class="sk-line sk-desc-line"></div>
            <div class="sk-line sk-feels-line"></div>
          </div>
          <div class="sk-icon-block"></div>
        </div>
      </div>
      <div class="sk-stats">
        ${Array(6).fill('<div class="sk-stat-card"></div>').join('')}
      </div>
      <div class="sk-sun"></div>
      <div class="sk-hourly">
        ${Array(5).fill('<div class="sk-hour"></div>').join('')}
      </div>
      <div class="sk-daily">
        ${Array(5).fill('<div class="sk-day-card"></div>').join('')}
      </div>
    </div>`;
}

function showError(msg) {
  $('output').innerHTML = `
    <div class="error-box">
      <div>⚠️ ${esc(String(msg))}</div>
      <button class="retry-btn" id="retryBtn">↺ Try again</button>
    </div>`;
  $('retryBtn').addEventListener('click', () => doSearch());
}

// ── Unit toggle ────────────────────────────────────────────────────────────
function setUnit(u) {
  unit = u;
  localStorage.setItem('unit', u);
  $('btnC').classList.toggle('active', u === 'C');
  $('btnF').classList.toggle('active', u === 'F');
  if (lastData) render(lastData);
}

// ── Dark / light mode ──────────────────────────────────────────────────────
const SVG_SUN  = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M2 12h2M20 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/></svg>`;
const SVG_MOON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;

function setMode(m) {
  colorMode = m;
  localStorage.setItem('colorMode', m);
  document.body.classList.toggle('light', m === 'light');
  $('modeBtn').innerHTML = m === 'light' ? SVG_MOON : SVG_SUN;
  const metaTc = document.getElementById('metaThemeColor');
  if (metaTc) metaTc.content = m === 'light' ? '#f0f4f8' : (THEME_COLORS[lastData?.theme] ?? '#203a43');
}

// ── Geolocation ────────────────────────────────────────────────────────────
function geolocate() {
  if (!navigator.geolocation) { showError('Geolocation not supported by your browser.'); return; }
  showLoading();
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => loadWeatherAt(coords.latitude, coords.longitude, 'My Location', ''),
    ()           => showError('Location access denied or unavailable.')
  );
}

// ── Build quick city pills ─────────────────────────────────────────────────
function buildQuickCities() {
  const wrap = $('quickCities');
  QUICK_CITIES.forEach(city => {
    const btn = el('button', 'city-pill');
    btn.textContent = city;
    btn.addEventListener('click', () => {
      searchInput.value = city;
      doSearch();
    });
    wrap.appendChild(btn);
  });
}

// ── Init ───────────────────────────────────────────────────────────────────
const particles = new Particles($('bgCanvas'));

buildQuickCities();
renderRecentCities();
setUnit(unit);
setMode(colorMode);

$('searchBtn').addEventListener('click', () => { hideSuggestions(); doSearch(); });
$('geoBtn').addEventListener('click', geolocate);
$('btnC').addEventListener('click', () => setUnit('C'));
$('btnF').addEventListener('click', () => setUnit('F'));
$('modeBtn').addEventListener('click', () => setMode(colorMode === 'dark' ? 'light' : 'dark'));

// '/' key focuses search (unless already in a text field)
document.addEventListener('keydown', e => {
  if (e.key === '/' && document.activeElement !== searchInput
      && !['INPUT','TEXTAREA'].includes(document.activeElement.tagName)) {
    e.preventDefault();
    searchInput.focus();
    searchInput.select();
  }
});

const startCity = localStorage.getItem('lastCity') || 'London';
searchInput.value = startCity;
doSearch();
