"use client";

import NextLink from "next/link";
import { useRouter } from "next/navigation";
import { forwardRef } from "react";
import type { ShellLinkProps } from "./ShellPlatform";
import { isUnmodifiedPrimaryClick } from "../features/navigation/route-intent";
import { prefetchWebRoute, warmWebRouteData } from "../features/navigation/web-route-intent";

export const WebIntentLink = forwardRef<HTMLAnchorElement, ShellLinkProps>(function WebIntentLink(
  { href, onPointerEnter, onFocus, onTouchStart, onClick, target, ...rest },
  ref,
) {
  const router = useRouter();
  return (
    <NextLink
      ref={ref}
      href={href}
      target={target}
      {...rest}
      onPointerEnter={(event) => {
        onPointerEnter?.(event);
        if (!event.defaultPrevented) prefetchWebRoute(router, href);
      }}
      onFocus={(event) => {
        onFocus?.(event);
        if (!event.defaultPrevented) prefetchWebRoute(router, href);
      }}
      onTouchStart={(event) => {
        onTouchStart?.(event);
        if (!event.defaultPrevented) prefetchWebRoute(router, href);
      }}
      onClick={(event) => {
        onClick?.(event);
        if (isUnmodifiedPrimaryClick(event, target)) warmWebRouteData(href);
      }}
    />
  );
});
