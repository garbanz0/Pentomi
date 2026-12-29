# Sonora playground assets

Mira Vale and the EP *Solar Echoes* are fictional credits for the playground. The three original [MP3s](../apps/playground/public/audio/) were composed and synthesised locally using Python and NumPy. The arrangements use generated waveforms, noise and convolution reverb. FFmpeg encoded 44.1 kHz stereo MP3s at 128 kbps. No external recordings were sampled.

The [seek bar data](../apps/playground/src/waveforms.json) uses 104 equal time windows per track. For each window we measured RMS and peak amplitude from an 8 kHz mono decode, weighted them 55% and 45% respectively and divided by the track's maximum weighted value. The height in percent is `round(8 + 92 × value^3.35)`. Playback needs no analysis tools.

## Cover artwork

The built-in Imagegen tool generated these covers. Each image was encoded as WebP at quality 90. Each final prompt combines this common opening with the corresponding description below.

> Create a 1:1 square, borderless original album cover artwork. Full bleed, edge to edge. Analog, tactile 1970s screen print with visible fine dry ink grain and stipple on paper, hand illustrated, graphic shapes with richly detailed natural textures, like an esoteric Japanese ambient LP sleeve. Dramatic and iconic small thumbnail. No words, no writing, no type, no logos, no watermark, no people, no frame, no record or mockup.

### [Distant Sun](../apps/playground/public/art/distant-sun.webp)

> Huge luminous pale yellow circular sun, about 38 percent of composition width centered at the top third, partially disappearing behind layered misty burnt orange mountain ridges that recede into a valley along a still reflective lake, very dark silhouetted pine trees frame both sides at the lower third and corners, a striking path of golden sunlight stretching down the middle of the water. Glowing apricot and persimmon-orange horizon, muted dark terracotta to aubergine near top, near-black ink pines and foreground. Distinct atmospheric layers. Majestic, dreamlike.

### [Afterglow](../apps/playground/public/art/afterglow.webp)

> A rose-lilac and pastel pink sunset over a lavender sea of clouds filling a valley, sparse jagged violet pine-studded slopes lead in from the left foreground, small pale crescent moon high above the clouds, a few hazy pink horizontal streaks. Dreamy and expansive, with a lilac, pale magenta and dusty purple dusk palette.

### [Night Drive](../apps/playground/public/art/night-drive.webp)

> Empty winding mountain road at deep blue hour seen from high above, one thin very bright blood-orange ribbon of light from a long exposure on the road sweeping into the distance, between very dark blue pine forests, midnight ultramarine mountain ridges and a blue alpine lake, stars on the upper third of the sky. Electric ultramarine blue and inky navy with glowing slender coral tail light.
