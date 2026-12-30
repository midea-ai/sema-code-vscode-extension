import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, useStdin, useStdout } from 'ink';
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
  countPasteLines,
  extractActivePastes,
  findChipEndingAtCursor,
  formatPasteChip,
  isLongPaste,
  makePastePreview,
  readPastedText,
  removePastedText,
  savePastedText,
  tokenizeLineWithPastes,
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
import { truncateEnd } from '../render/terminalText.js';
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
  const [mediaExpanded, setMediaExpanded] = useState(false);

  const [escStage, setEscStage] = useState<EscStage>('idle');
  const escStageRef = useRef<EscStage>(escStage);
  escStageRef.current = escStage;
  const escTimerRef = useRef<NodeJS.Timeout | null>(null);

  const hasDraft = buffer.text.length > 0 || mediaAttachments.length > 0;
  useEffect(() => {
    onDraftChange?.(hasDraft);
  }, [hasDraft, onDraftChange]);

  useEffect(() => {
    if (mediaAttachments.length === 0) {
      setMediaExpanded(false);
    }
  }, [mediaAttachments.length]);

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

  const [pasteMap, setPasteMap] = useState<ReadonlyMap<string, PendingPaste>>(
    () => new Map(),
  );
  const pasteMapRef = useRef(pasteMap);
  pasteMapRef.current = pasteMap;
  const pasteSeqRef = useRef(0);

  const localHistoryRef = useRef<string[]>([]);
  const mergedHistoryRef = useRef<string[]>([]);
  const historyIdxRef = useRef<number>(-1);
  const savedDraftRef = useRef<string>('');

  const [predictionDismissed, setPredictionDismissed] = useState(false);
  const activePrediction =
    !predictionDismissed && buffer.text.length === 0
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

  // Keep pasteMap in sync if user removes a chip via Ctrl+U / Ctrl+W / Delete / edit
  useEffect(() => {
    if (pasteMap.size === 0) return;
    let changed = false;
    const next = new Map(pasteMap);
    for (const [token, paste] of pasteMap.entries()) {
      if (!buffer.text.includes(token)) {
        removePastedText(semaRootDir, paste.path);
        next.delete(token);
        changed = true;
      }
    }
    if (changed) {
      setPasteMap(next);
    }
  }, [buffer.text, pasteMap, semaRootDir]);

  // Restore draft when `input:retracted` arrives
  const lastRetractSeqRef = useRef(0);
  useEffect(() => {
    if (!retractedDraft || retractedDraft.seq <= lastRetractSeqRef.current) {
      return;
    }
    lastRetractSeqRef.current = retractedDraft.seq;

    let textToRestore = retractedDraft.text;
    const inlineChipMatches =
      textToRestore.match(/\[Pasted #\d+ · \d+ lines?\]/g) ?? [];

    if (retractedDraft.pastes && retractedDraft.pastes.length > 0) {
      const nextMap = new Map(pasteMapRef.current);
      const missingChips: string[] = [];

      retractedDraft.pastes.forEach((ref, idx) => {
        pasteSeqRef.current += 1;
        const content = readPastedText(semaRootDir, ref.path);
        const paste: PendingPaste = {
          id: pasteSeqRef.current,
          path: ref.path,
          preview: ref.preview,
          lineCount: content ? countPasteLines(content) : 1,
          charCount: content ? content.length : ref.preview.length,
        };
        const token = inlineChipMatches[idx] ?? formatPasteChip(paste);
        nextMap.set(token, paste);
        if (!textToRestore.includes(token)) {
          missingChips.push(token);
        }
      });

      if (missingChips.length > 0) {
        textToRestore = textToRestore
          ? `${missingChips.join(' ')} ${textToRestore}`
          : missingChips.join(' ');
      }
      setPasteMap(nextMap);
    }

    if (textToRestore) {
      setBuffer((prev) => {
        if (!prev.text.trim()) {
          return createBufferFromText(textToRestore);
        }
        return createBufferFromText(`${textToRestore}\n${prev.text}`);
      });
    }
  }, [retractedDraft, semaRootDir]);

  // Restore rewound turn text into the input box when requested
  const lastRestoredSeqRef = useRef(0);
  useEffect(() => {
    if (!restoredDraft || restoredDraft.seq <= lastRestoredSeqRef.current) {
      return;
    }
    lastRestoredSeqRef.current = restoredDraft.seq;
    if (restoredDraft.text) {
      setBuffer(createBufferFromText(restoredDraft.text));
    }
  }, [restoredDraft]);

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

    const clearTextOnly = () => {
      historyIdxRef.current = -1;
      savedDraftRef.current = '';
      for (const p of pasteMapRef.current.values()) {
        removePastedText(semaRootDirRef.current, p.path);
      }
      setPasteMap(new Map());
      setBuffer(createEmptyBuffer());
    };

    const clearMediaOnly = () => {
      setMediaAttachments([]);
      setMediaExpanded(false);
    };

    const clearDraft = () => {
      resetEscStage();
      clearMediaOnly();
      clearTextOnly();
    };

    const appendMediaItems = (items: readonly PendingMediaAttachment[]) => {
      if (items.length === 0) return;
      resetEscStage();
      if (shortcutsOpenRef.current) {
        onCloseShortcutsRef.current?.();
      }
      setMediaAttachments((prev) => [...prev, ...items]);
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
      const trimmed = rawText.trim();
      const activeMedia = mediaAttachmentsRef.current;
      if (!trimmed && activeMedia.length === 0) {
        onEmptyEnterRef.current?.();
        return;
      }

      const activePastes = extractActivePastes(trimmed, pasteMapRef.current);

      if (trimmed) {
        localHistoryRef.current.push(rawText);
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
      savedDraftRef.current = '';
      // Detach paste files & media from local draft state (now owned by core session)
      setPasteMap(new Map());
      setMediaAttachments([]);
      setMediaExpanded(false);
      setBuffer(createEmptyBuffer());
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

      if (isLongPaste(text)) {
        try {
          const { path } = savePastedText(semaRootDirRef.current, text);
          pasteSeqRef.current += 1;
          const nextPaste: PendingPaste = {
            id: pasteSeqRef.current,
            path,
            preview: makePastePreview(text),
            lineCount: countPasteLines(text),
            charCount: text.length,
          };
          const chipToken = formatPasteChip(nextPaste);
          setPasteMap((prev) => {
            const next = new Map(prev);
            next.set(chipToken, nextPaste);
            return next;
          });
          setBuffer((prev) => insertText(prev, chipToken));
          return;
        } catch {
          // Fall back to inline text insertion if disk write fails
        }
      }
      setBuffer((prev) => insertText(prev, text));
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
          mediaAttachmentsRef.current.length > 0;
        onCtrlCRef.current(currentHasDraft, clearDraft);
        return;
      }

      // Ctrl+V (\x16) or Alt+V (\x1bv): paste image (or text) from system clipboard
      if (seq === '\x16' || seq === '\x1bv') {
        handleClipboardPaste(true);
        return;
      }

      // Ctrl+O: expand/collapse attached media list when media is attached,
      // otherwise toggle global expanded/collapsed tool & thinking details
      if (seq === '\x0f') {
        if (mediaAttachmentsRef.current.length > 0) {
          setMediaExpanded((prev) => !prev);
          return;
        }
        onToggleExpandRef.current?.();
        return;
      }

      // Esc: close completion popup, dismiss prediction, close shortcuts,
      // or run media/text-clear/rewind state machine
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
          hasMedia: mediaAttachmentsRef.current.length > 0,
          hasText: bufferRef.current.text.length > 0,
          isProcessing: isProcessingRef.current,
          stage: escStageRef.current,
        });

        if (transition.clearMedia) {
          clearMediaOnly();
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
            setBuffer((prev) =>
              applyCompletion(prev, comp.trigger!, item.insertText),
            );
          }
          return;
        }
        if (activePredictionRef.current) {
          setBuffer(createBufferFromText(activePredictionRef.current));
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
        setBuffer((prev) => insertText(prev, '\n'));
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
              pasteMapRef.current.size === 0
            ) {
              submitNow(item.insertText);
              return;
            }
            setBuffer((prev) =>
              applyCompletion(prev, comp.trigger!, item.insertText),
            );
            return;
          }
        }

        const current = bufferRef.current;
        const chars = Array.from(current.text);
        if (current.cursor > 0 && chars[current.cursor - 1] === '\\') {
          setBuffer((prev) => insertText(backspace(prev), '\n'));
          return;
        }
        submitNow(current.text);
        return;
      }

      // Backspace (\x7f or \x08): delete entire inline paste chip atomically if cursor is right after it
      if (seq === '\x7f' || seq === '\x08') {
        const current = bufferRef.current;
        const chipTokens = new Set(pasteMapRef.current.keys());
        const chipMatch = findChipEndingAtCursor(
          current.text,
          current.cursor,
          chipTokens,
        );
        if (chipMatch) {
          const chars = Array.from(current.text);
          chars.splice(chipMatch.start, chipMatch.end - chipMatch.start);
          setBuffer({ text: chars.join(''), cursor: chipMatch.start });
          return;
        }
        setBuffer((prev) => backspace(prev));
        return;
      }

      // Delete (\x1b[3~)
      if (seq === '\x1b[3~') {
        setBuffer((prev) => deleteForward(prev));
        return;
      }

      // Ctrl+A / Home
      if (seq === '\x01' || seq === '\x1b[H' || seq === '\x1bOH') {
        setBuffer((prev) => moveLineStart(prev));
        return;
      }

      // Ctrl+E / End
      if (seq === '\x05' || seq === '\x1b[F' || seq === '\x1bOF') {
        setBuffer((prev) => moveLineEnd(prev));
        return;
      }

      // Ctrl+U / Ctrl+K / Ctrl+W
      if (seq === '\x15') {
        setBuffer((prev) => deleteToLineStart(prev));
        return;
      }
      if (seq === '\x0b') {
        setBuffer((prev) => deleteToLineEnd(prev));
        return;
      }
      if (seq === '\x17') {
        setBuffer((prev) => deleteWordBack(prev));
        return;
      }

      // Arrow keys
      if (seq === '\x1b[D') {
        setBuffer((prev) => moveLeft(prev));
        return;
      }
      if (seq === '\x1b[C') {
        setBuffer((prev) => moveRight(prev));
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
          setBuffer(res.state);
          return;
        }
        const history = mergedHistoryRef.current;
        if (history.length === 0) return;
        if (historyIdxRef.current === -1) {
          savedDraftRef.current = bufferRef.current.text;
          historyIdxRef.current = history.length - 1;
        } else if (historyIdxRef.current > 0) {
          historyIdxRef.current -= 1;
        }
        setBuffer(createBufferFromText(history[historyIdxRef.current]));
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
          setBuffer(res.state);
          return;
        }
        const history = mergedHistoryRef.current;
        if (historyIdxRef.current === -1) return;
        if (historyIdxRef.current < history.length - 1) {
          historyIdxRef.current += 1;
          setBuffer(createBufferFromText(history[historyIdxRef.current]));
        } else {
          historyIdxRef.current = -1;
          setBuffer(createBufferFromText(savedDraftRef.current));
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
        setBuffer((prev) => insertText(prev, printable));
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
  const showPopup =
    active &&
    trigger !== null &&
    dismissedTriggerKey !== triggerKey &&
    (completionItems.length > 0 || (trigger.kind === 'file' && filesLoading));

  const chipTokens = useMemo(
    () => new Set(pasteMap.keys()),
    [pasteMap],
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

  const renderMediaBar = () => {
    if (mediaAttachments.length === 0) return null;
    const count = mediaAttachments.length;

    if (!mediaExpanded) {
      if (count === 1) {
        const item = mediaAttachments[0];
        return (
          <Box paddingX={1}>
            <Text color={mutedColor} wrap="truncate-end">
              ▸ 📎 1 media attached ({item.source}, {formatMediaSize(item.bytes)}, {item.mediaType})
            </Text>
          </Box>
        );
      }
      return (
        <Box paddingX={1}>
          <Text color={mutedColor} wrap="truncate-end">
            ▸ 📎 {count} media attached  (ctrl+o to expand)
          </Text>
        </Box>
      );
    }

    return (
      <Box flexDirection="column" paddingX={1}>
        <Text color={mutedColor} wrap="truncate-end">
          ▾ 📎 {count} media attached
        </Text>
        {mediaAttachments.map((item, idx) => (
          <Text key={item.id} color={mutedColor} wrap="truncate-end">
            {'    '}
            {idx + 1}. {item.source} · {formatMediaSize(item.bytes)} · {item.mediaType}
          </Text>
        ))}
        <Text color={mutedColor} dimColor>
          (ctrl+o to collapse)
        </Text>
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
            <Text color={resolveColor(theme, 'warning')}>
              press esc again to rewind
            </Text>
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
            <Text color={mutedColor} dimColor>
              {rest}
            </Text>
            <Text color={mutedColor} dimColor>
              {' '}
              [Tab]
            </Text>
          </Box>
        );
      }

      return (
        <Box>
          <Text color={accentColor} bold>
            &gt;{' '}
          </Text>
          {active ? (
            <>
              <Text inverse> </Text>
              <Text color={mutedColor} dimColor>
                {placeholder}
              </Text>
            </>
          ) : (
            <Text color={mutedColor} dimColor>
              {placeholder}
            </Text>
          )}
        </Box>
      );
    }

    return (
      <Box flexDirection="column">
        {lines.map((lineText, idx) => {
          const prefix = idx === 0 ? '> ' : '  ';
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
      {mediaAttachments.length > 0 ? (
        <Box
          flexDirection="column"
          borderStyle="single"
          borderTop
          borderBottom={false}
          borderLeft={false}
          borderRight={false}
          borderColor={mutedColor}
          borderDimColor
        >
          {renderMediaBar()}
        </Box>
      ) : null}
      <Box
        flexDirection="column"
        borderStyle="single"
        borderTop
        borderBottom
        borderLeft={false}
        borderRight={false}
        borderColor={mutedColor}
        borderDimColor
      >
        {renderInputBody()}
      </Box>
    </Box>
  );
};
