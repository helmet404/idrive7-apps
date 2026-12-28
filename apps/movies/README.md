# Movies

By helmet404. A film player for the head unit: plug a USB stick into the car and play the films on it.

## What it does

- **Files**: every stick the unit has mounted (`/media/<label>`, read from `/proc/mounts`), its folders and
  films, with each film's size and how far you got (a line under it, a check when you saw it to the end).
  More than one stick: a list of sticks first. Hidden and system folders are left out; up to 3000 entries
  per folder. Names (and subtitles) show in Latin letters with their accents, Greek and Cyrillic; other scripts
  (Chinese, Arabic, ...) as "?".
- **Player**: the picture on the whole screen, its aspect kept. The controls lie over its bottom, the top bar (tabs,
  the car's status icons) over its top. 3 s after the last touch while the film plays all of it goes away, the back
  arrow on the left too: only the film is left. A tap on the screen or a turn of the controller brings everything back
  (and does nothing else), a tap on the picture sends it off. The controls are the time,
  a seek bar (tap or drag), previous / back 30 s / play-pause / on 30 s / next, the speed, the sound track and subtitles
  where the film has a choice (each button goes to the next one), and the volume (0 to 200 %), with the film's
  name, size, codec and frame rate. Paused, they stay until the picture is tapped.
- **Resume**: a film opens where it stopped (`data/resume.json`, the last 400 films), also when *Next* or *Previous*
  goes to it (since 1.4.0); once played to the end, it starts from the beginning. With *Then play the next film in the
  folder* it goes on to the next. A stick pulled out (or not readable any more) while a film plays keeps the film's
  place: it does not count as seen, and the next film is not started.
- **Speed**: 0.5x, 1x or 1.5x, with the *Speed* button (each press the next one) or in Settings; the voices
  keep their pitch. It stays for the next films until it is changed. Over 1x the film is decoded that much faster,
  so a film the unit just manages at 1x may fall behind.
- **While driving** (above 3 km/h), by default (since 1.2.0): the film plays on, picture and sound, for the
  passengers. **The centre screen is in the driver's view, and many countries forbid video there while the car
  moves: whoever drives is responsible.** *Settings: While driving* changes it: *Sound only* hides the picture, *Pause*
  stops the film until the car stands. A choice made there before 1.2.0 stays as it was.
- While the top bar and the back arrow are hidden, a tap where they were only brings them back. On iDrive 7 the renderer
  has to let apps take touch on the whole screen (`touch_area` 0,0,1920,720): the Store's `mgu-render` does from 0.6.25,
  `idrive7-renderd` 2.1.19 with the Store tool *Full-width touch* (`mgu-render-id7-touch`, in RideTube's repository).
  Without it the leftmost 84 px stay the HMI's: a tap there still goes back or home, and the film resumes where it was.
- Without touch routing, the HMI's buttons under the screen are the controls: Play / Pause, Back 30 s,
  On 30 s and Files (back to the list) on the Player page (each shows the time and seek bar for 3 s); Open, Previous,
  Next and Folder up on the Files page.
- **Stop all** (at the top of any app's Settings) pauses the film and gives the car's speakers back.

## Formats

FFmpeg 7.1.1 (`bin/ffmpeg`, `bin/ffprobe`, LGPL), built by `third_party/ffmpeg/build.sh` with what films
need and nothing else:

| | |
|---|---|
| Files | MKV / MK3D, MP4 / M4V, MOV, AVI / DivX / Xvid, WebM, MPG / MPEG / VOB, TS / M2TS / MTS, WMV / ASF, FLV / F4V, 3GP, OGV / OGM, RM / RMVB, DV, MXF, NUT, raw H.264 / HEVC / IVF |
| Picture | H.264, HEVC (8 and 10 bit), VP6, VP8, VP9, MPEG-1 / 2, MPEG-4 Part 2 (DivX, Xvid), MS-MPEG4, H.263, WMV 1 / 2 / 3, VC-1, Theora, MJPEG, FLV / Sorenson, RealVideo 3 / 4, SVQ3, DV, ProRes |
| Sound | AAC, AC-3, E-AC-3, DTS, MP3, MP2, Opus, Vorbis, FLAC, ALAC, TrueHD / MLP, WMA (and Pro), AMR, Cook (RealAudio), ADPCM, PCM (also DVD and Blu-ray); mixed down to stereo, 48 kHz |
| Subtitles | a `.srt` beside the film (`Film.srt`, `Film.en.srt`, UTF-8, UTF-16 or Windows-1252), or the film's own text subtitles (SRT, ASS / SSA, mov_text, WebVTT) |

Not played: AV1 (not in this build: in software it is too slow for the unit's CPU), and picture subtitles
(PGS from Blu-ray, VobSub from DVD). Films with DRM never play.

The unit decodes in software on its CPU (Intel Apollo Lake, x86-64). The picture is scaled to the *Picture size*
setting (720p by default) and the *Frame rate* cap (30 fps) before it reaches the renderer; 1080p HEVC or
60 fps films may need *Faster decoding* or a smaller size. When decoding falls behind, frames are dropped
to keep the picture with the sound, and the page says so.

## How it works

```
USB stick ──> ffprobe (streams, size, rotation, interlacing)
         ├──> ffmpeg: picture -> scaled I420 frames ──> /dev/shm/mgu-video-movies ──> GPU renderer (cv.video)
         ├──> ffmpeg: sound -> 48 kHz S16 stereo ──> volume ──> mgu-pcm ──> ALSA (the car's media channel)
         └──> ffmpeg: the film's subtitles -> SRT ──> drawn over the picture
```

- `usb.js`: sticks and folders. `MOVIES_ROOTS=/a:/b` (an environment variable) names the folders to list
  instead (the emulator, a PC).
- `player.js`: one `ffmpeg` for the picture and one for the sound, from the same point in the film. The
  clock is the sound's (what the speakers played, from `mgu-pcm`), so the picture follows the sound; with no
  sound it is a clock of its own (not the unit's time of day, which is set while it runs). Frames are queued (at most 24 MB) and shown at their time; late ones are
  dropped. Seeking starts both again from the new point. TS, M2TS, VOB and OGV files have no index: there the picture is
  decoded from a key frame before the place (how far apart they are is measured when the film is opened). At another speed the sound goes through FFmpeg's `atempo`
  and the clock runs that much faster or slower; over 1x fewer of the film's frames are asked for, so the
  *Frame rate* cap holds for what the screen gets.
- `mgvf.js`: the frame file the renderer reads (a 64-byte header, three I420 slots; the renderer's protocol, *Video*, in the kit's PROTOCOL.md).
  The renderer redraws by itself when a new frame is in it, so the app's own loop runs at 4 fps.
- `audio.js`: the sound device (iDrive 7: `plug:smartx:CarLifeMedia_CF_48_STEREO`, iDrive 8:
  `plug:smartx:MediaSink_AudioOut_Front_CF_48_COMBINED_STEREO_MULTICHANNEL`), played by `bin/mgu-pcm`
  directly, else through the Movies sound service (`/run/mgu-pcm/pcm.sock`, `kit/movies-audio`). On iDrive 7 an
  app's own user is refused ("No such device", seen in a car), so the service is needed there: *Movies sound* in the
  Store (`/var/opt/movies-audio`), or the car kit's (`/var/opt/mgu-movies-sound`, `mgu-app-install.sh movies-sound`).
  Either starts with the next start of the head unit. At most 0.3 s of sound is on its way, so the volume and a pause
  take effect at once.
- `speakers.js`: on iDrive 7 the device is heard only while the car's audio manager has its source (CarLife's, 287)
  connected to the main speakers (1024). Connected when a film plays, ended 5 s after it stops; when the driver picks
  another source in the car, the film pauses. Test: `node kit/tools/test_movies_speakers.js`.
- `subs.js`: SRT parsing, sidecar files, tags and drawings taken out. `letters.js` and `fonts/`: the letters the kit's
  own fonts have not (made by `kit/tools/bake_fonts.py wide wide_bold`).
- The installer leaves app files without the right to run: the app copies `bin/` to its data folder and
  makes the programs runnable there (`prepareBins`; `MOVIES_BIN=<folder>` uses programs from elsewhere).

## Build

```sh
sh third_party/ffmpeg/build.sh      # once: apps/movies/bin/ (10 to 20 minutes; Docker or Podman)
python3 kit/tools/build.py movies   # dist/movies@<version>.mgu
node kit/tools/test_movies_player.js && node kit/tools/test_movies_speakers.js
```

`build.sh` downloads FFmpeg's source (checked by SHA-256) and builds it in an Ubuntu 18.04 x86-64 container,
so the programs need glibc 2.27 at most and nothing but libc, libm, libpthread and libdl (`mgu-pcm`, to open the unit's
libasound). They are linked for the
unit's loader, `/lib/ld-linux-x86-64.so.2`: the unit has no `/lib64`, and a program linked the usual way is
"not found" there although the file exists. The app needs the GPU
renderer (`idrive7-renderd` 2.1.19 or later, which can show video).

Try it on the PC: `MOVIES_ROOTS=/path/to/films node kit/tools/emu.js movies` (the emulator shows the
frames; there is no sound on the PC). The emulator is part of the MGU App Kit, not of the repository the Store builds
Movies from.

## Tried on a car

iDrive 7: the stick's films are listed and play with their picture (1.0.2) and their sound (1.1.0), and the controls
go away by themselves (1.2.1).

## Not yet tried on a car

These are open until someone runs it in a car:

- The top bar and the back arrow that go away with the controls (1.3.0).
- What 1.4.0 changed (exact places in TS / VOB films, sound off at once on a pause, more letters, the changed sound
  service): tried off the car only, with the same programs on the same Node.js version.
- Whether the car goes back to its own source by itself after a film. On iDrive 8 the media channel needs the
  HMI's audio focus (DynamicMediaPlayer), which the app does not ask for yet.
- How fast the unit decodes: the *Picture size* and *Frame rate* defaults may need to come down. The
  programs run inside the app's own limits (`app.json`: `cpuLimit` 100, `memoryKB` 256 MB), and how the
  unit applies `cpuLimit` (one core or a share of all) is not known.

## Sources

- The unit's USB mounts and audio devices: [IterioDev/car-apps](https://github.com/IterioDev/car-apps)
  (`tools/iteriodev-drplay/usb-rw.sh`) and [issue 4](https://github.com/IterioDev/car-apps/issues/4).
- The way of the sound on iDrive 7 (a service as `nobody` in the group `mgu_alsa`, source 287 to sink 1024): the notes
  in [aurelmarius/bmw-test-apps](https://github.com/aurelmarius/bmw-test-apps); only the facts, no code of it is used.
- Video players others made for the unit: [aurelmarius/bmw-test-apps](https://github.com/aurelmarius/bmw-test-apps)
  (`native/emby-player`, `native/uxplay-mgu`), [mgu-store pull request 30](https://github.com/robertnisipeanu/mgu-store/pull/30),
  and the [Bimmerpost thread on custom iDrive 7 apps](https://g20.bimmerpost.com/forums/showthread/2260780/custom-native-idrive-7-apps/page/18).
