// Replaces Next.js's built-in client polyfills (next/dist/build/polyfills/polyfill-module), which
// patch String#trimStart/End, Symbol#description, Array#flat/flatMap, Promise#finally,
// Object.fromEntries, Array#at and Object.hasOwn. Every browser Sentia supports (iOS / Safari 16+,
// the app's minimum, and current Chrome, Edge, Firefox) has those built in, so shipping them only
// costs download and startup time. URL.canParse arrived in Safari 17, so it is still filled here.
if (typeof URL !== "undefined" && !("canParse" in URL)) {
  URL.canParse = function canParse(url, base) {
    try {
      return Boolean(new URL(url, base));
    } catch {
      return false;
    }
  };
}
