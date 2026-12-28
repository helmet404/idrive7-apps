#!/bin/sh
# Builds the Movies app's native helpers for the head unit (x86-64 Linux, glibc 2.27 like the GPU renderer):
#
#   apps/movies/bin/ffmpeg    FFmpeg 7.1.1, decode only: the formats and codecs of films on a USB stick,
#   apps/movies/bin/ffprobe   their libraries linked in statically (only glibc and libm from the unit)
#   apps/movies/bin/mgu-pcm   the sound helper (mgu-pcm.c: PCM to the unit's ALSA, libasound opened at run time),
#                             also kit/movies-audio/mgu-pcm (the sound service, for apps the audio devices refuse)
#
# Needs Docker or Podman (an x86-64 image: on an ARM Mac it runs emulated, about 20 minutes). The FFmpeg
# source is downloaded once into third_party/ffmpeg/build/ and checked by SHA-256.
#
#   third_party/ffmpeg/build.sh
#
# FFmpeg is LGPL-2.1-or-later as configured here (no GPL parts): its licence and source offer are in
# apps/movies/bin/FFMPEG-LICENSE.md, written by this script.
set -eu
FF_VER=7.1.1
FF_SHA=733984395e0dbbe5c046abda2dc49a5544e7e0e1e2366bba849222ae9e3a03b1
IMAGE=docker.io/library/ubuntu:18.04
# The unit has no /lib64: a program linked with the compiler's default loader (/lib64/ld-linux-x86-64.so.2) is there
# but "not found" (ENOENT) when started. Same as UNIT_LD in kit/renderd/Makefile.
UNIT_LOADER=/lib/ld-linux-x86-64.so.2

if [ "${FFBUILD_IN:-0}" != 1 ]; then
    here=$(cd "$(dirname "$0")" && pwd)
    root=$(cd "$here/../.." && pwd)
    mkdir -p "$here/build" "$root/apps/movies/bin"
    tar="$here/build/ffmpeg-$FF_VER.tar.xz"
    if [ ! -f "$tar" ]; then
        echo "downloading FFmpeg $FF_VER"
        curl -fsSL -o "$tar.part" "https://ffmpeg.org/releases/ffmpeg-$FF_VER.tar.xz" && mv "$tar.part" "$tar"
    fi
    got=$( (sha256sum "$tar" 2>/dev/null || shasum -a 256 "$tar") | cut -d' ' -f1)
    [ "$got" = "$FF_SHA" ] || { echo "ffmpeg-$FF_VER.tar.xz: SHA-256 $got, expected $FF_SHA" >&2; exit 1; }
    run=$(command -v docker || command -v podman || true)
    [ -n "$run" ] || { echo "needs docker or podman" >&2; exit 1; }
    "$run" run --rm --platform linux/amd64 -e FFBUILD_IN=1 -e FF_VER="$FF_VER" \
        -v "$here:/src" -v "$root/apps/movies/bin:/out" "$IMAGE" sh /src/build.sh
    # the sound service (kit/movies-audio, a tool the deploy tool installs) carries the same mgu-pcm
    cp "$root/apps/movies/bin/mgu-pcm" "$root/kit/movies-audio/mgu-pcm" && chmod 755 "$root/kit/movies-audio/mgu-pcm"
    exit 0
fi

# ---------- inside the container ----------
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends apt-utils build-essential nasm pkg-config xz-utils zlib1g-dev >/dev/null
# zlib (compressed Matroska headers, compressed MP4 moov) linked in statically
rm -f /usr/lib/x86_64-linux-gnu/libz.so
# the unit's loader path, so that what is built here also runs here (configure starts its test programs)
[ -e $UNIT_LOADER ] || ln -s /lib64/ld-linux-x86-64.so.2 $UNIT_LOADER
jobs=$(nproc)
w=/tmp/ff && rm -rf $w && mkdir -p $w && cd $w
tar xf /src/build/ffmpeg-$FF_VER.tar.xz
cd ffmpeg-$FF_VER

