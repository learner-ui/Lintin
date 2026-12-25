"use client";

/**
 * Last-resort boundary: replaces the root layout, so it cannot rely on the
 * design tokens or the language provider. Keep it self-contained and factual.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="zh-CN">
      <body
        style={{
          margin: 0,
          minHeight: "100dvh",
          display: "grid",
          placeItems: "center",
          background: "#121019",
          color: "#f4f1ea",
          fontFamily:
            '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", sans-serif',
        }}
      >
        <main
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 10,
            maxWidth: 420,
            padding: "48px 24px",
            textAlign: "center",
          }}
        >
          <h1 style={{ margin: 0, fontSize: 20, fontWeight: 600 }}>
            应用无法启动 / The app could not start
          </h1>
          <p style={{ margin: 0, color: "#b9b3c6", fontSize: 14, lineHeight: 1.6 }}>
            页面在加载时遇到问题。可以重新加载，或稍后再试。
          </p>
          <button
            type="button"
            onClick={() => reset()}
            style={{
              marginTop: 8,
              minHeight: 34,
              padding: "0 14px",
              border: 0,
              borderRadius: 6,
              background: "#7257e8",
              color: "#fff",
              fontSize: 13,
              fontWeight: 500,
              cursor: "pointer",
            }}
          >
            重新加载 / Reload
          </button>
          {error.digest ? (
            <p style={{ margin: "12px 0 0", color: "#8e8799", fontSize: 12 }}>
              Error digest: {error.digest}
            </p>
          ) : null}
        </main>
      </body>
    </html>
  );
}
