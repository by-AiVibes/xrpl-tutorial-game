# Lesson videos: hosting proposal

The guide picker (flag `DCH_GUIDE_PICKER=1`, off by default) plays a short lesson video before each
level's quiz. The videos are **not in this repository**: the 16 v3 lesson files are 835 MB
(the whole lessons folder on the build box is 2.6 GB with clips and review files), too big for git. The page
asks for them at `DCH_GUIDE_VIDEO_BASE` (default `/lesson-videos/`, a same-origin path; or an `https://` URL).
File names are in `public/guides.js` (`LESSON_VIDEOS`).

## Files

| Level id | Guide A | Guide B |
| --- | --- | --- |
| wallet (Level 0, unchanged, not part of the v3 set) | `level1-guide-a.mp4` | `level1-guide-b-v2.mp4` |
| issue | `issue-guide-a-v3.mp4` | `issue-guide-b-v3.mp4` |
| freeze | `freeze-guide-a-v3.mp4` | `freeze-guide-b-v3.mp4` |
| creds | `creds-guide-a-v3.mp4` | `creds-guide-b-v3.mp4` |
| domain | `domain-guide-a-v3.mp4` | `domain-guide-b-v3.mp4` |
| batch | `batch-guide-a-v3.mp4` | `batch-guide-b-v3.mp4` |
| vault | `vault-guide-a-v3.mp4` | `vault-guide-b-v3.mp4` |
| lend | `lend-guide-a-v3.mp4` | `lend-guide-b-v3.mp4` |
| confidential | `confidential-guide-a-v3.mp4` | `confidential-guide-b-v3.mp4` |

All 16 v3 files exist on the build box. Source: 1440x1440 H.264, 53 to 60 s each, 31 to 73 MB (guide A files
about 70 MB, guide B files about 35 MB). If a video is missing or fails to load the page shows
"Video unavailable" and Continue; the quiz is never blocked.

## Measured: 720p H.264, CRF 28, faststart

```
ffmpeg -i in.mp4 -vf scale=-2:720 -c:v libx264 -crf 28 -preset medium -pix_fmt yuv420p \
       -c:a aac -b:a 64k -movflags +faststart out.mp4
```

| Sample (v3) | Source | Compressed | Ratio |
| --- | --- | --- | --- |
| `issue-guide-a-v3.mp4` (guide A) | 70.8 MB | 3.7 MB | 5.2% |
| `lend-guide-b-v3.mp4` (guide B) | 30.8 MB | 2.5 MB | 8.1% |

Output was 720x720 H.264 plus AAC, about 425 kbit/s video for the guide A sample and 310 kbit/s for the guide
B sample. Encoding took 4 to 6 s per video. A talking head on a plain background compresses well.

Extrapolated to all 16 files by guide (guide A files 557 MB at 5.2%, guide B files 278 MB at 8.1%):

| | Source | Compressed (estimate) |
| --- | --- | --- |
| Guide A, 8 files | 557 MB | about 29 MB |
| Guide B, 8 files | 278 MB | about 23 MB |
| **All 16 files** | **835 MB** | **about 51 MB** (range 43 to 68 MB if every file lands at the lower or higher ratio) |

Only two files were encoded, so treat the total as an estimate. A player downloads one video at a time:
about 2.5 to 3.7 MB each. (The wallet level's two files are not in this set. An earlier sample of
`level1-guide-b-v2.mp4` went from 34.4 MB to 3.4 MB with the same settings.)

## Option (a): compress, serve from the game's own static host

- Encode once with the command above, copy the compressed files (plus the two wallet-level files) to a folder on the game host, and have the
  reverse proxy serve that folder at `/lesson-videos/` (the default base). The Node server does not serve
  them: it reads whole files without range support, which is wrong for video.
- Proxy needs: `Accept-Ranges` (any static file server does this), `Cache-Control: public, max-age=31536000, immutable`
  (rename a file when it changes), and `Content-Type: video/mp4`.
- CSP: stays `self`-only, since the videos are same-origin. Nothing to change.
- Cost: about 51 MB on disk. Traffic is about 3 MB per video watched, so 1,000 players watching all eight
  lessons is about 20 to 29 GB. That is the one number to watch on a small host.
- No third party, no new account, no new failure mode. The same host that serves the game serves the lessons.

## Option (b): a CDN or object store

- Upload the files (compressed or not) to a bucket behind a CDN and set `DCH_GUIDE_VIDEO_BASE=https://<cdn host>/lessons/`.
- CSP: `media-src` must allow the CDN host. The CDN needs range requests and `Content-Type: video/mp4`.
- Pros: the game host carries none of the video traffic, and the files are close to the player.
- Cons: a new account, a new bill, a second place to deploy, and another host in the page's CSP. Egress is
  charged per GB, so the same 20 to 29 GB per 1,000 players is a cost, not a number to watch.
- Still worth compressing first: with the originals, 1,000 players each watching eight lessons would pull
  roughly 280 to 560 GB (the originals average 35 MB for guide B and 70 MB for guide A).

## Recommendation

Do (a). Compress to 720p H.264 CRF 28 (about 51 MB for the 16 lessons) and serve from the game's own static
host at `/lesson-videos/`. The lessons are small once compressed, there is nothing to sign up for or pay for,
and the CSP and the hosting stay as they are. Move to (b) by changing only `DCH_GUIDE_VIDEO_BASE` if video traffic
ever outgrows the host. The page code is the same either way.

Nothing in this change uploads or deploys anything. The measurements above were made by encoding two sample
files on the build box.
