import {
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type ComponentType,
} from "react";

export type CanvasCommandGroup = "make" | "add" | "view" | "window";

export interface CanvasCommand {
  readonly id: string;
  readonly group: CanvasCommandGroup;
  readonly label: string;
  readonly keys?: string;
  readonly keywords?: readonly string[];
  readonly disabled?: boolean;
  readonly icon?: ComponentType<{ className?: string }>;
  readonly run: () => void;
}

interface PaletteHost {
  readonly view: Window;
  readonly openLocal: () => void;
}

interface Source {
  readonly commands: readonly CanvasCommand[];
  readonly runs: ReadonlyMap<string, () => void>;
}

const sources = new Map<string, Source>();

const listeners = new Set<() => void>();

let merged: readonly CanvasCommand[] = [];

let host: PaletteHost | undefined;

function emit() {
  for (const listener of listeners) listener();
}

function remerge() {
  const seen = new Set<string>();
  const next: CanvasCommand[] = [];

  for (const { commands } of sources.values())
    for (const command of commands) {
      if (seen.has(command.id)) continue;
      seen.add(command.id);
      next.push(command);
    }

  merged = next;
  emit();
}

function sameKeywords(a: readonly string[] | undefined, b: readonly string[] | undefined) {
  if (a === b) return true;

  if (a === undefined || b === undefined || a.length !== b.length) return false;

  return a.every((keyword, index) => keyword === b[index]);
}

function sameCommand(a: CanvasCommand, b: CanvasCommand) {
  return (
    a.id === b.id &&
    a.group === b.group &&
    a.label === b.label &&
    a.keys === b.keys &&
    a.disabled === b.disabled &&
    a.icon === b.icon &&
    sameKeywords(a.keywords, b.keywords)
  );
}

function sameList(a: readonly CanvasCommand[], b: readonly CanvasCommand[]) {
  return a.length === b.length && a.every((command, index) => sameCommand(command, b[index]!));
}

/** Fresh `run` closures swap in silently; only a change people would see notifies. */
function setCanvasCommands(source: string, commands: readonly CanvasCommand[]) {
  const current = sources.get(source);
  const runs = new Map(commands.map((command) => [command.id, command.run]));

  if (current !== undefined && sameList(current.commands, commands)) {
    sources.set(source, { commands: current.commands, runs });

    return;
  }

  const stable = commands.map((command) => ({
    ...command,
    run: () => sources.get(source)?.runs.get(command.id)?.(),
  }));

  sources.set(source, { commands: stable, runs });
  remerge();
}

function clearCanvasCommands(source: string) {
  if (sources.delete(source)) remerge();
}

export function useCanvasCommands(source: string, commands: readonly CanvasCommand[]): void {
  useEffect(() => () => clearCanvasCommands(source), [source]);

  useEffect(() => setCanvasCommands(source, commands));
}

export function useCanvasPaletteHost(view: Window, openLocal: () => void): void {
  const latest = useRef(openLocal);

  useLayoutEffect(() => {
    latest.current = openLocal;
  });

  useEffect(() => {
    const registered: PaletteHost = { view, openLocal: () => latest.current() };
    host = registered;
    emit();

    return () => {
      if (host !== registered) return;
      host = undefined;
      emit();
    };
  }, [view]);
}

export function canvasCommands(): readonly CanvasCommand[] {
  return merged;
}

export function canvasPaletteHost(): PaletteHost | undefined {
  return host;
}

export function subscribeCanvasCommands(listener: () => void): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

export function useCanvasCommandList(): readonly CanvasCommand[] {
  return useSyncExternalStore(subscribeCanvasCommands, canvasCommands, canvasCommands);
}
