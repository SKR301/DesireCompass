import test from "node:test";
import assert from "node:assert/strict";
import { mountCompassApp } from "../src/app.js";

class ElementStub {
  constructor() {
    this.textContent = "";
    this.hidden = false;
    this.disabled = false;
    this.style = {};
    this.attributes = {};
    this.listeners = new Map();
  }

  setAttribute(name, value) {
    this.attributes[name] = value;
  }

  removeAttribute(name) {
    delete this.attributes[name];
  }

  addEventListener(type, listener) {
    const registered = this.listeners.get(type) ?? new Set();
    registered.add(listener);
    this.listeners.set(type, registered);
  }

  removeEventListener(type, listener) {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type, event = {}) {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }
}

function createHarness({ responses = [], permission = null, onLine = true, visibilityState = "visible" } = {}) {
  const elements = Object.fromEntries(
    ["status", "distance", "compass", "needle"].map((id) => [id, new ElementStub()]),
  );
  const browserListeners = new Map();
  const documentListeners = new Map();
  const scheduled = new Map();
  const requests = [];
  let nextTimerId = 0;
  let positionSuccess;
  let positionError;
  let currentPermission = permission;

  const addListener = (map, type, listener) => {
    const registered = map.get(type) ?? new Set();
    registered.add(listener);
    map.set(type, registered);
  };
  const removeListener = (map, type, listener) => {
    map.get(type)?.delete(listener);
  };
  const dispatch = (map, type, event = {}) => {
    for (const listener of map.get(type) ?? []) listener(event);
  };

  const browser = {
    isSecureContext: true,
    DeviceOrientationEvent: class DeviceOrientationEvent {},
    addEventListener: (type, listener) => addListener(browserListeners, type, listener),
    removeEventListener: (type, listener) => removeListener(browserListeners, type, listener),
    dispatch: (type, event = {}) => dispatch(browserListeners, type, event),
  };
  if (permission !== null) {
    browser.DeviceOrientationEvent.requestPermission = async () => currentPermission;
  }

  const device = {
    onLine,
    geolocation: {
      watchPosition(success, error) {
        positionSuccess = success;
        positionError = error;
        return 7;
      },
      clearWatch() {},
    },
  };

  const document = {
    visibilityState,
    getElementById(id) {
      return elements[id] ?? null;
    },
    addEventListener: (type, listener) => addListener(documentListeners, type, listener),
    removeEventListener: (type, listener) => removeListener(documentListeners, type, listener),
  };

  const fetcher = async (url, options) => {
    requests.push({ url, options });
    const next = responses.shift() ?? { elements: [] };
    if (next instanceof Error) throw next;
    if (next.ok === false) return { ok: false, json: async () => ({}) };
    return { ok: true, json: async () => next };
  };

  const app = mountCompassApp({
    document,
    browser,
    device,
    fetcher,
    setTimeoutFn(callback, delay) {
      const id = ++nextTimerId;
      scheduled.set(id, { callback, delay });
      return id;
    },
    clearTimeoutFn(id) {
      scheduled.delete(id);
    },
  });

  return {
    app,
    browser,
    device,
    document,
    elements,
    requests,
    scheduled,
    locate(latitude = 0, longitude = 0) {
      positionSuccess({ coords: { latitude, longitude } });
      return settle();
    },
    locationError(code) {
      positionError({ code });
    },
    orient(event = { webkitCompassHeading: 0 }) {
      browser.dispatch("deviceorientation", event);
    },
    tapCompass() {
      elements.compass.dispatch("click");
      return settle();
    },
    setVisibility(state) {
      document.visibilityState = state;
      dispatch(documentListeners, "visibilitychange");
      return settle();
    },
    hasTimer(delay) {
      return [...scheduled.values()].some((timer) => timer.delay === delay);
    },
    fireTimer(delay) {
      const entry = [...scheduled.entries()].find(([, timer]) => timer.delay === delay);
      assert.ok(entry, `expected a scheduled ${delay}ms timer`);
      scheduled.delete(entry[0]);
      entry[1].callback();
      return settle();
    },
    setPermission(value) {
      currentPermission = value;
    },
  };
}

async function settle() {
  await new Promise((resolve) => setImmediate(resolve));
}

function shopAt({ latitude, longitude }) {
  return {
    elements: [
      { type: "node", id: 1, lat: latitude, lon: longitude },
    ],
  };
}

