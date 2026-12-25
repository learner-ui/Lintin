import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CompactPlayerSurface } from '../../../../web/components/CompactPlayerSurface';
import '../../src/navigation/web-shell-styles';

const imageUrl = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"><rect width="128" height="128" fill="purple"/><path d="M64 64V0H128V64Z" fill="orange"/></svg>');
const Link = ({ href, ...props }) => <a href={href} {...props} />;
function Fixture() {
  const [clock, setClock] = useState(0), [playing, setPlaying] = useState(true);
  const ref = useRef(null);
  useEffect(() => { const timer = setInterval(() => setClock(n => n + 0.05), 50); return () => clearInterval(timer); }, []);
  return <div className="global-player"><CompactPlayerSurface Link={Link} compactCoverRef={ref} compactQueueRef={ref} compactTitleRef={ref}
    current={{ id: 1, title: 'Motion fixture', podcastTitle: 'Local fixture', imageUrl, durationSeconds: 7200 }}
    currentTime={clock} duration={7200} playing={playing} text={(zh, en) => en}
    onExpand={() => {}} onOpenQueue={() => {}} onOpenTranscript={() => {}} onTogglePlay={() => setPlaying(v => !v)} /></div>;
}
createRoot(document.getElementById('root')).render(<Fixture />);
