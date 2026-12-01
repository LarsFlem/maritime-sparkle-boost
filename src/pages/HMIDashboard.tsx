import { useState, useEffect, useRef } from "react";
import { AlertTriangle, Activity, ThermometerSun, Vibrate, Zap, Radio, Map as MapIcon, Grid3x3 } from "lucide-react";
import { XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Line, LineChart } from "recharts";
import { useLanguage } from "@/contexts/LanguageContext";
import Navbar from "@/components/Navbar";
import GaugeCircular from "@/components/hmi/GaugeCircular";
import StatusIndicator from "@/components/hmi/StatusIndicator";
import HMIPanel from "@/components/hmi/HMIPanel";
import DigitalDisplay from "@/components/hmi/DigitalDisplay";
import OceanMap from "@/components/hmi/OceanMap";
import DemoExplainer from "@/components/hmi/DemoExplainer";
import DemoPagerNav from "@/components/DemoPagerNav";

type LogSev = "ok" | "info" | "warn" | "err";
interface LogEvent {
  id: number;
  ts: number;
  sev: LogSev;
  unit: string;
  msg: string;
}

interface Turbine {
  id: string;
  name: string;
  status: "operational" | "warning" | "offline";
  energyOutput: number;
  efficiency: number;
  health: number;
  position: { x: number; y: number };
  // Geographic position (North Sea, Sector 7G)
  lat: number;
  lng: number;
  temperature: number;
  vibration: number;
}

// Palette tokens — aligned with ocean theme
const COLOR_PRIMARY = "hsl(200, 100%, 60%)";   // primary blue
const COLOR_ACCENT = "hsl(180, 100%, 55%)";    // cyan accent
const COLOR_OPERATIONAL = "hsl(180, 70%, 55%)"; // teal/cyan for OK
const COLOR_WARNING = "hsl(38, 85%, 60%)";     // amber (kept for safety semantics)
const COLOR_OFFLINE = "hsl(210, 15%, 45%)";    // muted slate (less neon)
const COLOR_HEALTH = "hsl(195, 90%, 60%)";

type TrendPoint = { t: number } & Record<string, number | null>;

const SAMPLE_MS = 100; // 0.1s sampling - 10Hz update rate
const WINDOW_OPTIONS = [30, 60, 90, 180, 300] as const;
const DEFAULT_WINDOW = 90; // seconds

const TURBINE_IDS = ["T001", "T002", "T003", "T004", "T005", "T006"] as const;

const buildTrendPoint = (fleet: Turbine[], timestamp = Date.now()): TrendPoint => {
  const total = fleet.reduce((sum, turbine) => sum + turbine.energyOutput, 0);
  const point: TrendPoint = { t: timestamp, total: parseFloat(total.toFixed(2)) };
  fleet.forEach((turbine) => {
    point[turbine.id] = parseFloat(turbine.energyOutput.toFixed(2));
  });
  return point;
};

// Pre-seed with empty (null) points so the chart scrolls from the start
// but no lines are drawn until real data arrives.
const buildEmptyPoints = (windowSeconds: number, now = Date.now()): TrendPoint[] => {
  const count = Math.floor((windowSeconds * 1000) / SAMPLE_MS);
  return Array.from({ length: count }, (_, i) => {
    const t = now - (count - 1 - i) * SAMPLE_MS;
    const point: TrendPoint = { t, total: null };
    TURBINE_IDS.forEach(id => { point[id] = null; });
    return point;
  });
};

const formatClock = (ms: number) => {
  const d = new Date(ms);
  return `${d.getHours().toString().padStart(2, "0")}:${d.getMinutes().toString().padStart(2, "0")}:${d.getSeconds().toString().padStart(2, "0")}`;
};

