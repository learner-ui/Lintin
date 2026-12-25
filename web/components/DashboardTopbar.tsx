"use client";

import { ShellLink as Link } from "./ShellPlatform";
import type { MouseEventHandler, ReactNode } from "react";
import { AppIcon, type AppIconName } from "./AppIcon";
import styles from "./dashboard-topbar.module.css";

type BackAction = {
  label: string;
  onClick: MouseEventHandler<HTMLButtonElement>;
  className?: string;
};

type DashboardTopbarProps = {
  backAction?: BackAction;
  children: ReactNode;
  className?: string;
  context?: ReactNode;
};

type DashboardTopbarActionProps = {
  badge?: ReactNode;
  text?: string;
  className?: string;
  href?: string;
  icon: AppIconName;
  iconSize?: number;
  label: string;
  onClick?: MouseEventHandler<HTMLButtonElement>;
  tabIndex?: number;
};

function joinClassNames(...values: Array<string | undefined>) {
  return values.filter(Boolean).join(" ");
}

/**
 * Shared Podwise-style page chrome. The header is only a transparent layout
 * coordinate layer; each child action owns its visible floating surface.
 */
export function DashboardTopbar({ backAction, children, className, context }: DashboardTopbarProps) {
  return (
    <header className={joinClassNames("topbar dashboard-topbar", className)} data-ui-chrome="floating-controls">
      {backAction ? (
        <button
          className={joinClassNames("topbar-back", backAction.className)}
          type="button"
          onClick={backAction.onClick}
          aria-label={backAction.label}
          title={backAction.label}
          data-ui-control="floating-icon"
        >
          <AppIcon name="chevron-left" size={18} />
        </button>
      ) : null}
      {context}
      <div className="topbar-actions">{children}</div>
    </header>
  );
}

/** One semantic action with the shared floating icon state contract. */
export function DashboardTopbarAction({
  badge,
  text,
  className,
  href,
  icon,
  iconSize = 17,
  label,
  onClick,
  tabIndex,
}: DashboardTopbarActionProps) {
  const content = <><AppIcon name={icon} size={iconSize} />{text ? <span>{text}</span> : badge === undefined ? null : <span>{badge}</span>}</>;
  const actionClassName = joinClassNames(text ? styles.textAction : "topbar-icon", className);

  if (href) {
    return (
      <Link
        className={actionClassName}
        href={href}
        aria-label={label}
        title={label}
        tabIndex={tabIndex}
        data-ui-control={text ? "floating-label" : "floating-icon"}
      >
        {content}
      </Link>
    );
  }

  return (
    <button
      className={actionClassName}
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      tabIndex={tabIndex}
      data-ui-control={text ? "floating-label" : "floating-icon"}
    >
      {content}
    </button>
  );
}
