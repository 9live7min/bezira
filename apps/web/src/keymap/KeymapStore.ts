import { create } from 'zustand';

export type ShortcutActionId =
  | 'tool.SELECT'
  | 'tool.FRAME'
  | 'tool.RECTANGLE'
  | 'tool.ELLIPSE'
  | 'tool.POLYGON'
  | 'tool.STAR'
  | 'tool.LINE'
  | 'tool.ARROW'
  | 'tool.PEN'
  | 'tool.PENCIL'
  | 'tool.TEXT'
  | 'tool.EYEDROPPER'
  | 'tool.HAND'
  | 'tool.ZOOM'
  | 'ai.quickPrompt'
  | 'edit.undo'
  | 'edit.redo'
  | 'edit.copy'
  | 'edit.paste'
  | 'edit.duplicate'
  | 'edit.repeatTransform'
  | 'edit.group'
  | 'edit.ungroup'
  | 'edit.delete'
  | 'edit.selectAll'
  | 'layer.mask'
  | 'layer.createComponent'
  | 'view.zoomIn'
  | 'view.zoomOut'
  | 'view.zoomFit'
  | 'view.zoomSelection'
  | 'view.zoom100'
  | 'view.palette'
  | 'view.shortcuts';

export interface ShortcutDefinition {
  id: ShortcutActionId;
  category: 'tool' | 'edit' | 'layer' | 'view';
  defaultCombo: string;
  labelKey: string;
}

export const SHORTCUT_DEFINITIONS: readonly ShortcutDefinition[] = [
  { id: 'tool.SELECT', category: 'tool', defaultCombo: 'V', labelKey: 'tools.SELECT' },
  { id: 'tool.FRAME', category: 'tool', defaultCombo: 'F', labelKey: 'tools.FRAME' },
  { id: 'tool.RECTANGLE', category: 'tool', defaultCombo: 'R', labelKey: 'tools.RECTANGLE' },
  { id: 'tool.ELLIPSE', category: 'tool', defaultCombo: 'O', labelKey: 'tools.ELLIPSE' },
  { id: 'tool.POLYGON', category: 'tool', defaultCombo: 'Y', labelKey: 'tools.POLYGON' },
  { id: 'tool.STAR', category: 'tool', defaultCombo: 'S', labelKey: 'tools.STAR' },
  { id: 'tool.LINE', category: 'tool', defaultCombo: 'L', labelKey: 'tools.LINE' },
  { id: 'tool.ARROW', category: 'tool', defaultCombo: 'A', labelKey: 'tools.ARROW' },
  { id: 'tool.PEN', category: 'tool', defaultCombo: 'P', labelKey: 'tools.PEN' },
  { id: 'tool.PENCIL', category: 'tool', defaultCombo: 'B', labelKey: 'tools.PENCIL' },
  { id: 'tool.TEXT', category: 'tool', defaultCombo: 'T', labelKey: 'tools.TEXT' },
  { id: 'tool.EYEDROPPER', category: 'tool', defaultCombo: 'I', labelKey: 'tools.EYEDROPPER' },
  { id: 'tool.HAND', category: 'tool', defaultCombo: 'H', labelKey: 'tools.HAND' },
  { id: 'tool.ZOOM', category: 'tool', defaultCombo: 'Z', labelKey: 'tools.ZOOM' },

  { id: 'edit.undo', category: 'edit', defaultCombo: 'Mod+Z', labelKey: 'actions.undo' },
  { id: 'edit.redo', category: 'edit', defaultCombo: 'Mod+Y', labelKey: 'actions.redo' },
  { id: 'edit.copy', category: 'edit', defaultCombo: 'Mod+C', labelKey: 'actions.copy' },
  { id: 'edit.paste', category: 'edit', defaultCombo: 'Mod+V', labelKey: 'actions.paste' },
  { id: 'edit.duplicate', category: 'edit', defaultCombo: 'Mod+D', labelKey: 'actions.duplicate' },
  { id: 'edit.repeatTransform', category: 'edit', defaultCombo: 'Mod+Alt+D', labelKey: 'actions.repeatTransform' },
  { id: 'edit.group', category: 'edit', defaultCombo: 'Mod+G', labelKey: 'actions.group' },
  { id: 'edit.ungroup', category: 'edit', defaultCombo: 'Mod+Shift+G', labelKey: 'actions.ungroup' },
  { id: 'edit.delete', category: 'edit', defaultCombo: 'Delete', labelKey: 'actions.delete' },
  { id: 'edit.selectAll', category: 'edit', defaultCombo: 'Mod+A', labelKey: 'actions.selectAll' },

  { id: 'layer.mask', category: 'layer', defaultCombo: 'Mod+Alt+M', labelKey: 'actions.toggleMask' },
  { id: 'layer.createComponent', category: 'layer', defaultCombo: 'Mod+Alt+K', labelKey: 'actions.createComponent' },

  { id: 'view.zoomIn', category: 'view', defaultCombo: 'Mod+=', labelKey: 'actions.zoomIn' },
  { id: 'view.zoomOut', category: 'view', defaultCombo: 'Mod+-', labelKey: 'actions.zoomOut' },
  { id: 'view.zoomFit', category: 'view', defaultCombo: 'Shift+1', labelKey: 'actions.zoomFit' },
  { id: 'view.zoomSelection', category: 'view', defaultCombo: 'Shift+2', labelKey: 'actions.zoomSelection' },
  { id: 'view.zoom100', category: 'view', defaultCombo: 'Shift+0', labelKey: 'actions.zoom100' },
  { id: 'view.palette', category: 'view', defaultCombo: 'Mod+K', labelKey: 'actions.commandPalette' },
  { id: 'view.shortcuts', category: 'view', defaultCombo: 'Shift+?', labelKey: 'actions.shortcuts' },
  { id: 'ai.quickPrompt', category: 'view', defaultCombo: 'Mod+I', labelKey: 'quickAi.title' },
];

