"use client";

// Landing-page promo video (replaced the "What's inside" screenshots, Dec 30, 2026).
// - Wide cut on desktop/tablet, vertical cut on phones held upright (VERTICAL_QUERY).
// - Plays WITH sound when it scrolls into view. Browsers usually block unmuted autoplay; then it plays
//   muted with a big "Tap for sound" pill, and the first tap/click anywhere turns the sound on
//   (starting over if more than 5 s of the voice-over were missed).
// - A Mute toggle (aria-pressed) whenever it plays; the visitor's own choice is remembered.
// - Pressing Play starts it with sound. Pauses when scrolled out of view.
// - prefers-reduced-motion: no autoplay, poster + Play.
// - Dec 30 hotfix (did not play on a real iPhone): the <video> has its <source>s in the HTML from the start
//   (preload="metadata", poster), so it is always playable, even before React or with JS off (native
//   controls then). Pressing Play / tapping anywhere on the cover calls play() synchronously inside the tap
//   (iOS Safari only allows sound when play() runs in the gesture itself). If play() is refused for any
//   reason, the cover goes away and the browser's own controls show, so there is never a dead poster.
//   Autoplay on scroll is only an extra; when even muted autoplay is off (Low Power Mode) the big Play stays.
// - A fixed aspect-ratio box: nothing shifts while it loads.
// - Dec 30 v3 (cut v3: picture + sound from frame 1, crossfades between scenes): the poster IS frame 1 of
//   each cut, so the cover → video swap is seamless; preload switches to "auto" once the video is near.
// - Dec 31 (still "Video didn't load" on a real iPhone): when every <source> fails, it retries once with the
//   current cut's URL and a fresh cache key (src attribute, so the browser's own MediaError is readable); if that
//   fails too, the cover goes away and the browser's controls show, plus an "open the video" link. Failures and
//   the first successful start are reported to /video/diag (logged by the site Worker; no personal data).
// - Dec 31 PM (still failed inline on his iPhone, while the same file opened on its own played): the Worker
//   logs showed iOS downloading every cut completely (206) and then failing, and never asking for the
//   captions file. The one thing the inline player had that Safari's own video page does not is the
//   <track> element: on iPhone, WebKit hands a <track> to Apple's player as an "out-of-band" caption track
//   (iOS-only code path), so the whole video can fail there without the .vtt ever being requested. The
//   captions are burned into the picture, so the <track> is gone (nothing is lost for viewers).
//   If the player still fails, it no longer retries on the same element: it swaps in a BARE <video src controls
//   playsinline> (no <source>s, no cover, no extra attributes; what Safari's own video page uses), and only if
//   that fails too shows the "Open it on its own" link. Reports now say whether the service worker controlled
//   the page and which element failed.
// - Dec 31 late PM (it played inline on his iPhone but with NO sound, silent switch on; the same file opened on
//   its own had sound): the muted autoplay preview puts an iPhone page's audio in the "ambient" category, which
//   the ring/silent switch silences, and unmuting the element afterwards doesn't move it back. Now every tap
//   that turns the sound on (Tap for sound, Play, the Mute toggle, the browser's own volume control) first sets
//   navigator.audioSession.type = "playback" (media playback, not silenced by the switch), then muted = false,
//   then play(), all synchronously inside the tap. Muting hands the session back ("auto"). The element's muted
//   is driven only from code (no React `muted` prop that a re-render could re-apply), on whichever <video> is
//   mounted (styled or bare fallback). No Web Audio anywhere: the sound is the element's own. Reports now carry
//   muted / volume / audio tracks / audio session, plus a "sound-on" report once sound is really on.
import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { Play, Volume2, VolumeX } from "lucide-react";
import { assetPath } from "@/lib/asset";
import {
  DIAG_PATH,
  PROMO,
  VERTICAL_QUERY,
  isAutoplayBlocked,
  pickOrientation,
  audioSessionType,
  promoDiag,
  readMutedPref,
  releasePlaybackAudio,
  requestPlaybackAudio,
  retryUrl,
  saveMutedPref,
  shouldRestartOnUnmute,
  type PromoDiagEvent,
  type PromoOrientation,
} from "@/lib/promo-video";

