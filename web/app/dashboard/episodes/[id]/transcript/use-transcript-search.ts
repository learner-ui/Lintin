import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { TranscriptTurn } from "../../../../../lib/transcript-blocks";
import type { TranscriptSentence } from "./transcript-types";

type SearchTurn = TranscriptTurn<TranscriptSentence>;

type UseTranscriptSearchOptions = {
  turns: readonly SearchTurn[];
};

export function useTranscriptSearch({ turns }: UseTranscriptSearchOptions) {
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchPanelRef = useRef<HTMLElement>(null);
  const searchTriggerRef = useRef<HTMLButtonElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [submittedSearch, setSubmittedSearch] = useState("");
  const normalizedSearch = submittedSearch.trim().toLocaleLowerCase();
  const searchResults = useMemo(
    () => normalizedSearch
      ? turns.filter((turn) => turn.sentences.some((sentence) => sentence.text.toLocaleLowerCase().includes(normalizedSearch))).slice(0, 50)
      : [],
    [normalizedSearch, turns],
  );

  const toggleSearch = useCallback(() => {
    setSearchOpen((value) => !value);
  }, []);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
  }, []);

  const closeSearchAndRestoreFocus = useCallback(() => {
    setSearchOpen(false);
    window.requestAnimationFrame(() => searchTriggerRef.current?.focus());
  }, []);

  const clearSearch = useCallback(() => {
    setSearchQuery("");
    setSubmittedSearch("");
    window.requestAnimationFrame(() => searchInputRef.current?.focus());
  }, []);

  const submitSearch = useCallback((event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmittedSearch(searchQuery);
  }, [searchQuery]);

  useEffect(() => {
    if (!searchOpen) return;
    const frame = window.requestAnimationFrame(() => searchInputRef.current?.focus());
    const closeOutside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (searchPanelRef.current?.contains(target) || searchTriggerRef.current?.contains(target)) return;
      closeSearch();
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      closeSearchAndRestoreFocus();
    };
    window.addEventListener("pointerdown", closeOutside);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("pointerdown", closeOutside);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [closeSearch, closeSearchAndRestoreFocus, searchOpen]);

  return {
    clearSearch,
    closeSearch,
    closeSearchAndRestoreFocus,
    normalizedSearch,
    searchInputRef,
    searchOpen,
    searchPanelRef,
    searchQuery,
    searchResults,
    searchTriggerRef,
    setSearchQuery,
    submitSearch,
    toggleSearch,
  };
}