const HMIDashboard = () => {
  const { t } = useLanguage();
  // Event messages are built inside intervals created once; read the language via a ref.
  const tRef = useRef(t);
  tRef.current = t;
  const tr = (key: string, params: Record<string, string | number> = {}) =>
    tRef.current(key).replace(/\{(\w+)\}/g, (_, k) => String(params[k] ?? ""));
  const [turbines, setTurbines] = useState<Turbine[]>([
    { id: "T001", name: "WG-Alpha",   status: "operational", energyOutput: 2.4, efficiency: 87, health: 95, position: { x: 20, y: 30 }, lat: 59.10, lng: 1.85, temperature: 45, vibration: 2.1 },
    { id: "T002", name: "WG-Beta",    status: "operational", energyOutput: 2.1, efficiency: 82, health: 88, position: { x: 40, y: 20 }, lat: 59.05, lng: 2.15, temperature: 42, vibration: 1.8 },
    { id: "T003", name: "WG-Gamma",   status: "warning",     energyOutput: 1.8, efficiency: 72, health: 76, position: { x: 60, y: 35 }, lat: 58.85, lng: 2.45, temperature: 52, vibration: 3.2 },
    { id: "T004", name: "WG-Delta",   status: "operational", energyOutput: 2.3, efficiency: 85, health: 92, position: { x: 80, y: 25 }, lat: 58.95, lng: 2.75, temperature: 44, vibration: 2.0 },
    { id: "T005", name: "WG-Echo",    status: "offline",     energyOutput: 0,   efficiency: 0,  health: 45, position: { x: 30, y: 65 }, lat: 58.55, lng: 2.05, temperature: 38, vibration: 0.5 },
    { id: "T006", name: "WG-Foxtrot", status: "operational", energyOutput: 2.2, efficiency: 84, health: 89, position: { x: 70, y: 55 }, lat: 58.50, lng: 2.55, temperature: 46, vibration: 2.3 },
  ]);

  // Keep only the id: storing the turbine object froze the diagnostics panel at click time.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedTurbine = turbines.find((t) => t.id === selectedId) ?? null;
  const [selectedSeries, setSelectedSeries] = useState<Set<string>>(new Set()); // empty = show all + total
  const [totalEnergy, setTotalEnergy] = useState(0);
  const [windowSeconds, setWindowSeconds] = useState<number>(DEFAULT_WINDOW);
  const [trendData, setTrendData] = useState<TrendPoint[]>(() => buildEmptyPoints(DEFAULT_WINDOW));
  const [currentTime, setCurrentTime] = useState(new Date());
  const [mapView, setMapView] = useState<"grid" | "geo">("geo");
  const [eventLog, setEventLog] = useState<LogEvent[]>(() => {
    const now = Date.now();
    return [
      { id: 7, ts: now - 8000,   sev: "warn", unit: "T003", msg: tr("hmi.log.tempElevated", { v: 52 }) },
      { id: 6, ts: now - 22000,  sev: "err",  unit: "T005", msg: tr("hmi.log.offlineMaint") },
      { id: 5, ts: now - 48000,  sev: "warn", unit: "T003", msg: tr("hmi.log.vibThreshold", { v: "3.2" }) },
      { id: 4, ts: now - 72000,  sev: "info", unit: "T002", msg: tr("hmi.log.effNominal", { v: 82 }) },
      { id: 3, ts: now - 98000,  sev: "info", unit: "T001", msg: tr("hmi.log.powerStable", { v: "2.4" }) },
      { id: 2, ts: now - 130000, sev: "ok",   unit: "T006", msg: tr("hmi.log.postMaint") },
      { id: 1, ts: now - 190000, sev: "ok",   unit: "ALL",  msg: tr("hmi.log.scadaLink") },
    ];
  });
  const nextEventId = useRef(8);

  // Per-turbine colors for trend lines
  const TURBINE_COLORS: Record<string, string> = {
    T001: "hsl(200, 100%, 65%)",
    T002: "hsl(180, 90%, 55%)",
    T003: "hsl(38, 90%, 60%)",
    T004: "hsl(160, 80%, 55%)",
    T005: "hsl(210, 15%, 55%)",
    T006: "hsl(220, 90%, 65%)",
  };

  // Clock
  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  // Smooth, fluid live data — interpolate 4× per second toward a moving target
  const targetsRef = useRef<Record<string, { energyOutput: number; efficiency: number; temperature: number; vibration: number }>>({});
  const turbinesRef = useRef(turbines);

  useEffect(() => {
    turbinesRef.current = turbines;
  }, [turbines]);

  useEffect(() => {
    // Initialize targets from current values
    if (Object.keys(targetsRef.current).length === 0) {
      turbines.forEach(t => {
        targetsRef.current[t.id] = {
          energyOutput: t.energyOutput,
          efficiency: t.efficiency,
          temperature: t.temperature,
          vibration: t.vibration,
        };
      });
    }

    // Drift the targets every 5s — slow, organic changes
    const targetInterval = setInterval(() => {
      turbines.forEach(t => {
        const cur = targetsRef.current[t.id];
        if (!cur) return;
        if (t.status === "operational") {
          cur.energyOutput = Math.max(1.4, Math.min(2.8, cur.energyOutput + (Math.random() - 0.5) * 0.4));
          cur.efficiency = Math.max(75, Math.min(95, cur.efficiency + (Math.random() - 0.5) * 3));
        } else if (t.status === "warning") {
          cur.energyOutput = Math.max(1.0, Math.min(2.2, cur.energyOutput + (Math.random() - 0.5) * 0.35));
          cur.efficiency = Math.max(60, Math.min(78, cur.efficiency + (Math.random() - 0.5) * 2));
        }
        cur.temperature = Math.max(35, Math.min(60, cur.temperature + (Math.random() - 0.5) * 2));
        cur.vibration = Math.max(0, Math.min(5, cur.vibration + (Math.random() - 0.5) * 0.4));
      });
    }, 5000);

    // Smoothly interpolate values toward targets — 4 fps for fluid motion
    const smoothInterval = setInterval(() => {
      setTurbines(prev => prev.map(t => {
        const tgt = targetsRef.current[t.id];
        if (!tgt) return t;
        const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
        const k = 0.15; // smoothing factor
        return {
          ...t,
          energyOutput: lerp(t.energyOutput, tgt.energyOutput, k),
          efficiency: lerp(t.efficiency, tgt.efficiency, k),
          temperature: lerp(t.temperature, tgt.temperature, k),
          vibration: lerp(t.vibration, tgt.vibration, k),
        };
      }));
    }, 250);

    return () => {
      clearInterval(targetInterval);
      clearInterval(smoothInterval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Live total
  useEffect(() => {
    const total = turbines.reduce((sum, t) => sum + t.energyOutput, 0);
    setTotalEnergy(total);
  }, [turbines]);

  // Live trend — fixed sample rate, scrolls right→left within the chosen window.
  // Empty (null) seed values produce no line until real data arrives.
  useEffect(() => {
    const interval = setInterval(() => {
      const now = Date.now();
      const cutoff = now - windowSeconds * 1000;
      setTrendData(prev => {
        const next = [...prev, buildTrendPoint(turbinesRef.current, now)];
        // Drop points older than the window
        let i = 0;
        while (i < next.length && next[i].t < cutoff) i++;
        return i > 0 ? next.slice(i) : next;
      });
    }, SAMPLE_MS);
    return () => clearInterval(interval);
  }, [windowSeconds]);

  // When the user changes the window, reseed with empty points but keep
  // any existing real samples that still fall inside the new window.
  useEffect(() => {
    setTrendData(prev => {
      const now = Date.now();
      const cutoff = now - windowSeconds * 1000;
      const kept = prev.filter(p => p.t >= cutoff && p.total !== null);
      const seed = buildEmptyPoints(windowSeconds, now);
      // Merge: replace seed slots that overlap kept timestamps
      const keptMap = new Map(kept.map(p => [p.t, p]));
      // Simpler: append kept after seed, then sort + cap
      const merged = [...seed, ...kept].sort((a, b) => a.t - b.t);
      // Deduplicate by timestamp (kept wins over seed)
      const dedup: TrendPoint[] = [];
      for (const p of merged) {
        if (dedup.length && dedup[dedup.length - 1].t === p.t) {
          // prefer the one with real data
          if (p.total !== null) dedup[dedup.length - 1] = p;
        } else {
          dedup.push(p);
        }
      }
      return dedup;
    });
  }, [windowSeconds]);

  // Periodic event log generation
  useEffect(() => {
    const msgPool: Record<string, Array<(t: Turbine) => string>> = {
      operational: [
        (u) => tr("hmi.log.outputNominal", { v: u.energyOutput.toFixed(1) }),
        (u) => tr("hmi.log.effCheck", { v: Math.round(u.efficiency) }),
        (u) => tr("hmi.log.healthOk", { v: u.health }),
      ],
      warning: [
        (u) => tr("hmi.log.vibElevated", { v: u.vibration.toFixed(1) }),
        (u) => tr("hmi.log.tempMonitor", { v: Math.round(u.temperature) }),
        (u) => tr("hmi.log.effReduced", { v: Math.round(u.efficiency) }),
      ],
      offline: [
        () => tr("hmi.log.offlineStandby"),
      ],
    };
    const sevMap: Record<string, LogSev> = {
      operational: "info",
      warning: "warn",
      offline: "err",
    };
    const interval = setInterval(() => {
      const fleet = turbinesRef.current;
      const pick = fleet[Math.floor(Math.random() * fleet.length)];
      const msgs = msgPool[pick.status];
      const msg = msgs[Math.floor(Math.random() * msgs.length)](pick);
      setEventLog(prev => [
        { id: nextEventId.current++, ts: Date.now(), sev: sevMap[pick.status], unit: pick.id, msg },
        ...prev.slice(0, 19),
      ]);
    }, 8000);
    return () => clearInterval(interval);
  }, []);

  const operationalCount = turbines.filter(t => t.status === "operational").length;
  const warningCount = turbines.filter(t => t.status === "warning").length;
  const offlineCount = turbines.filter(t => t.status === "offline").length;
  const avgEfficiency = Math.round(turbines.reduce((s, t) => s + t.efficiency, 0) / turbines.length);

  const getStatusColor = (status: Turbine["status"]) => {
    switch (status) {
      case "operational": return COLOR_OPERATIONAL;
      case "warning":     return COLOR_WARNING;
      case "offline":     return COLOR_OFFLINE;
    }
  };

  return (
    <div className="min-h-screen bg-background text-foreground">
      <Navbar />
      <div id="main" role="main" className="pt-16">
        {/* Subtle CRT scan-line texture */}
        <div className="pointer-events-none fixed inset-0 z-30 hmi-scanlines" />
        {/* Top status bar */}
        <div className="border-b border-border/40 bg-card/40 backdrop-blur-sm px-4 sm:px-6 py-2 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 sm:gap-6">
            <div className="flex items-center gap-2">
              <Radio className="w-3 h-3 text-primary animate-pulse" />
              <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-primary whitespace-nowrap">
                SCADA LINK ACTIVE
              </span>
            </div>
            <div className="h-4 w-px bg-border hidden md:block" />
            <span className="font-mono text-[10px] text-muted-foreground uppercase tracking-wider whitespace-nowrap hidden md:inline">
              {t("hmi.ui.station")}
            </span>
          </div>
          <div className="flex items-center gap-3 sm:gap-4">
            <span className="font-mono text-[10px] text-muted-foreground uppercase tracking-wider whitespace-nowrap hidden sm:inline">
              UTC {currentTime.toISOString().slice(0, 10)}
            </span>
            <div className="h-4 w-px bg-border hidden sm:block" />
            <span className="font-mono text-[10px] uppercase tracking-wider whitespace-nowrap hidden sm:inline">
              <span className="text-muted-foreground">{t("hmi.ui.output")} </span>
              <span className="text-primary tabular-nums">{totalEnergy.toFixed(1)} MW</span>
            </span>
            <div className="h-4 w-px bg-border hidden sm:block" />
            <span className="font-mono text-sm font-semibold tabular-nums text-foreground whitespace-nowrap">
              {currentTime.toTimeString().slice(0, 8)}
            </span>
          </div>
        </div>

        <div className="p-4 space-y-4">
          {/* Page intro */}
          <div className="text-center max-w-3xl mx-auto pt-2 pb-1">
            <h1 className="text-2xl md:text-3xl font-bold mb-2">{t("hmi.title")}</h1>
            <p className="text-sm text-muted-foreground">{t("hmi.subtitle")}</p>
          </div>

          {/* Alarm bar */}
          {warningCount > 0 && (
            <div className="alarm-pulse flex items-center gap-3 px-4 py-2 rounded-lg bg-card/50 border">
              <AlertTriangle className="w-4 h-4 animate-pulse" style={{ color: COLOR_WARNING }} />
              <span className="font-mono text-xs uppercase tracking-wider" style={{ color: COLOR_WARNING }}>
                {t(warningCount > 1 ? "hmi.ui.warnMany" : "hmi.ui.warnOne").replace("{n}", String(warningCount))} — WG-Gamma: {t("hmi.ui.highVibration")}
              </span>
            </div>
          )}

          {/* Top row: KPI displays */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <HMIPanel title={t("hmi.ui.totalOutput")} glowColor={COLOR_PRIMARY}>
              <DigitalDisplay value={totalEnergy} label={t("hmi.ui.power")} unit="MW" color={COLOR_PRIMARY} size="lg" />
            </HMIPanel>
            <HMIPanel title={t("hmi.ui.fleetStatus")}>
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <StatusIndicator status="operational" label={`${operationalCount} ${t("hmi.ui.online")}`} size="sm" />
                </div>
                <div className="flex items-center justify-between">
                  <StatusIndicator status="warning" label={`${warningCount} ${t("hmi.ui.warning")}`} size="sm" />
                </div>
                <div className="flex items-center justify-between">
                  <StatusIndicator status="offline" label={`${offlineCount} ${t("hmi.ui.offline")}`} size="sm" />
                </div>
              </div>
            </HMIPanel>
            <HMIPanel title={t("hmi.ui.avgEfficiency")} glowColor={COLOR_PRIMARY}>
              <GaugeCircular value={avgEfficiency} max={100} label="" unit="%" color={COLOR_PRIMARY} size={120} alarmWhen="none" />
            </HMIPanel>
            <HMIPanel title={t("hmi.ui.systemHealth")} glowColor={COLOR_ACCENT}>
              <GaugeCircular
                value={Math.round(turbines.reduce((s, t) => s + t.health, 0) / turbines.length)}
                max={100}
                label=""
                unit="%"
                color={COLOR_ACCENT}
                size={120}
                warningThreshold={50}
                criticalThreshold={30}
                alarmWhen="low"
              />
            </HMIPanel>
          </div>

          {/* Main grid */}
          <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
            {/* Ocean map / topological view */}
            <HMIPanel
              title={mapView === "geo" ? t("hmi.ui.geoView") : t("hmi.ui.topoView")}
              className="lg:col-span-1"
            >
              {/* View toggle */}
              <div className="flex items-center gap-1 mb-3 p-1 rounded-md bg-background/40 border border-border/40 w-fit">
                <button
                  onClick={() => setMapView("geo")}
                  className={`flex items-center gap-1.5 px-2.5 py-1 rounded font-mono text-[10px] uppercase tracking-wider transition-colors ${
                    mapView === "geo"
                      ? "bg-primary/15 text-primary"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <MapIcon className="w-3 h-3" /> {t("hmi.ui.map")}
                </button>
                <button
                  onClick={() => setMapView("grid")}
                  className={`flex items-center gap-1.5 px-2.5 py-1 rounded font-mono text-[10px] uppercase tracking-wider transition-colors ${
                    mapView === "grid"
                      ? "bg-primary/15 text-primary"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <Grid3x3 className="w-3 h-3" /> {t("hmi.ui.grid")}
                </button>
              </div>

              {mapView === "geo" ? (
                <OceanMap
                  turbines={turbines.map(t => ({
                    id: t.id,
                    name: t.name,
                    status: t.status,
                    energyOutput: t.energyOutput,
                    lat: t.lat,
                    lng: t.lng,
                  }))}
                  selectedId={selectedTurbine?.id}
                  onSelect={(id) => setSelectedId(id)}
                  getStatusColor={getStatusColor}
                  labels={{ sea: t("hmi.map.sea"), zoomIn: t("hmi.map.zoomIn"), zoomOut: t("hmi.map.zoomOut"), overview: t("hmi.map.overview") }}
                />
              ) : (
                <div className="relative w-full h-72 rounded-md overflow-hidden bg-background/60 border border-border/40">
                  <svg className="absolute inset-0 w-full h-full opacity-[0.08]">
                    {Array.from({ length: 10 }).map((_, i) => (
                      <line key={`h${i}`} x1="0" y1={`${i * 10}%`} x2="100%" y2={`${i * 10}%`} stroke="hsl(var(--primary))" strokeWidth="0.5" />
                    ))}
                    {Array.from({ length: 10 }).map((_, i) => (
                      <line key={`v${i}`} x1={`${i * 10}%`} y1="0" x2={`${i * 10}%`} y2="100%" stroke="hsl(var(--primary))" strokeWidth="0.5" />
                    ))}
                  </svg>
                  {turbines.map((turbine) => (
                    <div
                      key={turbine.id}
                      className="absolute transform -translate-x-1/2 -translate-y-1/2 cursor-pointer group transition-[left,top] duration-1000 ease-out"
                      style={{ left: `${turbine.position.x}%`, top: `${turbine.position.y}%` }}
                      onClick={() => setSelectedId(turbine.id)}
                    >
                      <div
                        className="w-9 h-9 rounded-full flex items-center justify-center transition-transform group-hover:scale-110"
                        style={{
                          border: `1px solid ${getStatusColor(turbine.status)}`,
                          boxShadow: `0 0 6px ${getStatusColor(turbine.status)}40`,
                          background: `${getStatusColor(turbine.status)}10`,
                        }}
                      >
                        <div
                          className="w-2.5 h-2.5 rounded-full"
                          style={{ backgroundColor: getStatusColor(turbine.status) }}
                        />
                      </div>
                      <div className="absolute -bottom-5 left-1/2 -translate-x-1/2 text-[9px] whitespace-nowrap font-mono uppercase tracking-wider text-muted-foreground">
                        {turbine.id}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </HMIPanel>

            {/* Live trend — fixed window, scrolls right→left */}
            <HMIPanel title={t("hmi.ui.trendTitle").replace("{s}", String(windowSeconds))} className="lg:col-span-2 xl:col-span-2">
              {/* Series toggles */}
              <div className="flex flex-wrap items-center gap-1.5 mb-3">
                {(() => {
                  const showAll = selectedSeries.size === 0;
                  const toggle = (key: string) => {
                    setSelectedSeries(prev => {
                      const next = new Set(prev);
                      if (next.has(key)) next.delete(key);
                      else next.add(key);
                      return next;
                    });
                  };
                  const chip = (key: string, label: string, color: string) => {
                    const active = showAll || selectedSeries.has(key);
                    return (
                      <button
                        key={key}
                        onClick={() => toggle(key)}
                        className={`flex items-center gap-1.5 px-2 py-1 rounded font-mono text-[10px] uppercase tracking-wider border transition-colors ${
                          active
                            ? "bg-background/60 border-border text-foreground"
                            : "bg-background/20 border-border/40 text-muted-foreground/60 line-through"
                        }`}
                        title={active ? t("hmi.ui.clickHide") : t("hmi.ui.clickShow")}
                      >
                        <span className="w-2 h-2 rounded-full" style={{ background: color, opacity: active ? 1 : 0.35 }} />
                        {label}
                      </button>
                    );
                  };
                  return (
                    <>
                      {chip("total", "Total", "hsl(var(--primary))")}
                      {turbines.map(t => chip(t.id, t.id, TURBINE_COLORS[t.id] ?? "hsl(var(--primary))"))}
                      {selectedSeries.size > 0 && (
                        <button
                          onClick={() => setSelectedSeries(new Set())}
                          className="ml-1 px-2 py-1 rounded font-mono text-[10px] uppercase tracking-wider text-primary hover:bg-primary/10"
                        >
                          Reset
                        </button>
                      )}
                      <div className="ml-auto flex items-center gap-1 p-1 rounded-md bg-background/40 border border-border/40">
                        <span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground px-1.5">{t("hmi.ui.window")}</span>
                        {WINDOW_OPTIONS.map(s => (
                          <button
                            key={s}
                            onClick={() => setWindowSeconds(s)}
                            className={`px-2 py-0.5 rounded font-mono text-[10px] uppercase tracking-wider transition-colors ${
                              windowSeconds === s
                                ? "bg-primary/15 text-primary"
                                : "text-muted-foreground hover:text-foreground"
                            }`}
                          >
                            {s}s
                          </button>
                        ))}
                      </div>
                    </>
                  );
                })()}
              </div>

              {(() => {
                const latestT = trendData.length ? trendData[trendData.length - 1].t : Date.now();
                const domainEnd = Math.floor(latestT / 1000) * 1000;
                const domainStart = domainEnd - windowSeconds * 1000;
                // Aim for ~6 ticks; snap step to a "nice" whole-second value.
                const rawStep = windowSeconds / 6;
                const niceSteps = [1, 2, 5, 10, 15, 20, 30, 60, 120, 300, 600];
                const step = niceSteps.find(s => s >= rawStep) ?? rawStep;
                const ticks: number[] = [];
                const firstTick = Math.ceil(domainStart / 1000 / step) * step * 1000;
                for (let tick = firstTick; tick <= domainEnd; tick += step * 1000) {
                  ticks.push(tick);
                }
                return (
                  <ResponsiveContainer width="100%" height={240}>
                    <LineChart data={trendData} margin={{ top: 5, right: 26, bottom: 5, left: 5 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                      <XAxis
                        dataKey="t"
                        type="number"
                        scale="time"
                        domain={[domainStart, domainEnd]}
                        ticks={ticks}
                        // on a phone the 15 s ticks sit closer than their labels are wide;
                        // let recharts drop the ones that would collide
                        interval="preserveStartEnd"
                        minTickGap={14}
                        allowDataOverflow
                        stroke="hsl(var(--muted-foreground))"
                        tick={{ fontSize: 10, fontFamily: "monospace" }}
                        tickFormatter={formatClock}
                      />
                  <YAxis
                    stroke="hsl(var(--muted-foreground))"
                    tick={{ fontSize: 10, fontFamily: "monospace" }}
                    domain={['auto', 'auto']}
                    label={{ value: "MW", angle: -90, position: "insideLeft", style: { fill: "hsl(var(--muted-foreground))", fontSize: 10, fontFamily: "monospace" } }}
                  />
                  <Tooltip
                    labelFormatter={(label: number) => formatClock(label)}
                    contentStyle={{
                      backgroundColor: "hsl(var(--card))",
                      border: "1px solid hsl(var(--border))",
                      color: "hsl(var(--foreground))",
                      fontFamily: "monospace",
                      fontSize: 12,
                      borderRadius: 8,
                    }}
                  />
                  {(() => {
                    const showAll = selectedSeries.size === 0;
                    const showTotal = showAll || selectedSeries.has("total");
                    return (
                      <>
                        {showTotal && (
                          <Line
                            key="total"
                            type="linear"
                            dataKey="total"
                            name="Total"
                            stroke="hsl(var(--primary))"
                            strokeWidth={2.5}
                            dot={false}
                            isAnimationActive={false}
                          />
                        )}
                        {turbines.map(t => {
                          const visible = showAll || selectedSeries.has(t.id);
                          if (!visible) return null;
                          return (
                            <Line
                              key={t.id}
                              type="linear"
                              dataKey={t.id}
                              name={t.id}
                              stroke={TURBINE_COLORS[t.id] ?? "hsl(var(--primary))"}
                              strokeWidth={1.5}
                              strokeOpacity={0.9}
                              dot={false}
                              isAnimationActive={false}
                            />
                          );
                        })}
                      </>
                    );
                  })()}
                    </LineChart>
                  </ResponsiveContainer>
                );
              })()}
            </HMIPanel>

            {/* Event log */}
            <HMIPanel title={t("hmi.ui.eventLog")} className="lg:col-span-1">
              <div className="space-y-0.5 h-[284px] overflow-y-auto pr-0.5 scrollbar-thin">
                {eventLog.map(event => {
                  const sevColors: Record<LogSev, string> = {
                    ok:   COLOR_OPERATIONAL,
                    info: COLOR_PRIMARY,
                    warn: COLOR_WARNING,
                    err:  "hsl(0,70%,55%)",
                  };
                  const dotColor = sevColors[event.sev];
                  return (
                    <div key={event.id} className="flex items-start gap-2 py-1.5 border-b border-border/15 last:border-0">
                      <div className="mt-1.5 w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: dotColor }} />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5 mb-0.5">
                          <span className="font-mono text-[9px] font-medium" style={{ color: dotColor }}>{event.unit}</span>
                          <span className="font-mono text-[8px] text-muted-foreground/45 tabular-nums">{formatClock(event.ts)}</span>
                        </div>
                        <p className="font-mono text-[9px] text-muted-foreground leading-tight">{event.msg}</p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </HMIPanel>
          </div>

          {/* Unit detail panels */}
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
            {turbines.map((turbine) => (
              <HMIPanel
                key={turbine.id}
                title={turbine.id}
                glowColor={getStatusColor(turbine.status)}
                className={`cursor-pointer transition-all ${selectedTurbine?.id === turbine.id ? "ring-1 ring-primary/50" : ""}`}
              >
                <div className="space-y-3" onClick={() => setSelectedId(turbine.id)}>
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] text-muted-foreground">{turbine.name}</span>
                    <StatusIndicator status={turbine.status} size="sm" label="" />
                  </div>
                  <GaugeCircular value={turbine.energyOutput} max={3} label="" unit="MW" color={getStatusColor(turbine.status)} size={90} alarmWhen="none" />
                  <div className="grid grid-cols-2 gap-x-2 gap-y-1">
                    <div className="flex items-center gap-1">
                      <ThermometerSun className="w-3 h-3 text-muted-foreground" />
                      <span className="text-[10px] font-mono tabular-nums text-muted-foreground">{Math.round(turbine.temperature)}°C</span>
                    </div>
                    <div className="flex items-center gap-1">
                      <Vibrate className="w-3 h-3 text-muted-foreground" />
                      <span className="text-[10px] font-mono tabular-nums text-muted-foreground">{turbine.vibration.toFixed(1)} mm/s</span>
                    </div>
                    <div className="flex items-center gap-1">
                      <Zap className="w-3 h-3 text-muted-foreground" />
                      <span className="text-[10px] font-mono tabular-nums text-muted-foreground">{Math.round(turbine.efficiency)}%</span>
                    </div>
                    <div className="flex items-center gap-1">
                      <Activity className="w-3 h-3 text-muted-foreground" />
                      <span className="text-[10px] font-mono tabular-nums text-muted-foreground">{turbine.health}%</span>
                    </div>
                  </div>
                  {/* Health bar */}
                  <div className="h-0.5 rounded-full bg-border/40 overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-700"
                      style={{ width: `${turbine.health}%`, backgroundColor: getStatusColor(turbine.status) }}
                    />
                  </div>
                </div>
              </HMIPanel>
            ))}
          </div>

          {/* Selected unit detail */}
          {selectedTurbine && (
            <HMIPanel title={`${selectedTurbine.id} — ${selectedTurbine.name} — ${t("hmi.ui.diagnostics")}`} glowColor={getStatusColor(selectedTurbine.status)}>
              <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-6 items-center">
                <GaugeCircular value={selectedTurbine.energyOutput} max={3} label={t("hmi.ui.output")} unit="MW" color={COLOR_PRIMARY} size={130} alarmWhen="none" />
                <GaugeCircular value={selectedTurbine.efficiency} max={100} label={t("hmi.ui.efficiency")} unit="%" color={COLOR_ACCENT} size={130} alarmWhen="none" />
                <GaugeCircular value={selectedTurbine.health} max={100} label={t("hmi.ui.health")} unit="%" color={COLOR_HEALTH} size={130} warningThreshold={50} criticalThreshold={30} alarmWhen="low" />
                <GaugeCircular value={selectedTurbine.temperature} max={60} label={t("hmi.ui.temperature")} unit="°C" color={COLOR_PRIMARY} size={130} warningThreshold={75} criticalThreshold={90} />
                <GaugeCircular value={selectedTurbine.vibration} max={5} label={t("hmi.ui.vibration")} unit="mm/s" color={COLOR_ACCENT} size={130} warningThreshold={60} criticalThreshold={80} />
                <div className="flex flex-col gap-3">
                  <DigitalDisplay value={selectedTurbine.id} label={t("hmi.ui.unitId")} color={COLOR_PRIMARY} size="sm" />
                  <StatusIndicator status={selectedTurbine.status} size="lg" />
                </div>
              </div>
            </HMIPanel>
          )}

          {/* Explainer */}
          <DemoExplainer
            title={t("hmi.explainer.title")}
            items={[
              { title: t("hmi.explainer.hmiTitle"), body: t("hmi.explainer.hmiBody") },
              { title: t("hmi.explainer.telemetryTitle"), body: t("hmi.explainer.telemetryBody") },
              { title: t("hmi.explainer.alarmTitle"), body: t("hmi.explainer.alarmBody") },
            ]}
          />
          <DemoPagerNav />
        </div>
      </div>
    </div>
  );
};

export default HMIDashboard;