function shopsAt(...locations) {
  return {
    elements: locations.map(({ latitude, longitude }, index) => ({
      type: "node",
      id: index + 1,
      lat: latitude,
      lon: longitude,
    })),
  };
}

test("the app auto-starts on mount and shows the nearest shop direction and distance without any button", async () => {
  const harness = createHarness({
    responses: [
      shopsAt(
        { latitude: 0.005, longitude: 0 },
        { latitude: 0, longitude: 0.01 },
      ),
    ],
  });

  await settle();
  harness.orient({ webkitCompassHeading: 0 });
  await harness.locate();

  assert.equal(harness.elements.status.hidden, true);
  assert.equal(harness.elements.status.textContent, "");
  assert.equal(harness.elements.distance.hidden, false);
  assert.equal(harness.elements.distance.textContent, "556 m");
  assert.equal(harness.elements.needle.style.transform, "rotate(0deg)");
  assert.equal(harness.elements.compass.attributes["aria-label"], "Compass pointing toward the nearest shop");
  assert.equal(harness.requests.length, 1);
  assert.equal(harness.document.getElementById("action"), null);
});

function requestRadiusMetres(request) {
  const decoded = decodeURIComponent(request.options.body);
  const match = decoded.match(/around:(\d+),/);
  return match ? Number(match[1]) : null;
}

test("an empty search keeps checking every minute and displays a later result", async () => {
  const allEmpty = Array.from({ length: 14 }, () => ({ elements: [] }));
  const harness = createHarness({ responses: [...allEmpty, shopAt({ latitude: 0.004, longitude: 0 })] });
  await settle();
  harness.orient();
  await harness.locate();

  assert.equal(harness.elements.status.textContent, "No shop within 20000 km. Retrying in 1 minute.");
  assert.equal(harness.requests.length, 14);
  assert.equal(requestRadiusMetres(harness.requests[0]), 1_000);
  assert.equal(requestRadiusMetres(harness.requests[13]), 20_000_000);
  assert.ok(harness.hasTimer(60_000));

  await harness.fireTimer(60_000);
  assert.equal(harness.elements.status.hidden, true);
  assert.equal(harness.elements.distance.hidden, false);
  assert.equal(harness.elements.distance.textContent, "445 m");
  assert.equal(harness.requests.length, 15);
  assert.equal(requestRadiusMetres(harness.requests[14]), 1_000);
});

test("moving 500 metres updates distance and nearest shop live without triggering a new fetch", async () => {
  const harness = createHarness({
    responses: [
      shopsAt(
        { latitude: 0.002, longitude: 0 },
        { latitude: 0.008, longitude: 0 },
      ),
      shopAt({ latitude: 0.006, longitude: 0 }),
    ],
  });
  await settle();
  harness.orient();
  await harness.locate(0, 0);
  assert.equal(harness.elements.distance.textContent, "222 m");
  assert.equal(harness.elements.needle.style.transform, "rotate(0deg)");
  assert.equal(harness.requests.length, 1);

  await harness.locate(0.006, 0);
  assert.equal(harness.elements.distance.textContent, "222 m");
  assert.equal(harness.requests.length, 1);

  await harness.fireTimer(60_000);
  assert.equal(harness.elements.status.hidden, true);
  assert.equal(harness.elements.distance.hidden, false);
  assert.equal(harness.elements.distance.textContent, "0 m");
  assert.equal(harness.requests.length, 2);
});

test("when no shop is in the first radius, the closest shop from a wider radius is shown", async () => {
  const harness = createHarness({
    responses: [
      { elements: [] },
      shopsAt(
        { latitude: 0.014, longitude: 0 },
        { latitude: 0.04, longitude: 0 },
      ),
    ],
  });
  await settle();
  harness.orient();
  await harness.locate();

  assert.equal(harness.requests.length, 2);
  assert.equal(requestRadiusMetres(harness.requests[0]), 1_000);
  assert.equal(requestRadiusMetres(harness.requests[1]), 2_000);
  assert.equal(harness.elements.status.hidden, true);
  assert.equal(harness.elements.distance.hidden, false);
  assert.equal(harness.elements.distance.textContent, "1.6 km");
});

