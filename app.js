const SEARCH_RADII_METRES = [1_000, 2_000, 5_000, 10_000];
const REFRESH_INTERVAL_MS = 1_000;
const MOVEMENT_THRESHOLD_METRES = 500;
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

async function requestShopElementsFrom(url, query, location, fetcher) {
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
      return {
        location: coordinates,
        distance: distanceBetween(location, coordinates),
      };
    })
    .filter(Boolean);
}

async function requestShopElements(location, fetcher) {
  const query = makeOverpassQuery(location);
  let lastError = null;

  for (const url of OVERPASS_URLS) {
    try {
      return await requestShopElementsFrom(url, query, location, fetcher);
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError ?? new Error("shop-data");
}

async function findNearestShop(location, fetcher) {
  const elements = await requestShopElements(location, fetcher);

  for (const radius of SEARCH_RADII_METRES) {
    const inRadius = elements.filter((element) => element.distance <= radius);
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
} = {}) {
  const status = document.getElementById("status");
  const distance = document.getElementById("distance");
  const compass = document.getElementById("compass");
  const needle = document.getElementById("needle");
  const action = document.getElementById("action");

  let state = "idle";
  let errorKind = null;
  let errorMessage = "";
  let latestLocation = null;
  let searchedLocation = null;
  let selectedShop = null;
  let heading = null;
  let watchId = null;
  let refreshTimer = null;
  let sensorTimer = null;
  let searching = false;
  let refreshPending = false;
  let compassPermissionGranted = false;

  function render() {
    if (state === "idle") {
      status.textContent = "Tap Start to allow location and compass access.";
      distance.textContent = "—";
      action.textContent = "Start";
      action.disabled = false;
    } else if (state === "starting") {
      status.textContent = "Requesting access…";
      distance.textContent = "—";
      action.textContent = "Starting";
      action.disabled = true;
    } else if (state === "searching") {
      status.textContent = "Searching nearby shops…";
      distance.textContent = "—";
      action.textContent = "Searching";
      action.disabled = true;
    } else if (state === "result") {
      status.textContent = "Nearest shop";
      distance.textContent = formatDistance(selectedShop.distance);
      action.textContent = "Refresh";
      action.disabled = false;
    } else if (state === "empty") {
      status.textContent = "No shop within 10km radius";
      distance.textContent = "—";
      action.textContent = "Search again";
      action.disabled = false;
    } else {
      status.textContent = errorMessage;
      distance.textContent = "—";
      action.textContent = "Retry";
      action.disabled = false;
    }

    action.hidden = false;
    if (selectedShop && heading !== null) {
      const relativeDirection = normalizeDegrees(selectedShop.bearing - heading);
      needle.style.transform = `rotate(${relativeDirection}deg)`;
      compass.setAttribute("aria-label", "Compass pointing toward the nearest shop");
    } else {
      needle.style.transform = "rotate(0deg)";
      compass.setAttribute("aria-label", "Compass waiting for a shop direction");
    }
  }

  function showError(message, kind) {
    state = "error";
    errorKind = kind;
    errorMessage = message;
    selectedShop = null;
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
    render();
  }

  function stopTracking() {
    if (watchId !== null && device.geolocation) device.geolocation.clearWatch(watchId);
    if (refreshTimer !== null) clearTimeoutFn(refreshTimer);
    if (sensorTimer !== null) clearTimeoutFn(sensorTimer);
    browser.removeEventListener("deviceorientation", onOrientation);
    browser.removeEventListener("deviceorientationabsolute", onOrientation);
    watchId = null;
    refreshTimer = null;
    sensorTimer = null;
  }

  async function runSearch() {
    if (!latestLocation) return;
    if (searching) {
      refreshPending = true;
      return;
    }
    if (device.onLine === false) {
      showError("No internet connection. Reconnect and tap Retry.", "network");
      return;
    }

    searching = true;
    refreshPending = false;
    if (refreshTimer !== null) {
      clearTimeoutFn(refreshTimer);
      refreshTimer = null;
    }
    searchedLocation = { ...latestLocation };
    state = "searching";
    render();

    try {
      selectedShop = await findNearestShop(searchedLocation, fetcher);
      if (state === "error" && errorKind === "compass") return;
      state = selectedShop ? "result" : "empty";
      errorKind = null;
    } catch {
      if (state === "error" && errorKind === "compass") return;
      const isOffline = device.onLine === false;
      showError(
        isOffline
          ? "No internet connection. Reconnect and tap Retry."
          : "Shop data is unavailable. Check your connection and tap Retry.",
        isOffline ? "network" : "shop-data",
      );
    } finally {
      searching = false;
      if (state !== "error") render();
      if (refreshPending && state !== "error") {
        refreshPending = false;
        runSearch();
      } else if (state === "result" || state === "empty") {
        refreshTimer = setTimeoutFn(() => {
          refreshTimer = null;
          runSearch();
        }, REFRESH_INTERVAL_MS);
      }
    }
  }

  function onPosition(position) {
    latestLocation = locationFromPosition(position);
    if (!searchedLocation || distanceBetween(searchedLocation, latestLocation) >= MOVEMENT_THRESHOLD_METRES) {
      runSearch();
    }
  }

  function onLocationError(error) {
    if (error.code === 1) {
      stopTracking();
      showError("Location permission is required. Allow location access and tap Retry.", "permission");
    } else if (error.code === 2) {
      showError("Your location is unavailable. Check device location settings and tap Retry.", "location");
    } else {
      showError("Could not get your location. Check device location settings and tap Retry.", "location");
    }
  }

  async function start() {
    stopTracking();
    latestLocation = null;
    searchedLocation = null;
    selectedShop = null;
    heading = null;
    errorKind = null;
    errorMessage = "";
    compassPermissionGranted = false;
    state = "starting";
    render();

    if (!browser.isSecureContext) {
      showError("Location and compass require an HTTPS app address.", "secure-context");
      return;
    }
    if (device.onLine === false) {
      showError("No internet connection. Reconnect and tap Retry.", "network");
      return;
    }
    if (!device.geolocation) {
      showError("Location is not supported by this browser.", "location");
      return;
    }
    if (!browser.DeviceOrientationEvent) {
      showError("Compass access is not supported by this browser.", "compass");
      return;
    }

    try {
      if (typeof browser.DeviceOrientationEvent.requestPermission === "function") {
        const permission = await browser.DeviceOrientationEvent.requestPermission(true);
        if (permission !== "granted") throw new Error("compass-permission");
      }
      compassPermissionGranted = true;
    } catch {
      showError("Compass permission is required. Allow compass access and tap Retry.", "permission");
      return;
    }

    browser.addEventListener("deviceorientation", onOrientation);
    browser.addEventListener("deviceorientationabsolute", onOrientation);
    sensorTimer = setTimeoutFn(() => {
      sensorTimer = null;
      if (heading === null) {
        stopTracking();
        showError("Compass sensor data is unavailable. Check compass access and tap Retry.", "compass");
      }
    }, 5_000);

    try {
      watchId = device.geolocation.watchPosition(onPosition, onLocationError, {
        enableHighAccuracy: true,
        maximumAge: 0,
        timeout: 15_000,
      });
    } catch {
      stopTracking();
      showError("Could not start location tracking. Allow location access and tap Retry.", "location");
      return;
    }

  }

  action.addEventListener("click", () => {
    if (state === "idle" || state === "error" || state === "starting") {
      start();
    } else if (latestLocation) {
      runSearch();
    }
  });

  browser.addEventListener("online", () => {
    if (state === "error" && errorKind === "network" && latestLocation && compassPermissionGranted) runSearch();
  });
  browser.addEventListener("offline", () => {
    if (latestLocation && compassPermissionGranted) {
      showError("No internet connection. Reconnect and tap Retry.", "network");
    }
  });

  render();

  return {
    stop: stopTracking,
  };
}
