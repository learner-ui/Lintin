"use client";

import { useEffect, useState, useCallback, useMemo } from "react";
import { AppIcon } from "./AppIcon";
import { useLanguage } from "./LanguageProvider";
import { useBackdropDismiss } from "./use-backdrop-dismiss";
import "./daily-checkin-dialog.css";
import { fetchCredits, type CreditBalance } from "../features/accounts/credits";

type Props = {
  open: boolean;
  onClose: () => void;
  onCheckinSuccess?: (newCredits: CreditBalance) => void;
};

export function DailyCheckinDialog({ open, onClose, onCheckinSuccess }: Props) {
  const { text } = useLanguage();
  const [checkingIn, setCheckingIn] = useState(false);
  const [justCheckedIn, setJustCheckedIn] = useState(false);
  const [credits, setCredits] = useState<CreditBalance | null>(null);
  const [checkinDates, setCheckinDates] = useState<string[]>([]);

  // Current system date
  const now = useMemo(() => new Date(), []);
  const todayDateStr = useMemo(() => {
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }, [now]);

  // Calendar view year and month (1-indexed month)
  const [viewYear, setViewYear] = useState<number>(now.getFullYear());
  const [viewMonth, setViewMonth] = useState<number>(now.getMonth() + 1);

  // Each opening starts on the current month; adjusted while rendering rather than in an effect.
  const [shownOpen, setShownOpen] = useState(open);
  if (open !== shownOpen) {
    setShownOpen(open);
    if (open) {
      setViewYear(now.getFullYear());
      setViewMonth(now.getMonth() + 1);
    }
  }

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    fetchCredits(controller.signal).then((data) => {
      if (controller.signal.aborted) return;
      if (data?.credits) setCredits(data.credits);
      if (Array.isArray(data?.checkin_dates)) setCheckinDates(data.checkin_dates);
    });
    return () => controller.abort();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  const backdropDismiss = useBackdropDismiss(onClose, open);

  const prevMonth = useCallback(() => {
    setViewMonth((m) => {
      if (m === 1) {
        setViewYear((y) => y - 1);
        return 12;
      }
      return m - 1;
    });
  }, []);

  const nextMonth = useCallback(() => {
    setViewMonth((m) => {
      if (m === 12) {
        setViewYear((y) => y + 1);
        return 1;
      }
      return m + 1;
    });
  }, []);

  const isCurrentMonth = viewYear === now.getFullYear() && viewMonth === now.getMonth() + 1;
  const goToCurrentMonth = useCallback(() => {
    setViewYear(now.getFullYear());
    setViewMonth(now.getMonth() + 1);
  }, [now]);

  const checkedInToday = Boolean(credits?.checked_in_today);

  const handleCheckin = async () => {
    if (checkingIn || checkedInToday) return;
    setCheckingIn(true);
    try {
      const res = await fetch("/api/user/credits/checkin", { method: "POST" });
      if (res.ok) {
        const data = await res.json();
        if (data.credits) setCredits(data.credits);
        if (Array.isArray(data.checkin_dates)) {
          setCheckinDates(data.checkin_dates);
        } else {
          setCheckinDates((prev) => (prev.includes(todayDateStr) ? prev : [...prev, todayDateStr]));
        }
        setJustCheckedIn(true);
        setTimeout(() => setJustCheckedIn(false), 2400);

        // Sync with external listeners and parent
        window.dispatchEvent(new CustomEvent("pnlab:credits-updated", { detail: data }));
        onCheckinSuccess?.(data.credits);
      }
    } catch {
      // Ignore
    } finally {
      setCheckingIn(false);
    }
  };

  // Calendar cells for viewYear and viewMonth (always fixed to 42 cells = 6 rows)
  const calendarDays = useMemo(() => {
    const daysInMonth = new Date(viewYear, viewMonth, 0).getDate();
    const daysInPrevMonth = new Date(viewYear, viewMonth - 1, 0).getDate();
    // Monday as 0: (day + 6) % 7
    const firstDayOfWeek = (new Date(viewYear, viewMonth - 1, 1).getDay() + 6) % 7;

    const cells: Array<{
      day: number;
      dateStr: string;
      isToday: boolean;
      isChecked: boolean;
      isWeekend: boolean;
      isPast: boolean;
      isOtherMonth: boolean;
    }> = [];

    // 1. Trailing days of previous month
    const prevMonthNum = viewMonth === 1 ? 12 : viewMonth - 1;
    const prevYearNum = viewMonth === 1 ? viewYear - 1 : viewYear;
    for (let i = 0; i < firstDayOfWeek; i++) {
      const d = daysInPrevMonth - firstDayOfWeek + 1 + i;
      const dateStr = `${prevYearNum}-${String(prevMonthNum).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      cells.push({
        day: d,
        dateStr,
        isToday: false,
        isChecked: false,
        isWeekend: false,
        isPast: true,
        isOtherMonth: true,
      });
    }

    // 2. Days of current month
    for (let d = 1; d <= daysInMonth; d++) {
      const dateStr = `${viewYear}-${String(viewMonth).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      const dayOfWeek = (firstDayOfWeek + d - 1) % 7;
      const isWeekend = dayOfWeek >= 5;
      const isToday = dateStr === todayDateStr;
      const isChecked = checkinDates.includes(dateStr);
      const isPast = dateStr < todayDateStr;

      cells.push({
        day: d,
        dateStr,
        isToday,
        isChecked,
        isWeekend,
        isPast,
        isOtherMonth: false,
      });
    }

    // 3. Leading days of next month to always fill 42 cells (6 rows)
    const nextMonthNum = viewMonth === 12 ? 1 : viewMonth + 1;
    const nextYearNum = viewMonth === 12 ? viewYear + 1 : viewYear;
    const remaining = 42 - cells.length;
    for (let nextDay = 1; nextDay <= remaining; nextDay++) {
      const dateStr = `${nextYearNum}-${String(nextMonthNum).padStart(2, "0")}-${String(nextDay).padStart(2, "0")}`;
      cells.push({
        day: nextDay,
        dateStr,
        isToday: false,
        isChecked: false,
        isWeekend: false,
        isPast: false,
        isOtherMonth: true,
      });
    }

    return cells;
  }, [viewYear, viewMonth, todayDateStr, checkinDates]);

  // Count checkins in current month
  const monthCheckinCount = useMemo(() => {
    const prefix = `${viewYear}-${String(viewMonth).padStart(2, "0")}`;
    return checkinDates.filter((d) => d.startsWith(prefix)).length;
  }, [checkinDates, viewYear, viewMonth]);

  const weekdays = [
    text("一", "Mo"),
    text("二", "Tu"),
    text("三", "We"),
    text("四", "Th"),
    text("五", "Fr"),
    text("六", "Sa"),
    text("日", "Su"),
  ];

  const todayIsWeekend = now.getDay() === 0 || now.getDay() === 6;
  const todayReward = todayIsWeekend ? 2 : 1;

  if (!open) return null;

  return (
    <div className="daily-checkin-backdrop" role="presentation" {...backdropDismiss}>
      <section
        className="daily-checkin-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="daily-checkin-title"
      >
        {/* Title Header with Icon & Close */}
        <div className="daily-checkin-title-row">
          <div className="daily-checkin-title-group">
            <span className="daily-checkin-title-icon" aria-hidden="true">
              <AppIcon name="calendar" size={17} />
            </span>
            <h2 id="daily-checkin-title" className="daily-checkin-title-text">
              {text("每日签到", "Daily Check-in")}
            </h2>
          </div>
          <button
            type="button"
            className="daily-checkin-close-btn"
            onClick={onClose}
            aria-label={text("关闭", "Close")}
          >
            <AppIcon name="x" size={15} />
          </button>
        </div>

        {/* Month Navigation Row */}
        <div className="daily-checkin-month-bar">
          <div className="checkin-month-selector">
            <button
              type="button"
              className="checkin-nav-btn"
              onClick={prevMonth}
              aria-label={text("上一月", "Previous month")}
              title={text("上一月", "Previous month")}
            >
              <AppIcon name="chevron-left" size={14} />
            </button>
            <span className="checkin-current-month-text">
              {text(
                `${viewYear}年 ${viewMonth}月`,
                `${new Date(viewYear, viewMonth - 1).toLocaleString("en-US", { month: "short" })} ${viewYear}`
              )}
            </span>
            <button
              type="button"
              className="checkin-nav-btn"
              onClick={nextMonth}
              aria-label={text("下一月", "Next month")}
              title={text("下一月", "Next month")}
            >
              <AppIcon name="chevron-right" size={14} />
            </button>
          </div>

          <div className="checkin-month-action-slot">
            <button
              type="button"
              className={`checkin-today-pill${isCurrentMonth ? " is-hidden" : ""}`}
              onClick={goToCurrentMonth}
              disabled={isCurrentMonth}
              title={text("回到当月", "Return to current month")}
            >
              <AppIcon name="refresh-ccw" size={11} />
              <span>{text("当月", "Today")}</span>
            </button>
          </div>
        </div>

        {/* Unified Stats Strip */}
        <div className="checkin-stats-strip">
          <div className="checkin-stat-col">
            <span className="checkin-stat-label">{text("今日状态", "Today")}</span>
            <span className={`checkin-stat-value${checkedInToday ? " is-checked" : " is-pending"}`}>
              {checkedInToday ? (
                <>
                  <AppIcon name="check" size={12} strokeWidth={2.8} />
                  <span>{text("已打卡", "Done")}</span>
                </>
              ) : (
                <span>{text(`待打卡 +${todayReward}`, `+${todayReward} pts`)}</span>
              )}
            </span>
          </div>

          <div className="checkin-stat-col">
            <span className="checkin-stat-label">{text("本月累计", "This Month")}</span>
            <span className="checkin-stat-value is-count">
              <strong>{monthCheckinCount}</strong>
              <small>{text("天", "d")}</small>
            </span>
          </div>

          <div className="checkin-stat-col">
            <span className="checkin-stat-label">{text("可用积分", "Balance")}</span>
            <span className="checkin-stat-value is-balance">
              <strong>{credits?.balance ?? 0}</strong>
              <small>{text("积分", "pts")}</small>
            </span>
          </div>
        </div>

        {/* Calendar Grid Container */}
        <div className="checkin-calendar-box">
          <div className="checkin-weekdays-row" aria-hidden="true">
            {weekdays.map((w, idx) => (
              <span key={idx} className={`checkin-weekday-cell${idx >= 5 ? " is-weekend" : ""}`}>
                {w}
              </span>
            ))}
          </div>

          <div className="checkin-days-grid" role="grid" aria-label={text("打卡日历", "Check-in calendar")}>
            {calendarDays.map((item) => {
              const canCheckIn = !item.isOtherMonth && item.isToday && !item.isChecked;
              const cellClasses = [
                "checkin-day-cell",
                item.isOtherMonth ? "other-month" : "",
                !item.isOtherMonth && item.isPast ? "past" : "",
                !item.isOtherMonth && item.isWeekend ? "weekend" : "",
                !item.isOtherMonth && item.isChecked ? "checked" : "",
                !item.isOtherMonth && item.isToday ? "today" : "",
                !item.isOtherMonth && item.isToday && !item.isChecked ? "unchecked" : "",
              ]
                .filter(Boolean)
                .join(" ");

              return (
                <div
                  key={item.dateStr}
                  className={cellClasses}
                  onClick={canCheckIn ? handleCheckin : undefined}
                  onKeyDown={canCheckIn ? (event) => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    void handleCheckin();
                  } : undefined}
                  tabIndex={canCheckIn ? 0 : undefined}
                  role="gridcell"
                  aria-selected={item.isToday}
                  title={
                    item.isOtherMonth
                      ? undefined
                      : item.isToday
                        ? item.isChecked
                          ? text("今日已打卡", "Checked in today")
                          : text(`点击立即打卡 (+${todayReward}积分)`, `Click to check in (+${todayReward}pts)`)
                        : undefined
                  }
                >
                  <span className="checkin-day-num">{item.day}</span>

                  <div className="checkin-day-slot">
                    {!item.isOtherMonth && item.isChecked ? (
                      <span className="checkin-stamp-badge" title={text("已打卡", "Checked in")}>
                        <AppIcon name="check" size={8} strokeWidth={3} />
                      </span>
                    ) : !item.isOtherMonth && item.isToday && !item.isChecked ? (
                      <span className="checkin-today-hint">+{todayReward}</span>
                    ) : !item.isOtherMonth && !item.isChecked && item.isWeekend && !item.isPast ? (
                      <span className="checkin-weekend-hint">+2</span>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Action Area & Status Banner */}
        <div className="checkin-action-area">
          {!checkedInToday ? (
            <button
              type="button"
              className="checkin-submit-btn"
              onClick={handleCheckin}
              disabled={checkingIn}
            >
              <AppIcon name="sparkles" size={15} />
              <span>
                {checkingIn
                  ? text("打卡中…", "Checking in...")
                  : text(`立即打卡签到 (+${todayReward} 积分)`, `Check in now (+${todayReward} credit)`)}
              </span>
            </button>
          ) : (
            <div className="checkin-done-banner">
              <AppIcon name="circle-check" size={15} />
              <span>
                {justCheckedIn
                  ? text(`🎉 打卡成功！+${todayReward} 积分已入账`, `🎉 Success! +${todayReward} credit added`)
                  : text("今日打卡已完成，明天再来领奖励！", "Checked in today! Return tomorrow for rewards.")}
              </span>
            </div>
          )}

          <p className="checkin-dialog-footer-note">
            {text(
              "每日 00:00 刷新 · 签到积分 30 天有效",
              "Refreshes daily at 00:00 · 30-day validity"
            )}
          </p>
        </div>
      </section>
    </div>
  );
}