test("search expands incrementally past 10 km, shows status, remembers winning radius, and resets after moving", async () => {
  const radiiSeen = [];
  const statusesDuringFetch = [];
  let responseIndex = 0;
  const mockResponses = [
    { elements: [] },
    { elements: [] },
    { elements: [] },
    { elements: [] },
    { elements: [] },
    shopAt({ latitude: 0.3, longitude: 0 }),
    shopAt({ latitude: 0.3, longitude: 0 }),
    shopAt({ latitude: 0.004, longitude: 0 }),
  ];
  const customElements = Object.fromEntries(
    ["status", "distance", "compass", "needle"].map((id) => [id, new ElementStub()]),
  );
  const browserListeners = new Map();
  let positionSuccess;
  const browser = {
    isSecureContext: true,
    DeviceOrientationEvent: class DeviceOrientationEvent {},
    addEventListener: (type, listener) => {
      const set = browserListeners.get(type) ?? new Set();
      set.add(listener);
      browserListeners.set(type, set);
    },
    removeEventListener: (type, listener) => browserListeners.get(type)?.delete(listener),
  };
  const scheduled = new Map();
  let nextTimerId = 0;
  mountCompassApp({
    document: {
      visibilityState: "visible",
      getElementById: (id) => customElements[id] ?? null,
    },
    browser,
    device: {
      onLine: true,
      geolocation: {
        watchPosition(success) {
          positionSuccess = success;
          return 1;
        },
        clearWatch() {},
      },
    },
    fetcher: async (_url, options) => {
      radiiSeen.push(requestRadiusMetres({ options }));
      statusesDuringFetch.push(customElements.status.textContent);
      return { ok: true, json: async () => mockResponses[responseIndex++] ?? { elements: [] } };
    },
    setTimeoutFn(callback, delay) {
      const id = ++nextTimerId;
      scheduled.set(id, { callback, delay });
      return id;
    },
    clearTimeoutFn(id) {
      scheduled.delete(id);
    },
  });

  await settle();
  for (const listener of browserListeners.get("deviceorientation") ?? []) {
    listener({ webkitCompassHeading: 0 });
  }
  positionSuccess({ coords: { latitude: 0, longitude: 0 } });
  await settle();

  assert.deepEqual(radiiSeen, [1_000, 2_000, 5_000, 10_000, 20_000, 50_000]);
  assert.ok(statusesDuringFetch.includes("Search extended till 2 km"));
  assert.ok(statusesDuringFetch.includes("Search extended till 20 km"));
  assert.ok(statusesDuringFetch.includes("Search extended till 50 km"));
  assert.equal(customElements.distance.textContent, "33.4 km");

  // 1-minute refresh starts at remembered 50 km radius
  const refreshEntry = [...scheduled.entries()].find(([, timer]) => timer.delay === 60_000);
  assert.ok(refreshEntry);
  scheduled.delete(refreshEntry[0]);
  refreshEntry[1].callback();
  await settle();
  assert.equal(radiiSeen.at(-1), 50_000);

  // Moving >= 500 m resets the next refresh back to 1 km
  positionSuccess({ coords: { latitude: 0.01, longitude: 0 } });
  const refreshEntry2 = [...scheduled.entries()].find(([, timer]) => timer.delay === 60_000);
  assert.ok(refreshEntry2);
  scheduled.delete(refreshEntry2[0]);
  refreshEntry2[1].callback();
  await settle();
  assert.equal(radiiSeen.at(-1), 1_000);
});

test("when a larger radius fails after earlier empty radii, the last successful empty radius is shown", async () => {
  const harness = createHarness({
    responses: [
      { elements: [] }, // 1 km empty
      { elements: [] }, // 2 km empty
      new Error("timeout"), // 5 km primary fails
      new Error("timeout"), // 5 km secondary fails
    ],
  });
  await settle();
  harness.orient();
  await harness.locate();

  assert.equal(harness.elements.status.hidden, false);
  assert.equal(harness.elements.status.textContent, "No shop within 2 km. Retrying in 1 minute.");
  assert.equal(harness.elements.distance.hidden, true);
  assert.ok(harness.hasTimer(60_000));
});

