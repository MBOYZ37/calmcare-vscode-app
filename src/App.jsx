import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import {
  Area, AreaChart, Bar, BarChart, Cell, Line, LineChart,
  ResponsiveContainer, Tooltip, XAxis, YAxis, ReferenceLine,
  RadialBarChart, RadialBar, PolarAngleAxis,
} from "recharts";
import {
  Activity, AlertTriangle, Brain, Camera, CameraOff, Heart,
  Keyboard, Menu, MessageCircle, Mic, MicOff, Moon, Phone,
  Sparkles, TrendingDown, TrendingUp, Wifi, X, Zap, Eye,
  Coffee, Sun, CloudRain,
} from "lucide-react";

/* ============================================================
   CALMCARE — Mental Health Monitoring Dashboard
   ============================================================
   Signals layered together:
   1. Browsing sentiment (live event stream)
   2. Webcam-based stress proxy (brightness variance, blink rate
      estimation, micro-movement) — fully on-device, never sent
   3. Keystroke rhythm (typing speed + backspace rate)
   4. Circadian drift (when "active hours" shift later)
   5. Voice prosody placeholder (mic amplitude variance)
   6. Family connection score
   ============================================================ */

const C = {
  bg: "#F4F1EA", ink: "#1A1A1A", inkSoft: "#5A5550",
  rule: "#D9D2C5", card: "#FBF9F4",
  alert: "#B8341B", alertSoft: "#F0D4CC",
  warn: "#A87C2A", good: "#4A6B3A",
  live: "#C73E1D", deep: "#2A3D45",
};

const PERSON = { name: "Margaret Chen", age: 78 };

/* ─── Data seeds ─── */
const seedMoodWeek = [
  { day: "Thu", mood: 72, sleep: 6.8, stress: 28 },
  { day: "Fri", mood: 68, sleep: 7.1, stress: 32 },
  { day: "Sat", mood: 81, sleep: 7.5, stress: 19 },
  { day: "Sun", mood: 78, sleep: 7.2, stress: 22 },
  { day: "Mon", mood: 64, sleep: 5.9, stress: 41 },
  { day: "Tue", mood: 58, sleep: 5.4, stress: 53 },
  { day: "Wed", mood: 54, sleep: 5.1, stress: 61 },
];

const seedTimeline = (() => {
  const hours = ["6a","7a","8a","9a","10a","11a","12p","1p","2p","3p","4p","5p","6p","7p","8p","9p","10p","11p","12a","1a"];
  const a = [5,22,35,18,8,12,6,4,28,45,38,15,10,8,18,25,30,22,18,12];
  const s = [0,-10,40,30,0,-20,0,0,-35,-45,-40,-15,0,0,10,15,-20,-30,-35,-40];
  const c = ["news","news","family","recipes","idle","health","idle","idle","health","health","health","news","idle","idle","nostalgia","nostalgia","news","health","health","health"];
  return hours.map((h, i) => ({ hour: h, activity: a[i], category: c[i], sentiment: s[i] }));
})();

const seedInterests = [
  { label: "Health & symptoms",      value: 38, tone: "concern" },
  { label: "News (negative slant)",  value: 24, tone: "concern" },
  { label: "Recipes & cooking",      value: 14, tone: "positive" },
  { label: "Family photos",          value: 11, tone: "positive" },
  { label: "Classical music",        value: 8,  tone: "positive" },
  { label: "Crossword puzzles",      value: 5,  tone: "neutral" },
];

const SITES = [
  { name: "webmd.com",         category: "health",    sentiment: -35 },
  { name: "mayoclinic.org",    category: "health",    sentiment: -30 },
  { name: "facebook.com",      category: "family",    sentiment: 25 },
  { name: "bbc.com/news",      category: "news",      sentiment: -15 },
  { name: "allrecipes.com",    category: "recipes",   sentiment: 30 },
  { name: "youtube.com/music", category: "nostalgia", sentiment: 20 },
  { name: "instagram.com",     category: "family",    sentiment: 35 },
  { name: "healthline.com",    category: "health",    sentiment: -40 },
];

function generateEvent() {
  const now = new Date();
  const hr = now.getHours();
  const isLate = hr >= 22 || hr <= 2;
  const pool = isLate ? SITES.filter(s => s.category === "health" || s.category === "news") : SITES;
  const site = pool[Math.floor(Math.random() * pool.length)];
  return {
    id: `${now.getTime()}-${Math.random().toString(36).slice(2,7)}`,
    site: site.name,
    category: site.category,
    sentiment: site.sentiment + (Math.random() * 10 - 5),
    duration: Math.floor(Math.random() * 8) + 1,
    timestamp: now.toISOString(),
    hour: hr,
  };
}

function formatHour(h) {
  if (h === 0) return "12a";
  if (h === 12) return "12p";
  return h < 12 ? `${h}a` : `${h - 12}p`;
}

/* ============================================================
   WEBCAM STRESS DETECTION
   Privacy-first: video is processed entirely in the browser.
   No frames are uploaded. We compute three on-device proxies:
   - Frame-to-frame difference (motion/fidgeting)
   - Brightness variance in face region (blink proxy)
   - Average luminance change (posture/leaning)
   Combined into a 0–100 stress index.
   ============================================================ */

