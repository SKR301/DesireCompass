const SEARCH_RADII_METRES = [1_000, 2_000, 5_000, 10_000];
const REFRESH_INTERVAL_MS = 60_000;
const OVERPASS_URLS = [
  "https://overpass.private.coffee/api/interpreter",
  "https://overpass-api.de/api/interpreter",
];
const REQUEST_TIMEOUT_MS = 15_000;

function radians(degrees) {
  return (degrees * Math.PI) / 180;
}

export function distanceBetween(first, second) {
  const earthRadiusMetres = 6_371_000;
  const latitudeDifference = radians(second.latitude - first.latitude);
  const longitudeDifference = radians(second.longitude - first.longitude);
  const firstLatitude = radians(first.latitude);
  const secondLatitude = radians(second.latitude);
  const haversine =
    Math.sin(latitudeDifference / 2) ** 2 +
    Math.cos(firstLatitude) * Math.cos(secondLatitude) * Math.sin(longitudeDifference / 2) ** 2;

  return earthRadiusMetres * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
}

function bearingBetween(first, second) {
  const firstLatitude = radians(first.latitude);
  const secondLatitude = radians(second.latitude);
  const longitudeDifference = radians(second.longitude - first.longitude);
  const y = Math.sin(longitudeDifference) * Math.cos(secondLatitude);
  const x =
    Math.cos(firstLatitude) * Math.sin(secondLatitude) -
    Math.sin(firstLatitude) * Math.cos(secondLatitude) * Math.cos(longitudeDifference);

  return (Math.atan2(y, x) * 180) / Math.PI;
}

function normalizeDegrees(degrees) {
  return ((degrees % 360) + 360) % 360;
}

function shortestAngleDelta(from, to) {
  return ((to - from + 540) % 360) - 180;
}

function formatRotation(degrees) {
  const rounded = Math.round(degrees * 10) / 10;
  return `rotate(${rounded === 0 ? 0 : rounded}deg)`;
}

const HEADING_SMOOTHING = 0.25;

function formatDistance(metres) {
  if (metres < 1_000) return `${Math.round(metres)} m`;
  return `${(metres / 1_000).toFixed(1)} km`;
}

function makeOverpassQuery(location) {
  const latitude = location.latitude.toFixed(6);
  const longitude = location.longitude.toFixed(6);

  return `[out:json][timeout:25];
(
  nwr["shop"~"^(alcohol|wine|beer)$"](around:10000,${latitude},${longitude});
  nwr["shop"="beverages"]["drink:alcohol"="yes"](around:10000,${latitude},${longitude});
);
out center;`;
}

function elementCoordinates(element) {
  if (Number.isFinite(element.lat) && Number.isFinite(element.lon)) {
    return { latitude: element.lat, longitude: element.lon };
  }
  if (Number.isFinite(element.center?.lat) && Number.isFinite(element.center?.lon)) {
    return { latitude: element.center.lat, longitude: element.center.lon };
  }
  return null;
}

async function requestShopElementsFrom(url, query, fetcher) {
  const controller = new AbortController();
  const timeout = globalThis.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response;
  try {
    response = await fetcher(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
      body: `data=${encodeURIComponent(query)}`,
      signal: controller.signal,
    });
  } finally {
    globalThis.clearTimeout(timeout);
  }

  if (!response.ok) throw new Error("shop-data");
  const payload = await response.json();
  if (!Array.isArray(payload.elements)) throw new Error("shop-data");

  return payload.elements
    .map((element) => {
      const coordinates = elementCoordinates(element);
      if (!coordinates) return null;
      return { location: coordinates };
    })
    .filter(Boolean);
}

async function requestShopElements(location, fetcher) {
  const query = makeOverpassQuery(location);
  let lastError = null;

  for (const url of OVERPASS_URLS) {
    try {
      return await requestShopElementsFrom(url, query, fetcher);
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError ?? new Error("shop-data");
}

function selectNearestShop(location, elements) {
  const withDistance = elements.map((element) => ({
    location: element.location,
    distance: distanceBetween(location, element.location),
  }));

  for (const radius of SEARCH_RADII_METRES) {
    const inRadius = withDistance.filter((element) => element.distance <= radius);
    if (inRadius.length === 0) continue;

    inRadius.sort((first, second) => first.distance - second.distance);
    const nearest = inRadius[0];
    return {
      location: nearest.location,
      distance: nearest.distance,
      bearing: normalizeDegrees(bearingBetween(location, nearest.location)),
    };
  }

  return null;
}

function locationFromPosition(position) {
  return {
    latitude: position.coords.latitude,
    longitude: position.coords.longitude,
  };
}

function compassHeading(event) {
  if (Number.isFinite(event.webkitCompassHeading)) return event.webkitCompassHeading;
  if (event.absolute === true && Number.isFinite(event.alpha)) return normalizeDegrees(360 - event.alpha);
  return null;
}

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
  let latestLocation = null;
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
        status.textContent = "Searching nearby shops…";
      } else if (state === "empty") {
        status.textContent = "No shop within 10km radius";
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

    if (state !== "result" && state !== "empty" && !compassUnavailable) {
      state = "searching";
      render();
    }

    try {
      const elements = await requestShopElements(latestLocation, fetcher);
      if (stopped || (state === "error" && errorKind === "network")) return;
      cachedElements = elements;
      if (compassUnavailable) {
        if (state !== "error" || errorKind !== "compass") {
          showError(
            "Compass sensor data is unavailable. Check compass access and refresh the app.",
            "compass",
          );
        }
        return;
      }
      selectedShop = selectNearestShop(latestLocation, cachedElements);
      state = selectedShop ? "result" : "empty";
      errorKind = null;
      errorMessage = "";
      render({ updateCompass: true });
    } catch {
      if (stopped) return;
      const isOffline = device.onLine === false;
      showError(
        isOffline
          ? "No internet connection. Waiting to reconnect…"
          : "Shop data is unavailable. Retrying automatically in 1 minute.",
        isOffline ? "network" : "shop-data",
      );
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
    cachedElements = null;
    selectedShop = null;
    heading = null;
    displayedAngle = null;
    targetAngle = null;
    errorKind = null;
    errorMessage = "";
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
