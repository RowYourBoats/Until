"use client";

import React, { useState, useMemo, useEffect, useRef, useLayoutEffect, useCallback } from "react";

const fitTextarea = (el: HTMLTextAreaElement | null) => {
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = el.scrollHeight + 'px';
};
import { motion, AnimatePresence } from "framer-motion";
import { Plus, Minus, X, Globe, Calendar, Edit2, ExternalLink, Link2, Folder } from "lucide-react";
import styles from "./EventList.module.css";
import HorizonBoard, { BOARD_MIN_WIDTH } from "./HorizonBoard";
import boardStyles from "./HorizonBoard.module.css";
import { loadLocal, saveLocal, LS_KEYS } from "@/lib/localStore";
import { useDriveSync } from "@/lib/useDriveSync";
import type { AllDatasets, Persist } from "@/lib/driveSync";
import { mergeById } from "@/lib/merge";
import { isRheiShadowTask } from "@/lib/rhei";
import { formatSyncTime } from "@/lib/syncTime";

const TODAY = new Date();
TODAY.setHours(0, 0, 0, 0);

const isPersonal = !process.env.NEXT_PUBLIC_VERCEL_ENV;
// The PC holds the projects/ folders; only it can open one.
const isPC = process.env.NEXT_PUBLIC_UNTIL_PC === '1';

type TagType =
  | "grants" | "residencies" | "fellowship" | "competitions" | "exhibitions" | "conference"
  | "funded"
  | "text" | "images" | "video" | "code" | "portfolio" | "cv" | "proposal"
  | "admin";

interface TodoItem {
  id: string;
  text: string;
  completed: boolean;
  createdAt?: string;
  completedAt?: string | null;
  archivedAt?: string;    // archived (hidden, restorable) instead of dropped
}

// Recurring opportunity (residency / grant / competition). Presence of this
// object marks an event as a recurring template instance. State (watching/open)
// is never stored — it's computed from openDate − leadDays vs today, so it
// can't drift. Only dateStatus (a real user action) is persisted.
interface Recurrence {
  openDate: string;                          // YYYY-MM-DD — this cycle's application-open date (guess or verified)
  leadDays: number;                          // surface this many days before openDate
  dateStatus: 'provisional' | 'confirmed';   // provisional = guessed from last cycle; confirmed = verified on source
  eligibilityNote?: string;                  // free text shown on the surfaced card
  cycleLabel?: string;                       // optional display label, e.g. "2026"
}

interface EventItem {
  id: string;
  name: string;
  dueDate: string;
  description: string;
  url?: string;
  tags: TagType[];
  todos: TodoItem[];
  status: 'active' | 'completed' | 'incomplete';
  nextAction?: string;
  createdAt?: string;
  completedAt?: string | null;
  closingNote?: string;   // optional note left when marking complete/incomplete
  gardenedAt?: string | null;
  starred?: boolean;
  recurrence?: Recurrence;
  updatedAt?: string;     // stamped on every change; drives last-write-wins on sync
  deletedAt?: string;     // soft-delete tombstone (kept so deletes propagate on sync)
}

interface DailyTask {
  id: string;
  text: string;
  completed: boolean;
  date: string;
  linkedEventId?: string;
  linkedTodoId?: string;
  rheiItemId?: string;
  rheiShadow?: boolean;   // the tap-created task for a Repeating item (survives renames)
  createdAt?: string;
  completedAt?: string | null;
  changes?: string[];
  carriedFrom?: string;   // origin date of the carry chain (set on the live copy)
  carriedAt?: string;     // when THIS instance was carried forward — marks it a record, not active
  carriedTo?: string;     // id of the successor (today's) task this was carried into
  updatedAt?: string;
  deletedAt?: string;
}

interface RheiItem {
  id: string;
  text: string;
  createdAt: string;
  engagements: Array<{
    date: string;
    addedAt: string;
    removedAt?: string;
  }>;
  scheduledTasks?: Array<{
    text: string;
    days: number[];  // 0=Sun, 1=Mon, 2=Tue, 3=Wed, 4=Thu, 5=Fri, 6=Sat
  }>;
  archivedAt?: string;  // archived: hidden from the active list, history kept, restorable
  isWorkout?: boolean;  // the item the Worked Out button logs to (set on edit, so renames keep the link)
  updatedAt?: string;
  deletedAt?: string;   // permanent delete (only reachable from the archive)
}

interface PomodoroSession {
  id: string;
  taskId: string | null;
  taskText: string | null;
  eventId: string | null;
  eventName: string | null;
  nowId: string | null;
  startedAt: string;
  completedAt: string;
  durationSeconds: number;
  outcome?: 'completed' | 'fresh' | 'forceMajeure' | 'postponed' | 'aborted';
  forceMajeureReason?: string;
  updatedAt?: string;
}

const AVAILABLE_TAGS: TagType[] = [
  "grants", "residencies", "fellowship", "competitions", "exhibitions", "conference",
  "funded",
  "text", "images", "video", "code", "portfolio", "cv", "proposal",
  "admin",
];

const now = () => new Date().toISOString();

// Stamp `updatedAt` on items that are new or whose content changed vs the previous
// array, so the sync merge can resolve conflicts by newest-write-wins. Content is
// compared excluding `updatedAt` itself so re-stamping never counts as a change.
function stampUpdated<T extends { id: string; updatedAt?: string }>(prev: T[], next: T[]): T[] {
  const prevById = new Map(prev.map(p => [p.id, p]));
  const ts = now();
  return next.map(item => {
    const before = prevById.get(item.id);
    if (before) {
      const { updatedAt: _pa, ...restBefore } = before as Record<string, unknown> & T;
      const { updatedAt: _na, ...restAfter } = item as Record<string, unknown> & T;
      if (JSON.stringify(restBefore) === JSON.stringify(restAfter)) return item;
    }
    return { ...item, updatedAt: ts };
  });
}