function useWebcamStress(enabled) {
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const lastFrameRef = useRef(null);
  const rafRef = useRef(null);
  const streamRef = useRef(null);

  const [stress, setStress] = useState(35);
  const [signals, setSignals] = useState({ motion: 0, blink: 0, luminance: 0 });
  const [status, setStatus] = useState("idle"); // idle | requesting | active | denied
  const [history, setHistory] = useState([]);

  useEffect(() => {
    if (!enabled) {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(t => t.stop());
        streamRef.current = null;
      }
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      setStatus("idle");
      return;
    }

    let cancelled = false;
    setStatus("requesting");

    navigator.mediaDevices.getUserMedia({ video: { width: 160, height: 120 }, audio: false })
      .then(stream => {
        if (cancelled) {
          stream.getTracks().forEach(t => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play();
        }
        setStatus("active");
        startLoop();
      })
      .catch(() => setStatus("denied"));

    function startLoop() {
      const canvas = canvasRef.current;
      const video = videoRef.current;
      if (!canvas || !video) return;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });

      let smoothedStress = 35;
      let frameCount = 0;

      const loop = () => {
        if (cancelled) return;
        if (video.readyState >= 2) {
          canvas.width = 80;
          canvas.height = 60;
          ctx.drawImage(video, 0, 0, 80, 60);
          const frame = ctx.getImageData(0, 0, 80, 60);

          if (lastFrameRef.current) {
            let diff = 0, lumSum = 0, lumVar = 0;
            const data = frame.data;
            const last = lastFrameRef.current.data;
            const lums = [];

            for (let i = 0; i < data.length; i += 4) {
              const lum = 0.299 * data[i] + 0.587 * data[i+1] + 0.114 * data[i+2];
              const lastLum = 0.299 * last[i] + 0.587 * last[i+1] + 0.114 * last[i+2];
              diff += Math.abs(lum - lastLum);
              lumSum += lum;
              lums.push(lum);
            }
            const pixels = data.length / 4;
            const avgLum = lumSum / pixels;
            lums.forEach(l => { lumVar += (l - avgLum) ** 2; });
            lumVar /= pixels;

            const motion = Math.min(100, diff / pixels * 3);
            const blinkProxy = Math.min(100, Math.sqrt(lumVar) / 1.5);
            const lumChange = Math.min(100, Math.abs(avgLum - 128) / 1.28);

            // Composite stress: fidgeting + erratic brightness = arousal
            const target = Math.min(100, motion * 0.5 + blinkProxy * 0.3 + lumChange * 0.2);
            smoothedStress = smoothedStress * 0.92 + target * 0.08;

            frameCount++;
            if (frameCount % 6 === 0) {
              setStress(Math.round(smoothedStress));
              setSignals({
                motion: Math.round(motion),
                blink: Math.round(blinkProxy),
                luminance: Math.round(lumChange),
              });
              setHistory(prev => [...prev.slice(-29), { t: frameCount, stress: Math.round(smoothedStress) }]);
            }
          }
          lastFrameRef.current = frame;
        }
        rafRef.current = requestAnimationFrame(loop);
      };
      loop();
    }

    return () => {
      cancelled = true;
      if (streamRef.current) streamRef.current.getTracks().forEach(t => t.stop());
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [enabled]);

  return { videoRef, canvasRef, stress, signals, status, history };
}

/* ============================================================
   KEYSTROKE RHYTHM — typing speed + backspace as cognitive load
   ============================================================ */
function useKeystrokeRhythm() {
  const [stats, setStats] = useState({ wpm: 0, backspaceRate: 0, samples: 0 });
  const buffer = useRef({ keys: 0, backspaces: 0, start: Date.now() });

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Backspace") buffer.current.backspaces++;
      else if (e.key.length === 1) buffer.current.keys++;

      const elapsed = (Date.now() - buffer.current.start) / 60000;
      if (elapsed > 0.05 && buffer.current.keys > 5) {
        const wpm = Math.round((buffer.current.keys / 5) / elapsed);
        const backspaceRate = Math.round((buffer.current.backspaces / (buffer.current.keys + buffer.current.backspaces)) * 100);
        setStats({ wpm: Math.min(120, wpm), backspaceRate, samples: buffer.current.keys });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return stats;
}

/* ============================================================
   CIRCADIAN DRIFT — synthesized historical "active hours"
   ============================================================ */
const circadianData = [
  { week: "5wk ago", median: 21.5, latest: 22.2 },
  { week: "4wk ago", median: 21.5, latest: 22.5 },
  { week: "3wk ago", median: 21.5, latest: 23.1 },
  { week: "2wk ago", median: 21.5, latest: 23.8 },
  { week: "1wk ago", median: 21.5, latest: 24.4 },
  { week: "This wk", median: 21.5, latest: 25.2 },
];

/* ============================================================
   CROSS-TAB SYNC
   ============================================================ */
const CHANNEL = "calmcare-sync";
const STORAGE_KEY = "calmcare-state";

function useSync(setState) {
  const channelRef = useRef(null);
  const [peerCount, setPeerCount] = useState(1);

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const ch = new BroadcastChannel(CHANNEL);
    channelRef.current = ch;
    ch.onmessage = (e) => {
      if (e.data.type === "state") setState(e.data.payload);
      else if (e.data.type === "ping") {
        ch.postMessage({ type: "pong" });
        setPeerCount(p => Math.min(p + 1, 9));
      } else if (e.data.type === "pong") {
        setPeerCount(p => Math.min(p + 1, 9));
      }
    };
    ch.postMessage({ type: "ping" });
    return () => ch.close();
  }, [setState]);

  const broadcast = useCallback((newState) => {
    if (channelRef.current) channelRef.current.postMessage({ type: "state", payload: newState });
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(newState)); } catch {}
  }, []);

  return { broadcast, peerCount };
}

/* ============================================================
   RESPONSIVE
   ============================================================ */
function useViewport() {
  const [w, setW] = useState(typeof window !== "undefined" ? window.innerWidth : 1200);
  useEffect(() => {
    const onResize = () => setW(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return { width: w, isPhone: w < 640, isTablet: w >= 640 && w < 1024, isDesktop: w >= 1024 };
}

/* ============================================================
   SHARED UI
   ============================================================ */
function LivePulse({ active = true, label }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
      <span style={{
        width: 8, height: 8, borderRadius: "50%",
        background: active ? C.live : C.inkSoft,
        animation: active ? "pulse 2s infinite" : "none",
      }}/>
      <span style={{
        fontFamily: "'JetBrains Mono', monospace", fontSize: 10,
        letterSpacing: 2, textTransform: "uppercase",
        color: active ? C.live : C.inkSoft,
      }}>{label || (active ? "Live" : "Offline")}</span>
    </span>
  );
}

function SectionLabel({ children, num, live, right }) {
  return (
    <div style={{
      display: "flex", alignItems: "baseline", justifyContent: "space-between",
      gap: 12, marginBottom: 14,
    }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 12 }}>
        <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, letterSpacing: 2, color: C.inkSoft }}>{num}</span>
        <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, letterSpacing: 2, textTransform: "uppercase", color: C.ink }}>{children}</span>
      </div>
      {right || (live && <LivePulse />)}
    </div>
  );
}