export type KeymapBindings = Record<ShortcutActionId, string>;

export const DEFAULT_KEYMAP_BINDINGS: KeymapBindings = SHORTCUT_DEFINITIONS.reduce(
  (acc, def) => {
    acc[def.id] = def.defaultCombo;
    return acc;
  },
  {} as KeymapBindings
);

const STORAGE_KEY = 'vector:keymap:v1';

export function normalizeComboString(raw: string): string {
  const parts: string[] = [];
  let i = 0;
  while (i < raw.length) {
    const nextPlus = raw.indexOf('+', i);
    if (nextPlus === -1) {
      const seg = raw.slice(i).trim();
      if (seg) parts.push(seg);
      break;
    }
    if (nextPlus === i) {
      // Literal '+' key (e.g. "Mod++")
      parts.push('+');
      i += 1;
      continue;
    }
    const seg = raw.slice(i, nextPlus).trim();
    if (seg) parts.push(seg);
    i = nextPlus + 1;
  }
  if (parts.length === 0) return '';

  let mod = false;
  let alt = false;
  let shift = false;
  let key = '';

  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === 'ctrl' || lower === 'control' || lower === 'cmd' || lower === 'meta' || lower === 'mod') {
      mod = true;
    } else if (lower === 'alt' || lower === 'option') {
      alt = true;
    } else if (lower === 'shift') {
      shift = true;
    } else if (lower === 'del' || lower === 'delete') {
      key = 'Delete';
    } else if (lower === 'backspace') {
      key = 'Backspace';
    } else if (lower === 'esc' || lower === 'escape') {
      key = 'Escape';
    } else if (lower === 'space' || lower === ' ') {
      key = 'Space';
    } else if (lower === 'equal' || lower === 'plus' || part === '+') {
      key = '=';
    } else if (lower === 'minus' || lower === 'subtract' || part === '_') {
      key = '-';
    } else if (part.length === 1) {
      key = part.toUpperCase();
    } else {
      key = part[0]!.toUpperCase() + part.slice(1);
    }
  }

  if (!key) return '';
  const out: string[] = [];
  if (mod) out.push('Mod');
  if (alt) out.push('Alt');
  if (shift) out.push('Shift');
  out.push(key);
  return out.join('+');
}

const SHIFT_DIGIT_MAP: Record<string, string> = {
  '!': '1',
  '@': '2',
  '#': '3',
  $: '4',
  '%': '5',
  '^': '6',
  '&': '7',
  '*': '8',
  '(': '9',
  ')': '0',
};

