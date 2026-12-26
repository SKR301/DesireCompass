import test from "node:test";
import assert from "node:assert/strict";
import { mountCompassApp } from "../app.js";

class ElementStub {
  constructor() {
    this.textContent = "";
    this.hidden = false;
    this.disabled = false;
    this.style = {};
    this.attributes = {};
    this.listeners = new Map();
  }

  addEventListener(type, listener) {
    this.listeners.set(type, listener);
  }

  setAttribute(name, value) {
    this.attributes[name] = value;
  }

  click() {
    this.listeners.get("click")?.();
  }
}

function createHarness({ responses = [], permission = "granted" } = {}) {
  const elements = Object.fromEntries(
    ["status", "distance", "compass", "needle", "action"].map((id) => [id, new ElementStub()]),
  );
  const listeners = new Map();
  const scheduled = new Map();
  const requests = [];
  let nextTimerId = 0;
  let positionSuccess;
  let positionError;
  let currentPermission = permission;

  const browser = {
    isSecureContext: true,
    DeviceOrientationEvent: class DeviceOrientationEvent {},
    addEventListener(type, listener) {
      const registered = listeners.get(type) ?? new Set();
      registered.add(listener);
      listeners.set(type, registered);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    dispatch(type, event = {}) {
      for (const listener of listeners.get(type) ?? []) listener(event);
    },
  };
  browser.DeviceOrientationEvent.requestPermission = async () => currentPermission;

  const device = {
    onLine: true,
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
    getElementById(id) {
      return elements[id];
    },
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
    elements,
    requests,
    scheduled,
    start() {
      elements.action.click();
      return settle();
    },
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

test("the user can start the compass and see the nearest shop direction and distance", async () => {
  const harness = createHarness({
    responses: [
      shopsAt(
        { latitude: 0.005, longitude: 0 },
        { latitude: 0, longitude: 0.01 },
      ),
    ],
  });

  await harness.start();
  harness.orient({ webkitCompassHeading: 0 });
  await harness.locate();

  assert.equal(harness.elements.status.textContent, "Nearest shop");
  assert.equal(harness.elements.distance.textContent, "556 m");
  assert.equal(harness.elements.needle.style.transform, "rotate(0deg)");
  assert.equal(harness.elements.compass.attributes["aria-label"], "Compass pointing toward the nearest shop");
  assert.equal(harness.requests.length, 1);
});

test("an empty search keeps checking and displays a later result after one minute", async () => {
  const harness = createHarness({ responses: [{ elements: [] }, shopAt({ latitude: 0.004, longitude: 0 })] });
  await harness.start();
  harness.orient();
  await harness.locate();

  assert.equal(harness.elements.status.textContent, "No shop within 10km radius");
  assert.ok([...harness.scheduled.values()].some((timer) => timer.delay === 60_000));

  await harness.fireTimer(60_000);
  assert.equal(harness.elements.status.textContent, "Nearest shop");
  assert.equal(harness.elements.distance.textContent, "445 m");
  assert.equal(harness.requests.length, 2);
});

test("the app recalculates after the user moves 500 metres", async () => {
  const harness = createHarness({
    responses: [shopAt({ latitude: 0.004, longitude: 0 }), shopAt({ latitude: 0.008, longitude: 0 })],
  });
  await harness.start();
  harness.orient();
  await harness.locate();
  assert.equal(harness.elements.distance.textContent, "445 m");

  await harness.locate(0.005);
  assert.equal(harness.elements.distance.textContent, "334 m");
  assert.equal(harness.requests.length, 2);
});

test("when no shop is in the first radius, the closest shop from a wider radius is shown", async () => {
  const harness = createHarness({
    responses: [
      shopsAt(
        { latitude: 0.014, longitude: 0 },
        { latitude: 0.04, longitude: 0 },
      ),
    ],
  });
  await harness.start();
  harness.orient();
  await harness.locate();

  assert.equal(harness.elements.status.textContent, "Nearest shop");
  assert.equal(harness.elements.distance.textContent, "1.6 km");
});

test("permission and shop-data failures are shown clearly with a retry action", async () => {
  const denied = createHarness({ permission: "denied" });
  await denied.start();
  assert.match(denied.elements.status.textContent, /Compass permission is required/);
  assert.equal(denied.elements.action.textContent, "Retry");

  const unavailable = createHarness({ responses: [new Error("offline"), new Error("offline")] });
  await unavailable.start();
  unavailable.orient();
  await unavailable.locate();
  assert.match(unavailable.elements.status.textContent, /Shop data is unavailable/);
  assert.equal(unavailable.elements.action.textContent, "Retry");
});

test("falls back to the secondary shop-data endpoint when the primary fails", async () => {
  const harness = createHarness({
    responses: [{ ok: false }, shopAt({ latitude: 0.004, longitude: 0 })],
  });
  await harness.start();
  harness.orient();
  await harness.locate();

  assert.equal(harness.elements.status.textContent, "Nearest shop");
  assert.equal(harness.elements.distance.textContent, "445 m");
  assert.equal(harness.requests.length, 2);
  assert.notEqual(harness.requests[0].url, harness.requests[1].url);
});

test("missing compass sensor events are reported as a blocking failure", async () => {
  const harness = createHarness();
  await harness.start();
  await harness.fireTimer(5_000);

  assert.match(harness.elements.status.textContent, /Compass sensor data is unavailable/);
  assert.equal(harness.elements.action.textContent, "Retry");
});

test("location permission failure explains why the app cannot work", async () => {
  const harness = createHarness();
  await harness.start();
  harness.locationError(1);

  assert.match(harness.elements.status.textContent, /Location permission is required/);
  assert.equal(harness.elements.action.textContent, "Retry");
});

test("a network error retries automatically when the connection returns", async () => {
  const harness = createHarness({ responses: [shopAt({ latitude: 0.004, longitude: 0 })] });
  await harness.start();
  harness.orient();
  harness.device.onLine = false;
  await harness.locate();
  assert.match(harness.elements.status.textContent, /No internet connection/);

  harness.device.onLine = true;
  harness.browser.dispatch("online");
  await settle();
  assert.equal(harness.elements.status.textContent, "Nearest shop");
  assert.equal(harness.requests.length, 1);
});