function sendDiag(payload: Record<string, string | number | boolean>) {
  try {
    const body = JSON.stringify(payload);
    if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      navigator.sendBeacon(assetPath(DIAG_PATH), new Blob([body], { type: "text/plain" }));
    }
  } catch {
    /* reporting is best effort */
  }
}

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function PromoVideo() {
  const frameRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [orientation, setOrientation] = useState<PromoOrientation | null>(null);
  const [started, setStarted] = useState(false); // has shown a playing frame → poster overlay gone
  const [muted, setMuted] = useState(false);
  const [blockedMuted, setBlockedMuted] = useState(false); // muted only because the browser blocked sound
  const [failed, setFailed] = useState(false);
  // play() was refused or the file failed: hand over to the browser's own controls.
  const [nativeControls, setNativeControls] = useState(false);
  // Dec 31: after every <source> failed, a bare <video src> replaces the styled one (fresh element).
  const [bareSrc, setBareSrc] = useState<string | null>(null);

  // Mutable state the event handlers share (no re-render needed).
  const lastMuted = useRef(false); // what we last set, to tell our own changes from the native controls'
  const prefMuted = useRef(false); // the visitor's saved choice
  const blockedRef = useRef(false);
  const mutedSince = useRef<number | null>(null);
  const userPaused = useRef(false);
  const pausingForScroll = useRef(false);
  const inView = useRef(false);
  const reducedMotion = useRef(false);
  const resume = useRef<{ time: number; play: boolean } | null>(null);
  const attempt = useRef(0); // 0: the <source>s; 1: the bare fallback element with a fresh URL
  const reportedPlaying = useRef(false);
  const retryAutoplay = useRef(false);
  const reportedSoundOn = useRef(false);
  const uiMuted = useRef(false); // what the Mute button shows, for the reports

  const report = useCallback((event: PromoDiagEvent, src?: string) => {
    const v = videoRef.current;
    let vertical: boolean | undefined;
    try {
      vertical = window.matchMedia(VERTICAL_QUERY).matches;
    } catch {
      vertical = undefined;
    }
    sendDiag(
      promoDiag(event, v, {
        src,
        attempt: attempt.current,
        t: typeof performance !== "undefined" ? performance.now() / 1000 : undefined,
        vertical,
        online: typeof navigator !== "undefined" ? navigator.onLine : undefined,
        sw: typeof navigator !== "undefined" && "serviceWorker" in navigator ? Boolean(navigator.serviceWorker.controller) : undefined,
        el: attempt.current === 0 ? "main" : "bare",
        as: typeof navigator !== "undefined" ? audioSessionType(navigator) : undefined,
        ui: uiMuted.current,
      }),
    );
  }, []);

  const clearBlocked = useCallback(() => {
    blockedRef.current = false;
    mutedSince.current = null;
    setBlockedMuted(false);
  }, []);

  // Every <source> failed: swap in a bare <video src controls> (fresh element, fresh URL); if that fails too,
  // show the "open the video" link. Never a dead poster.
  const onLoadFailed = useCallback(
    (src?: string) => {
      const v = videoRef.current;
      report("error", src);
      if (!v) return;
      if (attempt.current === 0) {
        attempt.current = 1;
        let vertical = false;
        try {
          vertical = window.matchMedia(VERTICAL_QUERY).matches;
        } catch {
          /* keep wide */
        }
        // A new element (React key), not a src swap on this one: nothing of the styled player's state carries over.
        // The bare <video> is a NEW element (unmuted by default): give it the visitor's own choice, nothing stale
        // (applied on its loadstart, see onLoadStart).
        clearBlocked();
        lastMuted.current = prefMuted.current;
        uiMuted.current = prefMuted.current;
        setMuted(prefMuted.current);
        retryAutoplay.current = true; // once it has loaded, start it the usual way (muted + "Tap for sound" if needed)
        setBareSrc(retryUrl(assetPath(PROMO[pickOrientation(vertical)].src), Date.now()));
        setNativeControls(true); // the browser's own play button is there from the start
        setStarted(true);
        return;
      }
      setFailed(true);
      setNativeControls(true);
      setStarted(true);
    },
    [report, clearBlocked],
  );

  // The ONLY place the element's muted changes from code (the JSX has no `muted` prop), on whichever <video> is
  // mounted right now. Sound on from a tap: audio session "playback" first (iPhone silent switch), then unmute.
  const setMutedTo = useCallback((m: boolean, fromGesture = false) => {
    const v = videoRef.current;
    if (!m && fromGesture) requestPlaybackAudio(typeof navigator !== "undefined" ? navigator : undefined);
    if (m && fromGesture) releasePlaybackAudio(typeof navigator !== "undefined" ? navigator : undefined);
    if (v) {
      v.muted = m;
      v.defaultMuted = false; // never let a reload/re-mount start it muted by attribute
    }
    lastMuted.current = m;
    uiMuted.current = m;
    setMuted(m);
  }, []);

  // Report once that sound is really on (element unmuted and playing), with what the element says about audio.
  const reportSoundOn = useCallback(() => {
    const v = videoRef.current;
    if (!v || reportedSoundOn.current || v.muted || v.paused) return;
    reportedSoundOn.current = true;
    report("sound-on");
  }, [report]);

  // First tap/click anywhere after a muted autoplay → sound on (a user gesture allows it).
  const unmuteFromGesture = useCallback(() => {
    const v = videoRef.current;
    if (!v || !blockedRef.current) return;
    const restart = shouldRestartOnUnmute(v.currentTime, mutedSince.current);
    clearBlocked();
    // Same tap, in this order: audio session "playback" → muted = false → play(). Nothing async in between.
    setMutedTo(false, true);
    if (restart) v.currentTime = 0;
    userPaused.current = false;
    v.play().then(reportSoundOn, () => {});
  }, [clearBlocked, setMutedTo, reportSoundOn]);

  useEffect(() => {
    if (!blockedMuted) return;
    // "click" only: it fires for real taps and clicks, never for a scroll swipe (unmuting outside a
    // user gesture would make the browser pause the video instead).
    const onGesture = () => unmuteFromGesture();
    document.addEventListener("click", onGesture, true);
    return () => document.removeEventListener("click", onGesture, true);
  }, [blockedMuted, unmuteFromGesture]);

  const tryAutoplay = useCallback(() => {
    const v = videoRef.current;
    if (!v || reducedMotion.current || userPaused.current || v.ended || !inView.current) return;
    if (!v.paused) return;
    if (blockedRef.current) {
      // Already fell back to muted once: keep it muted (the pill is still up) and carry on.
      v.play().catch(() => {});
      return;
    }
    const wantMuted = prefMuted.current;
    setMutedTo(wantMuted);
    v.play().catch((err: unknown) => {
      if (wantMuted || !isAutoplayBlocked(err) || !inView.current) return;
      // Sound was blocked: play muted and offer "Tap for sound".
      setMutedTo(true);
      v.play()
        .then(() => {
          blockedRef.current = true;
          mutedSince.current = v.currentTime;
          setBlockedMuted(true);
        })
        .catch(() => {
          // Even muted autoplay is off (e.g. Low Power Mode): poster + Play stays, Play starts with sound.
          setMutedTo(prefMuted.current);
        });
    });
  }, [setMutedTo]);

  // Orientation + reduced motion + saved mute choice, once on the client.
  useEffect(() => {
    prefMuted.current = readMutedPref(storage());
    lastMuted.current = prefMuted.current;
    uiMuted.current = prefMuted.current;
    if (videoRef.current) videoRef.current.muted = prefMuted.current; // driven from code, not a React prop
    setMuted(prefMuted.current);
    const vq = window.matchMedia(VERTICAL_QUERY);
    const rq = window.matchMedia("(prefers-reduced-motion: reduce)");
    reducedMotion.current = rq.matches;
    setOrientation(pickOrientation(vq.matches));
    const onV = () => setOrientation(pickOrientation(vq.matches));
    const onR = () => {
      reducedMotion.current = rq.matches;
    };
    vq.addEventListener("change", onV);
    rq.addEventListener("change", onR);
    return () => {
      vq.removeEventListener("change", onV);
      rq.removeEventListener("change", onR);
    };
  }, []);

  // Every <source> can fail BEFORE React attaches its handlers (fast 404 / network error right at page load): then
  // no error event reaches us, so check once after hydration and start the bare fallback ourselves.
  useEffect(() => {
    const v = videoRef.current;
    if (!v || bareSrc !== null) return;
    if (v.networkState !== HTMLMediaElement.NETWORK_NO_SOURCE || v.readyState !== HTMLMediaElement.HAVE_NOTHING) return;
    const id = window.setTimeout(() => onLoadFailed(PROMO.wide.src), 0);
    return () => window.clearTimeout(id);
  }, [bareSrc, onLoadFailed]);

  // Switching cut (phone rotated): keep the place and whether it was playing.
  const firstSource = useRef(true);
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !orientation) return;
    if (firstSource.current) {
      firstSource.current = false;
      return;
    }
    resume.current = { time: v.currentTime, play: !v.paused };
    // The bare fallback plays from its src attribute: point it at the other cut (React reloads it).
    if (attempt.current === 1) {
      setBareSrc(retryUrl(assetPath(PROMO[orientation].src), Date.now()));
      return;
    }
    v.load();
  }, [orientation]);

  // Dec 30 v3: start buffering the opening seconds once the video is near the screen (within ~1.5
  // screens), so Play / autoplay shows the first frame at once instead of waiting on the network after
  // the tap. The HTML keeps preload="metadata" so the landing page itself stays light; this only runs
  // for visitors who scroll toward the video.
  useEffect(() => {
    const el = frameRef.current;
    const v = videoRef.current;
    if (!el || !v || typeof IntersectionObserver === "undefined") return;
    const near = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        if (v.preload !== "auto") v.preload = "auto";
        near.disconnect();
      },
      { rootMargin: "150% 0px" },
    );
    near.observe(el);
    return () => near.disconnect();
  }, []);

  // Play in view, pause out of view.
  useEffect(() => {
    const el = frameRef.current;
    if (!el || !orientation || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const v = videoRef.current;
          if (!v) continue;
          if (e.isIntersecting && e.intersectionRatio >= 0.5) {
            inView.current = true;
            // Lets the floating Help button step aside so it never covers the video's controls.
            document.documentElement.dataset.promoInView = "1";
            tryAutoplay();
          } else if (!e.isIntersecting || e.intersectionRatio < 0.25) {
            inView.current = false;
            delete document.documentElement.dataset.promoInView;
            if (!v.paused) {
              pausingForScroll.current = true;
              v.pause();
            }
          }
        }
      },
      { threshold: [0, 0.25, 0.5, 0.75] },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      delete document.documentElement.dataset.promoInView;
    };
  }, [orientation, tryAutoplay]);

  // Called straight from the tap: everything up to play() runs synchronously inside the gesture.
  const onPlayPressed = () => {
    const v = videoRef.current;
    if (!v) return;
    userPaused.current = false;
    clearBlocked();
    const wantMuted = prefMuted.current; // a press is a gesture: sound on unless they chose Mute
    setMutedTo(wantMuted, true);
    if (failed || v.error || v.networkState === HTMLMediaElement.NETWORK_NO_SOURCE) v.load();
    let p: Promise<void> | undefined;
    try {
      p = v.play();
    } catch {
      p = undefined;
    }
    setFailed(false);
    const giveUp = () => {
      // Never leave a dead poster: show the browser's own controls (iOS's play button works there).
      setNativeControls(true);
      setStarted(true);
    };
    if (!p) {
      if (v.paused) giveUp();
      return;
    }
    p.then(reportSoundOn, giveUp);
  };

  const onToggleMute = (e: MouseEvent) => {
    e.stopPropagation(); // don't also count as the "tap anywhere" gesture
    const next = blockedRef.current ? false : !muted;
    const v = videoRef.current;
    if (blockedRef.current && v && shouldRestartOnUnmute(v.currentTime, mutedSince.current)) v.currentTime = 0;
    clearBlocked();
    setMutedTo(next, true);
    prefMuted.current = next;
    saveMutedPref(storage(), next);
    if (v && !next) {
      // Sound on is a tap: play() in the same gesture (also re-asserts playback on an element already playing).
      userPaused.current = false;
      v.play().then(reportSoundOn, () => {});
    } else if (v && v.paused && inView.current && !userPaused.current) v.play().catch(() => {});
  };

  const onTapForSound = (e: MouseEvent) => {
    e.stopPropagation();
    unmuteFromGesture();
  };

  // Before the client knows the orientation (server HTML, JS off), the wide poster; the <source> media
  // query still picks the right cut.
  const poster = assetPath(PROMO[orientation ?? "wide"].poster);
  const hydrated = orientation !== null; // server HTML keeps native controls (works with JS off)
  const showControls = !hydrated || nativeControls || (started && !blockedMuted);

  return (
    <div className="promo-video">
      <div ref={frameRef} className="promo-frame" data-orientation={orientation ?? "auto"}>
        <video
          key={bareSrc === null ? "main" : "bare"}
          ref={videoRef}
          className="promo-media"
          poster={poster}
          preload="metadata"
          src={bareSrc ?? undefined}
          playsInline
          controls={showControls}
          aria-label="Sentia promo video: a 90-second tour of the app, with voice-over and captions"
          onPlaying={() => {
            setStarted(true);
            setFailed(false);
            if (!reportedPlaying.current) {
              reportedPlaying.current = true;
              report("playing");
            }
            reportSoundOn();
          }}
          onError={(e) => {
            // Only the bare fallback plays from the src attribute; with <source>s the error lands on the last <source>.
            // React also bubbles a <source>'s error up to here: handle only the video's own.
            if (e.target !== e.currentTarget) return;
            if (e.currentTarget.hasAttribute("src")) onLoadFailed(e.currentTarget.getAttribute("src") ?? undefined);
          }}
          onLoadStart={(e) => {
            // Whichever element is mounted (styled or bare) starts with what the page thinks: no hidden muted.
            if (e.currentTarget.muted !== lastMuted.current) e.currentTarget.muted = lastMuted.current;
          }}
          onPlay={() => {
            userPaused.current = false;
          }}
          onPause={(e) => {
            if (pausingForScroll.current) {
              pausingForScroll.current = false;
              return;
            }
            if (!e.currentTarget.ended) userPaused.current = true;
          }}
          onVolumeChange={(e) => {
            const m = e.currentTarget.muted;
            if (m === lastMuted.current) return;
            // Changed with the browser's own controls: that's the visitor's choice too.
            lastMuted.current = m;
            uiMuted.current = m;
            // The browser's own volume button is a tap too: playback session for sound, "auto" when muted.
            if (m) releasePlaybackAudio(navigator);
            else requestPlaybackAudio(navigator);
            setMuted(m);
            prefMuted.current = m;
            saveMutedPref(storage(), m);
            if (!m) clearBlocked();
          }}
          onLoadedMetadata={(e) => {
            if (retryAutoplay.current) {
              retryAutoplay.current = false;
              userPaused.current = false;
              tryAutoplay();
            }
            const r = resume.current;
            if (!r) return;
            resume.current = null;
            e.currentTarget.currentTime = r.time;
            if (r.play) e.currentTarget.play().catch(() => {});
          }}
        >
          {/* No <track>: on iPhone it goes to Apple's player as an out-of-band caption track, which can fail the
              whole video (Dec 31). The captions are burned into the picture. The bare fallback has no children. */}
          {bareSrc === null && (
            <source
              src={assetPath(PROMO.vertical.src)}
              type="video/mp4"
              media={VERTICAL_QUERY}
              onError={() => {
                // Also fires when the media query doesn't match (wide screens): report only real failures.
                let vertical = false;
                try {
                  vertical = window.matchMedia(VERTICAL_QUERY).matches;
                } catch {
                  /* ignore */
                }
                if (vertical) report("source-error", PROMO.vertical.src);
              }}
            />
          )}
          {bareSrc === null && (
            <source
              src={assetPath(PROMO.wide.src)}
              type="video/mp4"
              onError={() => onLoadFailed(PROMO.wide.src)}
            />
          )}
        </video>

        {/* Without JS the cover can't start anything: hide it so the native controls are reachable. */}
        <noscript>
          <style>{".promo-cover{display:none!important}"}</style>
        </noscript>

        {!started && (
          // Tapping anywhere on the cover starts the video (the button is the keyboard / screen-reader way in).
          <div className="promo-cover" onClick={onPlayPressed} data-testid="promo-cover">
            <picture>
              <source media={VERTICAL_QUERY} srcSet={assetPath(PROMO.vertical.poster)} width={720} height={1280} />
              <img
                className="promo-poster"
                src={assetPath(PROMO.wide.poster)}
                alt=""
                width={1280}
                height={720}
                // Not loading="lazy": WebKit sometimes never fetches a lazy image inside <picture> here,
                // which left a black box. ~40 KB, low priority, after everything above the fold.
                fetchPriority="low"
                decoding="async"
              />
            </picture>
            <button
              type="button"
              className="promo-play"
              onClick={(e) => {
                e.stopPropagation();
                onPlayPressed();
              }}
              aria-label="Play the Sentia video with sound"
            >
              <span className="promo-play-icon" aria-hidden="true">
                <Play size={26} fill="currentColor" />
              </span>
              <span>{failed ? "Video didn't load. Try again" : "Watch the 90-second tour"}</span>
            </button>
          </div>
        )}

        {started && blockedMuted && (
          <button type="button" className="promo-sound-pill" onClick={onTapForSound} aria-label="Turn sound on">
            <span aria-hidden="true">🔊</span> Tap for sound
          </button>
        )}

        {started && !blockedMuted && !failed && (
          <button
            type="button"
            className="promo-mute"
            aria-pressed={muted}
            onClick={onToggleMute}
            title={muted ? "Sound is off. Press to turn it on" : "Press to turn the sound off"}
          >
            {muted ? <VolumeX size={18} aria-hidden="true" /> : <Volume2 size={18} aria-hidden="true" />}
            <span>Mute</span>
          </button>
        )}
      </div>
      {failed && (
        <p className="promo-fallback" role="status">
          Video not loading?{" "}
          <a href={assetPath(PROMO[orientation ?? "wide"].src)} target="_blank" rel="noopener noreferrer">
            Open it on its own
          </a>
        </p>
      )}
    </div>
  );
}
