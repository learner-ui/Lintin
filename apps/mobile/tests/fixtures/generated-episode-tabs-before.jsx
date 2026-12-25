import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { AppIcon } from "../../../../web/components/AppIcon";
import { useLanguage } from "../../../../web/components/LanguageProvider";
export function EpisodeWorkspaceNavigation({ stickyNavRef, visibleTabs, effectiveWorkspaceTab, activeWorkspaceMode, selectWorkspaceTab, selectWorkspaceMode, loading = false }) {
    return _jsx("div", { ref: stickyNavRef, className: `episode-sticky-nav${loading ? " episode-loading-tabs" : ""}`, children: _jsxs("div", { className: "workspace-navigation-row", children: [_jsx("div", { className: "workspace-tabs", role: "tablist", "aria-label": "\u5355\u96C6\u5185\u5BB9", children: visibleTabs.map(([value, label, icon]) => _jsxs("button", { disabled: loading, className: effectiveWorkspaceTab === value ? "active" : "", role: "tab", "aria-selected": effectiveWorkspaceTab === value, onClick: () => selectWorkspaceTab(value), children: [_jsx(AppIcon, { name: icon, size: 20 }), label, effectiveWorkspaceTab === value ? _jsx("span", { className: "workspace-tab-indicator", "aria-hidden": "true" }) : null] }, value)) }), _jsx(WorkspaceViewControls, { mode: activeWorkspaceMode, selectMode: selectWorkspaceMode })] }) });
}
function WorkspaceViewControls({ mode, selectMode }) {
    const { text } = useLanguage();
    const controls = [
        ["content", text("普通单栏", "Single column"), _jsxs("svg", { viewBox: "0 0 24 24", "aria-hidden": "true", children: [_jsx("rect", { x: "3", y: "3", width: "18", height: "18", rx: "2" }), _jsx("path", { d: "M7 8h10M7 12h10M7 16h10" })] }, "content")],
        ["transcript", text("逐字稿双栏", "Transcript split view"), _jsx(AppIcon, { name: "columns", size: 16, strokeWidth: 1.8 }, "transcript")],
        ["player", text("播放中心双栏", "Player split view"), _jsxs("svg", { viewBox: "0 0 24 24", "aria-hidden": "true", children: [_jsx("rect", { x: "2", y: "3", width: "20", height: "14", rx: "2" }), _jsx("path", { d: "m10 8 5 3-5 3zM7 21h10" })] }, "player")],
    ];
    return _jsx("div", { className: "workspace-view-controls", role: "group", "aria-label": text("阅读布局", "Reading layout"), children: controls.map(([value, label, icon]) => _jsx("button", { className: mode === value ? "active" : "", "aria-pressed": mode === value, "aria-label": label, title: label, onClick: () => selectMode(value), children: icon }, value)) });
}
