"use client";

import { agentColor } from "@/lib/provenance/provenance";
import type { FlowMark, FlowModel } from "@/lib/flow/types";

const LANE_H = 38;
const GUTTER = "13rem";
const AXIS_H = 18;
const PLOT_PX = 600; // nominal width used only to estimate pixel spacing for stacking
const MIN_GAP_PX = 6;
const MAX_ROWS = 3;

function markColor(m: FlowMark): string {
  if (m.kind === "write") return m.created ? "var(--color-added)" : "var(--color-accent)";
  if (m.kind === "run") return "var(--color-degraded)";
  return "var(--color-ink-faint)";
}

function fmt(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function FlowLanes({
  model,
  cursor,
  onJump,
  windowMs,
}: {
  model: FlowModel;
  cursor?: number;
  onJump?: (nodeId: string) => void;
  windowMs?: number | null;
}) {
  if (model.lanes.length === 0) {
    return (
      <div className="pointer-events-auto rounded-lg border border-line bg-surface p-3 text-xs text-ink-dim">
        No agent activity to draw yet.
      </div>
    );
  }

  const t1 = model.end;
  const t0 = windowMs ? Math.max(model.start, model.end - windowMs) : model.start;
  const span = Math.max(1, t1 - t0);
  const pct = (ts: number) => ((ts - t0) / span) * 100;
  const clampPct = (p: number) => Math.min(100, Math.max(0, p));
  const pxPerMs = PLOT_PX / span;
  const byName = (n: string) => model.lanes.findIndex((l) => l.key === n || l.name === n);
  const ticks = model.ticks.filter((t) => t.ts >= t0 && t.ts <= t1);
  const plotH = model.lanes.length * LANE_H;

  return (
    <div
      role="figure"
      aria-label="Build flow: one lane per agent, time left to right"
      className="pointer-events-auto overflow-hidden rounded-lg border border-line bg-surface text-xs text-ink"
    >
      <div className="relative" style={{ height: plotH + AXIS_H }}>
        {/* plot area (everything time-positioned lives here) */}
        <div className="absolute inset-y-0 right-3" style={{ left: GUTTER }}>
          {ticks.map((t) => (
            <div
              key={`g${t.ts}`}
              aria-hidden
              className="absolute top-0 w-px bg-line opacity-50"
              style={{ left: `${pct(t.ts)}%`, height: plotH }}
            />
          ))}
          {ticks.map((t) => (
            <span
              key={`l${t.ts}`}
              className="absolute -translate-x-1/2 font-mono text-[10px] text-ink-faint"
              style={{ left: `${pct(t.ts)}%`, top: plotH + 3 }}
            >
              {t.label}
            </span>
          ))}

          {model.lanes.map((lane, i) => {
            const color = agentColor(lane.name);
            const ls = Math.max(lane.start, t0);
            const le = Math.min(lane.end, t1);
            const visible = le >= ls;
            const left = clampPct(pct(ls));
            const width = Math.max(0.4, clampPct(pct(le)) - left);
            const marks = lane.marks
              .filter((m) => m.ts >= t0 && m.ts <= t1)
              .sort((a, b) => a.ts - b.ts);
            const lastTs: number[] = [];
            const placed = marks.map((m) => {
              let row = 0;
              while (row < MAX_ROWS - 1 && lastTs[row] !== undefined && (m.ts - lastTs[row]!) * pxPerMs < MIN_GAP_PX) row++;
              lastTs[row] = m.ts;
              return { m, row };
            });
            return (
              <div
                key={lane.key}
                role="group"
                aria-label={`${lane.name} lane`}
                className="absolute inset-x-0"
                style={{ top: i * LANE_H, height: LANE_H }}
              >
                {visible && (
                  <div
                    className="absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full"
                    style={{ left: `${left}%`, width: `${width}%`, background: color, opacity: 0.25 }}
                  />
                )}
                {visible && lane.active && (
                  <span
                    aria-hidden
                    className="absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2"
                    style={{ left: `${left + width}%` }}
                  >
                    <span className="pulse-ring absolute inset-0 rounded-full" style={{ background: color }} />
                    <span className="absolute inset-0 rounded-full" style={{ background: color }} />
                  </span>
                )}
                {placed.map(({ m, row }) => {
                  const size = m.kind === "write" ? 9 : 5;
                  const y = 7 + row * 7; // sub-rows centred around lane middle
                  const style = {
                    left: `${pct(m.ts)}%`,
                    top: y,
                    width: size,
                    height: size,
                    background: markColor(m),
                  };
                  const cls = "absolute -translate-x-1/2 -translate-y-1/2 rounded-full";
                  const title = `${m.label} · ${fmt(m.ts - model.start)}`;
                  return m.nodeId && onJump ? (
                    <button
                      key={m.id}
                      type="button"
                      title={title}
                      aria-label={title}
                      onClick={() => onJump(m.nodeId!)}
                      className={`${cls} cursor-pointer hover:scale-150 focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-accent)]`}
                      style={style}
                    />
                  ) : (
                    <span key={m.id} title={title} className={cls} style={style} />
                  );
                })}
              </div>
            );
          })}

          {/* handoffs: elbow from main at handoff.ts down to the subagent bar start */}
          <svg aria-hidden className="pointer-events-none absolute left-0 top-0 h-full w-full overflow-visible">
            {model.handoffs.map((h) => {
              const fi = byName(h.from);
              const ti = byName(h.to);
              if (fi < 0 || ti < 0 || fi === ti || h.ts < t0 || h.ts > t1) return null;
              const to = model.lanes[ti]!;
              const color = agentColor(to.name);
              const x = `${pct(h.ts)}%`;
              const y1 = fi * LANE_H + LANE_H / 2;
              const y2 = ti * LANE_H + LANE_H / 2;
              const dir = y2 > y1 ? 1 : -1;
              const tipY = y2 - dir * 2;
              return (
                <g key={h.id} stroke={color} fill={color} opacity={0.8}>
                  <line x1={x} x2={x} y1={y1} y2={tipY - dir * 4} strokeWidth={1} />
                  <svg x={x} y={0} overflow="visible">
                    <polygon points={`0,${tipY} -3,${tipY - dir * 5} 3,${tipY - dir * 5}`} stroke="none" />
                  </svg>
                </g>
              );
            })}
          </svg>

          {cursor !== undefined && (
            <div
              aria-hidden
              className="pointer-events-none absolute top-0 w-px"
              style={{
                left: `${clampPct(pct(cursor))}%`,
                height: plotH,
                background: "var(--color-accent)",
              }}
            />
          )}
        </div>

        {/* gutter */}
        <div className="absolute inset-y-0 left-0" style={{ width: GUTTER }}>
          {model.lanes.map((lane, i) => (
            <div
              key={lane.key}
              className="flex items-center gap-1.5 truncate px-2"
              style={{ position: "absolute", top: i * LANE_H, height: LANE_H, width: "100%" }}
              title={[lane.role === "subagent" ? `${lane.name} (subagent)` : lane.name, lane.purpose && `Started to: ${lane.purpose}`, lane.skills?.length && `Skills used: ${lane.skills.join(", ")}`].filter(Boolean).join("\n")}
            >
              <span
                aria-hidden
                className={`size-1.5 shrink-0 rounded-full ${lane.active ? "pulse-ring" : ""}`}
                style={{ background: agentColor(lane.name), opacity: lane.active ? 1 : 0.5 }}
              />
              <span className="min-w-0 flex-1 leading-tight">
                <span className="block truncate font-mono text-[11px]" style={{ color: agentColor(lane.name) }}>
                  {lane.role === "main" ? "main" : lane.name}
                </span>
                {lane.purpose && <span className="block truncate text-[10px] text-ink-dim">{lane.purpose}</span>}
                {lane.skills?.length ? <span className="block truncate text-[9.5px] text-ink-faint">skill · {lane.skills.join(", ")}</span> : null}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
