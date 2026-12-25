"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CatalogOpenLoading } from "./catalog-open-loading";
import { AppIcon } from "../../../../components/AppIcon";
import styles from "../../../../components/route-error.module.css";

type CatalogKind = "podcast" | "episode";
export type CatalogIdentity = { kind: CatalogKind; collectionId: string; trackId: string; country: string };
export type CatalogResolution = {
  kind: CatalogKind;
  podcast_id: number;
  episode_id?: number | null;
  catalog_status: string;
};

type ResolutionState = { key: string; error: string | null };
/** Platform port: resolve an Apple identity to local IDs; navigation replaces this route or returns to search. */
export type CatalogOpenPort = {
  resolve: (identity: CatalogIdentity, signal: AbortSignal) => Promise<CatalogResolution>;
  navigation: { replace: (path: string) => void; back: () => void };
  retry: () => void;
};

type PendingResolution = {
  key: string;
  controller: AbortController;
  consumers: number;
  settled: boolean;
  abortTimer: number | null;
};

function queryValue(params: URLSearchParams, key: string): string {
  return (params.get(key) || "").trim();
}

/** Opening an Apple directory result, shared by Web and iOS. */
export function CatalogOpenSurface({ queryString, port }: { queryString: string; port: CatalogOpenPort }) {
  const { resolve, navigation: router, retry } = port;
  const identity = useMemo(() => {
    const params = new URLSearchParams(queryString);
    return {
      kind: queryValue(params, "kind") as CatalogKind,
      collectionId: queryValue(params, "collection_id"),
      trackId: queryValue(params, "track_id"),
      country: queryValue(params, "country") || "cn",
    };
  }, [queryString]);
  const identityKey = `${identity.kind}:${identity.collectionId}:${identity.trackId}:${identity.country}`;
  const identityError = useMemo(() => {
    const { kind, collectionId, trackId, country } = identity;
    if ((kind !== "podcast" && kind !== "episode") || !/^\d+$/.test(collectionId)
      || (kind === "episode" && !/^\d+$/.test(trackId)) || !/^[a-zA-Z]{2}$/.test(country)) {
      return "目录结果缺少有效的 Apple 身份。";
    }
    return null;
  }, [identity]);
  const [resolution, setResolution] = useState<ResolutionState>({ key: "", error: null });
  const pendingRef = useRef<PendingResolution | null>(null);

  useEffect(() => {
    if (identityError) return;
    const { kind, collectionId, trackId, country } = identity;
    let pending = pendingRef.current;
    if (!pending || pending.key !== identityKey || pending.controller.signal.aborted) {
      pending?.controller.abort();
      pending = {
        key: identityKey,
        controller: new AbortController(),
        consumers: 0,
        settled: false,
        abortTimer: null,
      };
      pendingRef.current = pending;
      const request = pending;
      resolve({ kind, collectionId, trackId, country }, request.controller.signal).then((nextResolution) => {
        if (pendingRef.current !== request || request.consumers === 0) return;
        if (nextResolution.kind === "podcast" && Number.isSafeInteger(nextResolution.podcast_id)) {
          router.replace(`/dashboard/podcasts/${nextResolution.podcast_id}`);
          return;
        }
        if (nextResolution.kind === "episode" && Number.isSafeInteger(nextResolution.episode_id)) {
          router.replace(`/dashboard/episodes/${nextResolution.episode_id}`);
          return;
        }
        throw new Error("目录结果没有返回可打开的本地身份。");
      }).catch((error: unknown) => {
        if (pendingRef.current !== request || request.controller.signal.aborted || request.consumers === 0) return;
        setResolution({
          key: identityKey,
          error: error instanceof Error ? error.message : "打开目录结果失败。",
        });
      }).finally(() => {
        request.settled = true;
        if (pendingRef.current === request && request.consumers === 0) pendingRef.current = null;
      });
    }
    if (pending.abortTimer !== null) {
      window.clearTimeout(pending.abortTimer);
      pending.abortTimer = null;
    }
    pending.consumers += 1;
    const request = pending;
    return () => {
      request.consumers = Math.max(0, request.consumers - 1);
      if (request.consumers !== 0 || request.abortTimer !== null) return;
      // Delay cancellation by one task so Strict Mode's development-only
      // cleanup/re-mount pair can reattach to the same in-flight request.
      request.abortTimer = window.setTimeout(() => {
        request.abortTimer = null;
        if (pendingRef.current !== request || request.consumers !== 0) return;
        request.controller.abort();
        pendingRef.current = null;
      }, 0);
    };
  }, [identity, identityError, identityKey, resolve, router]);

  const message = identityError || (resolution.key === identityKey ? resolution.error : null);
  if (!message) {
    return <CatalogOpenLoading kind={identity.kind} />;
  }
  return (
    <main className={styles.routeError} role="alert">
      <span className={styles.mark} aria-hidden="true"><AppIcon name="compass" size={22} /></span>
      <h1 className={styles.title}>暂时无法打开这期节目</h1>
      <p className={styles.description}>{/^Apple |Failed to fetch|NetworkError/i.test(message) ? "节目来源暂时不可用，请稍后重试，或返回搜索打开播客页面。" : message}</p>
      <div className={styles.actions}>
        <button className={styles.primary} type="button" onClick={retry}>重试</button>
        <button className={styles.secondary} type="button" onClick={() => router.back()}>返回搜索</button>
      </div>
    </main>
  );
}
