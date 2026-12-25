import { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { usePlayerMedia } from '../../../../web/features/player/use-player-media';

const episode = { id: 42, title: 'Synthetic source-switch fixture', podcastTitle: 'Fixture', durationSeconds: 3.3 };
const video = { ...episode, media: { kind: 'youtube', videoId: 'fixture1234' } };
const audio = { ...episode, media: { kind: 'audio' } };
const calls = window.mediaFixture = { commands: [] };
const dispatchMediaCommand = action => calls.commands.push(action);
const pauseClipReview = () => {};
const sourceUrl = () => '/fixture-audio.wav';
const recordPlayNow = () => {};

function Fixture() {
  const audioRef = useRef(null);
  const [current, setCurrent] = useState(null), [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0), [playing, setPlaying] = useState(false);
  const media = usePlayerMedia({ audioRef, current, duration, playing, queue: [], setCurrent,
    setCurrentTime: setTime, setMediaDuration: setDuration, setPlaying, dispatchMediaCommand,
    pauseClipReview, sourceUrl, recordPlayNow });
  return <>
    <audio ref={audioRef} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} />
    <output data-testid="kind">{current?.media?.kind || 'none'}</output>
    <output>{time}</output>
    <button onClick={() => media.playEpisode(video)}>Online video</button>
    <button onClick={async () => {
      const blob = await (await fetch('/fixture-audio.wav')).blob();
      media.playOfflineEpisode(audio, URL.createObjectURL(blob), 0);
    }}>Offline audio</button>
    <button onClick={media.togglePlay}>Toggle</button>
  </>;
}
createRoot(document.getElementById('root')).render(<Fixture />);
