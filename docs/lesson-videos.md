# Lesson videos: hosting

The guide picker (flag `DCH_GUIDE_PICKER=1`, off by default) plays a short lesson video before each
level's quiz. If a video is missing or fails to load the page shows "Video unavailable" and Continue; the
quiz is never blocked.

## Decision: the compressed videos are committed under `public/lesson-videos/`

The sources are 932 MB (the 16 v3 lesson files are 835 MB; the wallet level's two files add 97 MB), far too
big for git. Compressed they are **58.2 MB for all 18 files, the largest 4.03 MB**, so they are committed
(no Git LFS: every file is far under GitHub's 50 MB warning, and the total is under 100 MB).

- The game serves them itself at `/lesson-videos/<file>` (the default `DCH_GUIDE_VIDEO_BASE`), with byte-range
  support (`206 Partial Content`, `Accept-Ranges: bytes`, `416` past the end). Video seeking needs ranges, and
  Safari will not play an mp4 without them. The generic static route reads whole files and has no ranges, so
  `/lesson-videos/` has its own handler in `src/server.ts` (mp4 only, only that folder).
- With the flag off the folder is not served at all (404), as before this feature.
- No deploy step is needed beyond deploying the repository. Nothing is uploaded anywhere.
- To host the files elsewhere (a proxy serving the folder, or a CDN) set `DCH_GUIDE_VIDEO_BASE` to a same-origin
  path or an `https://` URL. With a CDN the proxy's `media-src` must allow its host, and the host must support
  range requests and `Content-Type: video/mp4`.
- Rate limit: the video route falls in the `read` class (120 requests per minute per IP). A browser makes a few
  range requests per video, so a classroom behind one NAT should either raise `DCH_RL_READ_MAX` or serve
  `/lesson-videos/` from the reverse proxy (same path, nothing else changes).
- Traffic is about 3 MB per video watched: 1,000 players watching all eight lessons is roughly 20 to 29 GB.
  If that outgrows the host, move the files behind a proxy or CDN and change only `DCH_GUIDE_VIDEO_BASE`.

## Files

File names are in `public/guides.js` (`LESSON_VIDEOS`). The wallet level (Level 0) keeps its first-lesson
files; the eight scored levels use the v3 files. The compressed file keeps the source file name.

| Level | File | Source MB | Compressed MB |
| --- | --- | --- | --- |
| wallet | `level1-guide-a.mp4` | 62.7 | 4.03 |
| wallet | `level1-guide-b-v2.mp4` | 34.4 | 3.42 |
| issue | `issue-guide-a-v3.mp4` | 70.8 | 3.67 |
| issue | `issue-guide-b-v3.mp4` | 36.2 | 2.74 |
| freeze | `freeze-guide-a-v3.mp4` | 72.7 | 3.77 |
| freeze | `freeze-guide-b-v3.mp4` | 35.9 | 2.86 |
| creds | `creds-guide-a-v3.mp4` | 69.5 | 3.49 |
| creds | `creds-guide-b-v3.mp4` | 33.1 | 2.56 |
| domain | `domain-guide-a-v3.mp4` | 67.6 | 3.50 |
| domain | `domain-guide-b-v3.mp4` | 32.9 | 2.60 |
| batch | `batch-guide-a-v3.mp4` | 67.3 | 3.65 |
| batch | `batch-guide-b-v3.mp4` | 37.0 | 3.03 |
| vault | `vault-guide-a-v3.mp4` | 72.6 | 3.71 |
| vault | `vault-guide-b-v3.mp4` | 34.7 | 2.65 |
| lend | `lend-guide-a-v3.mp4` | 67.8 | 3.55 |
| lend | `lend-guide-b-v3.mp4` | 30.8 | 2.49 |
| confidential | `confidential-guide-a-v3.mp4` | 68.6 | 3.48 |
| confidential | `confidential-guide-b-v3.mp4` | 37.5 | 2.97 |
| **Total, 18 files** | | **932.1** | **58.17** |

Encoded one or two at a time with:

```
ffmpeg -i in.mp4 -vf scale=-2:720 -c:v libx264 -crf 28 -preset medium -pix_fmt yuv420p \
       -c:a aac -b:a 64k -movflags +faststart out.mp4
```

The 16 v3 files alone: 835.0 MB to 50.7 MB (the earlier two-file estimate was about 51 MB). Sources are
1440x1440 H.264, 53 to 60 s; outputs are 720x720 H.264 plus AAC, 4 to 6 s of encoding each.

Spot checks on `issue-guide-a-v3`, `lend-guide-b-v3` and `confidential-guide-a-v3`: video and audio start at
0.000 s in source and output, video duration is identical, audio duration is within 18 ms of the source, and the
audio/video duration gap is under 25 ms in every output (so no drift). The sources have no caption track and no
burned-in captions, and the outputs match them frame for frame at 10%, 50% and 90%.

## Re-encoding

Put the new sources somewhere outside the repo, encode with the command above, and replace the file in
`public/lesson-videos/` under the same name (the manifest and a repo test expect exactly the 18 names in the
table). The browser cache keeps a video for an hour; change the file name in `public/guides.js` when a lesson is
re-recorded.