test("visibility changes pause the 1-minute refresh when hidden and refresh immediately when visible", async () => {
  const harness = createHarness({
    responses: [
      shopAt({ latitude: 0.004, longitude: 0 }),
      shopAt({ latitude: 0.002, longitude: 0 }),
    ],
  });
  await settle();
  harness.orient();
  await harness.locate();
  assert.equal(harness.requests.length, 1);
  assert.ok(harness.hasTimer(60_000));

  await harness.setVisibility("hidden");
  assert.equal(harness.hasTimer(60_000), false);

  await harness.setVisibility("visible");
  assert.equal(harness.requests.length, 2);
  assert.equal(harness.elements.distance.textContent, "222 m");
  assert.ok(harness.hasTimer(60_000));
});

test("iOS Safari waits for a tap on the compass to request permission synchronously", async () => {
  const granted = createHarness({
    permission: "granted",
    responses: [shopAt({ latitude: 0.004, longitude: 0 })],
  });
  await settle();
  assert.equal(granted.elements.status.textContent, "Tap the compass to start");
  assert.equal(granted.elements.compass.attributes["data-awaiting-gesture"], "true");

  await granted.tapCompass();
  granted.orient({ webkitCompassHeading: 0 });
  await granted.locate();
  assert.equal(granted.elements.compass.attributes["data-awaiting-gesture"], undefined);
  assert.equal(granted.elements.status.hidden, true);
  assert.equal(granted.elements.distance.hidden, false);
  assert.equal(granted.elements.distance.textContent, "445 m");
});

test("blocking permission and sensor errors instruct the user to refresh the app", async () => {
  const deniedCompass = createHarness({ permission: "denied" });
  await settle();
  await deniedCompass.tapCompass();
  assert.match(deniedCompass.elements.status.textContent, /Compass permission is required/);
  assert.match(deniedCompass.elements.status.textContent, /refresh/i);

  const missingSensor = createHarness();
  await settle();
  await missingSensor.fireTimer(5_000);
  assert.match(missingSensor.elements.status.textContent, /Compass sensor data is unavailable/);
  assert.match(missingSensor.elements.status.textContent, /refresh/i);

  const deniedLocation = createHarness();
  await settle();
  deniedLocation.locationError(1);
  assert.match(deniedLocation.elements.status.textContent, /Location permission is required/);
  assert.match(deniedLocation.elements.status.textContent, /refresh/i);
});

test("missing compass sensor data shows a warning and recovers when a heading arrives", async () => {
  const harness = createHarness({
    responses: [shopAt({ latitude: 0, longitude: 0.004 })],
  });
  await settle();
  await harness.locate();
  assert.equal(harness.elements.status.hidden, true);
  assert.equal(harness.elements.distance.hidden, false);

  await harness.fireTimer(5_000);
  assert.equal(harness.elements.status.hidden, false);
  assert.match(harness.elements.status.textContent, /Compass sensor data is unavailable/);
  assert.equal(harness.elements.distance.hidden, true);
  assert.equal(harness.elements.distance.textContent, "");
  assert.equal(harness.elements.needle.style.transform, "rotate(0deg)");

  harness.orient({ alpha: 90, absolute: true });
  assert.equal(harness.elements.status.hidden, true);
  assert.equal(harness.elements.distance.hidden, false);
  assert.equal(harness.elements.distance.textContent, "445 m");
  assert.equal(harness.elements.needle.style.transform, "rotate(180deg)");
  assert.ok(harness.hasTimer(60_000));
});

test("needle rotation snaps initially, smooths jitter, and wraps shortest-path across 359/0 degrees", async () => {
  const harness = createHarness({
    responses: [shopAt({ latitude: 0.004, longitude: 0 })],
  });
  await settle();
  await harness.locate();

  // First reading snaps directly (bearing 0 - heading 1 = 359)
  harness.orient({ webkitCompassHeading: 1 });
  assert.equal(harness.elements.needle.style.transform, "rotate(359deg)");

  // Crossing 359 -> 1 (bearing 0 - heading 359 = 1) moves +2° * 0.25 = +0.5° to 359.5deg (not backward)
  harness.orient({ webkitCompassHeading: 359 });
  assert.equal(harness.elements.needle.style.transform, "rotate(359.5deg)");

  // Another update continues smoothly toward 361° (equivalent to 1°)
  harness.orient({ webkitCompassHeading: 359 });
  assert.equal(harness.elements.needle.style.transform, "rotate(359.9deg)");
});

