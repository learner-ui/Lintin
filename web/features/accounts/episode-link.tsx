"use client";

import NextLink from "next/link";
import { useRouter } from "next/navigation";
import { forwardRef, useEffect, useRef, useState, type ComponentProps } from "react";
import { isUnmodifiedPrimaryClick } from "../navigation/route-intent";
import { prefetchWebRoute, warmWebRouteData } from "../navigation/web-route-intent";
import { useHostedSession } from "./session-context";
import { useEpisodeLinkAccess, useRequireMember } from "./member-action";

type Props = ComponentProps<typeof NextLink> & { "data-public-sample"?: boolean };

/** Navigation policy lives in the Web adapter; every card keeps its shared DOM. */
const EpisodeAccessLink = forwardRef<HTMLAnchorElement, Props>(function EpisodeAccessLink(props, ref) {
  const router = useRouter();
  const { mode } = useHostedSession();
  const access = useEpisodeLinkAccess(), requireMember = useRequireMember();
  const [pending, setPending] = useState(false);
  const alive = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const hrefStr = typeof props.href === "string" ? props.href : "";
  const episodeMatch = hrefStr ? /^\/dashboard\/episodes\/(\d+)(?:\/|\?|$)/.exec(hrefStr) : null;
  const protectedEpisode = Boolean(episodeMatch);
  const knownSample = props["data-public-sample"] === true || (episodeMatch ? access?.known(Number(episodeMatch[1])) === true : false);
  const publicOnly = mode === "guest" || mode === "loading";
  const allowPrefetch = !(publicOnly && protectedEpisode && !knownSample);
  return <NextLink
    {...props}
    prefetch={allowPrefetch ? props.prefetch : false}
    ref={ref}
    aria-busy={pending || undefined}
    onPointerEnter={event => {
      props.onPointerEnter?.(event);
      if (!event.defaultPrevented && allowPrefetch && hrefStr) prefetchWebRoute(router, hrefStr);
    }}
    onFocus={event => {
      props.onFocus?.(event);
      if (!event.defaultPrevented && allowPrefetch && hrefStr) prefetchWebRoute(router, hrefStr);
    }}
    onTouchStart={event => {
      props.onTouchStart?.(event);
      if (!event.defaultPrevented && allowPrefetch && hrefStr) prefetchWebRoute(router, hrefStr);
    }}
    onClick={event => {
      props.onClick?.(event);
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.button !== 0 || !hrefStr) return;
      if (publicOnly && access) {
        const target = new URL(hrefStr, window.location.origin);
        const match = /^\/dashboard\/episodes\/(\d+)\/?$/.exec(target.pathname);
        if (target.origin === window.location.origin && match) {
          const id = Number(match[1]), href = `${target.pathname}${target.search}${target.hash}`;
          const allowed = access.known(id);
          if (allowed !== true && props["data-public-sample"] !== true) {
            event.preventDefault();
            if (allowed === false) { requireMember(href); return; }
            if (pending) return;
            setPending(true);
            void access.check(id, href).then(allow => {
              // Closing a menu can unmount its link while access is loading. The provider
              // cancels stale route/intent results; a valid click still completes here.
              if (alive.current) setPending(false);
              if (allow) {
                warmWebRouteData(href);
                if (props.replace) router.replace(href, { scroll: props.scroll });
                else router.push(href, { scroll: props.scroll });
              }
            });
            return;
          }
        }
      }
      if (isUnmodifiedPrimaryClick(event, typeof props.target === "string" ? props.target : undefined)) {
        warmWebRouteData(hrefStr);
      }
    }}
  />;
});

export default EpisodeAccessLink;
