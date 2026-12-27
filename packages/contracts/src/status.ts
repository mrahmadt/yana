// Settings, This server, Server status: what is used now. Nothing of it is stored.

// `cpus`: how many are busy for it; `memory` in bytes. Null: not measured.
type Used = { cpus: number | null; memory: number | null };
// An assistant's computer: whose it is and what it uses, and nothing that is inside it. Not awake: nothing is used.
export type StatusComputer = Used & {
  assistantId: string;
  name: string;
  kite: string | null;
  // The name of the assistant's person.
  person: string;
  state: 'awake' | 'asleep' | 'starting' | 'problem';
  cpuLimit: number | null;
  memoryLimit: number | null;
};
export type StatusPart = Used & { part: 'server' | 'database' | 'computers' };

export type ServerStatusView = {
  // The whole server, with everything that runs on it. Sizes in bytes.
  cpus: { total: number; used: number };
  memory: { total: number; used: number };
  // The average of the last minute.
  load: number;
  // The disk that has Yana's files.
  storage: { total: number; used: number } | null;
  // Why there are no computers and parts: only the computer service can measure them.
  off: 'not-set-up' | 'unreachable' | 'docker' | null;
  computers: StatusComputer[];
  parts: StatusPart[];
};

// Bytes, by the assistant's id and by the part. It takes seconds to measure, so it is asked for by itself.
export type StatusStorage = {
  computers: Record<string, number>;
  parts: Partial<Record<StatusPart['part'], number>>;
};
