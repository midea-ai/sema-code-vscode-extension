import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Box, Text, useStdin, useStdout } from 'ink';
import { FEED_ICONS, UI_ICONS } from '../render/icons.js';
import { ExpandHint, type ExpandLevel } from './ExpandHint.js';
import {
  applyCompletion,
  detectCompletionTrigger,
  filterSlashSuggestions,
  getDefaultSlashSelectionIndex,
  toFileCompletionItems,
  type CompletionItem,
  type SlashSuggestion,
} from '../input/completions.js';
import {
  BracketedPasteParser,
  backspace,
  createBufferFromText,
  createEmptyBuffer,
  deleteForward,
  deleteToLineEnd,
  deleteToLineStart,
  deleteWordBack,
  getCursorLineCol,
  insertText,
  moveLeft,
  moveLineEnd,
  moveLineStart,
  moveRight,
  moveVertical,
  type InputBufferState,
} from '../input/inputBuffer.js';
import {
  extractImagePathsFromPaste,
  formatMediaSize,
  readImageFileAttachment,
  type PendingMediaAttachment,
} from '../input/mediaAttachments.js';
import {
  classifyPaste,
  countPasteLines,
  expandInlinePastes,
  findChipContainingCursor,
  findChipEndingAtCursor,
  findChipStartingAtCursor,
  formatAttachmentSummary,
  formatPasteChip,
  makePastePreview,
  readPastedText,
  removePastedText,
  savePastedText,
  tokenizeLineWithPastes,
  type InlinePaste,
  type PasteRef,
  type PendingPaste,
} from '../input/pasteAttachments.js';
import {
  readClipboardImage,
  readClipboardText,
} from '../platform/clipboard.js';
import {
  WorkspaceFileIndex,
  filterWorkspaceFiles,
  type WorkspaceFileEntry,
} from '../platform/workspaceFiles.js';
import {
  formatTerminalHyperlink,
  resolveLocalFileUrl,
} from '../render/fileLinks.js';
import { displayWidth, truncateEnd } from '../render/terminalText.js';
import { resolveColor, type ThemePalette } from '../render/theme.js';
import type { RetractedDraft } from '../session/types.js';
import { CompletionPopup } from './CompletionPopup.js';

export interface TextInputSubmitPayload {
  readonly text: string;
  readonly pastes: readonly PendingPaste[];
  readonly media: readonly PendingMediaAttachment[];
}

export interface RestoredDraft {
  readonly seq: number;
  readonly text: string;
  readonly pastes?: readonly PasteRef[];
}

export type EscStage = 'idle' | 'clear_text_armed' | 'rewind_armed';

export interface EscTransitionInput {
  readonly hasMedia: boolean;
  readonly hasText: boolean;
  readonly isProcessing: boolean;
  readonly stage: EscStage;
}

export interface EscTransitionResult {
  readonly clearMedia: boolean;
  readonly clearText: boolean;
  readonly interrupt: boolean;
  readonly openRewind: boolean;
  readonly nextStage: EscStage;
}

/**
 * Pure state-machine transition for pressing Esc inside the input box:
 * - 1st Esc with media attached: clears all attached media, preserves typed text
 *   (and arms double-Esc text clear if text is present).
 * - Double Esc with typed text: clears text (and any attached media).
 * - 1st Esc on empty idle input: arms rewind (`press esc again to rewind`).
 * - 2nd Esc on empty idle input: opens Rewind panel.
 * - Esc on empty processing input: interrupts the active turn.
 */
export function resolveEscapeTransition(
  input: EscTransitionInput,
): EscTransitionResult {
  if (input.hasMedia) {
    return {
      clearMedia: true,
      clearText: false,
      interrupt: false,
      openRewind: false,
      nextStage: input.hasText ? 'clear_text_armed' : 'idle',
    };
  }

  if (input.hasText) {
    if (input.stage === 'clear_text_armed') {
      return {
        clearMedia: false,
        clearText: true,
        interrupt: false,
        openRewind: false,
        nextStage: 'idle',
      };
    }
    return {
      clearMedia: false,
      clearText: false,
      interrupt: false,
      openRewind: false,
      nextStage: 'clear_text_armed',
    };
  }

  if (input.isProcessing) {
    return {
      clearMedia: false,
      clearText: false,
      interrupt: true,
      openRewind: false,
      nextStage: 'idle',
    };
  }

  if (input.stage === 'rewind_armed') {
    return {
      clearMedia: false,
      clearText: false,
      interrupt: false,
      openRewind: true,
      nextStage: 'idle',
    };
  }

  return {
    clearMedia: false,
    clearText: false,
    interrupt: false,
    openRewind: false,
    nextStage: 'rewind_armed',
  };
}

interface TextInputProps {
  readonly active: boolean;
  readonly isProcessing?: boolean;
  readonly placeholder: string;
  readonly theme: ThemePalette;
  readonly lang: 'zh' | 'en';
  readonly terminalWidth: number;
  readonly workingDir: string;
  readonly semaRootDir: string;
  readonly slashSuggestions: readonly SlashSuggestion[];
  readonly projectInputHistory: readonly string[];
  readonly inputPrediction: string;
  readonly retractedDraft: RetractedDraft | null;
  readonly restoredDraft?: RestoredDraft | null;
  readonly onSubmit: (payload: TextInputSubmitPayload) => void;
  readonly onCtrlC: (hasDraft: boolean, clearDraft: () => void) => void;
  readonly expandLevel?: ExpandLevel;
  readonly hasToolGroups?: boolean;
  readonly onToggleExpand?: () => void;
  readonly onEmptyEnter?: () => void;
  readonly onEscape?: () => void;
  readonly onOpenRewind?: () => void;
  readonly onDraftChange?: (hasDraft: boolean) => void;
  readonly shortcutsOpen?: boolean;
  readonly onToggleShortcuts?: () => void;
  readonly onCloseShortcuts?: () => void;
}