export function keyboardEventToCombo(e: {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}): string {
  const rawKey = e.key;
  if (
    rawKey === 'Control' ||
    rawKey === 'Meta' ||
    rawKey === 'Alt' ||
    rawKey === 'Shift'
  ) {
    return '';
  }

  let key = rawKey;
  let ignoreShift = false;
  if (e.code === 'Equal' || e.code === 'NumpadAdd' || rawKey === '+' || rawKey === '=') {
    key = '=';
    if (rawKey === '+') ignoreShift = true;
  } else if (
    e.code === 'Minus' ||
    e.code === 'NumpadSubtract' ||
    rawKey === '-' ||
    rawKey === '_'
  ) {
    key = '-';
    if (rawKey === '_') ignoreShift = true;
  } else if (e.shiftKey && SHIFT_DIGIT_MAP[rawKey]) {
    key = SHIFT_DIGIT_MAP[rawKey]!;
  } else if (rawKey === ' ') {
    key = 'Space';
  } else if (rawKey.length === 1) {
    key = rawKey.toUpperCase();
  }

  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('Mod');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey && !ignoreShift) parts.push('Shift');
  parts.push(key);
  return normalizeComboString(parts.join('+'));
}

export function findShortcutConflict(
  bindings: KeymapBindings,
  targetActionId: ShortcutActionId,
  candidateCombo: string
): ShortcutActionId | null {
  const normalized = normalizeComboString(candidateCombo);
  if (!normalized) return null;

  for (const [id, combo] of Object.entries(bindings) as Array<[ShortcutActionId, string]>) {
    if (id === targetActionId) continue;
    if (normalizeComboString(combo) === normalized) {
      return id;
    }
  }
  return null;
}

function loadInitialBindings(): KeymapBindings {
  if (typeof localStorage === 'undefined') {
    return { ...DEFAULT_KEYMAP_BINDINGS };
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_KEYMAP_BINDINGS };
    const parsed = JSON.parse(raw) as Partial<KeymapBindings>;
    const merged: KeymapBindings = { ...DEFAULT_KEYMAP_BINDINGS };
    for (const def of SHORTCUT_DEFINITIONS) {
      const val = parsed[def.id];
      if (typeof val === 'string' && normalizeComboString(val)) {
        merged[def.id] = normalizeComboString(val);
      }
    }
    return merged;
  } catch {
    return { ...DEFAULT_KEYMAP_BINDINGS };
  }
}

function persistBindings(bindings: KeymapBindings): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(bindings));
  } catch {
    // Ignore storage quota errors
  }
}

export interface RebindResult {
  ok: boolean;
  conflictWith?: ShortcutActionId;
}

export interface KeymapStoreState {
  bindings: KeymapBindings;
  rebindShortcut: (
    actionId: ShortcutActionId,
    combo: string,
    options?: { swapOnConflict?: boolean }
  ) => RebindResult;
  resetToDefaults: () => void;
  matchAction: (e: {
    key: string;
    code?: string;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
  }) => ShortcutActionId | null;
}

export const useKeymapStore = create<KeymapStoreState>((set, get) => ({
  bindings: loadInitialBindings(),

  rebindShortcut: (actionId, combo, options) => {
    const normalized = normalizeComboString(combo);
    if (!normalized) return { ok: false };

    const current = get().bindings;
    const conflict = findShortcutConflict(current, actionId, normalized);
    if (conflict && !options?.swapOnConflict) {
      return { ok: false, conflictWith: conflict };
    }

    const next: KeymapBindings = { ...current };
    if (conflict && options?.swapOnConflict) {
      next[conflict] = current[actionId];
    }
    next[actionId] = normalized;
    persistBindings(next);
    set({ bindings: next });
    return { ok: true };
  },

  resetToDefaults: () => {
    const next = { ...DEFAULT_KEYMAP_BINDINGS };
    persistBindings(next);
    set({ bindings: next });
  },

  matchAction: (e) => {
    const combo = keyboardEventToCombo(e);
    if (!combo) return null;
    const bindings = get().bindings;
    for (const def of SHORTCUT_DEFINITIONS) {
      if (normalizeComboString(bindings[def.id]) === combo) {
        return def.id;
      }
    }
    return null;
  },
}));
