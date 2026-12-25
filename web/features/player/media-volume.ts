/** iOS accepts HTMLMediaElement.volume assignments without changing the sound.
 * https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/volume
 * GainNode controls the actual audio samples; sources must stay same-origin.
 * https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/createMediaElementSource */
export function supportsMediaVolume(audio: HTMLMediaElement): boolean {
  const before = audio.volume;
  audio.volume = 0.5;
  const supported = Math.abs(audio.volume - 0.5) < 0.01;
  audio.volume = before;
  return supported;
}

type AudioSession = { type: string; state?: string };
export type AudioOutputStatus = { contextState: string; sessionType: string; sessionState: string };

export class MediaVolume {
  readonly needsGain: boolean;
  private context: AudioContext | null = null;
  private gain: GainNode | null = null;
  private elements: HTMLMediaElement[];
  private createContext: () => AudioContext;
  private version = 0;
  private session: AudioSession | undefined;
  private previousSessionType: string | undefined;

  constructor(elements: HTMLMediaElement[], createContext = () => new AudioContext(),
    session = typeof navigator === "undefined" ? undefined : (navigator as Navigator & { audioSession?: AudioSession }).audioSession) {
    this.elements = elements;
    this.createContext = createContext;
    this.session = session;
    this.needsGain = !supportsMediaVolume(elements[0]);
  }

  async set(value: number): Promise<void> {
    const version = ++this.version;
    const volume = Math.max(0, Math.min(1, value));
    if (!this.needsGain) {
      this.elements.forEach(audio => { audio.volume = volume; });
      return;
    }
    if (!this.context) {
      this.context = this.createContext();
      this.gain = this.context.createGain();
      this.gain.connect(this.context.destination);
      for (const audio of this.elements) this.context.createMediaElementSource(audio).connect(this.gain);
    }
    // Called directly by the user's slider/button gesture, before any network await.
    await this.resume();
    if (version !== this.version) return;
    this.gain!.gain.setTargetAtTime(volume, this.context.currentTime, 0.01);
  }

  async resume(): Promise<void> {
    // The playback category belongs to all podcast playback, not just the
    // optional volume graph. Keep it across track changes while backgrounded.
    // https://developer.mozilla.org/en-US/docs/Web/API/AudioSession/type
    if (this.session) {
      try {
        if (this.session.type !== "playback") {
          this.previousSessionType ??= this.session.type;
          this.session.type = "playback";
        }
      } catch { /* Optional API; HTMLMediaElement remains the playback owner. */ }
    }
    if (this.context && this.context.state !== "running") await this.context.resume();
  }

  outputStatus(): AudioOutputStatus {
    return { contextState: this.context?.state ?? "none", sessionType: this.session?.type ?? "unsupported",
      sessionState: this.session ? this.session.state ?? "unknown" : "unsupported" };
  }

  dispose() {
    this.version++;
    void this.context?.close();
    if (this.session?.type === "playback" && this.previousSessionType !== undefined) {
      try { this.session.type = this.previousSessionType; } catch { /* Optional API may disappear on teardown. */ }
    }
  }
}
