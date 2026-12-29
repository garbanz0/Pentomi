import { useEffect, useRef, useState } from 'react'
import { Heart, Pause, Play, Repeat1, Shuffle, SkipBack, SkipForward } from 'lucide-react'
import { tracks, type Track } from './catalog'
import { Header, Queue, SeekBar } from './controls'

function PlayButton({ playing, onToggle }: { playing: boolean; onToggle: () => void }) {
  return (
    <button
      className="grid size-18 shrink-0 place-items-center rounded-full bg-[#fff6e9] text-[#211913] shadow-lg transition-transform hover:scale-105 active:scale-95 sm:size-20"
      aria-label={playing ? 'Pause' : 'Play'}
      onClick={onToggle}
    >
      {playing
        ? <Pause size={30} fill="currentColor" aria-hidden />
        : <Play size={30} fill="currentColor" className="ml-1" aria-hidden />}
    </button>
  )
}

function AlbumArt({ track }: { track: Track }) {
  return (
    <img
      className="relative z-10 block aspect-square w-[78%] rounded-[3%] object-cover shadow-[0_25px_45px_-12px_#0009]"
      src={track.cover}
      alt={`${track.title} cover`}
      draggable={false}
    />
  )
}

function readFavourites(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem('sonora-favourites') ?? '[]')
    return Array.isArray(saved) ? saved.filter((id) => typeof id === 'string') : []
  } catch {
    return []
  }
}

export function Player() {
  const audio = useRef<HTMLAudioElement>(null)
  const resumeOnChange = useRef(false)
  const [track, setTrack] = useState(tracks[0])
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const [error, setError] = useState(false)
  const [repeat, setRepeat] = useState(false)
  const [queue, setQueue] = useState(tracks)
  const [favourites, setFavourites] = useState(readFavourites)
  const liked = favourites.includes(track.id)

  function toggleFavourite() {
    const updated = liked ? favourites.filter(id => id !== track.id) : [...favourites, track.id]
    setFavourites(updated)
    try {
      localStorage.setItem('sonora-favourites', JSON.stringify(updated))
    } catch {
      // Likes still work for this session if the browser has disabled storage.
    }
  }

  function play() {
    const media = audio.current!
    setError(false)
    if (media.error) media.load()
    media.play().catch((reason: DOMException) => {
      // A pause or a quick track change cancels a pending play request.
      if (reason.name !== 'AbortError') setError(true)
    })
  }

  function togglePlayback() {
    if (audio.current!.paused) play()
    else audio.current!.pause()
  }

  function select(next: Track, autoplay: boolean) {
    if (next === track) {
      togglePlayback()
      return
    }
    resumeOnChange.current = autoplay
    setTrack(next)
    setTime(0)
    setError(false)
  }

  useEffect(() => {
    if (resumeOnChange.current) play()
    resumeOnChange.current = false
  }, [track])

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.code !== 'Space' || event.repeat || event.altKey || event.metaKey || event.ctrlKey) return
      if (event.target instanceof HTMLElement && event.target.closest('input, button, [contenteditable]')) return
      event.preventDefault()
      togglePlayback()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [])

  function skip(direction: number) {
    const next = (queue.indexOf(track) + direction + queue.length) % queue.length
    select(queue[next], !audio.current!.paused)
  }

  function toggleShuffle() {
    if (queue !== tracks) {
      setQueue(tracks)
      return
    }
    const remaining = tracks.filter(item => item !== track)
    for (let i = remaining.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[remaining[i], remaining[j]] = [remaining[j], remaining[i]]
    }
    // Keep the current track first and avoid a no-op shuffle on this short EP.
    if (track === tracks[0] && remaining.every((item, i) => item === tracks[i + 1])) remaining.reverse()
    setQueue([track, ...remaining])
  }

  return (
    <div className="room" data-track={track.id} data-playing={playing}>
      <audio
        ref={audio}
        src={track.audio}
        preload="metadata"
        loop={repeat}
        onTimeUpdate={e => setTime(e.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onError={() => { setPlaying(false); setError(true) }}
        onEnded={() => {
          const next = queue[queue.indexOf(track) + 1]
          if (next) select(next, true)
        }}
      />
      <Header audio={audio} />
      <main className="listening-room">
        <section className="deck" aria-label="Now playing">
          <div className="sleeve">
            <div className="vinyl" aria-hidden="true" />
            <AlbumArt track={track} />
          </div>
          <div className="console">
            <div className="track-details">
              <div className="eyebrow"><span className="level" aria-hidden><i /><i /><i /><i /><i /></span>Now playing</div>
              <div className="flex items-center justify-between gap-2">
                <h1 aria-live="polite">{track.title}</h1>
                <button className="icon favourite" onClick={toggleFavourite} aria-label="Like track" aria-pressed={liked}>
                  <Heart size={25} fill={liked ? 'currentColor' : 'none'} />
                </button>
              </div>
              <p className="byline">Mira Vale <span aria-hidden>·</span> <span>Solar Echoes</span></p>
            </div>
            <SeekBar track={track} time={time} onSeek={seconds => {
              audio.current!.currentTime = seconds
              setTime(seconds)
            }} />
            <div className="transport" role="group" aria-label="Playback controls">
              <button className="icon mode" onClick={toggleShuffle} aria-label="Shuffle" aria-pressed={queue !== tracks}>
                <Shuffle size={21} />
              </button>
              <button className="icon" aria-label="Previous track" onClick={() => skip(-1)}>
                <SkipBack size={25} fill="currentColor" />
              </button>
              <PlayButton playing={playing} onToggle={togglePlayback} />
              <button className="icon" aria-label="Next track" onClick={() => skip(1)}>
                <SkipForward size={25} fill="currentColor" />
              </button>
              <button className="icon mode" onClick={() => setRepeat(!repeat)} aria-label="Repeat track" aria-pressed={repeat}>
                <Repeat1 size={22} />
              </button>
            </div>
            {error && <p role="alert">Couldn’t play {track.title}. Press play to retry or choose another track.</p>}
          </div>
        </section>
        <Queue tracks={queue} current={track} playing={playing} favourites={favourites} onPick={item => select(item, true)} />
      </main>
    </div>
  )
}
