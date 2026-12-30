"use client";

// Landing-page promo video (replaced the "What's inside" screenshots, Dec 30, 2026).
// - Wide cut on desktop/tablet, vertical cut on phones held upright (VERTICAL_QUERY).
// - Plays WITH sound when it scrolls into view. Browsers usually block unmuted autoplay; then it plays
//   muted with a big "Tap for sound" pill, and the first tap/click anywhere turns the sound on
//   (starting over if more than 5 s of the voice-over were missed).
// - A Mute toggle (aria-pressed) whenever it plays; the visitor's own choice is remembered.
// - Pressing Play starts it with sound. Pauses when scrolled out of view.
// - prefers-reduced-motion: no autoplay, poster + Play.
// - preload="none" and a fixed aspect-ratio box: nothing downloads or shifts before it's needed.
import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { Play, Volume2, VolumeX } from "lucide-react";
import { assetPath } from "@/lib/asset";
import {
  PROMO,
  VERTICAL_QUERY,
  isAutoplayBlocked,
  pickOrientation,
  readMutedPref,
  saveMutedPref,
  shouldRestartOnUnmute,
  type PromoOrientation,
} from "@/lib/promo-video";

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
  // The video gets its source only when it first comes near the screen (or Play is pressed), so the
  // page never touches the media pipeline for visitors who don't scroll that far.
  const [armed, setArmed] = useState(false);
  const pendingPlay = useRef<"auto" | "press" | null>(null);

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

  const setMutedTo = useCallback((m: boolean) => {
    const v = videoRef.current;
    if (v) v.muted = m;
    lastMuted.current = m;
    setMuted(m);
  }, []);

  const clearBlocked = useCallback(() => {
    blockedRef.current = false;
    mutedSince.current = null;
    setBlockedMuted(false);
  }, []);

  // First tap/click anywhere after a muted autoplay → sound on (a user gesture allows it).
  const unmuteFromGesture = useCallback(() => {
    const v = videoRef.current;
    if (!v || !blockedRef.current) return;
    const restart = shouldRestartOnUnmute(v.currentTime, mutedSince.current);
    clearBlocked();
    setMutedTo(false);
    if (restart) v.currentTime = 0;
    if (v.paused && inView.current && !userPaused.current) v.play().catch(() => {});
  }, [clearBlocked, setMutedTo]);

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

  // Switching cut (phone rotated): keep the place and whether it was playing.
  const firstSource = useRef(true);
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !orientation || !armed) return;
    if (firstSource.current) {
      firstSource.current = false;
      return;
    }
    resume.current = { time: v.currentTime, play: !v.paused };
    v.load();
  }, [orientation, armed]);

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
            if (!v.getAttribute("src")) {
              pendingPlay.current = pendingPlay.current ?? "auto";
              setArmed(true);
            } else tryAutoplay();
          } else if (!e.isIntersecting || e.intersectionRatio < 0.25) {
            inView.current = false;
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
    return () => io.disconnect();
  }, [orientation, tryAutoplay]);

  // Source just attached: carry out the play that was waiting for it.
  useEffect(() => {
    if (!armed) return;
    const why = pendingPlay.current;
    pendingPlay.current = null;
    if (why === "auto") tryAutoplay();
    else if (why === "press") videoRef.current?.play().catch(() => {});
  }, [armed, tryAutoplay]);

  const onPlayPressed = () => {
    const v = videoRef.current;
    if (!v) return;
    userPaused.current = false;
    clearBlocked();
    setMutedTo(prefMuted.current); // a press is a gesture: sound on unless they chose Mute
    setFailed(false);
    if (!v.getAttribute("src")) {
      // First press before the source was attached: attach it, then play (still inside the press's
      // user activation, which lasts a few seconds).
      pendingPlay.current = "press";
      setArmed(true);
      return;
    }
    v.play().catch(() => {});
  };

  const onToggleMute = (e: MouseEvent) => {
    e.stopPropagation(); // don't also count as the "tap anywhere" gesture
    const next = blockedRef.current ? false : !muted;
    const v = videoRef.current;
    if (blockedRef.current && v && shouldRestartOnUnmute(v.currentTime, mutedSince.current)) v.currentTime = 0;
    clearBlocked();
    setMutedTo(next);
    prefMuted.current = next;
    saveMutedPref(storage(), next);
    if (v && v.paused && inView.current && !userPaused.current) v.play().catch(() => {});
  };

  const onTapForSound = (e: MouseEvent) => {
    e.stopPropagation();
    unmuteFromGesture();
  };

  const src = orientation && armed ? assetPath(PROMO[orientation].src) : undefined;
  const poster = orientation && armed ? assetPath(PROMO[orientation].poster) : undefined;

  return (
    <div className="promo-video">
      <div ref={frameRef} className="promo-frame" data-orientation={orientation ?? "auto"}>
        <video
          ref={videoRef}
          className="promo-media"
          src={src}
          poster={poster}
          preload="none"
          playsInline
          muted={muted}
          controls={started && !blockedMuted}
          aria-label="Sentia promo video: a 90-second tour of the app, with voice-over and captions"
          onPlaying={() => {
            setStarted(true);
            setFailed(false);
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
            setMuted(m);
            prefMuted.current = m;
            saveMutedPref(storage(), m);
            if (!m) clearBlocked();
          }}
          onLoadedMetadata={(e) => {
            const r = resume.current;
            if (!r) return;
            resume.current = null;
            e.currentTarget.currentTime = r.time;
            if (r.play) e.currentTarget.play().catch(() => {});
          }}
          onError={() => setFailed(true)}
        >
          <track kind="captions" src={assetPath(PROMO.captions)} srcLang="en" label="English" />
        </video>

        {!started && (
          <div className="promo-cover">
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
            <button type="button" className="promo-play" onClick={onPlayPressed} aria-label="Play the Sentia video with sound">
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

        {started && !blockedMuted && (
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
    </div>
  );
}
