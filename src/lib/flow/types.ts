/** Build flow: one lane per agent, time left to right. Contract shared by the model builder, the lane renderer and the panel. */
export type OpKind = "write" | "read" | "run" | "other";
export interface FlowMark { id: string; ts: number; kind: OpKind; label: string; nodeId?: string; created?: boolean }
export interface FlowLane {
  /** unique per lane: the subagent's id when it has one (two subagents of the same type run in parallel), else its name */
  key: string;
  /** what to call it, and what agentColor() colours it by */
  name: string;
  role: "main" | "subagent";
  /** what a subagent was started to do, in its caller's own few words (the spawn call's description); traceability for the lane */
  purpose?: string;
  /** skills this agent invoked, in order of first use */
  skills?: string[];
  /** when the lane's agent first and last acted (or, for a subagent, started and stopped) */
  start: number;
  end: number;
  /** still working at the model's `end` */
  active: boolean;
  marks: FlowMark[];
}
/** main handing work to a subagent (a subagent_start event) */
export interface FlowHandoff { id: string; ts: number; from: string; to: string }
export interface FlowModel {
  start: number;
  end: number;
  /** main first, then subagents in the order they started */
  lanes: FlowLane[];
  handoffs: FlowHandoff[];
  /** evenly spaced axis ticks across [start, end], labelled in elapsed time ("0:00", "0:30", ...) */
  ticks: { ts: number; label: string }[];
}