DEMUX=matroska,mov,avi,mpegps,mpegts,flv,asf,ogg,mpegvideo,h264,hevc,m4v,mp3,aac,ac3,eac3,wav,ivf,rm,dv,mxf,nut,flac,w64,srt,ass,webvtt
VDEC=h264,hevc,mpeg1video,mpeg2video,mpeg4,msmpeg4v1,msmpeg4v2,msmpeg4v3,h263,h263i,h263p,flv,vp6,vp6a,vp6f,vp8,vp9,theora,wmv1,wmv2,wmv3,vc1,mjpeg,prores,dvvideo,rv30,rv40,svq3
ADEC=aac,aac_latm,ac3,eac3,mp1,mp2,mp3,mp1float,mp2float,mp3float,opus,vorbis,flac,alac,dca,truehd,mlp,wmav1,wmav2,wmapro,cook,amrnb,amrwb,adpcm_ms,adpcm_ima_wav,adpcm_ima_qt,pcm_s16le,pcm_s16be,pcm_s24le,pcm_s24be,pcm_s32le,pcm_u8,pcm_f32le,pcm_f64le,pcm_alaw,pcm_mulaw,pcm_dvd,pcm_bluray
# text subtitles (in the film or a .srt beside it): read out as SubRip, drawn by the app
SDEC=subrip,srt,ass,ssa,movtext,webvtt,text
FILTERS=buffer,abuffer,buffersink,abuffersink,scale,format,aformat,aresample,fps,null,anull,volume,setsar,transpose,hflip,vflip,trim,atrim,yadif,acompressor,atempo

./configure --prefix=/tmp/ffi \
    --disable-everything --disable-autodetect --disable-doc --disable-debug --disable-network \
    --disable-ffplay --disable-avdevice --disable-postproc --disable-shared --enable-static \
    --enable-ffmpeg --enable-ffprobe --enable-pthreads --enable-zlib \
    --enable-swscale --enable-swresample --enable-avfilter \
    --enable-protocol=file,pipe \
    --enable-demuxer=$DEMUX --enable-decoder=$VDEC,$ADEC,$SDEC --enable-parsers \
    --enable-filter=$FILTERS \
    --enable-encoder=rawvideo,pcm_s16le,wrapped_avframe,subrip --enable-muxer=rawvideo,pcm_s16le,srt,null \
    --extra-ldflags="-Wl,--as-needed -Wl,--dynamic-linker=$UNIT_LOADER" \
    > /tmp/configure.log 2>&1 || { tail -40 /tmp/configure.log; exit 1; }
grep -i 'warning' /tmp/configure.log || true
# a name configure does not know is only a warning there, and the film that needs it does not play
if grep -q 'did not match anything' /tmp/configure.log; then exit 1; fi
make -j"$jobs" >/tmp/make.log 2>&1 || { tail -60 /tmp/make.log; exit 1; }
strip -o /out/ffmpeg ffmpeg
strip -o /out/ffprobe ffprobe

# the sound helper: libasound comes from the unit at run time (dlopen)
gcc -O2 -Wall -Wl,--dynamic-linker=$UNIT_LOADER -o /out/mgu-pcm /src/mgu-pcm.c -ldl
strip /out/mgu-pcm
chmod 755 /out/ffmpeg /out/ffprobe /out/mgu-pcm

# what they need from the unit: its loader, glibc's libraries only, at most glibc 2.27
for b in ffmpeg ffprobe mgu-pcm; do
    interp=$(readelf -l /out/$b | sed -n 's/.*Requesting program interpreter: \(.*\)]/\1/p')
    [ "$interp" = $UNIT_LOADER ] || { echo "$b: loader '$interp', the unit has $UNIT_LOADER" >&2; exit 1; }
    echo "$b: $(du -k /out/$b | cut -f1) KiB, needs: $(objdump -p /out/$b | awk '/NEEDED/ { printf "%s ", $2 }')"
    objdump -T /out/$b | grep -o 'GLIBC_[0-9.]*' | sort -t. -k2,2n -k3,3n -u | tail -1
done
/out/ffmpeg -hide_banner -version | head -1
/out/ffmpeg -hide_banner -decoders 2>/dev/null | grep -c '^ [VAS]' | sed 's/^/decoders: /'
/out/ffmpeg -hide_banner -demuxers 2>/dev/null | grep -c '^ D' | sed 's/^/demuxers: /'

cp COPYING.LGPLv2.1 /out/
cat > /out/FFMPEG-LICENSE.md <<EOF
# FFmpeg in this app

\`ffmpeg\` and \`ffprobe\` in this folder are FFmpeg $FF_VER (https://ffmpeg.org), built by
\`third_party/ffmpeg/build.sh\` from the unmodified release tarball
(https://ffmpeg.org/releases/ffmpeg-$FF_VER.tar.xz, SHA-256 $FF_SHA)
with decoders, demuxers and filters only and no GPL or non-free parts, so they are under the
GNU Lesser General Public License, version 2.1 or later (COPYING.LGPLv2.1 in this folder).

The complete source is that tarball; the build script in this repository rebuilds the same
binaries from it. FFmpeg is a trademark of Fabrice Bellard, originator of the FFmpeg project.

Configured with:

\`\`\`
$(sed -n 's/^.*FFMPEG_CONFIGURATION "\(.*\)"$/\1/p' config.h)
\`\`\`
EOF
echo done
