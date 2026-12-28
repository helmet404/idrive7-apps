# FFmpeg in this app

`ffmpeg` and `ffprobe` in this folder are FFmpeg 7.1.1 (https://ffmpeg.org), built by
`third_party/ffmpeg/build.sh` from the unmodified release tarball
(https://ffmpeg.org/releases/ffmpeg-7.1.1.tar.xz, SHA-256 733984395e0dbbe5c046abda2dc49a5544e7e0e1e2366bba849222ae9e3a03b1)
with decoders, demuxers and filters only and no GPL or non-free parts, so they are under the
GNU Lesser General Public License, version 2.1 or later (COPYING.LGPLv2.1 in this folder).

The complete source is that tarball; the build script in this repository rebuilds the same
binaries from it. FFmpeg is a trademark of Fabrice Bellard, originator of the FFmpeg project.

Configured with:

```
--prefix=/tmp/ffi --disable-everything --disable-autodetect --disable-doc --disable-debug --disable-network --disable-ffplay --disable-avdevice --disable-postproc --disable-shared --enable-static --enable-ffmpeg --enable-ffprobe --enable-pthreads --enable-zlib --enable-swscale --enable-swresample --enable-avfilter --enable-protocol='file,pipe' --enable-demuxer='matroska,mov,avi,mpegps,mpegts,flv,asf,ogg,mpegvideo,h264,hevc,m4v,mp3,aac,ac3,eac3,wav,ivf,rm,dv,mxf,nut,flac,w64,srt,ass,webvtt' --enable-decoder='h264,hevc,mpeg1video,mpeg2video,mpeg4,msmpeg4v1,msmpeg4v2,msmpeg4v3,h263,h263i,h263p,flv,vp6,vp6a,vp6f,vp8,vp9,theora,wmv1,wmv2,wmv3,vc1,mjpeg,prores,dvvideo,rv30,rv40,svq3,aac,aac_latm,ac3,eac3,mp1,mp2,mp3,mp1float,mp2float,mp3float,opus,vorbis,flac,alac,dca,truehd,mlp,wmav1,wmav2,wmapro,cook,amrnb,amrwb,adpcm_ms,adpcm_ima_wav,adpcm_ima_qt,pcm_s16le,pcm_s16be,pcm_s24le,pcm_s24be,pcm_s32le,pcm_u8,pcm_f32le,pcm_f64le,pcm_alaw,pcm_mulaw,pcm_dvd,pcm_bluray,subrip,srt,ass,ssa,movtext,webvtt,text' --enable-parsers --enable-filter='buffer,abuffer,buffersink,abuffersink,scale,format,aformat,aresample,fps,null,anull,volume,setsar,transpose,hflip,vflip,trim,atrim,yadif,acompressor,atempo' --enable-encoder='rawvideo,pcm_s16le,wrapped_avframe,subrip' --enable-muxer='rawvideo,pcm_s16le,srt,null' --extra-ldflags='-Wl,--as-needed -Wl,--dynamic-linker=/lib/ld-linux-x86-64.so.2'
```