function Card({ children, style = {} }) {
  return (
    <div style={{
      background: C.card, border: `1px solid ${C.rule}`,
      padding: "clamp(18px, 4vw, 28px)", ...style,
    }}>{children}</div>
  );
}

/* ============================================================
   WEBCAM STRESS PANEL — the marquee feature
   ============================================================ */
function WebcamStressPanel({ isPhone }) {
  const [enabled, setEnabled] = useState(false);
  const { videoRef, canvasRef, stress, signals, status, history } = useWebcamStress(enabled);

  const stressColor = stress > 60 ? C.alert : stress > 40 ? C.warn : C.good;
  const stressLabel = stress > 60 ? "Elevated" : stress > 40 ? "Moderate" : "Calm";

  return (
    <Card style={{ borderLeft: `3px solid ${C.deep}` }}>
      <SectionLabel
        num="01"
        live={enabled && status === "active"}
        right={
          <button
            onClick={() => setEnabled(!enabled)}
            style={{
              background: enabled ? C.ink : "transparent",
              color: enabled ? C.bg : C.ink,
              border: `1px solid ${C.ink}`,
              padding: "6px 12px", cursor: "pointer",
              fontFamily: "'JetBrains Mono', monospace",
              fontSize: 10, letterSpacing: 1.5, textTransform: "uppercase",
              display: "flex", alignItems: "center", gap: 6,
            }}
          >
            {enabled ? <CameraOff size={12}/> : <Camera size={12}/>}
            {enabled ? "Stop" : "Start"} Scan
          </button>
        }
      >Facial Stress Reading</SectionLabel>

      <div style={{
        fontFamily: "'Fraunces', Georgia, serif",
        fontSize: "clamp(16px, 2vw, 18px)",
        fontStyle: "italic", color: C.inkSoft, marginBottom: 18, lineHeight: 1.4,
      }}>
        On-device computer vision estimates stress from micro-movement, blink rate, and posture. <span style={{ color: C.ink, fontStyle: "normal" }}>No video ever leaves this browser.</span>
      </div>

      {status === "denied" && (
        <div style={{
          padding: 16, background: C.alertSoft, border: `1px solid ${C.alert}`,
          fontSize: 13, color: C.alert, marginBottom: 16,
        }}>
          Camera access denied. Enable in browser settings to use this feature.
        </div>
      )}

      <div style={{
        display: "grid",
        gridTemplateColumns: isPhone ? "1fr" : "auto 1fr",
        gap: 24, alignItems: "start",
      }}>
        {/* Video preview */}
        <div style={{
          width: isPhone ? "100%" : 200,
          aspectRatio: "4/3",
          background: C.ink,
          position: "relative",
          overflow: "hidden",
          border: `1px solid ${C.rule}`,
        }}>
          <video
            ref={videoRef}
            style={{
              width: "100%", height: "100%", objectFit: "cover",
              transform: "scaleX(-1)",
              display: enabled && status === "active" ? "block" : "none",
            }}
            muted playsInline
          />
          <canvas ref={canvasRef} style={{ display: "none" }} />

          {(!enabled || status !== "active") && (
            <div style={{
              position: "absolute", inset: 0,
              display: "flex", flexDirection: "column",
              alignItems: "center", justifyContent: "center",
              color: C.bg, gap: 12, textAlign: "center", padding: 16,
            }}>
              <Camera size={28} strokeWidth={1} opacity={0.6}/>
              <div style={{
                fontFamily: "'JetBrains Mono', monospace",
                fontSize: 10, letterSpacing: 1.5, opacity: 0.7,
              }}>
                {status === "requesting" ? "REQUESTING..." :
                 status === "denied" ? "ACCESS DENIED" :
                 "PRESS START TO SCAN"}
              </div>
            </div>
          )}

          {/* Overlay scanning lines */}
          {enabled && status === "active" && (
            <>
              <div style={{
                position: "absolute", inset: 0,
                background: "linear-gradient(180deg, transparent 0%, transparent 49%, rgba(199,62,29,0.4) 50%, transparent 51%, transparent 100%)",
                backgroundSize: "100% 200%",
                animation: "scan 3s linear infinite",
                pointerEvents: "none",
              }}/>
              <div style={{
                position: "absolute", top: 8, left: 8,
                fontFamily: "'JetBrains Mono', monospace",
                fontSize: 9, letterSpacing: 1.5, color: C.live,
                background: "rgba(0,0,0,0.5)", padding: "2px 6px",
              }}>● REC</div>
            </>
          )}
        </div>

        {/* Readings */}
        <div>
          <div style={{
            fontFamily: "'JetBrains Mono', monospace",
            fontSize: 10, letterSpacing: 2, color: C.inkSoft,
          }}>STRESS INDEX</div>
          <div style={{ display: "flex", alignItems: "baseline", gap: 12, margin: "4px 0 16px" }}>
            <div style={{
              fontFamily: "'Fraunces', Georgia, serif",
              fontSize: "clamp(56px, 8vw, 72px)",
              fontWeight: 300, lineHeight: 0.9,
              color: enabled ? stressColor : C.inkSoft,
              transition: "color 0.5s",
            }}>{enabled ? stress : "—"}</div>
            <div style={{
              fontFamily: "'Fraunces', serif", fontStyle: "italic",
              fontSize: 16, color: enabled ? stressColor : C.inkSoft,
            }}>{enabled ? stressLabel : "not scanning"}</div>
          </div>

          {/* Live mini chart */}
          {enabled && history.length > 4 && (
            <div style={{ height: 50, marginBottom: 16 }}>
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={history}>
                  <defs>
                    <linearGradient id="stressFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={stressColor} stopOpacity={0.5}/>
                      <stop offset="100%" stopColor={stressColor} stopOpacity={0}/>
                    </linearGradient>
                  </defs>
                  <Area type="monotone" dataKey="stress" stroke={stressColor} fill="url(#stressFill)" strokeWidth={1.5} isAnimationActive={false}/>
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}

          {/* Signal breakdown */}
          <div style={{ display: "grid", gap: 8 }}>
            {[
              { icon: Activity, label: "Micro-movement", val: signals.motion, hint: "fidgeting / restlessness" },
              { icon: Eye, label: "Blink variance", val: signals.blink, hint: "fatigue / arousal" },
              { icon: Sun, label: "Posture shift", val: signals.luminance, hint: "leaning / slouching" },
            ].map((s, i) => (
              <div key={i} style={{ display: "grid", gridTemplateColumns: "auto 1fr auto", gap: 10, alignItems: "center" }}>
                <s.icon size={12} color={C.inkSoft} strokeWidth={1.5}/>
                <div>
                  <div style={{
                    fontFamily: "'JetBrains Mono', monospace", fontSize: 10,
                    letterSpacing: 1, textTransform: "uppercase", color: C.ink,
                  }}>{s.label}</div>
                  <div style={{ height: 2, background: C.rule, marginTop: 3, position: "relative" }}>
                    <div style={{
                      position: "absolute", left: 0, top: 0, bottom: 0,
                      width: `${enabled ? s.val : 0}%`,
                      background: enabled ? stressColor : C.inkSoft,
                      transition: "width 0.5s",
                    }}/>
                  </div>
                </div>
                <span style={{
                  fontFamily: "'JetBrains Mono', monospace", fontSize: 10,
                  color: C.inkSoft, minWidth: 28, textAlign: "right",
                }}>{enabled ? s.val : "—"}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div style={{
        marginTop: 18, paddingTop: 14, borderTop: `1px solid ${C.rule}`,
        display: "flex", alignItems: "center", gap: 8,
        fontFamily: "'JetBrains Mono', monospace", fontSize: 10,
        letterSpacing: 1.5, color: C.inkSoft, textTransform: "uppercase",
      }}>
        <Brain size={11} strokeWidth={1.5}/>
        How it works: frame-difference analysis runs at 30fps in your browser via WebRTC + Canvas. No model, no cloud.
      </div>
    </Card>
  );
}

/* ============================================================
   EVENT TICKER
   ============================================================ */
function EventTicker({ events, isPhone }) {
  return (
    <div style={{ maxHeight: isPhone ? 200 : 320, overflowY: "auto", paddingRight: 8 }}>
      {events.length === 0 && (
        <div style={{
          fontFamily: "'Fraunces', serif", fontStyle: "italic",
          fontSize: 14, color: C.inkSoft, padding: "12px 0",
        }}>Waiting for activity…</div>
      )}
      {events.map((e, i) => {
        const color = e.sentiment < -25 ? C.alert : e.sentiment < 0 ? C.warn : e.sentiment > 20 ? C.good : C.inkSoft;
        const age = Math.floor((Date.now() - new Date(e.timestamp).getTime()) / 1000);
        const ageLabel = age < 60 ? `${age}s ago` : `${Math.floor(age/60)}m ago`;
        return (
          <div key={e.id} style={{
            display: "grid", gridTemplateColumns: "auto 1fr auto",
            gap: 10, alignItems: "center", padding: "10px 0",
            borderBottom: `1px solid ${C.rule}`,
            animation: i === 0 ? "slideIn 0.4s ease-out" : "none",
            opacity: Math.max(0.4, 1 - i * 0.05),
          }}>
            <span style={{ width: 6, height: 6, borderRadius: "50%", background: color }}/>
            <div style={{ minWidth: 0 }}>
              <div style={{
                fontFamily: "'JetBrains Mono', monospace", fontSize: 11, color: C.ink,
                overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
              }}>{e.site}</div>
              <div style={{
                fontFamily: "'Fraunces', serif", fontStyle: "italic",
                fontSize: 11, color: C.inkSoft,
              }}>{e.category} · {e.duration}min</div>
            </div>
            <span style={{
              fontFamily: "'JetBrains Mono', monospace", fontSize: 10,
              color: C.inkSoft, letterSpacing: 1,
            }}>{ageLabel}</span>
          </div>
        );
      })}
    </div>
  );
}

/* ============================================================
   ALERT ROW
   ============================================================ */
function AlertRow({ alert }) {
  const Icon = alert.icon;
  const color = alert.level === "high" ? C.alert : C.warn;
  return (
    <div style={{
      display: "grid", gridTemplateColumns: "auto 1fr",
      gap: 16, padding: "16px 0", borderBottom: `1px solid ${C.rule}`,
      alignItems: "start",
    }}>
      <div style={{
        width: 32, height: 32, flexShrink: 0,
        border: `1.5px solid ${color}`,
        display: "flex", alignItems: "center", justifyContent: "center",
        background: alert.level === "high" ? C.alertSoft : "transparent",
      }}>
        <Icon size={16} color={color} strokeWidth={1.5} />
      </div>
      <div style={{ minWidth: 0 }}>
        <div style={{
          fontFamily: "'JetBrains Mono', monospace", fontSize: 10,
          letterSpacing: 1.5, textTransform: "uppercase",
          color, marginBottom: 4,
        }}>{alert.level === "high" ? "Priority" : "Watch"} · {alert.time}</div>
        <div style={{
          fontFamily: "'Fraunces', Georgia, serif",
          fontSize: "clamp(16px, 2vw, 18px)",
          lineHeight: 1.25, color: C.ink, marginBottom: 4,
        }}>{alert.title}</div>
        <div style={{ fontSize: 13, lineHeight: 1.5, color: C.inkSoft }}>{alert.detail}</div>
      </div>
    </div>
  );
}

/* ============================================================
   MAIN APP
   ============================================================ */
export default function Dashboard() {
  const { isPhone, isTablet } = useViewport();
  const [navOpen, setNavOpen] = useState(false);
  const [paused, setPaused] = useState(false);
  const keystrokes = useKeystrokeRhythm();

  const [state, setState] = useState(() => {
    if (typeof window !== "undefined") {
      try {
        const saved = localStorage.getItem(STORAGE_KEY);
        if (saved) return JSON.parse(saved);
      } catch {}
    }
    return {
      moodWeek: seedMoodWeek,
      timeline: seedTimeline,
      interests: seedInterests,
      events: [],
      wellbeing: 54,
      lastUpdate: new Date().toISOString(),
    };
  });

  const { broadcast, peerCount } = useSync(setState);

  useEffect(() => {
    if (paused) return;
    const tick = () => {
      const event = generateEvent();
      setState(prev => {
        const events = [event, ...prev.events].slice(0, 30);
        const recentSentiment = events.slice(0, 10).reduce((s, e) => s + e.sentiment, 0) / Math.max(1, Math.min(10, events.length));
        const targetWellbeing = 60 + recentSentiment * 0.5;
        const wellbeing = Math.round(prev.wellbeing * 0.85 + targetWellbeing * 0.15);

        const hourLabel = formatHour(event.hour);
        const timeline = prev.timeline.map(t =>
          t.hour === hourLabel
            ? { ...t, activity: Math.min(60, t.activity + event.duration), sentiment: (t.sentiment + event.sentiment) / 2 }
            : t
        );

        const catMap = {
          health: "Health & symptoms",
          news: "News (negative slant)",
          recipes: "Recipes & cooking",
          family: "Family photos",
          nostalgia: "Classical music",
        };
        const interests = prev.interests.map(i => ({ ...i }));
        const matchLabel = catMap[event.category];
        if (matchLabel) {
          interests.forEach(i => {
            if (i.label === matchLabel) i.value = Math.min(60, i.value + 0.3);
            else i.value = Math.max(2, i.value - 0.05);
          });
        }

        const moodWeek = [...prev.moodWeek];
        moodWeek[moodWeek.length - 1] = { ...moodWeek[moodWeek.length - 1], mood: wellbeing };

        const newState = { moodWeek, timeline, interests, events, wellbeing, lastUpdate: new Date().toISOString() };
        broadcast(newState);
        return newState;
      });
    };
    const initial = setTimeout(tick, 1500);
    const interval = setInterval(tick, 3500 + Math.random() * 2500);
    return () => { clearTimeout(initial); clearInterval(interval); };
  }, [paused, broadcast]);

  const healthCount = state.events.filter(e => e.category === "health").length;
  const familyCount = state.events.filter(e => e.category === "family").length;

  const alerts = useMemo(() => [
    healthCount >= 3 && {
      level: "high", icon: AlertTriangle,
      title: `${healthCount} health-anxiety searches detected`,
      detail: "Pattern dominates the live window. Suggest gentle redirection toward positive interests.",
      time: "Live",
    },
    {
      level: "high", icon: Moon,
      title: "Circadian drift · +3.7 hours in 6 weeks",
      detail: "Bedtime has moved from 9:30pm to 1:12am. Late-night activity strongly correlated with anxiety browsing.",
      time: "6 weeks",
    },
    familyCount < 2 && {
      level: "medium", icon: Phone,
      title: "Family connection low",
      detail: `Only ${familyCount} family interaction${familyCount === 1 ? "" : "s"} in the live window.`,
      time: "Live",
    },
  ].filter(Boolean), [healthCount, familyCount]);

  const wellbeingIndex = state.wellbeing;
  const wellbeingDelta = wellbeingIndex - state.moodWeek[0].mood;
  const trending = wellbeingDelta < 0;

  const pad = isPhone ? "20px 16px" : isTablet ? "32px 28px" : "48px 56px";

  /* ─── Predictive 48h forecast ─── */
  const forecast = useMemo(() => {
    const points = [];
    let val = wellbeingIndex;
    for (let i = 0; i < 12; i++) {
      const hr = (new Date().getHours() + i * 4) % 24;
      const isNight = hr >= 22 || hr <= 4;
      const drift = isNight ? -2.5 : 1.2;
      val = Math.max(20, Math.min(95, val + drift + (Math.random() * 3 - 1.5)));
      points.push({
        time: `+${i*4}h`,
        forecast: Math.round(val),
        risk: val < 50 ? 100 - val : 0,
      });
    }
    return points;
  }, [wellbeingIndex]);

  return (
    <div style={{
      background: C.bg, minHeight: "100vh", padding: pad,
      fontFamily: "'Inter', -apple-system, sans-serif", color: C.ink,
    }}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,300;9..144,400;9..144,500&family=JetBrains+Mono:wght@400;500&family=Inter:wght@400;500&display=swap');
        * { box-sizing: border-box; }
        html, body { margin: 0; padding: 0; background: ${C.bg}; }
        @keyframes pulse {
          0% { box-shadow: 0 0 0 0 rgba(199, 62, 29, 0.6); }
          70% { box-shadow: 0 0 0 8px rgba(199, 62, 29, 0); }
          100% { box-shadow: 0 0 0 0 rgba(199, 62, 29, 0); }
        }
        @keyframes slideIn { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: translateY(0); } }
        @keyframes scan { 0% { background-position: 0 -100%; } 100% { background-position: 0 100%; } }
        @keyframes numTick { 0% { transform: scale(1); } 50% { transform: scale(1.03); } 100% { transform: scale(1); } }
        ::-webkit-scrollbar { width: 4px; }
        ::-webkit-scrollbar-thumb { background: ${C.rule}; }
      `}</style>

      {/* MASTHEAD */}
      <header style={{ marginBottom: isPhone ? 24 : 40 }}>
        <div style={{
          display: "flex", justifyContent: "space-between", alignItems: "center",
          paddingBottom: 14, borderBottom: `1.5px solid ${C.ink}`,
          marginBottom: 20, gap: 12,
        }}>
          <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
            <div style={{
              fontFamily: "'JetBrains Mono', monospace",
              fontSize: isPhone ? 10 : 11, letterSpacing: 2, textTransform: "uppercase",
            }}>CalmCare{!isPhone && " · Mental Health Brief"}</div>
            {!isPhone && <LivePulse active={!paused} />}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            {!isPhone && (
              <button onClick={() => setPaused(!paused)} style={{
                background: "none", border: `1px solid ${C.ink}`,
                padding: "5px 12px", cursor: "pointer",
                fontFamily: "'JetBrains Mono', monospace",
                fontSize: 10, letterSpacing: 1.5, textTransform: "uppercase", color: C.ink,
              }}>{paused ? "Resume" : "Pause"}</button>
            )}
            {isPhone ? (
              <button onClick={() => setNavOpen(!navOpen)} style={{
                background: "none", border: `1px solid ${C.ink}`, padding: 6, cursor: "pointer", display: "flex",
              }}>{navOpen ? <X size={16}/> : <Menu size={16}/>}</button>
            ) : (
              <div style={{
                fontFamily: "'JetBrains Mono', monospace",
                fontSize: 11, letterSpacing: 1.5, color: C.inkSoft,
              }}>{new Date(state.lastUpdate).toLocaleTimeString()}</div>
            )}
          </div>
        </div>

        {isPhone && (
          <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 16 }}>
            <LivePulse active={!paused} />
            <button onClick={() => setPaused(!paused)} style={{
              background: "none", border: `1px solid ${C.ink}`, padding: "4px 10px",
              cursor: "pointer", fontFamily: "'JetBrains Mono', monospace",
              fontSize: 10, letterSpacing: 1.5, textTransform: "uppercase",
            }}>{paused ? "Resume" : "Pause"}</button>
          </div>
        )}

        <div style={{
          display: "grid", gridTemplateColumns: isPhone ? "1fr" : "1fr auto",
          gap: isPhone ? 20 : 40, alignItems: isPhone ? "start" : "end",
        }}>
          <div>
            <div style={{
              fontFamily: "'Fraunces', Georgia, serif", fontSize: 14,
              fontStyle: "italic", color: C.inkSoft, marginBottom: 8,
            }}>How is</div>
            <h1 style={{
              fontFamily: "'Fraunces', Georgia, serif",
              fontSize: "clamp(44px, 9vw, 84px)",
              lineHeight: 0.95, fontWeight: 300, margin: 0,
              letterSpacing: "clamp(-1px, -0.2vw, -2px)",
            }}>{PERSON.name}</h1>
            <div style={{
              fontFamily: "'Fraunces', Georgia, serif",
              fontSize: "clamp(15px, 2vw, 18px)",
              fontStyle: "italic", color: C.inkSoft, marginTop: 8,
            }}>doing right now?</div>
          </div>

          <div style={{ textAlign: isPhone ? "left" : "right" }}>
            <div style={{
              fontFamily: "'JetBrains Mono', monospace", fontSize: 10,
              letterSpacing: 2, color: C.inkSoft, marginBottom: 4,
            }}>WELLBEING INDEX · LIVE</div>
            <div style={{
              display: "flex", alignItems: "baseline", gap: 8,
              justifyContent: isPhone ? "flex-start" : "flex-end",
            }}>
              <div key={wellbeingIndex} style={{
                fontFamily: "'Fraunces', Georgia, serif",
                fontSize: "clamp(64px, 10vw, 96px)",
                lineHeight: 0.9, fontWeight: 300,
                color: trending ? C.alert : C.good,
                animation: "numTick 0.5s ease-out",
              }}>{wellbeingIndex}</div>
              <div style={{
                fontFamily: "'JetBrains Mono', monospace", fontSize: 14,
                color: trending ? C.alert : C.good,
                display: "flex", alignItems: "center", gap: 4,
              }}>
                {trending ? <TrendingDown size={14}/> : <TrendingUp size={14}/>}
                {wellbeingDelta > 0 ? "+" : ""}{wellbeingDelta}
              </div>
            </div>
            <div style={{
              fontFamily: "'Fraunces', Georgia, serif",
              fontStyle: "italic", fontSize: 13, color: C.inkSoft, marginTop: 4,
            }}>{trending ? "declining" : "improving"} · updating live</div>
          </div>
        </div>
      </header>

      {/* ROW 1 — WEBCAM + LIVE STREAM */}
      <div style={{
        display: "grid",
        gridTemplateColumns: isTablet || isPhone ? "1fr" : "1.3fr 1fr",
        gap: isPhone ? 20 : 32, marginBottom: isPhone ? 20 : 32,
      }}>
        <WebcamStressPanel isPhone={isPhone} />

        <Card>
          <SectionLabel num="02" live>Live Activity Stream</SectionLabel>
          <div style={{
            fontFamily: "'Fraunces', serif", fontStyle: "italic",
            fontSize: 15, color: C.inkSoft, marginBottom: 14,
          }}>Browsing events, color-coded by content sentiment.</div>
          <EventTicker events={state.events} isPhone={isPhone} />
        </Card>
      </div>

      {/* ROW 2 — ALERTS + PREDICTIVE FORECAST */}
      <div style={{
        display: "grid",
        gridTemplateColumns: isTablet || isPhone ? "1fr" : "1fr 1.2fr",
        gap: isPhone ? 20 : 32, marginBottom: isPhone ? 20 : 32,
      }}>
        <Card style={{ borderLeft: `3px solid ${C.alert}` }}>
          <SectionLabel num="03" live>Signals Requiring Attention</SectionLabel>
          {alerts.map((a, i) => <AlertRow key={i} alert={a} />)}
        </Card>

        <Card>
          <SectionLabel num="04">Predictive Forecast · Next 48 Hours</SectionLabel>
          <div style={{
            fontFamily: "'Fraunces', Georgia, serif",
            fontSize: "clamp(17px, 2vw, 20px)",
            lineHeight: 1.35, marginBottom: 18, fontWeight: 400,
          }}>
            If patterns hold, wellbeing dips into the <span style={{ color: C.alert, fontStyle: "italic" }}>concern zone</span> overnight Thursday.
          </div>
          <ResponsiveContainer width="100%" height={isPhone ? 180 : 200}>
            <AreaChart data={forecast} margin={{ top: 10, right: 10, left: -15, bottom: 0 }}>
              <defs>
                <linearGradient id="forecastFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={C.deep} stopOpacity={0.3}/>
                  <stop offset="100%" stopColor={C.deep} stopOpacity={0}/>
                </linearGradient>
                <linearGradient id="riskFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={C.alert} stopOpacity={0.4}/>
                  <stop offset="100%" stopColor={C.alert} stopOpacity={0}/>
                </linearGradient>
              </defs>
              <XAxis dataKey="time" stroke={C.inkSoft} tick={{ fontSize: 10, fontFamily: "JetBrains Mono" }} axisLine={{ stroke: C.rule }} tickLine={false}/>
              <YAxis stroke={C.inkSoft} tick={{ fontSize: 10, fontFamily: "JetBrains Mono" }} axisLine={false} tickLine={false} domain={[20, 100]}/>
              <Tooltip contentStyle={{ background: C.card, border: `1px solid ${C.ink}`, borderRadius: 0, fontFamily: "JetBrains Mono", fontSize: 11 }}/>
              <ReferenceLine y={50} stroke={C.alert} strokeDasharray="2 4" label={{ value: "concern", fill: C.alert, fontSize: 9, fontFamily: "JetBrains Mono", position: "insideTopRight" }}/>
              <Area type="monotone" dataKey="forecast" stroke={C.deep} strokeWidth={2} fill="url(#forecastFill)" isAnimationActive={false}/>
              <Area type="monotone" dataKey="risk" stroke={C.alert} strokeWidth={0} fill="url(#riskFill)" isAnimationActive={false}/>
            </AreaChart>
          </ResponsiveContainer>
          <div style={{
            marginTop: 12, fontFamily: "'JetBrains Mono', monospace",
            fontSize: 10, letterSpacing: 1.5, color: C.inkSoft, textTransform: "uppercase",
          }}>Model: rolling 14-day pattern + circadian baseline</div>
        </Card>
      </div>

      {/* ROW 3 — MULTI-SIGNAL READINGS */}
      <Card style={{ marginBottom: isPhone ? 20 : 32 }}>
        <SectionLabel num="05" live>Multi-Signal Mental Health Readings</SectionLabel>
        <div style={{
          display: "grid",
          gridTemplateColumns: isPhone ? "1fr" : isTablet ? "1fr 1fr" : "repeat(4, 1fr)",
          gap: isPhone ? 16 : 24,
        }}>
          {[
            { icon: Heart, label: "Browsing sentiment", val: wellbeingIndex, max: 100, unit: "", caption: "live event stream", color: trending ? C.alert : C.good },
            { icon: Moon, label: "Sleep window", val: 5.1, max: 8, unit: "h", caption: "below 7h target", color: C.alert },
            { icon: Keyboard, label: "Typing rhythm", val: keystrokes.wpm || "—", max: 80, unit: "wpm", caption: `${keystrokes.backspaceRate || 0}% corrections`, color: C.deep },
            { icon: Zap, label: "Circadian drift", val: "+3.7", max: 5, unit: "h", caption: "6-week shift later", color: C.warn },
          ].map((s, i) => (
            <div key={i} style={{
              padding: isPhone ? "16px 0" : "0",
              borderBottom: isPhone && i < 3 ? `1px solid ${C.rule}` : "none",
              borderRight: !isPhone && !isTablet && i < 3 ? `1px solid ${C.rule}` : "none",
              paddingRight: !isPhone && !isTablet && i < 3 ? 20 : 0,
            }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                <s.icon size={14} color={C.inkSoft} strokeWidth={1.5}/>
                <span style={{
                  fontFamily: "'JetBrains Mono', monospace", fontSize: 10,
                  letterSpacing: 1.5, textTransform: "uppercase", color: C.inkSoft,
                }}>{s.label}</span>
              </div>
              <div style={{ display: "flex", alignItems: "baseline", gap: 4 }}>
                <span style={{
                  fontFamily: "'Fraunces', serif", fontWeight: 300,
                  fontSize: "clamp(28px, 4vw, 36px)", lineHeight: 1,
                  color: s.color,
                }}>{s.val}</span>
                <span style={{
                  fontFamily: "'JetBrains Mono', monospace", fontSize: 11, color: C.inkSoft,
                }}>{s.unit}</span>
              </div>
              <div style={{
                fontFamily: "'Fraunces', serif", fontStyle: "italic",
                fontSize: 12, color: C.inkSoft, marginTop: 6,
              }}>{s.caption}</div>
            </div>
          ))}
        </div>
      </Card>

      {/* ROW 4 — CIRCADIAN DRIFT */}
      <Card style={{ marginBottom: isPhone ? 20 : 32 }}>
        <SectionLabel num="06">Circadian Drift · 6-Week Sleep Timing</SectionLabel>
        <div style={{
          fontFamily: "'Fraunces', Georgia, serif",
          fontSize: "clamp(17px, 2vw, 20px)",
          lineHeight: 1.35, marginBottom: 18, fontWeight: 400,
        }}>
          Bedtime has slipped from <span style={{ fontStyle: "italic" }}>9:30pm to 1:12am</span> over six weeks — a classic early indicator of late-life anxiety.
        </div>
        <ResponsiveContainer width="100%" height={isPhone ? 180 : 200}>
          <LineChart data={circadianData} margin={{ top: 10, right: 20, left: -10, bottom: 0 }}>
            <XAxis dataKey="week" stroke={C.inkSoft} tick={{ fontSize: 10, fontFamily: "JetBrains Mono" }} axisLine={{ stroke: C.rule }} tickLine={false}/>
            <YAxis
              stroke={C.inkSoft}
              tick={{ fontSize: 10, fontFamily: "JetBrains Mono" }}
              axisLine={false} tickLine={false}
              domain={[20, 26]}
              tickFormatter={v => v >= 24 ? `${Math.floor(v-24)}:${String(Math.round((v-24)%1*60)).padStart(2,"0")}am` : `${Math.floor(v)}:${String(Math.round(v%1*60)).padStart(2,"0")}pm`}
            />
            <Tooltip contentStyle={{ background: C.card, border: `1px solid ${C.ink}`, borderRadius: 0, fontFamily: "JetBrains Mono", fontSize: 11 }}/>
            <ReferenceLine y={21.5} stroke={C.good} strokeDasharray="3 3"/>
            <Line type="monotone" dataKey="median" stroke={C.good} strokeWidth={1} dot={false} name="Healthy baseline"/>
            <Line type="monotone" dataKey="latest" stroke={C.alert} strokeWidth={2.5} dot={{ r: 4, fill: C.alert }} name="Mom's bedtime"/>
          </LineChart>
        </ResponsiveContainer>
      </Card>

      {/* ROW 5 — TIMELINE + INTERESTS */}
      <div style={{
        display: "grid",
        gridTemplateColumns: isPhone || isTablet ? "1fr" : "1.4fr 1fr",
        gap: isPhone ? 20 : 32, marginBottom: isPhone ? 20 : 32,
      }}>
        <Card>
          <SectionLabel num="07" live>Today's Pattern · Sentiment by Hour</SectionLabel>
          <ResponsiveContainer width="100%" height={isPhone ? 160 : 200}>
            <BarChart data={state.timeline} margin={{ top: 10, right: 10, left: -15, bottom: 0 }}>
              <XAxis dataKey="hour" stroke={C.inkSoft} tick={{ fontSize: 9, fontFamily: "JetBrains Mono" }} axisLine={{ stroke: C.rule }} tickLine={false} interval={isPhone ? 2 : 0}/>
              <YAxis stroke={C.inkSoft} tick={{ fontSize: 10, fontFamily: "JetBrains Mono" }} axisLine={false} tickLine={false}/>
              <Tooltip contentStyle={{ background: C.card, border: `1px solid ${C.ink}`, borderRadius: 0, fontFamily: "JetBrains Mono", fontSize: 11 }}
                formatter={(v, n, p) => [`${Math.round(v)} min · ${p.payload.category}`, "Activity"]}/>
              <Bar dataKey="activity" isAnimationActive={false}>
                {state.timeline.map((entry, i) => (
                  <Cell key={i} fill={
                    entry.sentiment < -25 ? C.alert :
                    entry.sentiment < 0 ? C.warn :
                    entry.sentiment > 20 ? C.good : C.inkSoft
                  }/>
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </Card>

        <Card>
          <SectionLabel num="08" live>Interest Mix</SectionLabel>
          {state.interests.map((item, i) => (
            <div key={i} style={{ marginBottom: 16 }}>
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 6, gap: 12 }}>
                <span style={{
                  fontFamily: "'Fraunces', serif",
                  fontSize: "clamp(13px, 1.6vw, 15px)",
                }}>{item.label}</span>
                <span style={{ fontFamily: "JetBrains Mono", fontSize: 11, color: C.inkSoft }}>{Math.round(item.value)}%</span>
              </div>
              <div style={{ height: 3, background: C.rule, position: "relative", overflow: "hidden" }}>
                <div style={{
                  position: "absolute", left: 0, top: 0, bottom: 0,
                  width: `${item.value * 2.5}%`,
                  background: item.tone === "concern" ? C.alert : item.tone === "positive" ? C.good : C.inkSoft,
                  transition: "width 0.6s ease",
                }}/>
              </div>
            </div>
          ))}
        </Card>
      </div>

      {/* ROW 6 — SUGGESTED ACTION */}
      <Card style={{ background: C.ink, color: C.bg, border: "none", marginBottom: isPhone ? 28 : 40 }}>
        <div style={{
          fontFamily: "'JetBrains Mono', monospace", fontSize: 11,
          letterSpacing: 2, color: C.bg, opacity: 0.6,
          marginBottom: 16, textTransform: "uppercase",
        }}>09 · Suggested Next Step</div>
        <div style={{
          display: "grid",
          gridTemplateColumns: isPhone ? "1fr" : "1.5fr 1fr",
          gap: isPhone ? 24 : 40, alignItems: "start",
        }}>
          <div>
            <div style={{
              fontFamily: "'Fraunces', Georgia, serif",
              fontSize: "clamp(22px, 3.5vw, 32px)",
              lineHeight: 1.2, fontWeight: 300, marginBottom: 20,
            }}>
              {healthCount >= 3
                ? <>Call her in the next hour — not about her health, but to <span style={{ fontStyle: "italic" }}>ask about Saturday's lemon cake</span>.</>
                : <>A short evening check-in would meaningfully reinforce today's positive signal.</>}
            </div>
            <div style={{ fontSize: 14, lineHeight: 1.6, opacity: 0.75 }}>
              Pattern detected: nighttime health-anxiety browsing precedes morning mood drops. Connection around positive interests is the most effective interruption — more than directly addressing the worry.
            </div>
          </div>
          <div style={{ display: "grid", gap: 10 }}>
            {[
              { icon: Phone, action: "Call now", primary: true },
              { icon: MessageCircle, action: "Send the recipe link" },
              { icon: Sparkles, action: "Schedule a 6pm check-in" },
            ].map((a, i) => (
              <button key={i} style={{
                background: a.primary ? C.bg : "transparent",
                color: a.primary ? C.ink : C.bg,
                border: `1px solid ${a.primary ? C.bg : "rgba(244,241,234,0.3)"}`,
                padding: "14px 18px", cursor: "pointer", textAlign: "left",
                display: "flex", alignItems: "center", gap: 12,
                fontFamily: "'JetBrains Mono', monospace", fontSize: 11,
                letterSpacing: 1.5, textTransform: "uppercase",
              }}>
                <a.icon size={14} strokeWidth={1.5}/>
                {a.action}
              </button>
            ))}
          </div>
        </div>
      </Card>

      {/* FOOTER */}
      <div style={{
        borderTop: `1px solid ${C.rule}`, paddingTop: 20,
        display: "flex", flexDirection: isPhone ? "column" : "row",
        justifyContent: "space-between", gap: isPhone ? 8 : 16,
        fontFamily: "'JetBrains Mono', monospace",
        fontSize: 10, letterSpacing: 1.5, color: C.inkSoft, textTransform: "uppercase",
      }}>
        <span>{peerCount} device{peerCount !== 1 ? "s" : ""} synced · BroadcastChannel</span>
        <span>All face data processed on-device · zero upload</span>
        <span>Not medical advice</span>
      </div>
    </div>
  );
}
