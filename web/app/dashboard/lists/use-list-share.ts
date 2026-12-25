"use client";
import { useLibraryShare } from "../../../features/library/use-library-share";
export function useListShare(listId: number) { return useLibraryShare("lists", listId); }