const ENABLE_BRACKETED_PASTE = '\x1b[?2004h';
const DISABLE_BRACKETED_PASTE = '\x1b[?2004l';
const MAX_HISTORY_ITEMS = 200;
const DOUBLE_ESC_WINDOW_MS = 2000;

function mergeInputHistory(
  projectHistory: readonly string[],
  localHistory: readonly string[],
): string[] {
  const merged: string[] = [];
  for (const item of [...projectHistory, ...localHistory]) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (merged.length > 0 && merged[merged.length - 1] === item) continue;
    merged.push(item);
  }
  if (merged.length > MAX_HISTORY_ITEMS) {
    return merged.slice(merged.length - MAX_HISTORY_ITEMS);
  }
  return merged;
}

/**
 * Raw-stdin multiline input engine supporting:
 * - Chinese IME (UTF-8 multi-byte chunks) & multiline editing
 * - Bracketed Paste + long-paste auto-attachment chips
 * - `@file` fuzzy completion & `/` slash command panel
 * - Project-level input history + `input:predict` ghost text (Tab to accept)
 * - Automatic draft restore on `input:retracted`
 */
export const TextInput: React.FC<TextInputProps> = ({
  active,
  isProcessing = false,
  placeholder,
  theme,
  lang,
  terminalWidth,
  workingDir,
  semaRootDir,
  slashSuggestions,
  projectInputHistory,
  inputPrediction,
  retractedDraft,
  restoredDraft = null,
  onSubmit,
  onCtrlC,
  expandLevel = 'collapsed',
  hasToolGroups = false,
  onToggleExpand,
  onEmptyEnter,
  onEscape,
  onOpenRewind,
  onDraftChange,
  shortcutsOpen = false,
  onToggleShortcuts,
  onCloseShortcuts,
}) => {
  const { stdin, setRawMode, isRawModeSupported } = useStdin();
  const { stdout } = useStdout();

  const [buffer, setBuffer] = useState<InputBufferState>(createEmptyBuffer);
  const bufferRef = useRef(buffer);
  bufferRef.current = buffer;

  const [mediaAttachments, setMediaAttachments] = useState<
    readonly PendingMediaAttachment[]
  >([]);
  const mediaAttachmentsRef = useRef(mediaAttachments);
  mediaAttachmentsRef.current = mediaAttachments;
  const mediaSeqRef = useRef(0);

  // Tier-3 long pastes (>= 3000 chars or >= 100 lines): saved to disk and held
  // in an independent attachment bar (mirrored from VS Code), decoupled from buffer.text.
  const [pasteAttachments, setPasteAttachments] = useState<
    readonly PendingPaste[]
  >([]);
  const pasteAttachmentsRef = useRef(pasteAttachments);
  pasteAttachmentsRef.current = pasteAttachments;
  const pasteSeqRef = useRef(0);

  // Tier-2 medium pastes (>= 8 lines or >= 500 chars, below Tier 3): folded into
  // atomic inline chips in buffer.text and expanded verbatim on submit.
  const [inlinePasteMap, setInlinePasteMap] = useState<
    ReadonlyMap<string, InlinePaste>
  >(() => new Map());
  const inlinePasteMapRef = useRef(inlinePasteMap);
  inlinePasteMapRef.current = inlinePasteMap;
  const inlinePasteSeqRef = useRef(0);

  const attachmentsExpanded = expandLevel === 'full';

  const [escStage, setEscStage] = useState<EscStage>('idle');
  const escStageRef = useRef<EscStage>(escStage);
  escStageRef.current = escStage;
  const escTimerRef = useRef<NodeJS.Timeout | null>(null);

  const hasDraft =
    buffer.text.length > 0 ||
    mediaAttachments.length > 0 ||
    pasteAttachments.length > 0;
  useEffect(() => {
    onDraftChange?.(hasDraft);
  }, [hasDraft, onDraftChange]);

  useEffect(() => {
    return () => {
      if (escTimerRef.current) {
        clearTimeout(escTimerRef.current);
        escTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!active) {
      if (escTimerRef.current) {
        clearTimeout(escTimerRef.current);
        escTimerRef.current = null;
      }
      setEscStage('idle');
    }
  }, [active]);

  const localHistoryRef = useRef<string[]>([]);
  const mergedHistoryRef = useRef<string[]>([]);
  const historyIdxRef = useRef<number>(-1);
  const savedDraftRef = useRef<{
    text: string;
    inlinePastes: ReadonlyMap<string, InlinePaste>;
  }>({ text: '', inlinePastes: new Map() });

  const [predictionDismissed, setPredictionDismissed] = useState(false);
  const hasAttachments =
    mediaAttachments.length > 0 || pasteAttachments.length > 0;
  const activePrediction =
    !predictionDismissed && buffer.text.length === 0 && !hasAttachments
      ? inputPrediction.trim()
      : '';
  const activePredictionRef = useRef(activePrediction);
  activePredictionRef.current = activePrediction;

  useEffect(() => {
    setPredictionDismissed(false);
  }, [inputPrediction]);

  useEffect(() => {
    mergedHistoryRef.current = mergeInputHistory(
      projectInputHistory,
      localHistoryRef.current,
    );
  }, [projectInputHistory]);

  // Helper to reconstruct Tier-3 PendingPaste items from persisted PasteRef list.
  // Files restored from retract/rewind are marked `sent: true` so removing the chip
  // does not delete files still referenced by the session/branch (matches VS Code).
  const readRestoredPastes = (refs: readonly PasteRef[]): PendingPaste[] => {
    const restored: PendingPaste[] = [];
    for (const ref of refs) {
      const content = readPastedText(semaRootDir, ref.path);
      if (content === null) continue;
      pasteSeqRef.current += 1;
      restored.push({
        id: pasteSeqRef.current,
        path: ref.path,
        preview: ref.preview,
        lineCount: countPasteLines(content),
        charCount: content.length,
        bytes: Buffer.byteLength(content, 'utf8'),
        sent: true,
      });
    }
    return restored;
  };

  // Restore draft when `input:retracted` arrives
  const lastRetractSeqRef = useRef(0);
  useEffect(() => {
    if (!retractedDraft || retractedDraft.seq <= lastRetractSeqRef.current) {
      return;
    }
    lastRetractSeqRef.current = retractedDraft.seq;

    if (retractedDraft.pastes && retractedDraft.pastes.length > 0) {
      const existingPaths = new Set(pasteAttachmentsRef.current.map((p) => p.path));
      const freshRefs = retractedDraft.pastes.filter((p) => !existingPaths.has(p.path));
      const restored = readRestoredPastes(freshRefs);
      if (restored.length > 0) {
        setPasteAttachments((prev) => {
          const prevPaths = new Set(prev.map((p) => p.path));
          const deduped = restored.filter((p) => !prevPaths.has(p.path));
          const next = [...deduped, ...prev];
          pasteAttachmentsRef.current = next;
          return next;
        });
      }
    }

    if (retractedDraft.text) {
      setBuffer((prev) => {
        const next = !prev.text.trim()
          ? createBufferFromText(retractedDraft.text)
          : createBufferFromText(`${retractedDraft.text}\n${prev.text}`);
        bufferRef.current = next;
        return next;
      });
    }
  }, [retractedDraft, semaRootDir]);

  // Restore rewound turn text & Tier-3 paste attachments into the input box
  const lastRestoredSeqRef = useRef(0);
  useEffect(() => {
    if (!restoredDraft || restoredDraft.seq <= lastRestoredSeqRef.current) {
      return;
    }
    lastRestoredSeqRef.current = restoredDraft.seq;

    for (const p of pasteAttachmentsRef.current) {
      if (!p.sent) {
        removePastedText(semaRootDir, p.path);
      }
    }
    const restoredPastes =
      restoredDraft.pastes && restoredDraft.pastes.length > 0
        ? readRestoredPastes(restoredDraft.pastes)
        : [];
    pasteAttachmentsRef.current = restoredPastes;
    setPasteAttachments(restoredPastes);

    const emptyInline = new Map<string, InlinePaste>();
    inlinePasteMapRef.current = emptyInline;
    setInlinePasteMap(emptyInline);

    const nextBuf = restoredDraft.text
      ? createBufferFromText(restoredDraft.text)
      : createEmptyBuffer();
    bufferRef.current = nextBuf;
    setBuffer(nextBuf);
  }, [restoredDraft, semaRootDir]);

  // Workspace file index for `@file` completion
  const fileIndexRef = useRef<WorkspaceFileIndex>(
    new WorkspaceFileIndex(workingDir),
  );
  useEffect(() => {
    fileIndexRef.current = new WorkspaceFileIndex(workingDir);
  }, [workingDir]);

  const [workspaceEntries, setWorkspaceEntries] = useState<
    readonly WorkspaceFileEntry[] | null
  >(null);
  const [filesLoading, setFilesLoading] = useState(false);

  const trigger = useMemo(() => detectCompletionTrigger(buffer), [buffer]);
  const triggerKey = trigger
    ? `${trigger.kind}:${trigger.start}:${trigger.query}`
    : '';

  const [dismissedTriggerKey, setDismissedTriggerKey] = useState<string>('');
  const [selectedIndex, setSelectedIndex] = useState(0);

  // Lazily scan workspace when `@` completion is triggered
  useEffect(() => {
    if (!active || trigger?.kind !== 'file') return;
    let cancelled = false;
    setFilesLoading(true);
    void fileIndexRef.current.getEntries().then((entries) => {
      if (cancelled) return;
      setWorkspaceEntries(entries);
      setFilesLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [active, trigger?.kind]);

  const completionItems = useMemo<readonly CompletionItem[]>(() => {
    if (!active || !trigger || dismissedTriggerKey === triggerKey) return [];
    if (trigger.kind === 'slash') {
      return filterSlashSuggestions(slashSuggestions, trigger.query);
    }
    if (!workspaceEntries) return [];
    return toFileCompletionItems(
      filterWorkspaceFiles(workspaceEntries, trigger.query, 12),
    );
  }, [
    active,
    dismissedTriggerKey,
    slashSuggestions,
    trigger,
    triggerKey,
    workspaceEntries,
  ]);

  const defaultSelectedIndex = useMemo(() => {
    if (trigger?.kind === 'slash') {
      return getDefaultSlashSelectionIndex(completionItems, trigger.query);
    }
    return 0;
  }, [completionItems, trigger?.kind, trigger?.query]);

  // Reset selection whenever the trigger query changes
  useEffect(() => {
    setSelectedIndex(defaultSelectedIndex);
    if (dismissedTriggerKey && dismissedTriggerKey !== triggerKey) {
      setDismissedTriggerKey('');
    }
  }, [triggerKey, dismissedTriggerKey, defaultSelectedIndex]);

  const completionStateRef = useRef({
    trigger,
    triggerKey,
    items: completionItems,
    selectedIndex,
  });
  completionStateRef.current = {
    trigger,
    triggerKey,
    items: completionItems,
    selectedIndex,
  };

  const onSubmitRef = useRef(onSubmit);
  onSubmitRef.current = onSubmit;
  const onCtrlCRef = useRef(onCtrlC);
  onCtrlCRef.current = onCtrlC;
  const onToggleExpandRef = useRef(onToggleExpand);
  onToggleExpandRef.current = onToggleExpand;
  const onEmptyEnterRef = useRef(onEmptyEnter);
  onEmptyEnterRef.current = onEmptyEnter;
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;
  const onOpenRewindRef = useRef(onOpenRewind);
  onOpenRewindRef.current = onOpenRewind;
  const isProcessingRef = useRef(isProcessing);
  isProcessingRef.current = isProcessing;
  const shortcutsOpenRef = useRef(shortcutsOpen);
  shortcutsOpenRef.current = shortcutsOpen;
  const onToggleShortcutsRef = useRef(onToggleShortcuts);
  onToggleShortcutsRef.current = onToggleShortcuts;
  const onCloseShortcutsRef = useRef(onCloseShortcuts);
  onCloseShortcutsRef.current = onCloseShortcuts;
  const semaRootDirRef = useRef(semaRootDir);
  semaRootDirRef.current = semaRootDir;
  const projectHistoryRef = useRef(projectInputHistory);
  projectHistoryRef.current = projectInputHistory;

  // Clean up any unsent Tier-3 paste files synchronously when unmounting (e.g. /exit)
  useLayoutEffect(() => {
    return () => {
      for (const p of pasteAttachmentsRef.current) {
        if (!p.sent) {
          removePastedText(semaRootDirRef.current, p.path);
        }
      }
    };
  }, []);

  // Enable Bracketed Paste while mounted in a TTY
  useEffect(() => {
    if (!stdout || !stdout.isTTY) return;
    stdout.write(ENABLE_BRACKETED_PASTE);
    return () => {
      stdout.write(DISABLE_BRACKETED_PASTE);
    };
  }, [stdout]);

  useEffect(() => {
    if (!active || !stdin) return;

    if (isRawModeSupported) {
      setRawMode(true);
    }

    const pasteParser = new BracketedPasteParser();

    const resetEscStage = () => {
      if (escTimerRef.current) {
        clearTimeout(escTimerRef.current);
        escTimerRef.current = null;
      }
      if (escStageRef.current !== 'idle') {
        escStageRef.current = 'idle';
        setEscStage('idle');
      }
    };

    const armEscStage = (nextStage: EscStage) => {
      if (escTimerRef.current) {
        clearTimeout(escTimerRef.current);
        escTimerRef.current = null;
      }
      escStageRef.current = nextStage;
      setEscStage(nextStage);
      if (nextStage !== 'idle') {
        escTimerRef.current = setTimeout(() => {
          escTimerRef.current = null;
          escStageRef.current = 'idle';
          setEscStage('idle');
        }, DOUBLE_ESC_WINDOW_MS);
      }
    };

    const setBufferSync = (next: InputBufferState) => {
      bufferRef.current = next;
      setBuffer(next);
    };

    const setInlinePasteMapSync = (next: ReadonlyMap<string, InlinePaste>) => {
      inlinePasteMapRef.current = next;
      setInlinePasteMap(next);
    };

    const setPasteAttachmentsSync = (next: readonly PendingPaste[]) => {
      pasteAttachmentsRef.current = next;
      setPasteAttachments(next);
    };

    const pruneInlinePastesForText = (text: string) => {
      const currentMap = inlinePasteMapRef.current;
      if (currentMap.size === 0) return;
      let changed = false;
      const next = new Map(currentMap);
      for (const token of currentMap.keys()) {
        if (!text.includes(token)) {
          next.delete(token);
          changed = true;
        }
      }
      if (changed) {
        setInlinePasteMapSync(next);
      }
    };

    const snapCursorOutOfChip = (
      state: InputBufferState,
      bias: 'left' | 'right' | 'nearest' = 'nearest',
    ): InputBufferState => {
      const tokens = new Set(inlinePasteMapRef.current.keys());
      const containing = findChipContainingCursor(state.text, state.cursor, tokens);
      if (!containing) return state;
      if (bias === 'left') return { ...state, cursor: containing.start };
      if (bias === 'right') return { ...state, cursor: containing.end };
      const distStart = state.cursor - containing.start;
      const distEnd = containing.end - state.cursor;
      return {
        ...state,
        cursor: distStart <= distEnd ? containing.start : containing.end,
      };
    };

    const deleteChipRange = (
      state: InputBufferState,
      start: number,
      end: number,
    ): InputBufferState => {
      const chars = Array.from(state.text);
      chars.splice(start, end - start);
      return { text: chars.join(''), cursor: start };
    };

    const clearTextOnly = () => {
      historyIdxRef.current = -1;
      savedDraftRef.current = { text: '', inlinePastes: new Map() };
      setInlinePasteMapSync(new Map());
      setBufferSync(createEmptyBuffer());
    };

    const clearAttachmentsOnly = () => {
      mediaAttachmentsRef.current = [];
      setMediaAttachments([]);
      for (const p of pasteAttachmentsRef.current) {
        if (!p.sent) {
          removePastedText(semaRootDirRef.current, p.path);
        }
      }
      setPasteAttachmentsSync([]);
    };

    const clearDraft = () => {
      resetEscStage();
      clearAttachmentsOnly();
      clearTextOnly();
    };

    const appendMediaItems = (items: readonly PendingMediaAttachment[]) => {
      if (items.length === 0) return;
      resetEscStage();
      if (shortcutsOpenRef.current) {
        onCloseShortcutsRef.current?.();
      }
      setMediaAttachments((prev) => {
        const next = [...prev, ...items];
        mediaAttachmentsRef.current = next;
        return next;
      });
    };

    const appendPasteItem = (item: PendingPaste) => {
      resetEscStage();
      if (shortcutsOpenRef.current) {
        onCloseShortcutsRef.current?.();
      }
      const next = [...pasteAttachmentsRef.current, item];
      setPasteAttachmentsSync(next);
    };

    const insertInlinePasteChip = (text: string) => {
      inlinePasteSeqRef.current += 1;
      const nextInline: InlinePaste = {
        id: inlinePasteSeqRef.current,
        text,
        lineCount: countPasteLines(text),
        charCount: text.length,
      };
      const chipToken = formatPasteChip(nextInline);
      const nextMap = new Map(inlinePasteMapRef.current);
      nextMap.set(chipToken, nextInline);
      setInlinePasteMapSync(nextMap);
      const snapped = snapCursorOutOfChip(bufferRef.current, 'right');
      setBufferSync(insertText(snapped, chipToken));
    };

    const handleClipboardPaste = (fallbackToText: boolean) => {
      void readClipboardImage().then(async (res) => {
        if (res.ok) {
          mediaSeqRef.current += 1;
          appendMediaItems([
            {
              id: mediaSeqRef.current,
              source: 'clipboard',
              mediaType: res.image.mediaType,
              bytes: res.image.bytes,
              data: res.image.data,
            },
          ]);
          return;
        }
        if (fallbackToText) {
          const clipText = await readClipboardText();
          if (clipText) {
            handlePaste(clipText);
          }
        }
      });
    };

    const submitNow = (rawText: string) => {
      const expandedRaw = expandInlinePastes(rawText, inlinePasteMapRef.current);
      const trimmed = expandedRaw.trim();
      const activeMedia = mediaAttachmentsRef.current;
      const activePastes = pasteAttachmentsRef.current;
      if (
        !trimmed &&
        activeMedia.length === 0 &&
        activePastes.length === 0
      ) {
        onEmptyEnterRef.current?.();
        return;
      }

      if (trimmed) {
        localHistoryRef.current.push(expandedRaw);
        if (localHistoryRef.current.length > MAX_HISTORY_ITEMS) {
          localHistoryRef.current.shift();
        }
        mergedHistoryRef.current = mergeInputHistory(
          projectHistoryRef.current,
          localHistoryRef.current,
        );
      }

      resetEscStage();
      historyIdxRef.current = -1;
      savedDraftRef.current = { text: '', inlinePastes: new Map() };
      // Detach Tier-3 paste files & media from local draft state (now owned by core session)
      setInlinePasteMapSync(new Map());
      setPasteAttachmentsSync([]);
      mediaAttachmentsRef.current = [];
      setMediaAttachments([]);
      setBufferSync(createEmptyBuffer());
      setDismissedTriggerKey('');
      onSubmitRef.current({
        text: trimmed,
        pastes: activePastes,
        media: activeMedia,
      });
    };

    const handlePaste = (text: string) => {
      resetEscStage();
      // Empty bracketed paste (e.g. Cmd+V on macOS with image in clipboard)
      if (!text) {
        handleClipboardPaste(false);
        return;
      }

      // Drag-and-drop or pasted local image file path(s)
      const imagePaths = extractImagePathsFromPaste(text);
      if (imagePaths && imagePaths.length > 0) {
        const attached: PendingMediaAttachment[] = [];
        for (const p of imagePaths) {
          mediaSeqRef.current += 1;
          const item = readImageFileAttachment(p, mediaSeqRef.current);
          if (item) attached.push(item);
        }
        if (attached.length > 0) {
          appendMediaItems(attached);
          return;
        }
      }

      if (shortcutsOpenRef.current) {
        onCloseShortcutsRef.current?.();
      }

      const tier = classifyPaste(text);
      if (tier === 'attachment') {
        try {
          const { path } = savePastedText(semaRootDirRef.current, text);
          pasteSeqRef.current += 1;
          appendPasteItem({
            id: pasteSeqRef.current,
            path,
            preview: makePastePreview(text),
            lineCount: countPasteLines(text),
            charCount: text.length,
            bytes: Buffer.byteLength(text, 'utf8'),
            sent: false,
          });
          return;
        } catch {
          // Fall back to Tier-2 inline fold if disk write fails
          insertInlinePasteChip(text);
          return;
        }
      }

      if (tier === 'inline') {
        insertInlinePasteChip(text);
        return;
      }

      const snapped = snapCursorOutOfChip(bufferRef.current, 'right');
      setBufferSync(insertText(snapped, text));
    };

    const handleKeyData = (seq: string) => {
      const comp = completionStateRef.current;
      const popupOpen = comp.trigger !== null && comp.items.length > 0;

      // Any non-Esc key resets double-Esc arming state
      if (seq !== '\x1b') {
        resetEscStage();
      }

      // Ctrl+C
      if (seq === '\x03') {
        const currentHasDraft =
          bufferRef.current.text.length > 0 ||
          mediaAttachmentsRef.current.length > 0 ||
          pasteAttachmentsRef.current.length > 0;
        onCtrlCRef.current(currentHasDraft, clearDraft);
        return;
      }

      // Ctrl+V (\x16) or Alt+V (\x1bv): paste image (or text) from system clipboard
      if (seq === '\x16' || seq === '\x1bv') {
        handleClipboardPaste(true);
        return;
      }

      // Ctrl+O: cycle global expand/collapse state across feed, todos, and attachment drawers
      if (seq === '\x0f') {
        onToggleExpandRef.current?.();
        return;
      }

      // Esc: close completion popup, dismiss prediction, close shortcuts,
      // or run attachments/text-clear/rewind state machine
      if (seq === '\x1b') {
        if (popupOpen) {
          setDismissedTriggerKey(comp.triggerKey);
          resetEscStage();
          return;
        }
        if (activePredictionRef.current) {
          setPredictionDismissed(true);
          resetEscStage();
          return;
        }
        if (shortcutsOpenRef.current) {
          onCloseShortcutsRef.current?.();
          resetEscStage();
          return;
        }

        const transition = resolveEscapeTransition({
          hasMedia:
            mediaAttachmentsRef.current.length > 0 ||
            pasteAttachmentsRef.current.length > 0,
          hasText: bufferRef.current.text.length > 0,
          isProcessing: isProcessingRef.current,
          stage: escStageRef.current,
        });

        if (transition.clearMedia) {
          clearAttachmentsOnly();
        }
        if (transition.clearText) {
          clearTextOnly();
        }
        armEscStage(transition.nextStage);
        if (transition.interrupt) {
          onEscapeRef.current?.();
        }
        if (transition.openRewind) {
          onOpenRewindRef.current?.();
        }
        return;
      }

      // Tab: accept completion item OR accept ghost input prediction
      if (seq === '\t') {
        if (popupOpen && comp.trigger) {
          const item =
            comp.items[
              Math.max(0, Math.min(comp.selectedIndex, comp.items.length - 1))
            ];
          if (item) {
            setBufferSync(
              applyCompletion(bufferRef.current, comp.trigger, item.insertText),
            );
          }
          return;
        }
        if (activePredictionRef.current) {
          setBufferSync(createBufferFromText(activePredictionRef.current));
          setPredictionDismissed(true);
          return;
        }
        return;
      }

      // Shift+Enter (CSI-u / modifyOtherKeys) or Option+Enter (\x1b\r) or Ctrl+J (\n) -> insert newline
      if (
        seq === '\n' ||
        seq === '\x1b\r' ||
        seq === '\x1b[13;2u' ||
        seq === '\x1b[27;2;13~'
      ) {
        const snapped = snapCursorOutOfChip(bufferRef.current, 'right');
        setBufferSync(insertText(snapped, '\n'));
        return;
      }

      // Enter (\r)
      if (seq === '\r') {
        if (popupOpen && comp.trigger) {
          const item =
            comp.items[
              Math.max(0, Math.min(comp.selectedIndex, comp.items.length - 1))
            ];
          if (item) {
            if (
              item.kind === 'slash' &&
              item.submitOnEnter &&
              pasteAttachmentsRef.current.length === 0 &&
              inlinePasteMapRef.current.size === 0
            ) {
              submitNow(item.insertText);
              return;
            }
            setBufferSync(
              applyCompletion(bufferRef.current, comp.trigger, item.insertText),
            );
            return;
          }
        }

        const current = bufferRef.current;
        const chars = Array.from(current.text);
        if (current.cursor > 0 && chars[current.cursor - 1] === '\\') {
          setBufferSync(insertText(backspace(current), '\n'));
          return;
        }
        submitNow(current.text);
        return;
      }

      // Backspace (\x7f or \x08): delete entire Tier-2 inline chip atomically
      if (seq === '\x7f' || seq === '\x08') {
        const current = bufferRef.current;
        const chipTokens = new Set(inlinePasteMapRef.current.keys());
        const chipMatch =
          findChipEndingAtCursor(current.text, current.cursor, chipTokens) ??
          findChipContainingCursor(current.text, current.cursor, chipTokens);
        const next = chipMatch
          ? deleteChipRange(current, chipMatch.start, chipMatch.end)
          : backspace(current);
        setBufferSync(next);
        pruneInlinePastesForText(next.text);
        return;
      }

      // Delete (\x1b[3~): delete entire Tier-2 inline chip atomically when before it
      if (seq === '\x1b[3~') {
        const current = bufferRef.current;
        const chipTokens = new Set(inlinePasteMapRef.current.keys());
        const chipMatch =
          findChipStartingAtCursor(current.text, current.cursor, chipTokens) ??
          findChipContainingCursor(current.text, current.cursor, chipTokens);
        const next = chipMatch
          ? deleteChipRange(current, chipMatch.start, chipMatch.end)
          : deleteForward(current);
        setBufferSync(next);
        pruneInlinePastesForText(next.text);
        return;
      }

      // Ctrl+A / Home
      if (seq === '\x01' || seq === '\x1b[H' || seq === '\x1bOH') {
        setBufferSync(moveLineStart(bufferRef.current));
        return;
      }

      // Ctrl+E / End
      if (seq === '\x05' || seq === '\x1b[F' || seq === '\x1bOF') {
        setBufferSync(moveLineEnd(bufferRef.current));
        return;
      }

      // Ctrl+U / Ctrl+K / Ctrl+W
      if (seq === '\x15') {
        const next = deleteToLineStart(
          snapCursorOutOfChip(bufferRef.current, 'left'),
        );
        setBufferSync(next);
        pruneInlinePastesForText(next.text);
        return;
      }
      if (seq === '\x0b') {
        const next = deleteToLineEnd(
          snapCursorOutOfChip(bufferRef.current, 'right'),
        );
        setBufferSync(next);
        pruneInlinePastesForText(next.text);
        return;
      }
      if (seq === '\x17') {
        const current = bufferRef.current;
        const chipTokens = new Set(inlinePasteMapRef.current.keys());
        const chipMatch =
          findChipEndingAtCursor(current.text, current.cursor, chipTokens) ??
          findChipContainingCursor(current.text, current.cursor, chipTokens);
        const next = chipMatch
          ? deleteChipRange(current, chipMatch.start, chipMatch.end)
          : deleteWordBack(current);
        setBufferSync(next);
        pruneInlinePastesForText(next.text);
        return;
      }

      // Arrow keys (jump atomically over Tier-2 inline paste chips)
      if (seq === '\x1b[D') {
        const current = bufferRef.current;
        const chipTokens = new Set(inlinePasteMapRef.current.keys());
        const ending = findChipEndingAtCursor(
          current.text,
          current.cursor,
          chipTokens,
        );
        if (ending) {
          setBufferSync({ ...current, cursor: ending.start });
          return;
        }
        setBufferSync(snapCursorOutOfChip(moveLeft(current), 'left'));
        return;
      }
      if (seq === '\x1b[C') {
        const current = bufferRef.current;
        const chipTokens = new Set(inlinePasteMapRef.current.keys());
        const starting = findChipStartingAtCursor(
          current.text,
          current.cursor,
          chipTokens,
        );
        if (starting) {
          setBufferSync({ ...current, cursor: starting.end });
          return;
        }
        setBufferSync(snapCursorOutOfChip(moveRight(current), 'right'));
        return;
      }
      if (seq === '\x1b[A') {
        if (popupOpen) {
          setSelectedIndex((prev) =>
            prev <= 0 ? comp.items.length - 1 : prev - 1,
          );
          return;
        }
        const res = moveVertical(bufferRef.current, -1);
        if (!res.atBoundary) {
          setBufferSync(snapCursorOutOfChip(res.state, 'nearest'));
          return;
        }
        const history = mergedHistoryRef.current;
        if (history.length === 0) return;
        if (historyIdxRef.current === -1) {
          savedDraftRef.current = {
            text: bufferRef.current.text,
            inlinePastes: new Map(inlinePasteMapRef.current),
          };
          historyIdxRef.current = history.length - 1;
        } else if (historyIdxRef.current > 0) {
          historyIdxRef.current -= 1;
        }
        setInlinePasteMapSync(new Map());
        setBufferSync(createBufferFromText(history[historyIdxRef.current]));
        return;
      }
      if (seq === '\x1b[B') {
        if (popupOpen) {
          setSelectedIndex((prev) =>
            prev >= comp.items.length - 1 ? 0 : prev + 1,
          );
          return;
        }
        const res = moveVertical(bufferRef.current, 1);
        if (!res.atBoundary) {
          setBufferSync(snapCursorOutOfChip(res.state, 'nearest'));
          return;
        }
        const history = mergedHistoryRef.current;
        if (historyIdxRef.current === -1) return;
        if (historyIdxRef.current < history.length - 1) {
          historyIdxRef.current += 1;
          setInlinePasteMapSync(new Map());
          setBufferSync(createBufferFromText(history[historyIdxRef.current]));
        } else {
          historyIdxRef.current = -1;
          setInlinePasteMapSync(new Map(savedDraftRef.current.inlinePastes));
          setBufferSync(createBufferFromText(savedDraftRef.current.text));
        }
        return;
      }

      // Ignore other raw ANSI escape sequences (e.g. mouse, focus events, F-keys)
      if (seq.startsWith('\x1b')) {
        return;
      }

      // `?` on empty input toggles the compact shortcuts cheat sheet
      if (
        seq === '?' &&
        bufferRef.current.text.length === 0 &&
        !popupOpen &&
        onToggleShortcutsRef.current
      ) {
        onToggleShortcutsRef.current();
        return;
      }

      // Printable text (including multi-byte UTF-8 Chinese IME chunks!)
      const printable = seq.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
      if (printable) {
        if (shortcutsOpenRef.current) {
          onCloseShortcutsRef.current?.();
        }
        const snapped = snapCursorOutOfChip(bufferRef.current, 'right');
        setBufferSync(insertText(snapped, printable));
      }
    };

    const onData = (raw: Buffer | string) => {
      const str = typeof raw === 'string' ? raw : raw.toString('utf8');
      const tokens = pasteParser.feed(str);
      for (const token of tokens) {
        if (token.type === 'paste') {
          handlePaste(token.value);
        } else {
          handleKeyData(token.value);
        }
      }
    };

    stdin.on('data', onData);
    return () => {
      stdin.off('data', onData);
    };
  }, [active, stdin, isRawModeSupported, setRawMode]);

  const { line: cursorLine, col: cursorCol, lines } = getCursorLineCol(buffer);
  const accentColor = resolveColor(theme, 'accent');
  const mutedColor = resolveColor(theme, 'muted');
  const subtleColor = resolveColor(theme, 'subtle');
  const showPopup =
    active &&
    trigger !== null &&
    dismissedTriggerKey !== triggerKey &&
    (completionItems.length > 0 || (trigger.kind === 'file' && filesLoading));

  const chipTokens = useMemo(
    () => new Set(inlinePasteMap.keys()),
    [inlinePasteMap],
  );

  const renderStyledSegments = (text: string, keyPrefix: string) => {
    const segments = tokenizeLineWithPastes(text, chipTokens);
    return segments.map((seg, i) =>
      seg.isChip ? (
        <Text key={`${keyPrefix}-${i}`} color={accentColor} bold>
          {seg.text}
        </Text>
      ) : (
        <Text key={`${keyPrefix}-${i}`}>{seg.text}</Text>
      ),
    );
  };

  const renderAttachmentBar = () => {
    const mediaCount = mediaAttachments.length;
    const pasteCount = pasteAttachments.length;
    const totalCount = mediaCount + pasteCount;
    if (totalCount === 0) return null;

    const maxRowWidth = Math.max(20, terminalWidth - 2);
    const renderPasteRow = (
      key: string,
      prefix: string,
      item: PendingPaste,
    ) => {
      const bytes = item.bytes ?? Buffer.byteLength(item.preview, 'utf8');
      const unit = item.lineCount === 1 ? 'line' : 'lines';
      const href = resolveLocalFileUrl(item.path) ?? undefined;
      const meta = `pasted · ${formatMediaSize(bytes)} · ${item.lineCount} ${unit}`;
      const lead = `${prefix}${meta}`;
      const previewBudget = maxRowWidth - displayWidth(lead) - 3;
      const fallbackText = item.preview || 'pasted-text.txt';

      if (previewBudget >= 6) {
        const clippedPreview = truncateEnd(fallbackText, previewBudget);
        const linkedPreview = formatTerminalHyperlink(
          clippedPreview,
          href,
          subtleColor,
        );
        return (
          <Text key={key} color={mutedColor}>
            {`${lead} · `}
            {linkedPreview}
          </Text>
        );
      }

      const clippedMeta = truncateEnd(
        meta,
        Math.max(6, maxRowWidth - displayWidth(prefix)),
      );
      const linkedMeta = formatTerminalHyperlink(clippedMeta, href, subtleColor);
      return (
        <Text key={key} color={mutedColor}>
          {prefix}
          {linkedMeta}
        </Text>
      );
    };

    // Single attachment: always render compact single-line view without fold toggle
    if (totalCount === 1) {
      if (mediaCount === 1) {
        const item = mediaAttachments[0];
        return (
          <Box paddingX={1}>
            <Text color={mutedColor} wrap="truncate-end">
              {`${FEED_ICONS.attachment} 1 image attached (${item.source}, ${formatMediaSize(item.bytes)}, ${item.mediaType})`}
            </Text>
          </Box>
        );
      }
      return (
        <Box paddingX={1}>
          {renderPasteRow(
            `paste-${pasteAttachments[0].id}`,
            `${FEED_ICONS.attachment} `,
            pasteAttachments[0],
          )}
        </Box>
      );
    }

    const totalBytes =
      mediaAttachments.reduce((sum, item) => sum + item.bytes, 0) +
      pasteAttachments.reduce(
        (sum, item) =>
          sum + (item.bytes ?? Buffer.byteLength(item.preview, 'utf8')),
        0,
      );
    const summary = formatAttachmentSummary(
      mediaCount,
      pasteCount,
      formatMediaSize(totalBytes),
    );

    if (!attachmentsExpanded) {
      return (
        <Box paddingX={1}>
          <Text wrap="truncate-end">
            <Text color={mutedColor}>{`${UI_ICONS.collapsed} ${FEED_ICONS.attachment} ${summary}`}</Text>
            <ExpandHint
              level={expandLevel}
              hasToolGroups={hasToolGroups}
              mode="toggle"
              theme={theme}
              prefix="  "
            />
          </Text>
        </Box>
      );
    }

    return (
      <Box flexDirection="column" paddingX={1}>
        <Text wrap="truncate-end">
          <Text color={mutedColor}>{`${UI_ICONS.expanded} ${FEED_ICONS.attachment} ${summary}`}</Text>
          <ExpandHint
            level={expandLevel}
            hasToolGroups={hasToolGroups}
            mode="toggle"
            theme={theme}
            prefix="  "
          />
        </Text>
        {mediaAttachments.map((item, idx) => (
          <Text key={`img-${item.id}`} color={mutedColor} wrap="truncate-end">
            {`    ${idx + 1}. ${item.source} · ${formatMediaSize(item.bytes)} · ${item.mediaType}`}
          </Text>
        ))}
        {pasteAttachments.map((item, idx) =>
          renderPasteRow(
            `paste-${item.id}`,
            `    ${mediaCount + idx + 1}. `,
            item,
          ),
        )}
      </Box>
    );
  };

  const renderInputBody = () => {
    if (!buffer.text) {
      if (active && escStage === 'rewind_armed') {
        return (
          <Box>
            <Text color={accentColor} bold>
              &gt;{' '}
            </Text>
            <Text inverse> </Text>
            <Text color={subtleColor}>press esc again to rewind</Text>
          </Box>
        );
      }

      if (active && activePrediction) {
        const predChars = Array.from(activePrediction);
        const firstChar = predChars[0] ?? ' ';
        const rest = truncateEnd(
          predChars.slice(1).join(''),
          Math.max(10, terminalWidth - 14),
        );
        return (
          <Box>
            <Text color={accentColor} bold>
              &gt;{' '}
            </Text>
            <Text inverse>{firstChar}</Text>
            <Text color={subtleColor}>{rest}</Text>
            <Text color={subtleColor}> [Tab]</Text>
          </Box>
        );
      }

      const emptyPlaceholder =
        active && hasAttachments
          ? 'press esc to clear attachments'
          : placeholder;

      return (
        <Box>
          <Text color={accentColor} bold>
            &gt;{' '}
          </Text>
          {active ? (
            <>
              <Text inverse> </Text>
              <Text color={subtleColor}>{emptyPlaceholder}</Text>
            </>
          ) : (
            <Text color={subtleColor}>{emptyPlaceholder}</Text>
          )}
        </Box>
      );
    }

    return (
      <Box flexDirection="column">
        {lines.map((lineText, idx) => {
          const prefix = idx === 0 ? `${FEED_ICONS.userPrompt} ` : '  ';
          if (!active || idx !== cursorLine) {
            return (
              <Text key={idx} wrap="wrap">
                <Text color={accentColor} bold>
                  {prefix}
                </Text>
                {renderStyledSegments(lineText, `l${idx}`)}
              </Text>
            );
          }

          const chars = Array.from(lineText);
          const before = chars.slice(0, cursorCol).join('');
          const cursorChar = chars[cursorCol] ?? ' ';
          const after = chars.slice(cursorCol + 1).join('');

          return (
            <Text key={idx} wrap="wrap">
              <Text color={accentColor} bold>
                {prefix}
              </Text>
              {renderStyledSegments(before, `b${idx}`)}
              <Text inverse>{cursorChar}</Text>
              {renderStyledSegments(after, `a${idx}`)}
            </Text>
          );
        })}
      </Box>
    );
  };

  return (
    <Box flexDirection="column">
      {showPopup && trigger ? (
        <CompletionPopup
          kind={trigger.kind}
          items={completionItems}
          selectedIndex={selectedIndex}
          terminalWidth={terminalWidth}
          theme={theme}
          lang={lang}
          loading={trigger.kind === 'file' && filesLoading}
        />
      ) : null}
      {mediaAttachments.length > 0 || pasteAttachments.length > 0 ? (
        <Box flexDirection="column">{renderAttachmentBar()}</Box>
      ) : null}
      <Box
        flexDirection="column"
        borderStyle="single"
        borderTop
        borderBottom
        borderLeft={false}
        borderRight={false}
        borderColor={subtleColor}
      >
        {renderInputBody()}
      </Box>
    </Box>
  );
};
