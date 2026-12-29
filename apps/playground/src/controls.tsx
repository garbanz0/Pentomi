import { useEffect, useState, type RefObject } from 'react'
import { Heart, Maximize, Minimize, Pause, Play, Volume1, Volume2, VolumeX } from 'lucide-react'
import { formatTime, type Track } from './catalog'

export function Header({ audio }: { audio: RefObject<HTMLAudioElement | null> }) {
  const [volume, setVolume] = useState(0.7)
  const [muted, setMuted] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [canExpand, setCanExpand] = useState(document.fullscreenEnabled)
  const level = muted ? 0 : volume
  const Speaker = level === 0 ? VolumeX : level < 0.5 ? Volume1 : Volume2

  useEffect(() => {
    const media = audio.current!
    media.volume = volume
    media.muted = muted
  }, [audio, volume, muted])

  useEffect(() => {
    const sync = () => setExpanded(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', sync)
    return () => document.removeEventListener('fullscreenchange', sync)
  }, [])

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await document.documentElement.requestFullscreen()
    } catch {
      setCanExpand(false)
    }
  }

  return (
    <header>
      <div className="brand"><img src="/sonora.svg" alt="" width="35" height="35" />Sonora</div>
      <div className="flex items-center">
        <button className="icon" aria-label={level ? 'Mute' : 'Unmute'} onClick={() => {
          if (!volume) setVolume(0.7)
          setMuted(level > 0)
        }}>
          <Speaker size={21} />
        </button>
        <input type="range" className="volume" value={Math.round(level * 100)}
          aria-label="Volume" aria-valuetext={Math.round(level * 100) + '%'}
          style={{ backgroundSize: level * 100 + '% 3px, 100% 3px' }}
          onChange={event => {
            setVolume(event.currentTarget.valueAsNumber / 100)
            setMuted(false)
          }}
        />
        {canExpand && <>
          <span className="separator" />
          <button className="icon" aria-label={expanded ? 'Exit fullscreen' : 'Enter fullscreen'} onClick={toggleFullscreen}>
            {expanded ? <Minimize size={19} /> : <Maximize size={19} />}
          </button>
        </>}
      </div>
    </header>
  )
}

interface SeekProps {
  track: Track
  time: number
  onSeek: (seconds: number) => void
}

export function SeekBar({ track, time, onSeek }: SeekProps) {
  const progress = Math.min(100, time / track.duration * 100)
  const [hover, setHover] = useState<number | null>(null)
  return (
    <div>
      <div className="waveform">
        <svg viewBox="0 0 416 100" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id="elapsed" gradientUnits="userSpaceOnUse">
              <stop offset={progress + '%'} stopColor="var(--accent)" />
              <stop offset={progress + '%'} stopColor="var(--unplayed)" />
            </linearGradient>
          </defs>
          <g fill="url(#elapsed)">
            {track.waveform.map((height, i) =>
              <rect key={i} x={i * 4 + 0.7} y={(100 - height) / 2} width="2.6" height={height} rx="1.3" />
            )}
          </g>
        </svg>
        <span className="playhead" style={{ left: progress + '%' }} />
        {hover !== null && <span className="seek-label" style={{ left: hover * 100 + '%' }} aria-hidden>
          {formatTime(Math.round(hover * track.duration))}
        </span>}
        <input type="range" aria-label="Seek" value={time} max={track.duration}
          aria-valuetext={formatTime(time) + ' of ' + formatTime(track.duration)}
          onChange={event => onSeek(event.currentTarget.valueAsNumber)}
          onPointerMove={event => {
            const box = event.currentTarget.getBoundingClientRect()
            setHover(Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)))
          }}
          onPointerLeave={() => setHover(null)}
        />
      </div>
      <div className="times"><span>{formatTime(time)}</span><span>{formatTime(track.duration)}</span></div>
    </div>
  )
}

interface QueueProps {
  tracks: Track[]
  current: Track
  playing: boolean
  favourites: string[]
  onPick: (track: Track) => void
}

export function Queue({ tracks, current, playing, favourites, onPick }: QueueProps) {
  return (
    <section aria-label="Play queue" className="queue">
      <div className="queue-title"><h2>Play queue</h2><span>{tracks.length} tracks</span></div>
      <ol>
        {tracks.map(track => {
          const selected = track === current
          const isPlaying = selected && playing
          const Action = isPlaying ? Pause : Play
          return (
            <li key={track.id}>
              <button aria-current={selected ? 'true' : undefined} onClick={() => onPick(track)}
                aria-label={`${isPlaying ? 'Pause' : 'Play'} ${track.title}`}>
                <span className="thumbnail">
                  <img src={track.cover} alt="" />
                  <span><Action size={19} fill="currentColor" /></span>
                </span>
                <span className="song">
                  <span>{track.title} {favourites.includes(track.id) && <Heart size={12} fill="currentColor" />}</span>
                  <span>Mira Vale</span>
                </span>
                <span className="duration">{formatTime(track.duration)}</span>
              </button>
            </li>
          )
        })}
      </ol>
    </section>
  )
}
