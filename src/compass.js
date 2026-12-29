import { normalizeDegrees } from "./geo.js";

export const HEADING_SMOOTHING = 0.25;

export function shortestAngleDelta(from, to) {
  return ((to - from + 540) % 360) - 180;
}

export function formatRotation(degrees) {
  const rounded = Math.round(degrees * 10) / 10;
  return `rotate(${rounded === 0 ? 0 : rounded}deg)`;
}

export function compassHeading(event) {
  if (Number.isFinite(event.webkitCompassHeading)) return event.webkitCompassHeading;
  if (event.absolute === true && Number.isFinite(event.alpha)) return normalizeDegrees(360 - event.alpha);
  return null;
}