const formatDate = (dateStr: string) => {
  const [year, month, day] = dateStr.split('-').map(Number);
  const d = new Date(year, month - 1, day);
  return d.toLocaleDateString("en-US", { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
};

const getDaysData = (dateStr: string) => {
  const [year, month, day] = dateStr.split('-').map(Number);
  const target = new Date(year, month - 1, day);
  target.setHours(0, 0, 0, 0);

  const diffTime = target.getTime() - TODAY.getTime();
  const diffDays = Math.round(diffTime / (1000 * 60 * 60 * 24));
  const weekday = target.toLocaleDateString("en-US", { weekday: 'long' });

  let daysText = "";
  if (diffDays === 0) daysText = "Today";
  else if (diffDays === 1) daysText = "1 day";
  else if (diffDays === -1) daysText = "Yesterday";
  else if (diffDays < 0) daysText = `${Math.abs(diffDays)} days ago`;
  else daysText = `${diffDays} days`;

  return { daysText, weekday };
};

const parseLocalDate = (dateStr: string) => {
  const [year, month, day] = dateStr.split('-').map(Number);
  return new Date(year, month - 1, day);
};

// Roll a YYYY-MM-DD date forward by n years, for re-arming recurring cycles.
const addYears = (dateStr: string, n: number) => {
  const [year, month, day] = dateStr.split('-').map(Number);
  return `${year + n}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
};

// surfaceTime for a recurring item: it wakes this many ms before its open date.
const recurrenceSurfaceTime = (rec: Recurrence) =>
  parseLocalDate(rec.openDate).getTime() - rec.leadDays * 86400000;

// A recurring item whose window hasn't opened yet but whose DUE date is already imminent
// (≤15 days out, or overdue). This happens when the user entered a future recurrence date
// against a near-term deadline: the current cycle is live, so show it as an ordinary active
// deadline instead of sleeping it into Watching. Far-future recurring items (window not open,
// deadline still distant) stay dormant in Watching as normal.
const RECURRENCE_IMMINENT_DAYS = 15;
const recurrenceImminentOverride = (ev: EventItem) => {
  if (!ev.recurrence) return false;
  if (TODAY.getTime() >= recurrenceSurfaceTime(ev.recurrence)) return false; // window already open
  const dueDiffDays = Math.ceil((parseLocalDate(ev.dueDate).getTime() - TODAY.getTime()) / 86400000);
  return dueDiffDays <= RECURRENCE_IMMINENT_DAYS;
};

// Local timestamp (ms) → YYYY-MM-DD, so it can be fed to formatDate.
const getDateStrFromTime = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const getDateStr = (offset: number) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

// Compare a UTC ISO timestamp against a local YYYY-MM-DD string.
// Stored timestamps are UTC (toISOString); todayStr / tomorrow etc. are local.
// startsWith() silently breaks when local date != UTC date.
const isLocalDate = (iso: string | null | undefined, dateStr: string) => {
  if (!iso) return false;
  const d = new Date(iso);
  const local = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return local === dateStr;
};

// A coherent carried-forward record: marked on a LATER local day than the task's
// own date (a task can't be carried before it existed). During the June-27 server
// outage an old cached client spread {...t} on carry, so copies inherited stale
// carriedAt marks dated before the task itself — treat those as live tasks, not
// records, so they stay actionable (complete/delete/link).
const isCarriedRecord = (t: DailyTask) =>
  !!t.carriedAt && getDateStrFromTime(Date.parse(t.carriedAt)) > t.date;

export default function EventList() {
  const [events, setEvents] = useState<EventItem[]>([]);
  const [expandedIds, setExpandedIds] = useState<string[]>([]);
  const [isAdding, setIsAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [activeFilters, setActiveFilters] = useState<TagType[]>([]);
  const [showFilters, setShowFilters] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [mounted, setMounted] = useState(false);
  const { sync: runDriveSync, syncing, status: syncStatus, setStatus: setSyncStatus, needsLogin } = useDriveSync();
  const [syncPromptDismissed, setSyncPromptDismissed] = useState(false);
  const canSignIn = !!process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID && process.env.NEXT_PUBLIC_UNTIL_DEMO !== '1';
  const [currentTab, setCurrentTab] = useState<'ongoing' | 'archive'>('ongoing');

  // Daily task states
  const [dailyTasks, setDailyTasks] = useState<DailyTask[]>([]);
  const [dailyDateTab, setDailyDateTab] = useState<'yesterday' | 'today' | 'tomorrow' | 'rhei'>('today');
  const [newDailyTaskText, setNewDailyTaskText] = useState("");
  const [hideCompletedTasks, setHideCompletedTasks] = useState(false);
  const [linkingTaskId, setLinkingTaskId] = useState<string | null>(null);

  // Rhei states
  const [rheiItems, setRheiItems] = useState<RheiItem[]>([]);
  const [newRheiText, setNewRheiText] = useState("");
  const [rheiConfirmDeleteId, setRheiConfirmDeleteId] = useState<string | null>(null);
  const [showArchivedRhei, setShowArchivedRhei] = useState(false);
  // Undo window for a deleted daily task: the bar shows for UNDO_DELETE_MS.
  const [undoDelete, setUndoDelete] = useState<{ id: string; text: string } | null>(null);
  const undoDeleteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const UNDO_DELETE_MS = 6000;
  useEffect(() => () => { if (undoDeleteTimer.current) clearTimeout(undoDeleteTimer.current); }, []);
  const [showArchivedTodos, setShowArchivedTodos] = useState(false);
  const [todoConfirmDeleteId, setTodoConfirmDeleteId] = useState<string | null>(null);
  const [rheiAddendumText, setRheiAddendumText] = useState<Record<string, string>>({});
  const [editingRheiId, setEditingRheiId] = useState<string | null>(null);
  const [rheiFormText, setRheiFormText] = useState("");
  const [rheiEditSchedule, setRheiEditSchedule] = useState<Array<{ text: string; days: number[] }>>([]);
  const [rheiCreateSchedule, setRheiCreateSchedule] = useState<Array<{ text: string; days: number[] }>>([]);
  const [showRheiScheduleEditor, setShowRheiScheduleEditor] = useState(false);

  // Gardening session states
  const [gardeningMode, setGardeningMode] = useState(false);
  const [gardenIndex, setGardenIndex] = useState(0);
  const [gardenDesc, setGardenDesc] = useState("");
  const [gardenNextAction, setGardenNextAction] = useState("");
  const [gardenTodos, setGardenTodos] = useState<TodoItem[]>([]);
  const [gardenNewTodo, setGardenNewTodo] = useState("");
  const gardenDescRef = useRef<HTMLTextAreaElement>(null);
  const formDescRef = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    fitTextarea(gardenDescRef.current);
  }, [gardenDesc, gardeningMode, gardenIndex]);

  // Pomodoro states
  const POMODORO_DURATION = 35 * 60; // 35 minutes in seconds
  const [pomodoroActive, setPomodoroActive] = useState(false);
  const [pomodoroSeconds, setPomodoroSeconds] = useState(0);
  const [pomodoroTaskId, setPomodoroTaskId] = useState<string | null>(null);
  const [pomodoroEventId, setPomodoroEventId] = useState<string | null>(null);
  const [pomodoroSelectingTask, setPomodoroSelectingTask] = useState(false);
  const [pomodoroSessions, setPomodoroSessions] = useState<PomodoroSession[]>([]);
  const [pomodoroStartedAt, setPomodoroStartedAt] = useState<string | null>(null);
  const [pomodoroNewTaskText, setPomodoroNewTaskText] = useState("");
  const [pomodoroCompletedAt, setPomodoroCompletedAt] = useState<string | null>(null);
  const pomodoroRef = React.useRef<ReturnType<typeof setInterval> | null>(null);
  const [forceMajeurePrompt, setForceMajeurePrompt] = useState(false);
  const [forceMajeureReason, setForceMajeureReason] = useState("");

  // Backfill nowId on existing pomodoro sessions once per load
  const nowIdBackfillRan = React.useRef(false);

  // Session-only fallback for the Worked Out button when there's no Exercise rhei item (Vercel/empty data).
  // Holds the date string the user last tapped Worked Out; resets on reload.
  const [workedOutFallback, setWorkedOutFallback] = useState<string | null>(null);

  // Rhei tap debounce: optimistic state per item + pending timers
  const [pendingRheiState, setPendingRheiState] = useState<Record<string, boolean>>({});
  const pendingRheiTimers = React.useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  // Debounce timers must commit through the LATEST closure, not the one captured
  // at arm time: two taps inside the window would otherwise each save from the
  // same stale array and the first commit is overwritten by the second.
  const commitRheiToggleRef = useRef<(itemId: string) => void>(() => {});
  const commitPromoteTodoRef = useRef<(eventId: string, todo: TodoItem) => void>(() => {});
  const RHEI_DEBOUNCE_MS = 2500;

  // Subtask promote tap debounce: optimistic state per todo + pending timers
  const [pendingPromoteState, setPendingPromoteState] = useState<Record<string, boolean>>({});
  const pendingPromoteTimers = React.useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  // Watching (dormant recurring items) collapsed group — hidden by default, auditable on expand
  const [showWatching, setShowWatching] = useState(false);
  // Long Horizon: always visible as a collapsible "Long Horizon (N)" header, folded by default
  const [showLongHorizon, setShowLongHorizon] = useState(false);

  // Minimize state — Horizon (15–45 days) stays open by default; fold is opt-in
  const [minimized, setMinimized] = useState(false);
  const [showNextActions, setShowNextActions] = useState(false);
  // Desktop full-screen Horizon board (B to toggle). Overlays the list; off = list unchanged.
  const [boardMode, setBoardMode] = useState(false);
  const [showBoardArchive, setShowBoardArchive] = useState(false);
  // Phone: which column the swipe pager opens on.
  const [boardStartKey, setBoardStartKey] = useState<string | undefined>(undefined);
  const listSwipeRef = useRef<{ x: number; y: number; t: number } | null>(null);
  const minimizedLockedRef = React.useRef(false);
  const nextActionsLockedRef = React.useRef(false);
  const shiftTapRef = React.useRef<number>(0);
  const spaceTapRef = React.useRef<number>(0);

  const selectedDate = useMemo(() => {
    if (dailyDateTab === 'yesterday') return getDateStr(-1);
    if (dailyDateTab === 'tomorrow') return getDateStr(1);
    return getDateStr(0); // 'today' and 'rhei' both use today
  }, [dailyDateTab]);

  // Form states
  const [formData, setFormData] = useState({
    name: "",
    dueDate: "",
    description: "",
    url: "",
    tags: [] as TagType[],
    todos: [] as TodoItem[],
    status: 'active' as 'active' | 'completed' | 'incomplete',
    nextAction: "",
    // Recurrence (helper fields; assembled into a recurrence object on save)
    isRecurring: false,
    openDate: "",
    leadDays: 14,
    eligibilityNote: "",
    dateStatus: 'provisional' as 'provisional' | 'confirmed',
  });

  const [newTodoText, setNewTodoText] = useState("");

  useLayoutEffect(() => {
    fitTextarea(formDescRef.current);
  }, [formData.description, isAdding, editingId]);

  useEffect(() => {
    setMounted(true);

    // Seed from localStorage first so the app is instant and works fully offline
    // (a phone out of range of the PC has no server).
    const seeded = {
      events: loadLocal<EventItem[]>(LS_KEYS.events, []),
      dailyTasks: loadLocal<DailyTask[]>(LS_KEYS.dailyTasks, []),
      pomodoroSessions: loadLocal<PomodoroSession[]>(LS_KEYS.pomodoroSessions, []),
      rhei: loadLocal<RheiItem[]>(LS_KEYS.rhei, []),
    };
    setEvents(seeded.events);
    setDailyTasks(seeded.dailyTasks);
    setPomodoroSessions(seeded.pomodoroSessions);
    setRheiItems(seeded.rhei);

    const refresh = <T,>(url: string, key: string, set: (v: T[]) => void) =>
      fetch(url)
        .then(res => res.json())
        .then(data => {
          if (Array.isArray(data)) {
            set(data);
            saveLocal(key, data);
          }
        })
        .catch(() => {/* offline — keep the local copy seeded above */});

    // On the PC the local data/ files are the source of truth, so always refresh.
    // On a deployed instance (phone/MacBook via Vercel) the server has only the demo
    // seed or nothing, so NEVER overwrite real data synced from Drive — refresh only
    // to seed a dataset that's empty locally. Drive sync is the real cross-device path.
    if (isPersonal) {
      refresh("/api/events", LS_KEYS.events, setEvents);
      refresh("/api/daily-tasks", LS_KEYS.dailyTasks, setDailyTasks);
      refresh("/api/pomodoro-sessions", LS_KEYS.pomodoroSessions, setPomodoroSessions);
      refresh("/api/rhei", LS_KEYS.rhei, setRheiItems);
    } else {
      if (seeded.events.length === 0) refresh("/api/events", LS_KEYS.events, setEvents);
      if (seeded.dailyTasks.length === 0) refresh("/api/daily-tasks", LS_KEYS.dailyTasks, setDailyTasks);
      if (seeded.pomodoroSessions.length === 0) refresh("/api/pomodoro-sessions", LS_KEYS.pomodoroSessions, setPomodoroSessions);
      if (seeded.rhei.length === 0) refresh("/api/rhei", LS_KEYS.rhei, setRheiItems);
    }

    const last = loadLocal<string | null>(LS_KEYS.lastSync, null);
    if (last) setSyncStatus(`Synced ${formatSyncTime(last)}`);

    if (typeof window !== 'undefined' && window.matchMedia("(prefers-color-scheme: dark)").matches) {
      setTheme('dark');
    }
  }, []);

  // On window blur, revert peeks to locked states (don't force-fold Horizon)
  useEffect(() => {
    const handleBlur = () => {
      setMinimized(minimizedLockedRef.current);
      setShowNextActions(nextActionsLockedRef.current);
    };
    window.addEventListener('blur', handleBlur);
    return () => window.removeEventListener('blur', handleBlur);
  }, []);

  // Spacebar: hold to peek (un-minimize), double-tap to lock toggle
  // Shift: hold to peek (show next actions), double-tap to lock toggle
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (document.activeElement !== document.body) return;
      // Ignore OS key auto-repeat: a held key must read as ONE press (peek),
      // not a stream of taps landing inside the double-tap window.
      if (e.repeat) return;
      if (e.code === 'Space') {
        e.preventDefault();
        const t = Date.now();
        if (t - spaceTapRef.current < 400) {
          // Double-tap: toggle locked state
          minimizedLockedRef.current = !minimizedLockedRef.current;
          setMinimized(minimizedLockedRef.current);
          spaceTapRef.current = 0;
        } else {
          // Hold: peek (un-minimize temporarily)
          spaceTapRef.current = t;
          setMinimized(false);
        }
      }
      if (e.key === 'Shift') {
        const t = Date.now();
        if (t - shiftTapRef.current < 400) {
          // Double-tap: toggle locked state
          nextActionsLockedRef.current = !nextActionsLockedRef.current;
          setShowNextActions(nextActionsLockedRef.current);
          shiftTapRef.current = 0;
        } else {
          // Hold: peek (show next actions temporarily)
          shiftTapRef.current = t;
          setShowNextActions(true);
        }
      }
    };
    const handleKeyUp = (e: KeyboardEvent) => {
      // On release, revert to locked state (unless it was a double-tap, where ref is 0)
      if (e.code === 'Space' && spaceTapRef.current !== 0) {
        setMinimized(minimizedLockedRef.current);
      }
      if (e.key === 'Shift' && shiftTapRef.current !== 0) {
        setShowNextActions(nextActionsLockedRef.current);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, []);

  // B toggles the board (desktop widths only, never while typing).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key !== 'b' && e.key !== 'B') return;
      if (document.activeElement !== document.body) return;
      if (window.innerWidth < BOARD_MIN_WIDTH) return;
      setBoardStartKey(undefined);
      setBoardMode(v => !v);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Browser full screen (F11) opens the board; leaving it closes the board, but only
  // if full screen is what opened it (a board opened with B stays open). Pages can't
  // see F11 directly, so detect a viewport that fills the whole screen.
  const boardModeRef = useRef(false);
  useEffect(() => { boardModeRef.current = boardMode; }, [boardMode]);
  useEffect(() => {
    let wasFull = false;
    let autoOpened = false;
    const check = () => {
      // Touch devices / installed apps fill the screen by default — never auto-open there.
      const touchOnly = window.matchMedia('(pointer: coarse)').matches || window.matchMedia('(display-mode: standalone)').matches;
      const isFull = !touchOnly
        && window.innerWidth >= BOARD_MIN_WIDTH
        && window.innerHeight >= window.screen.height - 1
        && window.innerWidth >= window.screen.width - 1;
      if (isFull && !wasFull && !boardModeRef.current) {
        autoOpened = true;
        setBoardMode(true);
      } else if (!isFull && wasFull && autoOpened) {
        autoOpened = false;
        setBoardMode(false);
      }
      if (!isFull) autoOpened = false;
      wasFull = isFull;
    };
    check();
    window.addEventListener('resize', check);
    return () => window.removeEventListener('resize', check);
  }, []);

  const closeBoard = useCallback(() => setBoardMode(false), []);

  // Phone: a deliberate left swipe on the horizon list opens the swipe board on
  // Short Horizon. Taps, vertical scrolls and diagonal drags are ignored.
  const onListTouchStart = (e: React.TouchEvent) => {
    if (window.innerWidth >= BOARD_MIN_WIDTH || isAdding || editingId) { listSwipeRef.current = null; return; }
    const target = e.target as HTMLElement;
    if (target.closest('input, textarea, select')) { listSwipeRef.current = null; return; }
    const t = e.touches[0];
    listSwipeRef.current = { x: t.clientX, y: t.clientY, t: Date.now() };
  };
  const onListTouchEnd = (e: React.TouchEvent) => {
    const start = listSwipeRef.current;
    listSwipeRef.current = null;
    if (!start || e.changedTouches.length === 0) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (dx < -70 && Math.abs(dy) < Math.abs(dx) * 0.5 && Date.now() - start.t < 800) {
      setBoardStartKey('short');
      setBoardMode(true);
    }
  };

  const openEventFolder = async (eventId: string) => {
    try {
      const res = await fetch('/api/open-folder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: eventId }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        alert(data.error || 'Could not open the folder');
      }
    } catch {
      alert('Could not reach the server to open the folder');
    }
  };

  useEffect(() => {
    if (mounted) {
      document.documentElement.setAttribute('data-theme', theme);
    }
  }, [theme, mounted]);

  const toggleTheme = () => {
    setTheme(prev => prev === 'light' ? 'dark' : 'light');
  };

  // Manual two-way sync through Google Drive — the shared hub for all devices.
  // Merges the local snapshot with the Drive file (last-write-wins per item) and
  // adopts the result. The PC additionally persists to disk + reconciles project
  // folders via /api/sync; the phone/MacBook sync to Drive only. Failures surface
  // in the status line, not thrown — the local data is untouched until a write
  // succeeds. (See src/lib/driveSync.ts.)
  const handleSync = (interactive = true) => {
    const local: AllDatasets = { events, dailyTasks, rhei: rheiItems, pomodoroSessions };

    const persist: Persist | undefined =
      process.env.NEXT_PUBLIC_UNTIL_PC === '1'
        ? async (merged) => {
            const res = await fetch('/api/sync', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(merged),
            });
            if (!res.ok) throw new Error(`PC persist HTTP ${res.status}`);
            setPersistFailing(false); // a healthy /api/sync write proves the server is back
            const j = await res.json();
            return {
              events: Array.isArray(j.events) ? j.events : merged.events,
              dailyTasks: Array.isArray(j.dailyTasks) ? j.dailyTasks : merged.dailyTasks,
              rhei: Array.isArray(j.rhei) ? j.rhei : merged.rhei,
              pomodoroSessions: Array.isArray(j.pomodoroSessions) ? j.pomodoroSessions : merged.pomodoroSessions,
            };
          }
        : undefined;

    const apply = (m: AllDatasets) => {
      // Preserve newer edits made while the Drive round-trip was in progress.
      if (Array.isArray(m.events)) setEvents(current => {
        const next = current === events ? m.events : mergeById(m.events, current);
        saveLocal(LS_KEYS.events, next);
        return next;
      });
      if (Array.isArray(m.dailyTasks)) setDailyTasks(current => {
        const next = current === dailyTasks ? m.dailyTasks : mergeById(m.dailyTasks, current);
        saveLocal(LS_KEYS.dailyTasks, next);
        return next;
      });
      if (Array.isArray(m.rhei)) setRheiItems(current => {
        const next = current === rheiItems ? m.rhei : mergeById(m.rhei, current);
        saveLocal(LS_KEYS.rhei, next);
        return next;
      });
      if (Array.isArray(m.pomodoroSessions)) setPomodoroSessions(current => {
        const next = current === pomodoroSessions ? m.pomodoroSessions : mergeById(m.pomodoroSessions, current);
        saveLocal(LS_KEYS.pomodoroSessions, next);
        return next;
      });
    };

    if (syncing) return;
    return runDriveSync(local, persist, apply, interactive);
  };

  // Hourly auto-sync. Silent (no popup): with server auth the refresh-token cookie
  // mints a fresh token each time; without it this rides the ~1h popup token and
  // skips quietly once it lapses. Devices that never synced (demo, visitors)
  // have no lastSync stamp and are left alone.
  const handleSyncRef = useRef(handleSync);
  handleSyncRef.current = handleSync;
  useEffect(() => {
    const id = setInterval(() => {
      if (!loadLocal<string | null>(LS_KEYS.lastSync, null)) return;
      handleSyncRef.current(false);
    }, 60 * 60 * 1000);
    return () => clearInterval(id);
  }, []);

  // Startup: returning from Google sign-in (?signedIn=1 / ?authError=…), or any
  // device that has synced before, gets a silent sync — the server-held refresh
  // token makes this work without a prompt. Short delay lets the mount-time
  // localStorage/API seeding land first.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const signedIn = params.has('signedIn');
    const authError = params.get('authError');
    if (signedIn || authError) window.history.replaceState(null, '', window.location.pathname);
    if (authError) { setSyncStatus(`Sign-in failed — ${authError}`); return; }
    if (!canSignIn) return;
    if (!signedIn && !loadLocal<string | null>(LS_KEYS.lastSync, null)) return;
    const t = setTimeout(() => handleSyncRef.current(false), 1500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Each save: stamp changed items, commit to React state + localStorage (so the
  // data is safe offline and survives reload), then attempt the server POST. A
  // failed POST never blocks the save — the local copy holds until the next
  // /api/sync reconciles it — but it must not be invisible either: a crash-looping
  // server once swallowed five days of writes with no sign in the UI. Any failure
  // (network throw or non-2xx) raises the header warning until a write lands.
  const [persistFailing, setPersistFailing] = useState(false);
  const postDataset = async (url: string, data: unknown) => {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setPersistFailing(false);
    } catch {
      setPersistFailing(true);
    }
  };

  const saveEvents = async (newEvents: EventItem[]) => {
    const stamped = stampUpdated(events, newEvents);
    setEvents(stamped);
    saveLocal(LS_KEYS.events, stamped);
    await postDataset("/api/events", stamped);
  };

  const saveDailyTasks = async (newTasks: DailyTask[]) => {
    const stamped = stampUpdated(dailyTasks, newTasks);
    setDailyTasks(stamped);
    saveLocal(LS_KEYS.dailyTasks, stamped);
    await postDataset("/api/daily-tasks", stamped);
  };

  const saveRheiItems = async (items: RheiItem[]) => {
    const stamped = stampUpdated(rheiItems, items);
    setRheiItems(stamped);
    saveLocal(LS_KEYS.rhei, stamped);
    await postDataset("/api/rhei", stamped);
  };

  const todayStr = useMemo(() => getDateStr(0), []);

  const isRheiEngagedToday = (itemId: string): boolean => {
    const item = rheiItems.find(r => r.id === itemId);
    return item?.engagements.some(e => e.date === todayStr && !e.removedAt) ?? false;
  };

  // Effective state respects an in-flight pending tap; falls back to committed state.
  const isRheiEngagedTodayEffective = (itemId: string): boolean => {
    if (itemId in pendingRheiState) return pendingRheiState[itemId];
    return isRheiEngagedToday(itemId);
  };

  const handleAddRheiItem = () => {
    if (!newRheiText.trim()) return;
    const newItem: RheiItem = {
      id: Math.random().toString(36).substr(2, 9),
      text: newRheiText.trim(),
      createdAt: now(),
      engagements: [],
      ...(rheiCreateSchedule.length > 0 && { scheduledTasks: rheiCreateSchedule.filter(s => s.text.trim() && s.days.length > 0) }),
    };
    saveRheiItems([...rheiItems, newItem]);
    setNewRheiText("");
    setRheiCreateSchedule([]);
    setShowRheiScheduleEditor(false);
  };

  // The item the Worked Out button logs to: the one flagged isWorkout, else the one
  // named "Exercise". Archived and deleted items don't count.
  const findWorkoutItem = (items: RheiItem[]) => {
    const live = items.filter(r => !r.deletedAt && !r.archivedAt);
    return live.find(r => r.isWorkout) ?? live.find(r => r.text === 'Exercise');
  };

  const handleSaveRheiEdit = () => {
    if (!editingRheiId || !rheiFormText.trim()) return;
    const cleanSchedule = rheiEditSchedule.filter(s => s.text.trim() && s.days.length > 0);
    const before = rheiItems.find(r => r.id === editingRheiId);
    const newText = rheiFormText.trim();
    const isWorkout = findWorkoutItem(rheiItems)?.id === editingRheiId;
    const updated = rheiItems.map(r =>
      r.id === editingRheiId
        ? { ...r, text: newText, scheduledTasks: cleanSchedule.length > 0 ? cleanSchedule : undefined, ...(isWorkout && { isWorkout: true }) }
        : r
    );
    // Renaming: carry the item's daily tasks along. Unflagged tap shadows are matched
    // by text, so rewrite them (and flag them); "Old - sub" sub-tasks get the new prefix.
    if (before && before.text !== newText) {
      const oldPrefix = `${before.text} - `;
      const renamed = dailyTasks.map(t => {
        if (t.rheiItemId !== editingRheiId) return t;
        if (t.text === before.text) return { ...t, text: newText, rheiShadow: true };
        if (t.text.startsWith(oldPrefix)) return { ...t, text: `${newText} - ${t.text.slice(oldPrefix.length)}` };
        return t;
      });
      if (renamed.some((t, i) => t !== dailyTasks[i])) saveDailyTasks(renamed);
    }
    saveRheiItems(updated);
    setEditingRheiId(null);
    setRheiFormText("");
    setRheiEditSchedule([]);
  };

  const startEditingRhei = (item: RheiItem) => {
    setEditingRheiId(item.id);
    setRheiFormText(item.text);
    setRheiEditSchedule(item.scheduledTasks || []);
    setShowRheiScheduleEditor(false);
  };

  // Archive: the default "remove". Hides the item from the active list but keeps it
  // (and its engagement history) so it can be restored. Daily tasks are untouched;
  // its tap shadows stay hidden because isRheiShadow still sees the item.
  const handleArchiveRheiItem = (itemId: string) => {
    saveRheiItems(rheiItems.map(r => r.id === itemId ? { ...r, archivedAt: now() } : r));
  };

  const handleRestoreRheiItem = (itemId: string) => {
    saveRheiItems(rheiItems.map(r => r.id === itemId ? { ...r, archivedAt: undefined } : r));
  };

  // Permanent delete, reachable only from the archive. Tombstones the item and its
  // tap shadows on every date: once the tombstone is purged, isRheiShadow no longer
  // recognizes them and they would otherwise surface as unchecked prior tasks.
  // Scheduled sub-task records ("Item - sub") are real history and are kept.
  const handleDeleteRheiItem = (itemId: string) => {
    const ts = now();
    const item = rheiItems.find(r => r.id === itemId);
    if (!item) return;
    const updatedTasks = dailyTasks.map(t =>
      (t.rheiItemId === itemId && t.text === item.text && !t.deletedAt)
        ? { ...t, deletedAt: ts } : t
    );
    if (updatedTasks.some((t, i) => t !== dailyTasks[i])) {
      saveDailyTasks(updatedTasks);
    }
    saveRheiItems(rheiItems.map(r => r.id === itemId ? { ...r, deletedAt: ts } : r));
  };

  const handleToggleRheiEngagement = (itemId: string) => {
    const committed = isRheiEngagedToday(itemId);
    const effective = isRheiEngagedTodayEffective(itemId);
    const next = !effective;

    // Clear any in-flight timer for this item — we're re-arming.
    const existingTimer = pendingRheiTimers.current[itemId];
    if (existingTimer) clearTimeout(existingTimer);
    delete pendingRheiTimers.current[itemId];

    if (next === committed) {
      // User reverted to committed state within window — drop pending entirely.
      setPendingRheiState(prev => {
        const { [itemId]: _, ...rest } = prev;
        return rest;
      });
      return;
    }

    setPendingRheiState(prev => ({ ...prev, [itemId]: next }));

    pendingRheiTimers.current[itemId] = setTimeout(() => {
      delete pendingRheiTimers.current[itemId];
      setPendingRheiState(prev => {
        const { [itemId]: _, ...rest } = prev;
        return rest;
      });
      commitRheiToggleRef.current(itemId);
    }, RHEI_DEBOUNCE_MS);
  };

  const commitRheiToggle = (itemId: string) => {
    const ts = now();
    const item = rheiItems.find(r => r.id === itemId);
    if (!item) return;

    const activeEngagement = item.engagements.find(e => e.date === todayStr && !e.removedAt);

    if (activeEngagement) {
      // Untap: mark engagement as removed, delete daily task
      const updatedRhei = rheiItems.map(r =>
        r.id === itemId
          ? { ...r, engagements: r.engagements.map(e =>
              e.date === todayStr && !e.removedAt ? { ...e, removedAt: ts } : e
            )}
          : r
      );
      saveRheiItems(updatedRhei);
      // Tombstone (not array-filter) so the removal survives the union-merge sync;
      // a plain drop is resurrected from the Drive/PC copy.
      const updatedTasks = dailyTasks.map(t =>
        (t.rheiItemId === itemId && t.date === todayStr && !t.deletedAt)
          ? { ...t, deletedAt: ts } : t
      );
      saveDailyTasks(updatedTasks);
    } else {
      // Tap on: add fresh engagement, create daily task
      const updatedRhei = rheiItems.map(r =>
        r.id === itemId
          ? { ...r, engagements: [...r.engagements, { date: todayStr, addedAt: ts }] }
          : r
      );
      saveRheiItems(updatedRhei);
      // Only create daily task if one doesn't already exist
      const alreadyExists = dailyTasks.some(t => t.rheiItemId === itemId && t.date === todayStr && !t.deletedAt);
      const newTasks: DailyTask[] = [];
      if (!alreadyExists) {
        newTasks.push({
          id: Math.random().toString(36).substr(2, 9),
          text: item.text,
          completed: false,
          date: todayStr,
          rheiItemId: itemId,
          rheiShadow: true,
          createdAt: ts,
          completedAt: null,
          changes: [ts],
        });
      }
      // Auto-create scheduled tasks for today
      if (item.scheduledTasks) {
        const todayDay = new Date().getDay();
        item.scheduledTasks
          .filter(st => st.days.includes(todayDay))
          .forEach(st => {
            const fullText = `${item.text} - ${st.text}`;
            if (!dailyTasks.some(t => t.rheiItemId === itemId && t.date === todayStr && t.text === fullText && !t.deletedAt)) {
              newTasks.push({
                id: Math.random().toString(36).substr(2, 9),
                text: fullText,
                completed: false,
                date: todayStr,
                rheiItemId: itemId,
                createdAt: ts,
                completedAt: null,
                changes: [ts],
              });
            }
          });
      }
      if (newTasks.length > 0) {
        saveDailyTasks([...dailyTasks, ...newTasks]);
      }
    }
  };
  useEffect(() => { commitRheiToggleRef.current = commitRheiToggle; });

  // A subtask is "promoted today" when a daily task for today links back to it.
  const isTodoPromotedToday = (todoId: string): boolean =>
    dailyTasks.some(t => t.linkedTodoId === todoId && t.date === todayStr && !t.deletedAt);

  // Effective state respects an in-flight pending tap; falls back to committed state.
  const isTodoPromotedTodayEffective = (todoId: string): boolean => {
    if (todoId in pendingPromoteState) return pendingPromoteState[todoId];
    return isTodoPromotedToday(todoId);
  };

  const handlePromoteTodo = (eventId: string, todo: TodoItem) => {
    const committed = isTodoPromotedToday(todo.id);
    const effective = isTodoPromotedTodayEffective(todo.id);
    const next = !effective;

    // Clear any in-flight timer for this todo — we're re-arming.
    const existingTimer = pendingPromoteTimers.current[todo.id];
    if (existingTimer) clearTimeout(existingTimer);
    delete pendingPromoteTimers.current[todo.id];

    if (next === committed) {
      // User reverted to committed state within window — drop pending entirely.
      setPendingPromoteState(prev => {
        const { [todo.id]: _, ...rest } = prev;
        return rest;
      });
      return;
    }

    setPendingPromoteState(prev => ({ ...prev, [todo.id]: next }));

    pendingPromoteTimers.current[todo.id] = setTimeout(() => {
      delete pendingPromoteTimers.current[todo.id];
      setPendingPromoteState(prev => {
        const { [todo.id]: _, ...rest } = prev;
        return rest;
      });
      commitPromoteTodoRef.current(eventId, todo);
    }, RHEI_DEBOUNCE_MS);
  };

  const commitPromoteTodo = (eventId: string, todo: TodoItem) => {
    const ts = now();
    const existing = dailyTasks.find(t => t.linkedTodoId === todo.id && t.date === todayStr && !t.deletedAt);
    if (existing) {
      // Un-promote: tombstone the open linked task — never drop a completed record.
      // Must tombstone (not array-filter) so the removal propagates on sync; a plain
      // drop would be resurrected by the union merge. A later re-promote finds no
      // live match (deletedAt excluded above) and creates a fresh task.
      if (!existing.completed) {
        handleDeleteDailyTask(existing.id);
      }
    } else {
      // Promote: add a fresh open daily task linked to the subtask.
      const newTask: DailyTask = {
        id: Math.random().toString(36).substr(2, 9),
        text: todo.text,
        completed: false,
        date: todayStr,
        linkedEventId: eventId,
        linkedTodoId: todo.id,
        createdAt: ts,
        completedAt: null,
        changes: [ts],
      };
      saveDailyTasks([...dailyTasks, newTask]);
    }
  };
  useEffect(() => { commitPromoteTodoRef.current = commitPromoteTodo; });

  const handleAddRheiAddendum = (itemId: string) => {
    const text = (rheiAddendumText[itemId] || '').trim();
    if (!text) return;
    const item = rheiItems.find(r => r.id === itemId);
    if (!item) return;
    const ts = now();
    const newTask: DailyTask = {
      id: Math.random().toString(36).substr(2, 9),
      text: `${item.text} - ${text}`,
      completed: false,
      date: todayStr,
      rheiItemId: itemId,
      createdAt: ts,
      completedAt: null,
      changes: [ts],
    };
    saveDailyTasks([...dailyTasks, newTask]);
    setRheiAddendumText(prev => ({ ...prev, [itemId]: '' }));
  };

  const savePomodoroSessions = async (sessions: PomodoroSession[]) => {
    const stamped = stampUpdated(pomodoroSessions, sessions);
    setPomodoroSessions(stamped);
    saveLocal(LS_KEYS.pomodoroSessions, stamped);
    await postDataset("/api/pomodoro-sessions", stamped);
  };

  // One-shot backfill: when both sessions and rhei are loaded, link existing sessions to nowId by taskText match.
  useEffect(() => {
    if (nowIdBackfillRan.current) return;
    if (pomodoroSessions.length === 0 || rheiItems.length === 0) return;
    let patched = false;
    const updated = pomodoroSessions.map(s => {
      if (s.nowId !== undefined && s.nowId !== null) return s;
      if (!s.taskText) return { ...s, nowId: s.nowId ?? null };
      const match = rheiItems.find(r => r.text === s.taskText);
      if (match) {
        patched = true;
        return { ...s, nowId: match.id };
      }
      return { ...s, nowId: s.nowId ?? null };
    });
    nowIdBackfillRan.current = true;
    if (patched) savePomodoroSessions(updated);
  }, [pomodoroSessions, rheiItems]);

  const tasksForSelectedDate = useMemo(() => {
    return dailyTasks
      .filter(t => !t.deletedAt && t.date === selectedDate)
      .sort((a, b) => Number(a.completed) - Number(b.completed));
  }, [dailyTasks, selectedDate]);

  const handleAddDailyTask = () => {
    if (!newDailyTaskText.trim()) return;
    const ts = now();
    const newTask: DailyTask = {
      id: Math.random().toString(36).substr(2, 9),
      text: newDailyTaskText.trim(),
      completed: false,
      date: selectedDate,
      createdAt: ts,
      completedAt: null,
      changes: [ts],
    };
    saveDailyTasks([...dailyTasks, newTask]);
    setNewDailyTaskText("");
  };

  const handleToggleDailyTask = (taskId: string) => {
    const ts = now();
    const task = dailyTasks.find(t => t.id === taskId);
    const toggled = !(task?.completed);
    const updated = dailyTasks.map(t => {
      if (t.id !== taskId) return t;
      return {
        ...t,
        completed: toggled,
        completedAt: toggled ? ts : null,
        changes: [...(t.changes || []), ts],
      };
    });
    saveDailyTasks(updated);

    // Two-way sync: mirror completion onto the linked horizon subtask.
    if (task?.linkedTodoId && task.linkedEventId) {
      const updatedEvents = events.map(ev => {
        if (ev.id !== task.linkedEventId) return ev;
        return {
          ...ev,
          todos: (ev.todos || []).map(td => td.id === task.linkedTodoId
            ? { ...td, completed: toggled, completedAt: toggled ? ts : null }
            : td),
        };
      });
      saveEvents(updatedEvents);
    }
  };

  const handleDeleteDailyTask = (taskId: string) => {
    saveDailyTasks(dailyTasks.map(t => t.id === taskId ? { ...t, deletedAt: now() } : t));
  };

  // User-initiated delete: tombstone now, offer Undo for a few seconds.
  const deleteDailyTaskWithUndo = (task: DailyTask) => {
    handleDeleteDailyTask(task.id);
    if (undoDeleteTimer.current) clearTimeout(undoDeleteTimer.current);
    setUndoDelete({ id: task.id, text: task.text });
    undoDeleteTimer.current = setTimeout(() => setUndoDelete(null), UNDO_DELETE_MS);
  };

  // Clearing deletedAt bumps updatedAt (stampUpdated) past the tombstone, so the
  // restore also wins the last-write-wins merge on other devices.
  const handleUndoDelete = () => {
    if (!undoDelete) return;
    if (undoDeleteTimer.current) clearTimeout(undoDeleteTimer.current);
    saveDailyTasks(dailyTasks.map(t => t.id === undoDelete.id ? { ...t, deletedAt: undefined } : t));
    setUndoDelete(null);
  };

  const handleLinkDailyTask = (taskId: string, eventId: string | undefined) => {
    const updated = dailyTasks.map(t =>
      t.id === taskId ? { ...t, linkedEventId: eventId } : t
    );
    saveDailyTasks(updated);
    setLinkingTaskId(null);
  };

  // A rhei-tap shadow (see isRheiShadowTask): represented by the Repeating item
  // itself, so it stays out of the daily list, the pomodoro picker and carry-forward.
  const isRheiShadow = useCallback(
    (t: DailyTask) => isRheiShadowTask(t, rheiItems),
    [rheiItems]
  );

  const uncheckedPrior = useMemo(() => {
    return dailyTasks.filter(t => !t.deletedAt && !isCarriedRecord(t) && t.date < todayStr && !t.completed && !isRheiShadow(t));
  }, [dailyTasks, todayStr, isRheiShadow]);

  // The selected day's tasks partitioned once for the list and the pomodoro picker:
  // live open rows, carried-forward records (dimmed trace), and completed rows.
  const dailyView = useMemo(() => {
    const visible = tasksForSelectedDate.filter(t => !isRheiShadow(t));
    const open = visible.filter(t => !t.completed);
    return {
      incompleteTasks: open.filter(t => !isCarriedRecord(t)),
      carriedTasks: open.filter(t => isCarriedRecord(t)),
      allCompleted: visible.filter(t => t.completed),
    };
  }, [tasksForSelectedDate, isRheiShadow]);

  const handleCarryForward = () => {
    const ts = now();
    // Ledger model: keep yesterday's instances as a "carried forward" record and
    // add a fresh live row for today. We MARK the originals (carriedAt/carriedTo)
    // rather than dropping or deleting them — a plain array removal isn't a deletion
    // to the union-merge sync (Drive would resurrect them, re-show the carry button
    // and duplicate), while deleting would conflate "carried, still alive" with
    // "deleted". carriedFrom/carriedTo record the lineage in both directions.
    const linkToCopy = new Map<string, string>();
    const copies = uncheckedPrior.map(t => {
      const copyId = Math.random().toString(36).substr(2, 9);
      linkToCopy.set(t.id, copyId);
      // The copy is the live row: it must not inherit the original's record marks.
      const { carriedAt: _ca, carriedTo: _ct, ...live } = t;
      return {
        ...live,
        id: copyId,
        date: selectedDate,
        carriedFrom: t.carriedFrom || t.date,
        changes: [...(t.changes || []), ts],
      };
    });
    const marked = dailyTasks.map(t =>
      linkToCopy.has(t.id) ? { ...t, carriedAt: ts, carriedTo: linkToCopy.get(t.id) } : t
    );
    saveDailyTasks([...marked, ...copies]);
  };

  const activeEvents = useMemo(() => {
    return events.filter(ev => !ev.deletedAt && (ev.status || 'active') === 'active');
  }, [events]);

  const toggleExpand = (id: string) => {
    setExpandedIds(prev =>
      prev.includes(id) ? prev.filter(i => i !== id) : [...prev, id]
    );
  };

  const handleToggleFilter = (tag: TagType) => {
    setActiveFilters(prev =>
      prev.includes(tag) ? prev.filter(t => t !== tag) : [...prev, tag]
    );
  };

  const handleToggleFormTag = (tag: TagType) => {
    setFormData(prev => ({
      ...prev,
      tags: (prev.tags || []).includes(tag)
        ? (prev.tags || []).filter(t => t !== tag)
        : [...(prev.tags || []), tag]
    }));
  };

  const handleAddTodo = () => {
    if (!newTodoText.trim()) return;
    const newTodo: TodoItem = {
      id: Math.random().toString(36).substr(2, 9),
      text: newTodoText.trim(),
      completed: false,
      createdAt: now(),
      completedAt: null,
    };
    setFormData(prev => ({
      ...prev,
      todos: [...(prev.todos || []), newTodo]
    }));
    setNewTodoText("");
  };

  // Archive a subtask (hidden, restorable) instead of dropping it. Todos ride on the
  // parent event's last-write-wins, so the in-place edit syncs with the event.
  const handleRemoveTodo = (id: string) => {
    setFormData(prev => ({
      ...prev,
      todos: (prev.todos || []).map(t => t.id === id ? { ...t, archivedAt: now() } : t)
    }));
  };

  const handleRestoreTodo = (id: string) => {
    setFormData(prev => ({
      ...prev,
      todos: (prev.todos || []).map(t => t.id === id ? { ...t, archivedAt: undefined } : t)
    }));
  };

  // Permanent removal, reachable only from the archived list in the edit form.
  const handlePurgeTodo = (id: string) => {
    setFormData(prev => ({
      ...prev,
      todos: (prev.todos || []).filter(t => t.id !== id)
    }));
    setTodoConfirmDeleteId(null);
  };

  const toggleTodoCompletion = async (eventId: string, todoId: string) => {
    const ts = now();
    const event = events.find(ev => ev.id === eventId);
    const todo = event?.todos?.find(t => t.id === todoId);
    if (!todo) return;
    const nextCompleted = !todo.completed;

    const updatedEvents = events.map(ev => {
      if (ev.id === eventId) {
        return {
          ...ev,
          todos: (ev.todos || []).map(t => t.id === todoId ? { ...t, completed: nextCompleted, completedAt: nextCompleted ? ts : null } : t)
        };
      }
      return ev;
    });
    await saveEvents(updatedEvents);

    // Two-way sync: cancel any in-flight promote tap so we don't double-create.
    const pendingTimer = pendingPromoteTimers.current[todoId];
    if (pendingTimer) clearTimeout(pendingTimer);
    delete pendingPromoteTimers.current[todoId];
    if (todoId in pendingPromoteState) {
      setPendingPromoteState(prev => {
        const { [todoId]: _, ...rest } = prev;
        return rest;
      });
    }

    // Surface/sync a linked daily task for today (dedupe onto an existing LIVE one —
    // an un-promote leaves a tombstone behind, which must not absorb the completion).
    const existing = dailyTasks.find(t => t.linkedTodoId === todoId && t.date === todayStr && !t.deletedAt);
    if (existing) {
      saveDailyTasks(dailyTasks.map(t => t.id === existing.id
        ? { ...t, completed: nextCompleted, completedAt: nextCompleted ? ts : null, changes: [...(t.changes || []), ts] }
        : t));
    } else if (nextCompleted) {
      saveDailyTasks([...dailyTasks, {
        id: Math.random().toString(36).substr(2, 9),
        text: todo.text,
        completed: true,
        date: todayStr,
        linkedEventId: eventId,
        linkedTodoId: todoId,
        createdAt: ts,
        completedAt: ts,
        changes: [ts],
      }]);
    }
  };

  // Quick-add a task to a horizon event without opening the edit form.
  const handleQuickAddTodo = async (eventId: string, text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const newTodo: TodoItem = {
      id: Math.random().toString(36).substr(2, 9),
      text: trimmed,
      completed: false,
      createdAt: now(),
      completedAt: null,
    };
    const updatedEvents = events.map(ev => ev.id === eventId
      ? { ...ev, todos: [...(ev.todos || []), newTodo] }
      : ev);
    await saveEvents(updatedEvents);
  };

  const handleNextActionChange = async (eventId: string, nextAction: string) => {
    const trimmed = nextAction.trim();
    const updatedEvents = events.map(ev => ev.id === eventId ? { ...ev, nextAction: trimmed || undefined } : ev);
    await saveEvents(updatedEvents);
  };

  const handleDelete = async (eventId: string) => {
    if (!confirm('Are you sure you want to delete this task?')) return;
    // Soft delete: tombstone the event so the deletion survives reload and
    // propagates on sync (a hard remove would resurrect from the other device).
    // The server moves the folder to _trash when it observes the tombstone.
    const updatedEvents = events.map(ev =>
      ev.id === eventId ? { ...ev, deletedAt: now() } : ev
    );
    await saveEvents(updatedEvents);
  };

  const handleStarToggle = async (eventId: string) => {
    const updatedEvents = events.map(ev => ev.id === eventId ? { ...ev, starred: !ev.starred } : ev);
    await saveEvents(updatedEvents);
  };

  // Lock a recurring item's dates: provisional → confirmed (drops the "≈ guess" styling).
  const handleConfirmDates = async (eventId: string) => {
    const updatedEvents = events.map(ev =>
      ev.id === eventId && ev.recurrence
        ? { ...ev, recurrence: { ...ev.recurrence, dateStatus: 'confirmed' as const } }
        : ev
    );
    await saveEvents(updatedEvents);
  };

  const handleStatusChange = async (eventId: string, status: 'active' | 'completed' | 'incomplete', note?: string) => {
    const ts = now();
    const spawned: EventItem[] = [];
    const updatedEvents = events.map(ev => {
      if (ev.id !== eventId) return ev;
      // Re-arm: marking a recurring item done freezes this instance (untouched but for
      // status/completedAt) and spawns next cycle's provisional instance from the template.
      if (ev.recurrence && (status === 'completed' || status === 'incomplete')) {
        const label = ev.recurrence.cycleLabel;
        spawned.push({
          ...ev,
          id: Math.random().toString(36).substr(2, 9),
          status: 'active',
          dueDate: addYears(ev.dueDate, 1),
          todos: [],
          starred: false,
          nextAction: undefined,
          createdAt: ts,
          completedAt: null,
          closingNote: undefined,
          gardenedAt: null,
          recurrence: {
            ...ev.recurrence,
            openDate: addYears(ev.recurrence.openDate, 1),
            dateStatus: 'provisional',
            ...(label && /^\d{4}$/.test(label) ? { cycleLabel: String(Number(label) + 1) } : {}),
          },
        });
      }
      return {
        ...ev,
        status,
        // Preserve completedAt when only the note is being edited on an already-completed item.
        completedAt: status === 'completed' ? (ev.status === 'completed' ? ev.completedAt : ts) : (status === 'active' ? null : ev.completedAt),
        // undefined note = leave the existing note untouched; empty string clears it.
        closingNote: note !== undefined ? (note.trim() || undefined) : ev.closingNote,
      };
    });
    await saveEvents([...updatedEvents, ...spawned]);
  };

  const resetForm = () => {
    setFormData({ name: "", dueDate: "", description: "", url: "", tags: [], todos: [], status: 'active', nextAction: "", isRecurring: false, openDate: "", leadDays: 14, eligibilityNote: "", dateStatus: 'provisional' });
    setIsAdding(false);
    setEditingId(null);
    setNewTodoText("");
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.name || !formData.dueDate) return;

    // Peel the recurrence helper fields off formData and assemble the recurrence object.
    const { isRecurring, openDate, leadDays, eligibilityNote, dateStatus, ...rest } = formData;
    const cleanedFormData = { ...rest, nextAction: rest.nextAction?.trim() || undefined };
    const recurrence: Recurrence | undefined = isRecurring
      ? {
          openDate: openDate || rest.dueDate,
          leadDays: Number(leadDays) || 14,
          dateStatus,
          ...(eligibilityNote.trim() ? { eligibilityNote: eligibilityNote.trim() } : {}),
        }
      : undefined;

    let updatedEvents;
    if (editingId) {
      updatedEvents = events.map(ev => ev.id === editingId ? { ...ev, ...cleanedFormData, recurrence, id: editingId } : ev);
      setExpandedIds(prev => prev.filter(i => i !== editingId));
    } else {
      const newEvent: EventItem = {
        ...cleanedFormData,
        recurrence,
        id: Math.random().toString(36).substr(2, 9),
        status: 'active',
        createdAt: now(),
        completedAt: null,
        gardenedAt: null,
      };
      updatedEvents = [...events, newEvent];
    }

    await saveEvents(updatedEvents);
    resetForm();
  };

  const startEdit = (e: React.MouseEvent, event: EventItem) => {
    e.stopPropagation();
    setFormData({
      ...event,
      url: event.url || "",
      tags: event.tags || [],
      todos: event.todos || [],
      status: event.status || 'active',
      nextAction: event.nextAction || "",
      isRecurring: !!event.recurrence,
      openDate: event.recurrence?.openDate || "",
      leadDays: event.recurrence?.leadDays ?? 14,
      eligibilityNote: event.recurrence?.eligibilityNote || "",
      dateStatus: event.recurrence?.dateStatus || 'provisional',
    });
    setEditingId(event.id);
    setIsAdding(false);
  };

  const filteredEvents = useMemo(() => {
    let result = events.filter(ev => !ev.deletedAt);
    if (activeFilters.length > 0) {
      result = result.filter(ev => activeFilters.every(f => (ev.tags || []).includes(f)));
    }
    return result;
  }, [events, activeFilters]);

  const groupedEvents = useMemo(() => {
    const active = filteredEvents.filter(ev => (ev.status || 'active') === 'active').sort((a, b) => parseLocalDate(a.dueDate).getTime() - parseLocalDate(b.dueDate).getTime());
    const archived = filteredEvents.filter(ev => (ev.status || 'active') !== 'active').sort((a, b) => parseLocalDate(b.dueDate).getTime() - parseLocalDate(a.dueDate).getTime());

    const thisWeek: EventItem[] = [];
    const later: EventItem[] = [];
    const longHorizon: EventItem[] = [];
    const overTheHorizon: EventItem[] = [];
    const watching: EventItem[] = [];     // recurring, dormant (today < openDate − leadDays)

    active.forEach(ev => {
      // Recurring items sleep in Watching until their window opens, then arrive
      // through the normal dueDate horizons like anything else (still flagged ≈ if
      // the date's a guess). recurrenceImminentOverride items have a near-term
      // deadline (current cycle is live), so they skip Watching entirely.
      if (ev.recurrence && !recurrenceImminentOverride(ev)) {
        if (TODAY.getTime() < recurrenceSurfaceTime(ev.recurrence)) { watching.push(ev); return; }
        // surfaced recurring items fall through to normal dueDate horizon logic
      }
      const diffTime = parseLocalDate(ev.dueDate).getTime() - TODAY.getTime();
      const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
      if (diffDays < 0) overTheHorizon.push(ev);
      else if (diffDays <= 15) thisWeek.push(ev);
      else if (diffDays > 45) longHorizon.push(ev);
      else later.push(ev);
    });

    watching.sort((a, b) => recurrenceSurfaceTime(a.recurrence!) - recurrenceSurfaceTime(b.recurrence!));

    return { thisWeek, later, longHorizon, overTheHorizon, watching, archived };
  }, [filteredEvents]);

  // --- Gardening session ---
  const gardenEvents = useMemo(() => {
    return events
      .filter(ev => (ev.status || 'active') === 'active')
      // Skip dormant recurring items — they're intentionally parked until their window opens.
      // (Imminent-deadline overrides are a live current cycle, so they stay gardenable.)
      .filter(ev => !ev.recurrence || recurrenceImminentOverride(ev) || TODAY.getTime() >= recurrenceSurfaceTime(ev.recurrence))
      .sort((a, b) => parseLocalDate(a.dueDate).getTime() - parseLocalDate(b.dueDate).getTime());
  }, [events]);

  const currentGardenEvent = gardeningMode && gardenIndex < gardenEvents.length ? gardenEvents[gardenIndex] : null;

  const startGardening = () => {
    if (gardenEvents.length === 0) return;
    setGardenIndex(0);
    loadGardenEvent(gardenEvents[0]);
    setGardeningMode(true);
  };

  const loadGardenEvent = (ev: EventItem) => {
    setGardenDesc(ev.description || "");
    setGardenNextAction(ev.nextAction || "");
    setGardenTodos([...(ev.todos || [])]);
    setGardenNewTodo("");
  };

  const gardenSaveAndNext = async () => {
    if (!currentGardenEvent) return;
    const ts = now();
    const updatedEvents = events.map(ev => {
      if (ev.id !== currentGardenEvent.id) return ev;
      return {
        ...ev,
        description: gardenDesc,
        nextAction: gardenNextAction.trim() || undefined,
        todos: gardenTodos,
        gardenedAt: ts,
      };
    });
    await saveEvents(updatedEvents);
    advanceGarden(updatedEvents);
  };

  const gardenSkip = async () => {
    if (!currentGardenEvent) return;
    const ts = now();
    const updatedEvents = events.map(ev =>
      ev.id === currentGardenEvent.id ? { ...ev, gardenedAt: ts } : ev
    );
    await saveEvents(updatedEvents);
    advanceGarden(updatedEvents);
  };

  const advanceGarden = (latestEvents: EventItem[]) => {
    const nextIndex = gardenIndex + 1;
    const activeSorted = latestEvents
      .filter(ev => (ev.status || 'active') === 'active')
      .sort((a, b) => parseLocalDate(a.dueDate).getTime() - parseLocalDate(b.dueDate).getTime());
    if (nextIndex >= activeSorted.length) {
      setGardeningMode(false);
      return;
    }
    setGardenIndex(nextIndex);
    loadGardenEvent(activeSorted[nextIndex]);
  };

  // --- Pomodoro logic ---
  const logPomodoroSession = (durationSeconds: number, outcome: PomodoroSession['outcome'] = 'completed', forceMajeureReason?: string) => {
    const dailyTask = pomodoroTaskId ? dailyTasks.find(t => t.id === pomodoroTaskId) : null;
    const event = pomodoroEventId ? events.find(e => e.id === pomodoroEventId) : null;
    const subtask = (event && pomodoroTaskId) ? event.todos?.find(t => t.id === pomodoroTaskId) : null;
    const taskText = dailyTask?.text || subtask?.text || null;
    const resolvedEventId = pomodoroEventId || dailyTask?.linkedEventId || null;
    const resolvedEventName = event?.name || (dailyTask?.linkedEventId ? events.find(e => e.id === dailyTask.linkedEventId)?.name : null) || null;
    // Propagate rhei link if the source daily task was created from a Now item, else fall back to text match.
    const resolvedNowId = dailyTask?.rheiItemId
      || (taskText ? rheiItems.find(r => r.text === taskText)?.id : null)
      || null;
    // Auto-mark anything under 60s as aborted (unless it was deliberately categorized).
    const finalOutcome: PomodoroSession['outcome'] =
      outcome === 'completed' && durationSeconds < 60 ? 'aborted' : outcome;
    const session: PomodoroSession = {
      id: Math.random().toString(36).substr(2, 9),
      taskId: pomodoroTaskId,
      taskText,
      eventId: resolvedEventId,
      eventName: resolvedEventName,
      nowId: resolvedNowId,
      startedAt: pomodoroStartedAt || now(),
      completedAt: now(),
      durationSeconds,
      outcome: finalOutcome,
      ...(forceMajeureReason && { forceMajeureReason }),
    };
    savePomodoroSessions([...pomodoroSessions, session]);
  };

  const startPomodoro = () => {
    // When resuming after postpone, adjust startedAt to account for already-elapsed time
    const resumeOffset = pomodoroSeconds > 0 ? pomodoroSeconds * 1000 : 0;
    setPomodoroStartedAt(new Date(Date.now() - resumeOffset).toISOString());
    setPomodoroCompletedAt(null);
    setPomodoroActive(true);
  };

  const completePomodoro = () => {
    setPomodoroActive(false);
    if (pomodoroRef.current) clearInterval(pomodoroRef.current);
    pomodoroRef.current = null;
    if (pomodoroStartedAt && pomodoroSeconds > 0) {
      logPomodoroSession(pomodoroSeconds);
    }
    // Mark the associated task as complete
    if (pomodoroTaskId) {
      const isDailyTask = dailyTasks.some(t => t.id === pomodoroTaskId);
      if (isDailyTask) {
        const task = dailyTasks.find(t => t.id === pomodoroTaskId);
        if (task && !task.completed) {
          handleToggleDailyTask(pomodoroTaskId);
        }
      } else if (pomodoroEventId) {
        const ev = events.find(e => e.id === pomodoroEventId);
        const todo = ev?.todos?.find(t => t.id === pomodoroTaskId);
        if (todo && !todo.completed) {
          toggleTodoCompletion(pomodoroEventId, pomodoroTaskId);
        }
      }
    }
    setPomodoroSeconds(0);
    setPomodoroStartedAt(null);
    setPomodoroCompletedAt(null);
  };

  const postponePomodoro = () => {
    setPomodoroActive(false);
  };

  const freshPomodoro = () => {
    // Log the interrupted session as a distraction signal
    if (pomodoroStartedAt && pomodoroSeconds > 0) {
      logPomodoroSession(pomodoroSeconds, 'fresh');
    }
    // Reset timer but keep same task
    if (pomodoroRef.current) clearInterval(pomodoroRef.current);
    pomodoroRef.current = null;
    setPomodoroSeconds(0);
    setPomodoroStartedAt(now());
    setPomodoroCompletedAt(null);
    setPomodoroActive(true);
  };

  const forceMajeurePomodoro = (reason: string) => {
    setPomodoroActive(false);
    if (pomodoroRef.current) clearInterval(pomodoroRef.current);
    pomodoroRef.current = null;
    if (pomodoroStartedAt && pomodoroSeconds > 0) {
      logPomodoroSession(pomodoroSeconds, 'forceMajeure', reason);
    } else {
      const session: PomodoroSession = {
        id: Math.random().toString(36).substr(2, 9),
        taskId: null, taskText: null, eventId: null, eventName: null, nowId: null,
        startedAt: now(), completedAt: now(), durationSeconds: 0,
        outcome: 'forceMajeure',
        forceMajeureReason: reason,
      };
      savePomodoroSessions([...pomodoroSessions, session]);
    }
    setPomodoroSeconds(0);
    setPomodoroStartedAt(null);
    setPomodoroCompletedAt(null);
    setForceMajeurePrompt(false);
    setForceMajeureReason("");
  };

  const newPomodoro = () => {
    setPomodoroActive(false);
    setPomodoroSeconds(0);
    setPomodoroStartedAt(null);
    setPomodoroCompletedAt(null);
    if (pomodoroRef.current) clearInterval(pomodoroRef.current);
    pomodoroRef.current = null;
    setPomodoroTaskId(null);
    setPomodoroEventId(null);
    setPomodoroSelectingTask(true);
  };

  useEffect(() => {
    if (pomodoroActive && pomodoroStartedAt) {
      const startTime = new Date(pomodoroStartedAt).getTime();
      pomodoroRef.current = setInterval(() => {
        const elapsed = Math.floor((Date.now() - startTime) / 1000);
        if (elapsed >= POMODORO_DURATION) {
          setPomodoroActive(false);
          if (pomodoroRef.current) clearInterval(pomodoroRef.current);
          pomodoroRef.current = null;
          setPomodoroSeconds(POMODORO_DURATION);
        } else {
          setPomodoroSeconds(elapsed);
        }
      }, 1000);
    }
    return () => {
      if (pomodoroRef.current) clearInterval(pomodoroRef.current);
    };
  }, [pomodoroActive, pomodoroStartedAt]);

  // Log session when timer completes
  useEffect(() => {
    if (pomodoroSeconds >= POMODORO_DURATION && pomodoroStartedAt) {
      logPomodoroSession(POMODORO_DURATION);
      setPomodoroCompletedAt(now());
    }
  }, [pomodoroSeconds]);

  const pomodoroProgress = pomodoroSeconds / POMODORO_DURATION;
  const pomodoroMinutes = Math.floor(pomodoroSeconds / 60);
  const pomodoroSecs = pomodoroSeconds % 60;
  const pomodoroComplete = pomodoroSeconds >= POMODORO_DURATION;

  const pomodoroTask = pomodoroTaskId
    ? dailyTasks.find(t => t.id === pomodoroTaskId)
      || (pomodoroEventId
        ? (() => {
            const ev = events.find(e => e.id === pomodoroEventId);
            const todo = ev?.todos?.find(t => t.id === pomodoroTaskId);
            return todo ? { id: todo.id, text: todo.text, completed: todo.completed, date: '', _isSubtask: true } : null;
          })()
        : null)
    : null;

  const pomodoroEvent = pomodoroEventId
    ? events.find(e => e.id === pomodoroEventId)
    : null;

  const pomodoroHasSelection = !!(pomodoroTask || pomodoroEvent);

  const handlePomodoroCreateTask = () => {
    if (!pomodoroNewTaskText.trim()) return;
    const ts = now();
    const newTask: DailyTask = {
      id: Math.random().toString(36).substr(2, 9),
      text: pomodoroNewTaskText.trim(),
      completed: false,
      date: getDateStr(0),
      linkedEventId: pomodoroEventId || undefined,
      createdAt: ts,
      completedAt: null,
      changes: [ts],
    };
    saveDailyTasks([...dailyTasks, newTask]);
    setPomodoroTaskId(newTask.id);
    setPomodoroNewTaskText("");
    setPomodoroSelectingTask(false);
    startPomodoro();
  };

  const handlePomodoroSelectEvent = (eventId: string) => {
    setPomodoroEventId(eventId);
    setPomodoroTaskId(null);
    // Don't auto-start — user may want to pick a subtask
  };

  const handlePomodoroSelectTask = (taskId: string) => {
    const task = dailyTasks.find(t => t.id === taskId);
    setPomodoroTaskId(taskId);
    setPomodoroEventId(task?.linkedEventId || null);
    setPomodoroSelectingTask(false);
    startPomodoro();
  };

  const handlePomodoroSelectSubtask = (eventId: string, todo: TodoItem) => {
    setPomodoroEventId(eventId);
    setPomodoroTaskId(todo.id);
    setPomodoroSelectingTask(false);
    startPomodoro();
  };

  const handlePomodoroClearSelection = () => {
    setPomodoroTaskId(null);
    setPomodoroEventId(null);
    setPomodoroSelectingTask(false);
  };

  const gardenAddTodo = () => {
    if (!gardenNewTodo.trim()) return;
    setGardenTodos(prev => [...prev, {
      id: Math.random().toString(36).substr(2, 9),
      text: gardenNewTodo.trim(),
      completed: false,
      createdAt: now(),
      completedAt: null,
    }]);
    setGardenNewTodo("");
  };

  const gardenToggleTodo = (todoId: string) => {
    setGardenTodos(prev => prev.map(t => t.id === todoId ? { ...t, completed: !t.completed, completedAt: !t.completed ? now() : null } : t));
  };

  if (!mounted) return null;

  // --- Gardening mode UI ---
  if (gardeningMode && currentGardenEvent) {
    const { daysText } = getDaysData(currentGardenEvent.dueDate);
    return (
      <div className={styles.container}>
        <div className={styles.gardenHeader}>
          <span className={styles.gardenProgress}>{gardenIndex + 1} / {gardenEvents.length}</span>
          <button className={styles.textBtn} onClick={() => setGardeningMode(false)}>Exit</button>
        </div>

        <div className={styles.gardenCard}>
          <div className={styles.gardenEventName}>{currentGardenEvent.name}</div>
          <div className={styles.gardenMeta}>
            {formatDate(currentGardenEvent.dueDate)} — {daysText}
          </div>

          {currentGardenEvent.url && (
            <a href={currentGardenEvent.url} target="_blank" rel="noopener noreferrer" className={styles.link}>
              {new URL(currentGardenEvent.url).hostname} <ExternalLink size={14} />
            </a>
          )}

          <div className={styles.gardenField}>
            <textarea
              ref={gardenDescRef}
              className={styles.gardenTextarea}
              placeholder="Description..."
              value={gardenDesc}
              onChange={e => setGardenDesc(e.target.value)}
              onInput={e => fitTextarea(e.currentTarget)}
            />
          </div>

          <div className={styles.gardenField}>
            <input
              type="text"
              className={styles.gardenInput}
              placeholder="Next Action"
              value={gardenNextAction}
              onChange={e => setGardenNextAction(e.target.value)}
            />
          </div>

          <div className={styles.gardenField}>
            <div className={styles.todoListTitle}>Tasks</div>
            {gardenTodos.filter(t => !t.archivedAt).map(todo => (
              <div key={todo.id} className={styles.todoItem} onClick={() => gardenToggleTodo(todo.id)}>
                <input type="checkbox" checked={todo.completed} readOnly className={styles.checkbox} />
                <span className={todo.completed ? styles.completedTodo : ""}>{todo.text}</span>
              </div>
            ))}
            <div className={styles.addTodoRow}>
              <input
                type="text"
                placeholder="Add item..."
                value={gardenNewTodo}
                onChange={e => setGardenNewTodo(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); gardenAddTodo(); } }}
                className={styles.todoInput}
              />
              <button type="button" onClick={gardenAddTodo} className={styles.addTodoBtn}>Add</button>
            </div>
          </div>

          {(currentGardenEvent.tags || []).length > 0 && (
            <div className={styles.itemTags}>
              {(currentGardenEvent.tags || []).map(tag => (
                <span key={tag} className={`${styles.tagLabel} ${styles[`tag-${tag}`]}`}>#{tag}</span>
              ))}
            </div>
          )}
        </div>

        <div className={styles.gardenActions}>
          <button className={styles.textBtn} onClick={gardenSkip}>Skip</button>
          <button className={styles.gardenSaveBtn} onClick={gardenSaveAndNext}>
            {gardenIndex + 1 >= gardenEvents.length ? "Save & Finish" : "Save & Next"}
          </button>
        </div>
      </div>
    );
  }

  // --- Main UI ---
  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <div className={styles.headerTitle}>
          <div className={styles.currentDate}>
            {TODAY.toLocaleDateString("en-US", { weekday: 'long', month: 'long', day: 'numeric' })}
          </div>
        </div>
        <div className={styles.headerStatus}>
          {persistFailing && <span className={styles.persistWarning}>Local only — server not saving</span>}
          {syncStatus && <span className={styles.syncStatus}>{syncStatus}</span>}
        </div>
        <div className={styles.headerActions}>
          <button className={`${styles.textBtn} ${needsLogin && canSignIn ? '' : styles.syncStealth}`} onClick={() => handleSync()} disabled={syncing}>
            {syncing ? 'Syncing…' : 'Sync'}
          </button>
          <button className={styles.textBtn} onClick={toggleTheme}>
            {theme === 'light' ? 'Night' : 'Day'}
          </button>
          <button className={styles.textBtn} onClick={() => setShowFilters(!showFilters)}>
            Filter
          </button>
        </div>
      </div>

      {mounted && canSignIn && needsLogin && !syncPromptDismissed && (
        <div className={styles.syncPrompt} role="status">
          <span>Sign in once on this device to turn on hourly syncing.</span>
          <button className={styles.textBtn} onClick={() => handleSync()} disabled={syncing}>
            {syncing ? 'Syncing…' : 'Sign in & sync'}
          </button>
          <button className={styles.textBtn} onClick={() => setSyncPromptDismissed(true)}>Later</button>
        </div>
      )}

      <AnimatePresence>
        {showFilters && (
          <motion.div
            className={styles.filterBar}
            initial={{ height: 0, opacity: 0, marginBottom: 0 }}
            animate={{ height: "auto", opacity: 1, marginBottom: "2rem" }}
            exit={{ height: 0, opacity: 0, marginBottom: 0 }}
            style={{ overflow: "hidden" }}
          >
            {AVAILABLE_TAGS.map(tag => (
              <button
                key={tag}
                className={`${styles.filterBtn} ${activeFilters.includes(tag) ? styles.filterActive : ""} ${styles[`tag-${tag}`]}`}
                onClick={() => handleToggleFilter(tag)}
                style={{ opacity: activeFilters.length > 0 && !activeFilters.includes(tag) ? 0.3 : 1 }}
              >
                {tag}
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>

      {/* In board mode the form is lifted above the board; otherwise the wrapper is display: contents. */}
      <div className={boardMode && (isAdding || editingId) ? boardStyles.editLayer : boardStyles.editLayerEmpty}>
      <AnimatePresence>
        {(isAdding || editingId) && (
          <motion.form
            className={styles.addForm}
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            onSubmit={handleSave}
          >
            <div className={styles.formHeader}>{editingId ? "Edit Horizon" : "New Horizon"}</div>
            <input type="text" placeholder="Horizon Name" value={formData.name} onChange={(e) => setFormData({...formData, name: e.target.value})} className={styles.input} required />
            <input type="date" value={formData.dueDate} onChange={(e) => setFormData({...formData, dueDate: e.target.value})} className={styles.input} required />

            <label className={styles.recurrenceToggle}>
              <input
                type="checkbox"
                checked={formData.isRecurring}
                onChange={(e) => setFormData({
                  ...formData,
                  isRecurring: e.target.checked,
                  openDate: e.target.checked && !formData.openDate ? formData.dueDate : formData.openDate,
                })}
              />
              Recurring opportunity
            </label>
            {formData.isRecurring && (
              <div className={styles.recurrenceFields}>
                <label className={styles.recurrenceLabel}>Opens (deadline above is the due date)</label>
                <input type="date" value={formData.openDate} onChange={(e) => setFormData({...formData, openDate: e.target.value})} className={styles.input} />
                <label className={styles.recurrenceLabel}>Surface this many days before it opens</label>
                <input type="number" min={0} value={formData.leadDays} onChange={(e) => setFormData({...formData, leadDays: Number(e.target.value)})} className={styles.input} />
                <input type="text" placeholder="Eligibility note (optional)" value={formData.eligibilityNote} onChange={(e) => setFormData({...formData, eligibilityNote: e.target.value})} className={styles.input} />
                <div className={styles.tagSelector}>
                  <button type="button" className={`${styles.tagButton} ${formData.dateStatus === 'provisional' ? styles.tagActive : ""}`} onClick={() => setFormData({...formData, dateStatus: 'provisional'})}>provisional (guess)</button>
                  <button type="button" className={`${styles.tagButton} ${formData.dateStatus === 'confirmed' ? styles.tagActive : ""}`} onClick={() => setFormData({...formData, dateStatus: 'confirmed'})}>confirmed</button>
                </div>
              </div>
            )}

            <input type="url" placeholder="Website (optional)" value={formData.url} onChange={(e) => setFormData({...formData, url: e.target.value})} className={styles.input} />
            <input type="text" placeholder="Next action… e.g. Send PDF to PurePrint" value={formData.nextAction} onChange={(e) => setFormData({...formData, nextAction: e.target.value})} className={styles.input} />
            <textarea ref={formDescRef} placeholder="Description" value={formData.description} onChange={(e) => setFormData({...formData, description: e.target.value})} onInput={(e) => fitTextarea(e.currentTarget)} className={styles.textarea} />

            <div className={styles.todoSection}>
              <div className={styles.todoHeader}>To-do List</div>
              {formData.todos.filter(t => !t.archivedAt).map(todo => (
                <div key={todo.id} className={styles.todoFormItem}>
                  <span>{todo.text}</span>
                  <button type="button" onClick={() => handleRemoveTodo(todo.id)} className={styles.removeTodoBtn} title="Archive"><X size={14} /></button>
                </div>
              ))}
              {formData.todos.some(t => t.archivedAt) && (
                <div className={styles.archivedGroup}>
                  <div className={styles.foldHeader} onClick={() => setShowArchivedTodos(v => !v)}>
                    {showArchivedTodos ? '▾' : '▸'} Archived ({formData.todos.filter(t => t.archivedAt).length})
                  </div>
                  {showArchivedTodos && formData.todos.filter(t => t.archivedAt).map(todo => (
                    <div key={todo.id} className={styles.archivedRow}>
                      <span className={`${styles.archivedText} ${todo.completed ? styles.completedTodo : ''}`}>{todo.text}</span>
                      <span>
                        {todoConfirmDeleteId === todo.id ? (
                          <>
                            <button type="button" className={styles.rheiScheduleToggle} onClick={() => handlePurgeTodo(todo.id)}>Confirm delete forever</button>
                            <button type="button" className={styles.rheiScheduleToggle} onClick={() => setTodoConfirmDeleteId(null)}>Cancel</button>
                          </>
                        ) : (
                          <>
                            <button type="button" className={styles.rheiScheduleToggle} onClick={() => handleRestoreTodo(todo.id)}>Restore</button>
                            <button type="button" className={styles.rheiScheduleToggle} onClick={() => setTodoConfirmDeleteId(todo.id)}>Delete permanently</button>
                          </>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              <div className={styles.addTodoRow}>
                <input
                  type="text"
                  placeholder="Add item..."
                  value={newTodoText}
                  onChange={(e) => setNewTodoText(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleAddTodo(); } }}
                  className={styles.todoInput}
                />
                <button type="button" onClick={handleAddTodo} className={styles.addTodoBtn}>Add</button>
              </div>
            </div>

            <div className={styles.tagSelector}>
              {AVAILABLE_TAGS.map(tag => (
                <button
                  key={tag}
                  type="button"
                  className={`${styles.tagButton} ${formData.tags.includes(tag) ? styles.tagActive : ""} ${styles[`tag-${tag}`]}`}
                  onClick={() => handleToggleFormTag(tag)}
                >
                  {tag}
                </button>
              ))}
            </div>
            <div className={styles.formActions}>
              <button type="button" onClick={resetForm} className={styles.cancelButton}>Cancel</button>
              <button type="submit" className={styles.submitButton}>{editingId ? "Update" : "Add"}</button>
            </div>
          </motion.form>
        )}
      </AnimatePresence>
      </div>

      {/* Pomodoro Section */}
      <div className={styles.pomodoroSection}>
        <div className={styles.pomodoroTimeline}>
          <div className={`${styles.pomodoroTrack} ${pomodoroActive ? styles.pomodoroTrackActive : ''}`}>
            <div
              className={`${styles.pomodoroFill} ${pomodoroComplete ? styles.pomodoroComplete : ''} ${pomodoroActive ? styles.pomodoroFillActive : ''}`}
              style={{ width: `${pomodoroProgress * 100}%` }}
            />
            {pomodoroActive && !pomodoroComplete && (
              <div
                className={styles.pomodoroMarker}
                style={{ left: `${pomodoroProgress * 100}%` }}
              />
            )}
          </div>
          {/* 5-minute tick marks */}
          <div className={styles.pomodoroTicks}>
            {[5, 10, 15, 20, 25, 30].map(m => (
              <div key={m} className={styles.pomodoroTick} style={{ left: `${(m / 35) * 100}%` }} />
            ))}
          </div>
        </div>

        <div className={styles.pomodoroHeader}>
          <span className={styles.pomodoroTitle}>
            Pomodoro
            <span className={styles.pomodoroDuration}>
              {' '}{String(pomodoroMinutes).padStart(2, '0')}:{String(pomodoroSecs).padStart(2, '0')} / 35:00
            </span>
            {pomodoroComplete && pomodoroCompletedAt && (
              <span className={styles.pomodoroCompletedAt}>
                {' '}Completed at {new Date(pomodoroCompletedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
              </span>
            )}
          </span>
          <div className={styles.pomodoroControls}>
            {!pomodoroActive && !pomodoroComplete && (
              <button className={styles.textBtn} onClick={startPomodoro}>
                {pomodoroSeconds > 0 ? 'Resume' : 'Start'}
              </button>
            )}
            {pomodoroComplete && (
              <button className={styles.textBtn} onClick={completePomodoro}>
                Reset
              </button>
            )}
            {(pomodoroSeconds > 0 && !pomodoroComplete) && (
              <button className={styles.textBtn} onClick={completePomodoro}>
                Completed
              </button>
            )}
            {(pomodoroActive || (pomodoroSeconds > 0 && !pomodoroComplete)) && (
              <button className={styles.textBtn} onClick={postponePomodoro}>
                Postponed
              </button>
            )}
            {(pomodoroActive || (pomodoroSeconds > 0 && !pomodoroComplete)) && (
              <button className={styles.textBtn} onClick={freshPomodoro}>
                Fresh
              </button>
            )}
            <button
              className={`${styles.textBtn} ${pomodoroSelectingTask ? styles.pomodoroSelectActive : ''}`}
              onClick={newPomodoro}
            >
              New
            </button>
          </div>
        </div>

        {(pomodoroTask || pomodoroEvent) && (
          <div className={styles.pomodoroTaskLabel}>
            {pomodoroEvent && <span className={styles.pomodoroEventName}>{pomodoroEvent.name}</span>}
            {pomodoroEvent && pomodoroTask && <span className={styles.pomodoroLabelSep}> — </span>}
            {pomodoroTask && <span>{pomodoroTask.text}</span>}
          </div>
        )}

        <AnimatePresence>
          {pomodoroSelectingTask && (
            <motion.div
              className={styles.pomodoroTaskList}
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              style={{ overflow: 'hidden' }}
            >
              {pomodoroHasSelection && (
                <button
                  className={styles.pomodoroTaskOption}
                  onClick={handlePomodoroClearSelection}
                >
                  Clear selection
                </button>
              )}

              {dailyView.incompleteTasks.length > 0 && (
                <div className={styles.pomodoroGroupLabel}>Today&apos;s tasks</div>
              )}
              {dailyView.incompleteTasks.map(task => (
                <button
                  key={task.id}
                  className={`${styles.pomodoroTaskOption} ${task.id === pomodoroTaskId ? styles.pomodoroTaskSelected : ''}`}
                  onClick={() => handlePomodoroSelectTask(task.id)}
                >
                  {task.text}
                </button>
              ))}

              <div className={styles.pomodoroGroupLabel}>New task</div>
              <div className={styles.pomodoroCreateRow}>
                <input
                  type="text"
                  className={styles.pomodoroCreateInput}
                  placeholder="Create a task..."
                  value={pomodoroNewTaskText}
                  onChange={e => setPomodoroNewTaskText(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') handlePomodoroCreateTask(); }}
                />
                {pomodoroNewTaskText.trim() && (
                  <button className={styles.textBtn} onClick={handlePomodoroCreateTask}>Add</button>
                )}
              </div>

              <div className={styles.pomodoroGroupLabel}>Projects</div>
              {activeEvents.map(ev => (
                <div key={ev.id}>
                  <button
                    className={`${styles.pomodoroTaskOption} ${ev.id === pomodoroEventId ? styles.pomodoroTaskSelected : ''}`}
                    onClick={() => handlePomodoroSelectEvent(ev.id)}
                  >
                    {ev.name}
                  </button>
                  {ev.id === pomodoroEventId && (ev.todos || []).filter(t => !t.completed && !t.archivedAt).length > 0 && (
                    <div className={styles.pomodoroSubtasks}>
                      {(ev.todos || []).filter(t => !t.completed && !t.archivedAt).map(todo => (
                        <button
                          key={todo.id}
                          className={`${styles.pomodoroTaskOption} ${styles.pomodoroSubtaskOption} ${pomodoroTaskId === todo.id ? styles.pomodoroTaskSelected : ''}`}
                          onClick={() => handlePomodoroSelectSubtask(ev.id, todo)}
                        >
                          {todo.text}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      <div className={styles.dailyTasksSection}>
        <div className={styles.dateNav}>
          <button
            className={`${styles.dateNavBtn} ${dailyDateTab === 'yesterday' ? styles.dateNavActive : ''}`}
            onClick={() => setDailyDateTab('yesterday')}
          >
            Yesterday
          </button>
          <button
            className={`${styles.dateNavBtn} ${dailyDateTab === 'today' ? styles.dateNavActive : ''}`}
            onClick={() => setDailyDateTab('today')}
          >
            Today
          </button>
          <button
            className={`${styles.dateNavBtn} ${dailyDateTab === 'tomorrow' ? styles.dateNavActive : ''}`}
            onClick={() => setDailyDateTab('tomorrow')}
          >
            Tomorrow
          </button>
          <button
            className={`${styles.dateNavBtn} ${dailyDateTab === 'rhei' ? styles.dateNavActive : ''}`}
            onClick={() => setDailyDateTab('rhei')}
          >
            Repeating
          </button>
        </div>

        {dailyDateTab === 'rhei' ? (
          <>
            <input
              type="text"
              className={styles.dailyTaskInput}
              placeholder="Add a recurring task..."
              value={newRheiText}
              onChange={e => setNewRheiText(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !showRheiScheduleEditor) handleAddRheiItem(); }}
            />
            {newRheiText.trim() && (
              <button className={styles.rheiScheduleToggle} onClick={() => {
                const next = !showRheiScheduleEditor;
                setShowRheiScheduleEditor(next);
                if (next && rheiCreateSchedule.length === 0) setRheiCreateSchedule([{ text: '', days: [] }]);
              }}>
                {showRheiScheduleEditor ? 'hide schedule' : '+ add schedule'}
              </button>
            )}
            {showRheiScheduleEditor && (
              <div className={styles.rheiScheduleEditor}>
                {rheiCreateSchedule.map((st, idx) => (
                  <div key={idx} className={styles.rheiScheduleRow}>
                    <input
                      type="text"
                      className={styles.rheiScheduleInput}
                      placeholder="Task name..."
                      value={st.text}
                      onChange={e => {
                        const updated = [...rheiCreateSchedule];
                        updated[idx] = { ...st, text: e.target.value };
                        setRheiCreateSchedule(updated);
                      }}
                    />
                    <div className={styles.dayToggles}>
                      {['S','M','T','W','T','F','S'].map((label, dayIdx) => (
                        <button
                          key={dayIdx}
                          className={`${styles.dayToggle} ${st.days.includes(dayIdx) ? styles.dayToggleActive : ''}`}
                          onClick={() => {
                            const updated = [...rheiCreateSchedule];
                            const days = st.days.includes(dayIdx) ? st.days.filter(d => d !== dayIdx) : [...st.days, dayIdx];
                            updated[idx] = { ...st, days };
                            setRheiCreateSchedule(updated);
                          }}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <button className={styles.taskActionBtn} onClick={() => setRheiCreateSchedule(rheiCreateSchedule.filter((_, i) => i !== idx))}>
                      <X size={12} />
                    </button>
                  </div>
                ))}
                <button className={styles.rheiScheduleToggle} onClick={() => setRheiCreateSchedule([...rheiCreateSchedule, { text: '', days: [] }])}>
                  + add task
                </button>
                <button className={styles.rheiScheduleSave} onClick={handleAddRheiItem}>
                  Create
                </button>
              </div>
            )}
            <AnimatePresence mode="popLayout">
              {rheiItems.filter(r => !r.deletedAt && !r.archivedAt).map(item => (
                <motion.div
                  key={item.id}
                  className={styles.taskRow}
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  layout="position"
                  transition={{ layout: { duration: 0.2 }, opacity: { duration: 0.15 } }}
                >
                  {editingRheiId === item.id ? (
                    <div className={styles.rheiEditForm}>
                      <input
                        type="text"
                        className={styles.dailyTaskInput}
                        value={rheiFormText}
                        onChange={e => setRheiFormText(e.target.value)}
                        autoFocus
                      />
                      {rheiEditSchedule.map((st, idx) => (
                        <div key={idx} className={styles.rheiScheduleRow}>
                          <input
                            type="text"
                            className={styles.rheiScheduleInput}
                            placeholder="Task name..."
                            value={st.text}
                            onChange={e => {
                              const updated = [...rheiEditSchedule];
                              updated[idx] = { ...st, text: e.target.value };
                              setRheiEditSchedule(updated);
                            }}
                          />
                          <div className={styles.dayToggles}>
                            {['S','M','T','W','T','F','S'].map((label, dayIdx) => (
                              <button
                                key={dayIdx}
                                className={`${styles.dayToggle} ${st.days.includes(dayIdx) ? styles.dayToggleActive : ''}`}
                                onClick={() => {
                                  const updated = [...rheiEditSchedule];
                                  const days = st.days.includes(dayIdx) ? st.days.filter(d => d !== dayIdx) : [...st.days, dayIdx];
                                  updated[idx] = { ...st, days };
                                  setRheiEditSchedule(updated);
                                }}
                              >
                                {label}
                              </button>
                            ))}
                          </div>
                          <button className={styles.taskActionBtn} onClick={() => setRheiEditSchedule(rheiEditSchedule.filter((_, i) => i !== idx))}>
                            <X size={12} />
                          </button>
                        </div>
                      ))}
                      <div className={styles.rheiEditActions}>
                        <button className={styles.rheiScheduleToggle} onClick={() => setRheiEditSchedule([...rheiEditSchedule, { text: '', days: [] }])}>
                          + add task
                        </button>
                        <div>
                          <button className={styles.rheiScheduleToggle} onClick={() => { handleArchiveRheiItem(item.id); setEditingRheiId(null); setRheiFormText(""); setRheiEditSchedule([]); }}>Archive</button>
                          <button className={styles.rheiScheduleSave} onClick={handleSaveRheiEdit}>Save</button>
                          <button className={styles.rheiScheduleToggle} onClick={() => { setEditingRheiId(null); setRheiFormText(""); setRheiEditSchedule([]); setRheiConfirmDeleteId(null); }}>Cancel</button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div
                        className={`${styles.taskContent} ${styles.rheiItem}`}
                        onClick={() => handleToggleRheiEngagement(item.id)}
                      >
                        <div className={`${styles.taskText} ${isRheiEngagedTodayEffective(item.id) ? styles.rheiItemActive : ''}`}>
                          {item.text}
                          {item.scheduledTasks && item.scheduledTasks.length > 0 && <Calendar size={12} className={styles.rheiScheduledIcon} />}
                        </div>
                      </div>
                      <div className={styles.taskActions}>
                        <button className={styles.taskActionBtn} onClick={() => startEditingRhei(item)}>
                          <Edit2 size={14} />
                        </button>
                      </div>
                    </>
                  )}
                  {isRheiEngagedTodayEffective(item.id) && editingRheiId !== item.id && (() => {
                    const existingTasks = dailyTasks.filter(t => t.rheiItemId === item.id && t.date === todayStr && t.text !== item.text && !t.rheiShadow && !t.deletedAt);
                    const isPending = pendingRheiState[item.id] === true && !isRheiEngagedToday(item.id);
                    const todayDay = new Date().getDay();
                    const previewScheduled = isPending && item.scheduledTasks
                      ? item.scheduledTasks
                          .filter(st => st.days.includes(todayDay))
                          .filter(st => !existingTasks.some(t => t.text === `${item.text} - ${st.text}`))
                          .map(st => ({ stText: st.text, fullText: `${item.text} - ${st.text}` }))
                      : [];
                    return (
                      <div className={styles.rheiAddenda}>
                        {existingTasks.map(task => (
                          <div key={task.id} className={styles.rheiAddendumRow}>
                            <input
                              type="checkbox"
                              checked={task.completed}
                              onChange={() => handleToggleDailyTask(task.id)}
                              className={styles.taskCheckbox}
                            />
                            <span
                              className={`${styles.rheiAddendumText} ${task.completed ? styles.taskTextCompleted : ''}`}
                              onClick={() => handleToggleDailyTask(task.id)}
                              style={{ cursor: 'pointer' }}
                            >
                              {task.text.replace(`${item.text} - `, '')}
                            </span>
                            <button className={styles.taskActionBtn} onClick={() => deleteDailyTaskWithUndo(task)}>
                              <X size={14} />
                            </button>
                          </div>
                        ))}
                        {previewScheduled.map(p => (
                          <div key={`__preview_${p.stText}`} className={styles.rheiAddendumRow} style={{ opacity: 0.4 }}>
                            <input type="checkbox" checked={false} readOnly className={styles.taskCheckbox} />
                            <span className={styles.rheiAddendumText}>{p.stText}</span>
                          </div>
                        ))}
                        <input
                          type="text"
                          className={styles.rheiAddendumInput}
                          placeholder="Add sub-task..."
                          value={rheiAddendumText[item.id] || ''}
                          onChange={e => setRheiAddendumText(prev => ({ ...prev, [item.id]: e.target.value }))}
                          onKeyDown={e => { if (e.key === 'Enter') handleAddRheiAddendum(item.id); }}
                          onClick={e => e.stopPropagation()}
                        />
                      </div>
                    );
                  })()}
                </motion.div>
              ))}
            </AnimatePresence>
            {(() => {
              const archived = rheiItems.filter(r => !r.deletedAt && r.archivedAt);
              if (archived.length === 0) return null;
              return (
                <div className={styles.archivedGroup}>
                  <h3 className={styles.foldHeader} onClick={() => setShowArchivedRhei(v => !v)}>
                    {showArchivedRhei ? '▾' : '▸'} Archived ({archived.length})
                  </h3>
                  {showArchivedRhei && archived.map(item => {
                    const lastEngaged = item.engagements
                      .filter(e => !e.removedAt)
                      .map(e => e.date)
                      .sort()
                      .pop();
                    return (
                      <div key={item.id} className={styles.archivedRow}>
                        <span className={styles.archivedText}>
                          {item.text}
                          <span className={styles.archivedMeta}>{lastEngaged ? ` · last ${lastEngaged}` : ' · never engaged'}</span>
                        </span>
                        <span>
                          {rheiConfirmDeleteId === item.id ? (
                            <>
                              <button className={styles.rheiScheduleToggle} onClick={() => { handleDeleteRheiItem(item.id); setRheiConfirmDeleteId(null); }}>Confirm delete forever</button>
                              <button className={styles.rheiScheduleToggle} onClick={() => setRheiConfirmDeleteId(null)}>Cancel</button>
                            </>
                          ) : (
                            <>
                              <button className={styles.rheiScheduleToggle} onClick={() => handleRestoreRheiItem(item.id)}>Restore</button>
                              <button className={styles.rheiScheduleToggle} onClick={() => setRheiConfirmDeleteId(item.id)}>Delete permanently</button>
                            </>
                          )}
                        </span>
                      </div>
                    );
                  })}
                </div>
              );
            })()}
          </>
        ) : (
        <>
        <input
          type="text"
          className={styles.dailyTaskInput}
          placeholder="Add a task..."
          value={newDailyTaskText}
          onChange={e => setNewDailyTaskText(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') handleAddDailyTask(); }}
        />

        {(() => {
          const { incompleteTasks, carriedTasks, allCompleted } = dailyView;
          const completedTasks = hideCompletedTasks ? [] : allCompleted;
          const renderTask = (task: DailyTask) => (
            <motion.div
              key={task.id}
              className={styles.taskRow}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              layout="position"
              transition={{ layout: { duration: 0.2 }, opacity: { duration: 0.15 } }}
            >
              <input
                type="checkbox"
                checked={task.completed}
                onChange={() => handleToggleDailyTask(task.id)}
                className={styles.taskCheckbox}
              />
              <div className={styles.taskContent} onClick={() => handleToggleDailyTask(task.id)}>
                <div className={`${styles.taskText} ${task.completed ? styles.taskTextCompleted : ""}`}>
                  {task.text}
                </div>
                {task.linkedEventId && (
                  <div className={styles.taskLinkedEvent}>
                    {events.find(e => e.id === task.linkedEventId)?.name}
                  </div>
                )}
              </div>
              <div className={styles.taskActions}>
                <div className={styles.linkDropdownWrapper}>
                  <button
                    className={styles.taskActionBtn}
                    onClick={() => setLinkingTaskId(linkingTaskId === task.id ? null : task.id)}
                  >
                    <Link2 size={14} />
                  </button>
                  {linkingTaskId === task.id && (
                    <div className={styles.linkDropdown}>
                      {task.linkedEventId && (
                        <button className={styles.linkDropdownItem} onClick={() => handleLinkDailyTask(task.id, undefined)}>
                          Remove link
                        </button>
                      )}
                      {activeEvents.map(ev => (
                        <button key={ev.id} className={styles.linkDropdownItem} onClick={() => handleLinkDailyTask(task.id, ev.id)}>
                          {ev.name}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <button className={styles.taskActionBtn} onClick={() => deleteDailyTaskWithUndo(task)}>
                  <X size={14} />
                </button>
              </div>
            </motion.div>
          );
          // Carried-forward records: shown as a dimmed, non-interactive trace of
          // what moved on, not an actionable task.
          const renderCarried = (task: DailyTask) => (
            <motion.div
              key={task.id}
              className={`${styles.taskRow} ${styles.taskCarried}`}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              layout="position"
              transition={{ layout: { duration: 0.2 }, opacity: { duration: 0.15 } }}
            >
              <div className={styles.taskContent}>
                <div className={styles.taskText}>{task.text}</div>
                {task.linkedEventId && (
                  <div className={styles.taskLinkedEvent}>
                    {events.find(e => e.id === task.linkedEventId)?.name}
                  </div>
                )}
              </div>
              <span className={styles.taskCarriedTag}>carried forward</span>
            </motion.div>
          );
          return (
            <>
              <AnimatePresence mode="popLayout">
                {incompleteTasks.map(renderTask)}
              </AnimatePresence>
              <AnimatePresence mode="popLayout">
                {carriedTasks.map(renderCarried)}
              </AnimatePresence>
              {allCompleted.length > 0 && (
                <div
                  className={styles.completedHeader}
                  onClick={() => setHideCompletedTasks(!hideCompletedTasks)}
                >
                  <span>Completed</span>
                  <span className={styles.completedToggle}>{hideCompletedTasks ? '|' : '–'}</span>
                </div>
              )}
              <AnimatePresence mode="popLayout">
                {completedTasks.map(renderTask)}
              </AnimatePresence>
            </>
          );
        })()}

        {dailyDateTab === 'today' && uncheckedPrior.length > 0 && (
          <button className={styles.carryForward} onClick={handleCarryForward}>
            Carry forward {uncheckedPrior.length} unchecked task{uncheckedPrior.length !== 1 ? 's' : ''}
          </button>
        )}
        </>
        )}
      </div>

      <div className={styles.tabs}>
        <button
          className={`${styles.tabBtn} ${currentTab === 'ongoing' ? styles.tabActive : ""}`}
          onClick={() => setCurrentTab('ongoing')}
        >
          On-going
        </button>
        <button
          className={`${styles.tabBtn} ${currentTab === 'archive' ? styles.tabActive : ""}`}
          onClick={() => setCurrentTab('archive')}
        >
          Archive
        </button>
        <button
          className={`${styles.tabBtn} ${styles.tabActive}`}
          onClick={() => { setIsAdding(!isAdding); setEditingId(null); }}
        >
          {isAdding ? '×' : 'New'}
        </button>
        <button
          className={`${styles.tabBtn} ${styles.tabActive}`}
          onClick={() => { minimizedLockedRef.current = !minimizedLockedRef.current; setMinimized(minimizedLockedRef.current); }}
        >
          {minimized ? 'Unfold' : 'Fold'}
        </button>
      </div>

      <div className={styles.list} onTouchStart={onListTouchStart} onTouchEnd={onListTouchEnd}>
        {currentTab === 'ongoing' && (
          <>
            {renderSection("Over The Horizon", groupedEvents.overTheHorizon, expandedIds, toggleExpand, startEdit, toggleTodoCompletion, handleStatusChange, handleNextActionChange, handleDelete, handleStarToggle, showNextActions, handleConfirmDates, handlePromoteTodo, isTodoPromotedTodayEffective, handleQuickAddTodo)}
            {renderSection("Short Horizon", groupedEvents.thisWeek, expandedIds, toggleExpand, startEdit, toggleTodoCompletion, handleStatusChange, handleNextActionChange, handleDelete, handleStarToggle, showNextActions, handleConfirmDates, handlePromoteTodo, isTodoPromotedTodayEffective, handleQuickAddTodo)}
            {groupedEvents.later.length > 0 && (
              <div className={styles.section}>
                <h3 className={styles.foldHeader} onClick={() => { minimizedLockedRef.current = !minimizedLockedRef.current; setMinimized(minimizedLockedRef.current); }}>
                  {minimized ? '▸' : '▾'} Horizon ({groupedEvents.later.length})
                </h3>
                {!minimized && renderSection("", groupedEvents.later, expandedIds, toggleExpand, startEdit, toggleTodoCompletion, handleStatusChange, handleNextActionChange, handleDelete, handleStarToggle, showNextActions, handleConfirmDates, handlePromoteTodo, isTodoPromotedTodayEffective, handleQuickAddTodo)}
              </div>
            )}
            {groupedEvents.longHorizon.length > 0 && (
              <div className={styles.section}>
                <h3 className={styles.foldHeader} onClick={() => setShowLongHorizon(v => !v)}>
                  {showLongHorizon ? '▾' : '▸'} Long Horizon ({groupedEvents.longHorizon.length})
                </h3>
                {showLongHorizon && renderSection("", groupedEvents.longHorizon, expandedIds, toggleExpand, startEdit, toggleTodoCompletion, handleStatusChange, handleNextActionChange, handleDelete, handleStarToggle, showNextActions, handleConfirmDates, handlePromoteTodo, isTodoPromotedTodayEffective, handleQuickAddTodo)}
              </div>
            )}
            {groupedEvents.watching.length > 0 && (
              <div className={styles.section}>
                <h3 className={styles.foldHeader} onClick={() => setShowWatching(v => !v)}>
                  {showWatching ? '▾' : '▸'} Watching ({groupedEvents.watching.length})
                </h3>
                {showWatching && renderSection("", groupedEvents.watching, expandedIds, toggleExpand, startEdit, toggleTodoCompletion, handleStatusChange, handleNextActionChange, handleDelete, handleStarToggle, showNextActions, handleConfirmDates, handlePromoteTodo, isTodoPromotedTodayEffective, handleQuickAddTodo)}
              </div>
            )}
          </>
        )}
        {currentTab === 'archive' && (
          // No section header — the Archive tab itself is the label.
          renderSection("", groupedEvents.archived, expandedIds, toggleExpand, startEdit, toggleTodoCompletion, handleStatusChange, handleNextActionChange, handleDelete, handleStarToggle, showNextActions, handleConfirmDates, handlePromoteTodo, isTodoPromotedTodayEffective, handleQuickAddTodo)
        )}
        {activeFilters.length > 0 && filteredEvents.length === 0 && <div className={styles.empty}>No matching horizons</div>}
      </div>

      {undoDelete && (
        <div className={styles.undoBar} role="status">
          <span className={styles.undoBarText}>Deleted &ldquo;{undoDelete.text}&rdquo;</span>
          <button className={styles.undoBarButton} onClick={handleUndoDelete}>Undo</button>
        </div>
      )}

      <div className={styles.bottomButtons}>
        {(() => {
          const exercise = findWorkoutItem(rheiItems);
          const isMarked = exercise
            ? isRheiEngagedTodayEffective(exercise.id)
            : workedOutFallback === todayStr;
          const handleClick = () => {
            if (exercise) handleToggleRheiEngagement(exercise.id);
            else setWorkedOutFallback(prev => prev === todayStr ? null : todayStr);
          };
          return (
            <button
              className={styles.gardenButton}
              onClick={handleClick}
              style={isMarked ? { textDecoration: 'line-through' } : undefined}
            >
              Worked Out
            </button>
          );
        })()}
        <button className={styles.gardenButton} onClick={() => setForceMajeurePrompt(!forceMajeurePrompt)} style={pomodoroSessions.some(s => s.outcome === 'forceMajeure' && isLocalDate(s.completedAt, todayStr)) ? { textDecoration: 'line-through' } : undefined}>
          Force Majeure
        </button>
        {forceMajeurePrompt && (
          <div className={styles.forceMajeureInput}>
            <input
              type="text"
              placeholder="Reason (e.g. Spring Break, Sick...)"
              value={forceMajeureReason}
              list="fm-reasons"
              onChange={e => setForceMajeureReason(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && forceMajeureReason.trim()) forceMajeurePomodoro(forceMajeureReason.trim()); }}
              autoFocus
            />
            <datalist id="fm-reasons">
              {Array.from(new Set(pomodoroSessions.filter(s => s.forceMajeureReason).map(s => s.forceMajeureReason!))).map(r => (
                <option key={r} value={r} />
              ))}
            </datalist>
          </div>
        )}
        {gardenEvents.length > 0 && (
          <button className={styles.gardenButton} onClick={startGardening} style={gardenEvents.every(ev => isLocalDate(ev.gardenedAt, todayStr)) ? { textDecoration: 'line-through' } : undefined}>
            Garden
          </button>
        )}
      </div>

      {boardMode && (() => {
        const column = (key: string, title: string, items: EventItem[]) => ({
          key,
          title,
          count: items.length,
          content: renderSection(title, items, expandedIds, toggleExpand, startEdit, toggleTodoCompletion, handleStatusChange, handleNextActionChange, handleDelete, handleStarToggle, showNextActions, handleConfirmDates, handlePromoteTodo, isTodoPromotedTodayEffective, handleQuickAddTodo,
            { hideTitle: true, onOpenFolder: isPC ? openEventFolder : undefined }),
        });
        const columns = [
          column('oth', 'Over The Horizon', groupedEvents.overTheHorizon),
          column('short', 'Short Horizon', groupedEvents.thisWeek),
          column('horizon', 'Horizon', groupedEvents.later),
          column('long', 'Long Horizon', groupedEvents.longHorizon),
          column('watching', 'Watching', groupedEvents.watching),
          ...(showBoardArchive ? [column('archive', 'Archive', groupedEvents.archived)] : []),
        ];
        return (
          <HorizonBoard
            dateLabel={TODAY.toLocaleDateString("en-US", { weekday: 'long', month: 'long', day: 'numeric' })}
            columns={columns}
            themeLabel={theme === 'light' ? 'Night' : 'Day'}
            onToggleTheme={toggleTheme}
            onNew={() => { setEditingId(null); setIsAdding(true); }}
            archiveShown={showBoardArchive}
            onToggleArchive={() => setShowBoardArchive(v => !v)}
            onClose={closeBoard}
            escBlocked={isAdding || !!editingId}
            initialColumnKey={boardStartKey}
          />
        );
      })()}
    </div>
  );
}

function renderSection(
  title: string,
  items: EventItem[],
  expandedIds: string[],
  onToggle: (id: string) => void,
  onEdit: (e: React.MouseEvent, ev: EventItem) => void,
  onToggleTodo: (eventId: string, todoId: string) => void,
  onStatusChange: (eventId: string, status: 'active' | 'completed' | 'incomplete', note?: string) => void,
  onNextActionChange: (eventId: string, nextAction: string) => void,
  onDelete: (eventId: string) => void,
  onStarToggle: (eventId: string) => void,
  showNextActions: boolean = false,
  onConfirmDates: (eventId: string) => void = () => {},
  onPromoteTodo: (eventId: string, todo: TodoItem) => void = () => {},
  isTodoPromoted: (todoId: string) => boolean = () => false,
  onQuickAddTodo: (eventId: string, text: string) => void = () => {},
  opts: { hideTitle?: boolean; onOpenFolder?: (eventId: string) => void } = {}
) {
  if (items.length === 0) return null;
  return (
    <div className={styles.section}>
      {title && !opts.hideTitle && <h3 className={`${styles.sectionTitle} ${title === "Over The Horizon" ? styles.sectionTitleBlue : ""}`}>{title}</h3>}
      {items.map((event) => {
        const { daysText, weekday } = getDaysData(event.dueDate);
        const isArchived = (event.status || 'active') !== 'active';
        const isExpanded = expandedIds.includes(event.id);
        const isOTH = title === "Over The Horizon";
        // Recurrence display: provisional recurring items get the "≈ guess" treatment;
        // dormant ones show when they'll wake, surfaced ones prompt "check the date".
        const rec = event.recurrence;
        // Imminent-deadline override: a recurring item surfaced early because its due date is
        // near — render it as an ordinary active item (no ≈ provisional / dormant treatment).
        const liveDeadline = rec ? recurrenceImminentOverride(event) : false;
        const isProvisional = rec?.dateStatus === 'provisional' && !liveDeadline;
        const isDormant = rec && !liveDeadline ? TODAY.getTime() < recurrenceSurfaceTime(rec) : false;
        const gardenAgeDays = event.gardenedAt
          ? Math.floor((Date.now() - new Date(event.gardenedAt).getTime()) / 86400000)
          : null;
        const gardenState: 'never' | 'stale' | 'fresh' = !event.gardenedAt
          ? 'never'
          : (gardenAgeDays !== null && gardenAgeDays > 14) ? 'stale' : 'fresh';
        const showGardenMark = isOTH && !event.starred && gardenState !== 'fresh';
        return (
          <div key={event.id} className={styles.itemWrapper}>
            {event.starred && <span className={styles.starMark} aria-label="starred">★</span>}
            {showGardenMark && (
              <span
                className={`${styles.gardenStateMark} ${gardenState === 'never' ? styles.gardenStateNever : styles.gardenStateStale}`}
                aria-label={gardenState === 'never' ? 'never gardened' : 'gardened long ago'}
              >
                ·
              </span>
            )}
            <div className={styles.item} onClick={() => onToggle(event.id)}>
              <div className={styles.itemMain}>
                <div className={styles.eventNameGroup}>
                  <span className={`${styles.eventName} ${isArchived ? styles.archivedName : ""}`}>{event.name}</span>
                  {showNextActions && (() => {
                    const trimmedNextAction = event.nextAction?.trim() || "";
                    const fallbackTodo = !trimmedNextAction ? event.todos?.find(t => !t.completed && !t.archivedAt)?.text : undefined;
                    return (
                      <div className={styles.nextActionRow}>
                        {(trimmedNextAction || fallbackTodo) && <span className={styles.nextActionHyphen}>–</span>}
                        <input
                          type="text"
                          className={styles.nextActionInline}
                          placeholder={fallbackTodo || "Next Action"}
                          defaultValue={trimmedNextAction}
                          onClick={e => e.stopPropagation()}
                          onBlur={e => {
                            if (e.target.value !== (event.nextAction || "")) {
                              onNextActionChange(event.id, e.target.value);
                            }
                          }}
                          onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                        />
                      </div>
                    );
                  })()}
                  {rec && isProvisional && (
                    <div className={styles.recurrenceHint}>
                      {isDormant
                        ? `≈ wakes ${formatDate(getDateStrFromTime(recurrenceSurfaceTime(rec)))}`
                        : `≈ opens ${formatDate(rec.openDate)} — check the date`}
                      {rec.eligibilityNote ? ` · ${rec.eligibilityNote}` : ""}
                    </div>
                  )}
                </div>
                <div className={`${styles.dateGroup} ${isProvisional ? styles.provisionalDate : ""}`}>
                  <span className={styles.daysUntil}>{isProvisional ? `≈ ${daysText}` : daysText}</span>
                  <span className={styles.weekdayLabel}>{weekday}</span>
                </div>
              </div>
            </div>
            <AnimatePresence>
              {isExpanded && (
                <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} className={styles.descriptionWrapper}>
                  <div className={styles.description}>
                    <div className={styles.detailsRow}><Calendar size={18} /> <span>Due: {formatDate(event.dueDate)}{rec && isProvisional ? " (provisional)" : ""}</span></div>
                    {rec && (
                      <div className={styles.detailsRow}><Calendar size={18} /> <span>{isProvisional ? "≈ " : ""}Opens: {formatDate(rec.openDate)} · surfaces {rec.leadDays}d before</span></div>
                    )}
                    {event.url && (
                      <div className={styles.detailsRow}>
                        <Globe size={18} />
                        <a href={event.url} target="_blank" rel="noopener noreferrer" className={styles.link}>{new URL(event.url).hostname} <ExternalLink size={14} /></a>
                      </div>
                    )}
                    <p className={styles.descText}>{event.description}</p>

                    {((event.todos || []).some(t => !t.archivedAt) || !isArchived) && (
                      <div className={styles.todoListDisplay}>
                        <div className={styles.todoListTitle}>Tasks</div>
                        {(event.todos || []).filter(t => !t.archivedAt).map(todo => (
                          <div
                            key={todo.id}
                            className={`${styles.todoItem} ${isTodoPromoted(todo.id) ? styles.todoPromoted : ""}`}
                            onClick={() => onPromoteTodo(event.id, todo)}
                            title="Tap to send to today's tasks"
                          >
                            <input
                              type="checkbox"
                              checked={todo.completed}
                              onClick={(e) => { e.stopPropagation(); onToggleTodo(event.id, todo.id); }}
                              onChange={() => {}}
                              className={styles.checkbox}
                            />
                            <span className={todo.completed ? styles.completedTodo : ""}>{todo.text}</span>
                          </div>
                        ))}
                        {!isArchived && (
                          <input
                            type="text"
                            className={styles.quickAddTodo}
                            placeholder="+ add task"
                            onClick={(e) => e.stopPropagation()}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                const el = e.target as HTMLInputElement;
                                if (el.value.trim()) { onQuickAddTodo(event.id, el.value); el.value = ''; }
                              }
                            }}
                          />
                        )}
                      </div>
                    )}

                    <div className={styles.itemTags}>
                      {(event.tags || []).map(tag => (
                        <span key={tag} className={`${styles.tagLabel} ${styles[`tag-${tag}`]}`}>#{tag}</span>
                      ))}
                    </div>

                    <div className={styles.archiveActions}>
                      <button className={styles.editBtn} onClick={(e) => onEdit(e, event)}><Edit2 size={16} /> Edit</button>
                      <button className={styles.editBtn} onClick={() => onStarToggle(event.id)}>{event.starred ? '★ Unstar' : '☆ Star'}</button>
                      {opts.onOpenFolder && (
                        <button className={styles.editBtn} onClick={(e) => { e.stopPropagation(); opts.onOpenFolder!(event.id); }}><Folder size={16} /> Folder</button>
                      )}
                      {!isArchived && rec && isProvisional && (
                        <button onClick={() => onConfirmDates(event.id)} className={styles.completeBtn}>Confirm dates</button>
                      )}
                      {!isArchived ? (
                        <>
                          <button onClick={() => { const note = window.prompt('Closing note (optional):', event.closingNote || ''); onStatusChange(event.id, 'completed', note ?? undefined); }} className={styles.completeBtn}>Mark Complete</button>
                          <button onClick={() => { const note = window.prompt('Closing note (optional):', event.closingNote || ''); onStatusChange(event.id, 'incomplete', note ?? undefined); }} className={styles.incompleteBtn}>Mark Incomplete</button>
                        </>
                      ) : (
                        <button onClick={() => onStatusChange(event.id, 'active')} className={styles.completeBtn}>Re-activate</button>
                      )}
                      <button onClick={() => onDelete(event.id)} className={styles.deleteBtn}>Delete</button>
                    </div>
                    {isArchived && (
                      <div className={`${styles.statusBadge} ${styles[event.status || 'active']}`}>
                        Status: {event.status}
                      </div>
                    )}
                    {isArchived && (
                      <div
                        className={styles.closingNote}
                        onClick={() => { const note = window.prompt('Closing note (optional):', event.closingNote || ''); if (note !== null) onStatusChange(event.id, event.status as 'completed' | 'incomplete', note); }}
                      >
                        {event.closingNote || <span className={styles.closingNotePlaceholder}>+ add note</span>}
                      </div>
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        );
      })}
    </div>
  );
}
