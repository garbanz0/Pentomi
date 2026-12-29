export interface Version {
  id: number
  className: string
  savedAt: number
  // A Git-only version is imported. A linked recording retains its own
  // timestamp and also has git metadata during an explicit inspection.
  imported?: boolean
  git?: { hash: string; date: number; author: string; subject: string }
}

// Recovery belongs to a file. Only its newest matching branch receives an
// actionable id. The other branches can explain which step comes first.
export interface Recovery {
  undoId: string | null
  undoDepth: number
  undoTarget: string | null
  undoStale: boolean
}

export type TimelineReply =
  | ({ requestId: string; projectId: string; targetId: string; versions: Version[]; css: string } & Recovery)
  | { requestId: string; error: string }

// Offsets and literal contents refer to the UTF-8 source, before JSX decoding.
export interface Patch {
  file: string
  name: string
  versionId: number
  fingerprint: string
  start: number
  end: number
  line: number
  before: string
  after: string
}

export type DiffReply =
  | { requestId: string; reviewId: string; patch: Patch }
  | { requestId: string; error: string }

export type WriteReply =
  | { requestId: string; ok: true; undoId: string | null }
  | { requestId: string; error: string }
