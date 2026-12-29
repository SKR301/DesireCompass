import {
  distanceBetween,
  formatDistance,
  locationFromPosition,
  normalizeDegrees,
  selectNearestShop,
} from "./geo.js";
import { requestShopElements } from "./overpass.js";
import {
  HEADING_SMOOTHING,
  compassHeading,
  formatRotation,
  shortestAngleDelta,
} from "./compass.js";

export { distanceBetween };

const SEARCH_RADII_KM = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1_000, 2_000, 5_000, 10_000, 20_000];
const MOVEMENT_RESET_METRES = 500;
const REFRESH_INTERVAL_MS = 60_000;

export function mountCompassApp({
  document = globalThis.document,
  browser = globalThis.window,
  device = globalThis.navigator,
  fetcher = globalThis.fetch,
  setTimeoutFn = globalThis.setTimeout,
  clearTimeoutFn = globalThis.clearTimeout,
  requestAnimationFrameFn = browser.requestAnimationFrame?.bind(browser),
  cancelAnimationFrameFn = browser.cancelAnimationFrame?.bind(browser),
} = {}) {
  const status = document.getElementById("status");
  const distance = document.getElementById("distance");
  const compass = document.getElementById("compass");
  const needle = document.getElementById("needle");

  let state = "starting";
  let errorKind = null;
  let errorMessage = "";
  let searchStatusMessage = "Searching nearby shops…";
  let emptyMessage = "";
  let latestLocation = null;
  let lastSearchLocation = null;
  let activeRadiusIndex = 0;
  let cachedElements = null;
  let selectedShop = null;
  let heading = null;
  let displayedAngle = null;
  let targetAngle = null;
  let animationFrameId = null;
  let watchId = null;
  let refreshTimer = null;
  let sensorTimer = null;
  let searching = false;
  let hasSearched = false;
  let started = false;
  let stopped = false;
  let compassPermissionGranted = false;
  let compassUnavailable = false;
  let awaitingGesture = false;

  function isHidden() {
    return document.visibilityState === "hidden";
  }

  function stopNeedleAnimation() {
    if (animationFrameId !== null && typeof cancelAnimationFrameFn === "function") {
      cancelAnimationFrameFn(animationFrameId);
    }
    animationFrameId = null;
  }

  function stepNeedleAnimation() {
    animationFrameId = null;
    if (stopped || !selectedShop || heading === null || displayedAngle === null || targetAngle === null) {
      return;
    }
    const delta = shortestAngleDelta(displayedAngle, targetAngle);
    if (Math.abs(delta) < 0.05) {
      displayedAngle += delta;
      needle.style.transform = formatRotation(displayedAngle);
      return;
    }
    displayedAngle += delta * HEADING_SMOOTHING;
    needle.style.transform = formatRotation(displayedAngle);
    animationFrameId = requestAnimationFrameFn(stepNeedleAnimation);
  }

  function updateNeedle() {
    if (selectedShop && heading !== null) {
      targetAngle = normalizeDegrees(selectedShop.bearing - heading);
      compass.setAttribute("aria-label", "Compass pointing toward the nearest shop");
      if (displayedAngle === null) {
        displayedAngle = targetAngle;
        needle.style.transform = formatRotation(displayedAngle);
        return;
      }
      if (typeof requestAnimationFrameFn === "function") {
        if (animationFrameId === null) {
          animationFrameId = requestAnimationFrameFn(stepNeedleAnimation);
        }
      } else {
        displayedAngle += shortestAngleDelta(displayedAngle, targetAngle) * HEADING_SMOOTHING;
        needle.style.transform = formatRotation(displayedAngle);
      }
    } else {
      stopNeedleAnimation();
      displayedAngle = null;
      targetAngle = null;
      needle.style.transform = "rotate(0deg)";
      compass.setAttribute("aria-label", "Compass waiting for a shop direction");
    }
  }

  function render({ updateCompass = false } = {}) {
    if (state === "result") {
      distance.textContent = formatDistance(selectedShop.distance);
      distance.hidden = false;
      status.textContent = "";
      status.hidden = true;
    } else {
      distance.textContent = "";
      distance.hidden = true;
      status.hidden = false;
      if (state === "awaiting-gesture") {
        status.textContent = "Tap the compass to start";
      } else if (state === "starting") {
        status.textContent = "Requesting access…";
      } else if (state === "searching") {
        status.textContent = searchStatusMessage;
      } else if (state === "empty") {
        status.textContent = emptyMessage || "No shop within 20000 km. Retrying in 1 minute.";
      } else {
        status.textContent = errorMessage;
      }
    }

    if (updateCompass || !selectedShop || heading === null || displayedAngle === null) {
      updateNeedle();
    }
  }

  function clearRefreshTimer() {
    if (refreshTimer !== null) {
      clearTimeoutFn(refreshTimer);
      refreshTimer = null;
    }
  }

  function scheduleRefresh() {
    clearRefreshTimer();
    if (stopped || isHidden() || !started || !latestLocation || !compassPermissionGranted) return;
    if (state === "error" && errorKind !== "shop-data") return;

    refreshTimer = setTimeoutFn(() => {
      refreshTimer = null;
      runSearch();
    }, REFRESH_INTERVAL_MS);
  }

  function showError(message, kind, { blocking = false } = {}) {
    state = "error";
    errorKind = kind;
    errorMessage = message;
    selectedShop = null;
    if (blocking) {
      stopped = true;
      cachedElements = null;
      stopSensorsAndLocation();
    }
    render();
  }

  function onOrientation(event) {
    const nextHeading = compassHeading(event);
    if (nextHeading === null) return;
    heading = nextHeading;
    if (sensorTimer !== null) {
      clearTimeoutFn(sensorTimer);
      sensorTimer = null;
    }
    if (compassUnavailable) {
      compassUnavailable = false;
      if (state === "error" && errorKind === "compass") {
        errorKind = null;
        errorMessage = "";
        if (cachedElements !== null && latestLocation) {
          selectedShop = selectNearestShop(latestLocation, cachedElements);
          state = selectedShop ? "result" : "empty";
        } else if (emptyMessage) {
          state = "empty";
        } else if (searching) {
          state = "searching";
        } else {
          state = "starting";
        }
        scheduleRefresh();
      }
    }
    render({ updateCompass: true });
  }

  function stopSensorsAndLocation() {
    if (watchId !== null && device.geolocation) device.geolocation.clearWatch(watchId);
    clearRefreshTimer();
    stopNeedleAnimation();
    if (sensorTimer !== null) clearTimeoutFn(sensorTimer);
    browser.removeEventListener("deviceorientation", onOrientation);
    browser.removeEventListener("deviceorientationabsolute", onOrientation);
    compass.removeEventListener?.("click", onCompassTap);
    compass.removeAttribute?.("data-awaiting-gesture");
    awaitingGesture = false;
    watchId = null;
    sensorTimer = null;
  }

  function stopTracking() {
    stopped = true;
    stopSensorsAndLocation();
    browser.removeEventListener("online", onOnline);
    browser.removeEventListener("offline", onOffline);
    document.removeEventListener?.("visibilitychange", onVisibilityChange);
  }

  async function runSearch() {
    if (stopped || !latestLocation || searching || isHidden()) return;
    if (device.onLine === false) {
      clearRefreshTimer();
      showError("No internet connection. Waiting to reconnect…", "network");
      return;
    }

    searching = true;
    hasSearched = true;
    clearRefreshTimer();

    if (lastSearchLocation && distanceBetween(lastSearchLocation, latestLocation) >= MOVEMENT_RESET_METRES) {
      activeRadiusIndex = 0;
    }
    const startIndex = activeRadiusIndex;
    let lastEmptyRadiusKm = null;

    try {
      for (let index = startIndex; index < SEARCH_RADII_KM.length; index += 1) {
        if (stopped || device.onLine === false) return;
        const radiusKm = SEARCH_RADII_KM[index];
        const radiusMetres = radiusKm * 1_000;
        searchStatusMessage = index === 0 ? "Searching nearby shops…" : `Search extended till ${radiusKm} km`;

        if (state !== "result" && !compassUnavailable) {
          state = "searching";
          render();
        }

        let elements;
        try {
          elements = await requestShopElements(latestLocation, radiusMetres, fetcher);
        } catch {
          if (stopped) return;
          if (device.onLine === false) {
            showError("No internet connection. Waiting to reconnect…", "network");
            return;
          }
          if (lastEmptyRadiusKm !== null) {
            cachedElements = [];
            selectedShop = null;
            activeRadiusIndex = 0;
            lastSearchLocation = latestLocation;
            emptyMessage = `No shop within ${lastEmptyRadiusKm} km. Retrying in 1 minute.`;
            if (!compassUnavailable) {
              state = "empty";
              errorKind = null;
              errorMessage = "";
              render({ updateCompass: true });
            }
            return;
          }
          showError(
            "Shop data is unavailable. Retrying automatically in 1 minute.",
            "shop-data",
          );
          return;
        }

        if (stopped || (state === "error" && errorKind === "network")) return;
        const nearest = selectNearestShop(latestLocation, elements);
        if (nearest) {
          cachedElements = elements;
          activeRadiusIndex = index;
          lastSearchLocation = latestLocation;
          emptyMessage = "";
          if (compassUnavailable) {
            if (state !== "error" || errorKind !== "compass") {
              showError(
                "Compass sensor data is unavailable. Check compass access and refresh the app.",
                "compass",
              );
            }
            return;
          }
          selectedShop = nearest;
          state = "result";
          errorKind = null;
          errorMessage = "";
          render({ updateCompass: true });
          return;
        }

        lastEmptyRadiusKm = radiusKm;
        activeRadiusIndex = 0;
      }

      cachedElements = [];
      selectedShop = null;
      activeRadiusIndex = 0;
      lastSearchLocation = latestLocation;
      emptyMessage = `No shop within ${lastEmptyRadiusKm} km. Retrying in 1 minute.`;
      if (compassUnavailable) {
        if (state !== "error" || errorKind !== "compass") {
          showError(
            "Compass sensor data is unavailable. Check compass access and refresh the app.",
            "compass",
          );
        }
        return;
      }
      state = "empty";
      errorKind = null;
      errorMessage = "";
      render({ updateCompass: true });
    } finally {
      searching = false;
      scheduleRefresh();
    }
  }

  function onPosition(position) {
    if (stopped) return;
    latestLocation = locationFromPosition(position);

    if (cachedElements !== null && (state === "result" || state === "empty")) {
      selectedShop = selectNearestShop(latestLocation, cachedElements);
      state = selectedShop ? "result" : "empty";
      render({ updateCompass: true });
    }

    if (!hasSearched && !searching && !isHidden()) {
      runSearch();
    }
  }

  function onLocationError(error) {
    if (error.code === 1) {
      showError(
        "Location permission is required. Allow location access and refresh the app.",
        "permission",
        { blocking: true },
      );
    } else if (error.code === 2) {
      showError(
        "Your location is unavailable. Check device location settings and refresh the app.",
        "location",
        { blocking: true },
      );
    } else {
      showError(
        "Could not get your location. Check device location settings and refresh the app.",
        "location",
        { blocking: true },
      );
    }
  }

  function onOnline() {
    if (stopped || state !== "error" || errorKind !== "network") return;
    if (started && latestLocation && compassPermissionGranted) {
      runSearch();
    } else if (!started) {
      start();
    }
  }

  function onOffline() {
    if (stopped) return;
    clearRefreshTimer();
    showError("No internet connection. Waiting to reconnect…", "network");
  }

  function onVisibilityChange() {
    if (stopped) return;
    if (isHidden()) {
      clearRefreshTimer();
      return;
    }
    if (started && latestLocation && compassPermissionGranted) {
      if (state === "error" && errorKind === "network" && device.onLine === false) return;
      runSearch();
    }
  }

  function startSensorsAndLocation() {
    browser.addEventListener("deviceorientation", onOrientation);
    browser.addEventListener("deviceorientationabsolute", onOrientation);
    sensorTimer = setTimeoutFn(() => {
      sensorTimer = null;
      if (heading === null) {
        compassUnavailable = true;
        if (state !== "error") {
          showError(
            "Compass sensor data is unavailable. Check compass access and refresh the app.",
            "compass",
          );
        }
      }
    }, 5_000);

    try {
      watchId = device.geolocation.watchPosition(onPosition, onLocationError, {
        enableHighAccuracy: true,
        maximumAge: 0,
        timeout: 15_000,
      });
      started = true;
    } catch {
      showError(
        "Could not start location tracking. Allow location access and refresh the app.",
        "location",
        { blocking: true },
      );
    }
  }

  function onCompassTap() {
    if (!awaitingGesture || stopped) return;
    awaitingGesture = false;
    compass.removeEventListener?.("click", onCompassTap);
    compass.removeAttribute?.("data-awaiting-gesture");
    state = "starting";
    render();

    // Call requestPermission synchronously inside the user gesture handler for iOS Safari.
    let permissionPromise;
    try {
      permissionPromise = browser.DeviceOrientationEvent.requestPermission();
    } catch {
      showError(
        "Compass permission is required. Allow compass access and refresh the app.",
        "permission",
        { blocking: true },
      );
      return;
    }

    Promise.resolve(permissionPromise)
      .then((permission) => {
        if (stopped) return;
        if (permission !== "granted") {
          throw new Error("compass-permission");
        }
        compassPermissionGranted = true;
        startSensorsAndLocation();
      })
      .catch(() => {
        if (stopped) return;
        showError(
          "Compass permission is required. Allow compass access and refresh the app.",
          "permission",
          { blocking: true },
        );
      });
  }

  function start() {
    stopSensorsAndLocation();
    latestLocation = null;
    lastSearchLocation = null;
    activeRadiusIndex = 0;
    cachedElements = null;
    selectedShop = null;
    heading = null;
    displayedAngle = null;
    targetAngle = null;
    errorKind = null;
    errorMessage = "";
    searchStatusMessage = "Searching nearby shops…";
    emptyMessage = "";
    hasSearched = false;
    started = false;
    stopped = false;
    compassPermissionGranted = false;
    compassUnavailable = false;
    state = "starting";
    render();

    if (!browser.isSecureContext) {
      showError(
        "Location and compass require an HTTPS app address. Open it over HTTPS and refresh.",
        "secure-context",
        { blocking: true },
      );
      return;
    }
    if (device.onLine === false) {
      showError("No internet connection. Waiting to reconnect…", "network");
      return;
    }
    if (!device.geolocation) {
      showError(
        "Location is not supported by this browser. Try a different browser and refresh.",
        "location",
        { blocking: true },
      );
      return;
    }
    if (!browser.DeviceOrientationEvent) {
      showError(
        "Compass access is not supported by this browser. Try a different browser and refresh.",
        "compass",
        { blocking: true },
      );
      return;
    }

    if (typeof browser.DeviceOrientationEvent.requestPermission === "function") {
      awaitingGesture = true;
      state = "awaiting-gesture";
      compass.setAttribute("data-awaiting-gesture", "true");
      compass.addEventListener?.("click", onCompassTap);
      render();
      return;
    }

    compassPermissionGranted = true;
    startSensorsAndLocation();
  }

  browser.addEventListener("online", onOnline);
  browser.addEventListener("offline", onOffline);
  document.addEventListener?.("visibilitychange", onVisibilityChange);

  start();

  return {
    stop: stopTracking,
  };
}
