import { createRoot } from "react-dom/client";
import { useEffect } from "react";
import { DashboardScrollChromeProvider } from "../../../web/components/DashboardScrollChrome";
import { LanguageProvider } from "../../../web/components/LanguageProvider";
import { PlayerProvider, usePlayerControl } from "../../../web/components/PlayerProvider";
import { ShellPlatformProvider } from "../../../web/components/ShellPlatform";
import { HostedSessionProvider, useHostedSession } from "../../../web/features/accounts/session-context";
import { MemberActionProvider } from "../../../web/features/accounts/member-action";
import { BrowserOfflineEpisode } from "../../../web/features/offline/browser-offline-episode";
import { browserOffline } from "../../../web/features/offline/browser-offline-store";
import EpisodeWorkspace from "../../../web/app/dashboard/episodes/[id]/workspace";
import Link from "next/link";

const { detail, user, offline } = window.fixture;
const id = detail.episode.id;
const platform = { pathname: location.pathname, Link, Image: Link };
const initial = user ? { status: "signed-in", user } : { status: "signed-out" };

function ControlProbe() {
  const control = usePlayerControl();
  const { mode } = useHostedSession();
  useEffect(() => {
    window.count("control");
    window.player = control;
    window.mode = mode;
  }, [control, mode]);
  return null;
}

async function mount() {
  if (offline) {
    await browserOffline.save(
      { episode: detail.episode, text: { sentences: detail.sentences, knowledge: null }, translations: [], canDownloadAudio: true },
      { audio: true, text: true, languages: [] }, () => {}, new AbortController().signal,
    );
  }
  createRoot(document.getElementById("root")).render(
    <LanguageProvider>
      <HostedSessionProvider initial={initial}>
        <MemberActionProvider>
          <ShellPlatformProvider value={platform}>
            <DashboardScrollChromeProvider>
              <PlayerProvider>
                <ControlProbe />
                {offline ? <BrowserOfflineEpisode id={id} /> : <EpisodeWorkspace episodeId={id} initialPublic={detail} />}
              </PlayerProvider>
            </DashboardScrollChromeProvider>
          </ShellPlatformProvider>
        </MemberActionProvider>
      </HostedSessionProvider>
    </LanguageProvider>,
  );
}

void mount();
