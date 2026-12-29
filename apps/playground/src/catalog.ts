import waveforms from './waveforms.json'

const songs = [
  { id: 'distant-sun', title: 'Distant Sun', duration: 104 },
  { id: 'afterglow', title: 'Afterglow', duration: 92 },
  { id: 'night-drive', title: 'Night Drive', duration: 112 },
] as const

export const tracks = songs.map(({ id, title, duration }) => ({
  id, title, duration,
  cover: `/art/${id}.webp`,
  audio: `/audio/${id}.mp3`,
  waveform: waveforms[id],
}))

export type Track = typeof tracks[number]

export function formatTime(seconds: number) {
  return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0')
}