test("shop-data failures show an error and retry automatically after one minute", async () => {
  const harness = createHarness({
    responses: [
      new Error("offline"),
      new Error("offline"),
      shopAt({ latitude: 0.004, longitude: 0 }),
    ],
  });
  await settle();
  harness.orient();
  await harness.locate();

  assert.match(harness.elements.status.textContent, /Shop data is unavailable/);
  assert.match(harness.elements.status.textContent, /automatically/i);
  assert.ok(harness.hasTimer(60_000));

  await harness.fireTimer(60_000);
  assert.equal(harness.elements.status.hidden, true);
  assert.equal(harness.elements.distance.hidden, false);
  assert.equal(harness.elements.distance.textContent, "445 m");
});

test("falls back to the secondary shop-data endpoint when the primary fails", async () => {
  const harness = createHarness({
    responses: [{ ok: false }, shopAt({ latitude: 0.004, longitude: 0 })],
  });
  await settle();
  harness.orient();
  await harness.locate();

  assert.equal(harness.elements.status.hidden, true);
  assert.equal(harness.elements.distance.hidden, false);
  assert.equal(harness.elements.distance.textContent, "445 m");
  assert.equal(harness.requests.length, 2);
  assert.notEqual(harness.requests[0].url, harness.requests[1].url);
});

test("a network error retries automatically when the connection returns mid-session", async () => {
  const harness = createHarness({ responses: [shopAt({ latitude: 0.004, longitude: 0 })] });
  await settle();
  harness.orient();
  harness.device.onLine = false;
  await harness.locate();
  assert.match(harness.elements.status.textContent, /No internet connection/);

  harness.device.onLine = true;
  harness.browser.dispatch("online");
  await settle();
  assert.equal(harness.elements.status.hidden, true);
  assert.equal(harness.elements.distance.hidden, false);
  assert.equal(harness.requests.length, 1);
});

test("starting while offline automatically starts once the connection returns", async () => {
  const harness = createHarness({
    onLine: false,
    responses: [shopAt({ latitude: 0.004, longitude: 0 })],
  });
  await settle();
  assert.match(harness.elements.status.textContent, /No internet connection/);

  harness.device.onLine = true;
  harness.browser.dispatch("online");
  await settle();
  harness.orient();
  await harness.locate();

  assert.equal(harness.elements.status.hidden, true);
  assert.equal(harness.elements.distance.hidden, false);
  assert.equal(harness.elements.distance.textContent, "445 m");
  assert.equal(harness.requests.length, 1);
});

test("when a remembered radius returns empty on refresh, the next refresh resets to 1 km", async () => {
  const allEmptyFrom2Km = Array.from({ length: 13 }, () => ({ elements: [] }));
  const harness = createHarness({
    responses: [
      { elements: [] }, // initial 1 km empty
      shopAt({ latitude: 0.014, longitude: 0 }), // initial 2 km finds shop -> remembers 2 km
      ...allEmptyFrom2Km, // refresh starts at 2 km, all empty up to 20,000 km -> resets to 1 km
      shopAt({ latitude: 0.004, longitude: 0 }), // next refresh starts back at 1 km
    ],
  });
  await settle();
  harness.orient();
  await harness.locate();

  assert.equal(harness.requests.length, 2);
  assert.equal(requestRadiusMetres(harness.requests[1]), 2_000);
  assert.equal(harness.elements.distance.textContent, "1.6 km");

  await harness.fireTimer(60_000);
  assert.equal(requestRadiusMetres(harness.requests[2]), 2_000);
  assert.equal(requestRadiusMetres(harness.requests[14]), 20_000_000);
  assert.equal(harness.elements.status.textContent, "No shop within 20000 km. Retrying in 1 minute.");

  await harness.fireTimer(60_000);
  assert.equal(requestRadiusMetres(harness.requests[15]), 1_000);
  assert.equal(harness.elements.status.hidden, true);
  assert.equal(harness.elements.distance.textContent, "445 m");
});

