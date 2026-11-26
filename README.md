# Studio Director

A mobile-first AI interview director. It asks you interview questions out loud, records your answers on your phone, and gives you a video plus a **markers JSON** (where each answer starts and ends) to hand to the Grok Bot **Studio - Content** (agent `1e5a0779-3c67-41b8-b8da-4fac6f2a842b`).

Static site: `index.html`, `style.css`, `app.js`. No build step, no server, no CDNs, no dependencies.

## Hosting (HTTPS is required for the camera)
Browsers only give camera and mic access to HTTPS pages (or `localhost`). Put these three files on any static host:

- **Netlify Drop:** go to app.netlify.com/drop and drag in the folder. You get an `https://` URL in seconds.
- **GitHub Pages:** push the three files to a repo, then Settings, Pages, Deploy from branch.
- Cloudflare Pages, Vercel, S3 plus CloudFront also work.

Local test: `cd studio_director && python3 -m http.server 8000`, open `http://localhost:8000` (localhost counts as secure on the same machine only, not from your phone).

The URL you get is `{DIRECTOR_URL}` in `STUDIO_ADDON.txt`.

## Using it
1. **Questions.** Open the app. Paste one question per line, with an optional coaching note after ` | `:
   ```
   What's the biggest mistake first-time buyers make? | Give a number, then a 10-second story
   ```
   JSON also works: `[{"q":"...","note":"..."}]` (plain strings are fine too, and `{ "questions": [...] }`). Or tap **Sample set** for 6 Tri-Valley buyer questions. The last set is remembered on the device.
2. **Voice.** Pick a voice (voices marked ★ are the natural-sounding ones), set the speed, mute if you'd rather read. By default the recording **pauses while a question is spoken**, so the director's voice never ends up in your video.
3. **Shoot.** Tap *Open camera & start*, allow camera and mic, frame yourself, flip cameras if needed (before recording), tap *Start recording*. The director asks Question 1; you answer. Tap **Next** or **swipe up** when done. A timer shows how long you've been talking, with a nudge at 45s (and a stronger one at 60s).
   - **Redo** during an answer discards that take and re-asks the same question. Tapped while a question is being asked, it discards your previous answer and re-asks that one.
   - Tapping Next while a question is being spoken skips the speech.
   - **Finish** ends early and keeps the answer in progress. Finishing the last question ends automatically.
   - Keyboard (desktop): Space or Right arrow = Next, `R` = Redo.
4. **Finish.** You get a preview, then **Share video + markers** (Web Share sheet: choose Messages, Files, or whichever route gets them into the Grok Bot app chat with Studio - Content), or **Download** both, or **Copy markers text**. Keep the page open until it's sent. The recording lives in memory only.

### Optional: live director cues
A toggle (off by default, and never on iPhone or iPad, where speech recognition fights the microphone) live-transcribes you on desktop and Android and shows light cues: *Wrap it up*, *Too long*, filler-word count (um, uh, like, you know, basically, literally, actually...), and *Slow down*. It also stores a rough transcript per answer in the markers. **Caveat:** speech recognition and video recording share the microphone, and on some phones (notably iPhone) turning it on can mute or cut the recorded audio. Do a 10-second test before trusting it. Studio re-transcribes everything with faster-whisper anyway, so you lose nothing by leaving it off.

## Markers JSON
```json
{
  "recordedAt": "2026-11-26T21:03:10.123Z",
  "mimeType": "video/mp4",
  "videoFile": "studio-director-20261126-210310.mp4",
  "durationSec": 6.87,
  "timeUnit": "seconds from start of video file",
  "pausedWhileAsking": true,
  "questions": [
    { "index": 0, "take": 1, "q": "...", "note": "...", "start": 0.0, "end": 2.6, "discarded": true,  "transcript": "" },
    { "index": 0, "take": 2, "q": "...", "note": "...", "start": 2.64, "end": 4.19, "discarded": false, "transcript": "" }
  ]
}
```
`index` is 0-based. `start`/`end` are seconds into the video file and already account for the paused-while-asking gaps (paused time is not in the file). Redone answers show up as extra entries with `discarded: true`.

## Building `?q=` links
The link is `{your URL}?q=` plus the base64url of a UTF-8 JSON array of `{q, note}` (standard base64 with `+`→`-`, `/`→`_`, no `=` padding).

Python:
```python
import base64, json
qs = [{"q": "What's the biggest mistake first-time buyers make?", "note": "Give a number, then a story"}]
print("https://YOUR-SITE/?q=" + base64.urlsafe_b64encode(json.dumps(qs).encode()).decode().rstrip("="))
```
Browser console / JS: `'?q=' + btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(qs)))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')`

Or in the app: paste your questions and tap **Copy link**.

## Browser notes
- **iPhone Safari:** needs iOS 14.3+ for `MediaRecorder` (it records **MP4/H.264**; Chrome and Firefox record MP4 or WebM depending on version, so check the file extension). Add to Home Screen for a cleaner full-screen view. Speech is unlocked by the Start tap, but iOS voices vary: install an Enhanced/Premium voice (Settings, Accessibility, Spoken Content, Voices) and pick it with ★. If the phone is on silent, the ringer switch can mute speech. Keep the screen on and the page in the foreground; Safari stops recording if you switch apps or lock the phone. Web Share with files works on iOS 15+ (video files are fine; some targets reject `.json`, in which case the app falls back to a `.txt` copy, or you can use Copy / Share markers as text).
- **Android Chrome:** records WebM or MP4 depending on version; has the best voice and speech-recognition support (Google voices).
- **Desktop:** works in Chrome/Edge/Firefox/Safari; Web Share with files is limited (use Download).
- **speechSynthesis:** voices load asynchronously and differ per device. Some engines never fire the "finished speaking" event, so there's a safety timeout (about 0.4s per word + 3.5s) so the shoot never gets stuck. If speech isn't available at all, questions show as text.
- **Orientation:** the video takes the orientation of the phone when you start recording, so hold it vertical for 9:16.
- Long shoots are held in memory (~5 Mbps, about 40 MB per minute). Keep shoots under about 15 minutes.

## Verifying
`test_e2e.py` runs headless Chrome with fake camera/mic (`--use-fake-device-for-media-stream --use-fake-ui-for-media-stream`): loads a `?q=` link, shoots 2 questions with a redo, finishes, checks the output blob, markers and downloads, and writes screenshots to `shots/`. Run: `python3 -m venv v && v/bin/pip install playwright && v/bin/python test_e2e.py` (edit the Chrome path inside if not at `/usr/bin/google-chrome`).
