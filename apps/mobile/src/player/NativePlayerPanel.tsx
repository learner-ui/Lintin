import { Pause, Play, RotateCcw, RotateCw, SkipBack, SkipForward } from 'lucide-react';
import { PlayerProgress } from '../../../../web/components/PlayerProgress';
import { timeLabel } from '../../../../packages/podcast-domain/src/time-label';
import type { NativePlayerState } from './player-contract';
import './native-player.css';

export function NativePlayerPanel({ state, error, command, play }: {
  state: NativePlayerState; error: string | null;
  command: (action: 'pause' | 'resume' | 'seek' | 'rate' | 'next' | 'previous', value?: number) => Promise<void>;
  play: (episodeID: number) => Promise<void>;
}) {
  if (state.episodeID == null) return error ? <p role="alert">{error}</p> : null;
  const waiting = state.status === 'loading' || state.status === 'buffering';
  const active = state.status === 'playing' || waiting;
  return <section className="native-player" aria-label="正在播放">
    <h2>{state.title}</h2>
    {waiting && <p role="status">{state.status === 'loading' ? '正在加载音频…' : '正在缓冲…'}</p>}
    {(error || state.error) && <p role="alert">{error || state.error}</p>}
    {state.duration != null && <PlayerProgress ariaLabel="播放进度" mode="expanded" currentTime={state.position} duration={state.duration}
      onSeek={waiting ? undefined : seconds => { void command('seek', seconds); }} />}
    <div className="native-player-times"><span>{timeLabel(state.position)}</span><span>{timeLabel(state.duration)}</span></div>
    <div className="native-player-controls">
      <button aria-label="上一集" disabled={!state.hasPrevious} onClick={() => { void command('previous'); }}><SkipBack size={20} /></button>
      <button aria-label="后退15秒" disabled={waiting} onClick={() => { void command('seek', Math.max(0, state.position - 15)); }}><RotateCcw size={20} /></button>
      <button aria-label={active ? '暂停' : state.status === 'failed' ? '重试播放' : '播放'} onClick={() => {
        if (state.status === 'failed') void play(state.episodeID!); else void command(active ? 'pause' : 'resume');
      }}>{active ? <Pause size={24} /> : <Play size={24} />}</button>
      <button aria-label="前进15秒" disabled={waiting} onClick={() => { void command('seek', state.position + 15); }}><RotateCw size={20} /></button>
      <button aria-label="下一集" disabled={!state.hasNext} onClick={() => { void command('next'); }}><SkipForward size={20} /></button>
      <select aria-label="播放倍速" value={state.rate} onChange={event => { void command('rate', Number(event.target.value)); }}>
        {[0.5, 1, 1.25, 1.5, 2, 3].map(rate => <option value={rate} key={rate}>{rate}×</option>)}
      </select>
    </div>
  </section>;
}