test("background 1-minute refresh keeps showing the last distance while expanding", async () => {
  let resolveRefreshFetch;
  const elements = Object.fromEntries(
    ["status", "distance", "compass", "needle"].map((id) => [id, new ElementStub()]),
  );
  const browserListeners = new Map();
  const scheduled = new Map();
  let nextTimerId = 0;
  let positionSuccess;
  let fetchCount = 0;

  mountCompassApp({
    document: {
      visibilityState: "visible",
      getElementById: (id) => elements[id] ?? null,
    },
    browser: {
      isSecureContext: true,
      DeviceOrientationEvent: class DeviceOrientationEvent {},
      addEventListener: (type, listener) => {
        const set = browserListeners.get(type) ?? new Set();
        set.add(listener);
        browserListeners.set(type, set);
      },
      removeEventListener: (type, listener) => browserListeners.get(type)?.delete(listener),
    },
    device: {
      onLine: true,
      geolocation: {
        watchPosition(success) {
          positionSuccess = success;
          return 1;
        },
        clearWatch() {},
      },
    },
    fetcher: () => {
      fetchCount += 1;
      if (fetchCount === 1) {
        return Promise.resolve({ ok: true, json: async () => shopAt({ latitude: 0.004, longitude: 0 }) });
      }
      if (fetchCount === 2) {
        // Refresh 1 km comes back empty -> expands to 2 km
        return Promise.resolve({ ok: true, json: async () => ({ elements: [] }) });
      }
      return new Promise((resolve) => {
        resolveRefreshFetch = resolve;
      });
    },
    setTimeoutFn(callback, delay) {
      const id = ++nextTimerId;
      scheduled.set(id, { callback, delay });
      return id;
    },
    clearTimeoutFn(id) {
      scheduled.delete(id);
    },
  });

  await settle();
  for (const listener of browserListeners.get("deviceorientation") ?? []) {
    listener({ webkitCompassHeading: 0 });
  }
  positionSuccess({ coords: { latitude: 0, longitude: 0 } });
  await settle();
  assert.equal(elements.distance.hidden, false);
  assert.equal(elements.distance.textContent, "445 m");
  assert.equal(elements.status.hidden, true);

  const refreshEntry = [...scheduled.entries()].find(([, timer]) => timer.delay === 60_000);
  assert.ok(refreshEntry);
  scheduled.delete(refreshEntry[0]);
  refreshEntry[1].callback();
  await settle();

  // While 2 km refresh is in-flight, previous distance stays visible without flickering to status
  assert.equal(fetchCount, 3);
  assert.equal(elements.distance.hidden, false);
  assert.equal(elements.distance.textContent, "445 m");
  assert.equal(elements.status.hidden, true);

  resolveRefreshFetch({ ok: true, json: async () => shopAt({ latitude: 0.014, longitude: 0 }) });
  await settle();
  assert.equal(elements.distance.textContent, "1.6 km");
});

test("going offline mid-expansion stops querying larger radii", async () => {
  const radiiSeen = [];
  const elements = Object.fromEntries(
    ["status", "distance", "compass", "needle"].map((id) => [id, new ElementStub()]),
  );
  const browserListeners = new Map();
  let positionSuccess;
  const device = {
    onLine: true,
    geolocation: {
      watchPosition(success) {
        positionSuccess = success;
        return 1;
      },
      clearWatch() {},
    },
  };

  mountCompassApp({
    document: {
      visibilityState: "visible",
      getElementById: (id) => elements[id] ?? null,
    },
    browser: {
      isSecureContext: true,
      DeviceOrientationEvent: class DeviceOrientationEvent {},
      addEventListener: (type, listener) => {
        const set = browserListeners.get(type) ?? new Set();
        set.add(listener);
        browserListeners.set(type, set);
      },
      removeEventListener: (type, listener) => browserListeners.get(type)?.delete(listener),
    },
    device,
    fetcher: async (_url, options) => {
      const radius = requestRadiusMetres({ options });
      radiiSeen.push(radius);
      if (radius === 2_000) {
        device.onLine = false;
        for (const listener of browserListeners.get("offline") ?? []) listener();
        throw new Error("offline");
      }
      return { ok: true, json: async () => ({ elements: [] }) };
    },
    setTimeoutFn() { return 1; },
    clearTimeoutFn() {},
  });

  await settle();
  for (const listener of browserListeners.get("deviceorientation") ?? []) {
    listener({ webkitCompassHeading: 0 });
  }
  positionSuccess({ coords: { latitude: 0, longitude: 0 } });
  await settle();

  // Primary and secondary Overpass URLs are attempted for 2 km, and expansion stops before 5 km.
  assert.deepEqual(radiiSeen, [1_000, 2_000, 2_000]);
  assert.equal(elements.status.hidden, false);
  assert.match(elements.status.textContent, /No internet connection/);
});
